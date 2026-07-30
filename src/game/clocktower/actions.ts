/**
 * 钟楼 AI 玩家决策 — JSON + parse-retry,全部确定性兜底
 */

import type { PromptResult } from "@/game/core/types";
import {
  generateCompletionWithParseRetry,
  jsonRetryInstruction,
  parseFail,
  parseOk,
} from "@/lib/game-master";
import { GAME_TEMPERATURE } from "@/lib/ai-config";
import {
  generateCompletionStream,
  mergeOptionsFromModelRef,
  stripMarkdownCodeFences,
  type LLMMessage,
} from "@/lib/llm";
import { parseLLMJson } from "@/lib/llm-json";
import { buildCachedSystemMessageFromParts } from "@/lib/prompt-utils";
import { StreamingSpeechParser } from "@/lib/streaming-speech-parser";
import { aiLogger } from "@/lib/ai-logger";
import type { ClocktowerGameState, ClocktowerPlayer } from "@/types/clocktower";
import {
  buildDefensePrompt,
  buildDiscussionPrompt,
  buildNightActionPrompt,
  buildNominationPrompt,
  buildVotePrompt,
  type NightActionKind,
} from "@/game/clocktower/prompts";

function buildMessages(prompt: PromptResult): LLMMessage[] {
  return [
    buildCachedSystemMessageFromParts(prompt.systemParts, prompt.system),
    { role: "user", content: prompt.user },
  ];
}

function modelOptions(player: ClocktowerPlayer, messages: LLMMessage[]) {
  const modelRef = player.agentProfile!.modelRef;
  return mergeOptionsFromModelRef(modelRef, {
    model: modelRef.model,
    messages,
    temperature: GAME_TEMPERATURE.ACTION,
    response_format: { type: "json_object" as const },
  });
}

const parseDisplaySeat = (value: unknown, validSeats: number[]): number | null => {
  const display =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number.parseInt(value.trim(), 10)
        : NaN;
  if (!Number.isFinite(display)) return null;
  const seat = display - 1;
  return validSeats.includes(seat) ? seat : null;
};

async function logAction(
  type: string,
  player: ClocktowerPlayer,
  messages: LLMMessage[],
  content: string,
  parsed: unknown,
  startTime: number,
  error?: unknown
) {
  await aiLogger.log({
    type: "vote",
    request: {
      model: player.agentProfile!.modelRef.model,
      messages,
      player: {
        playerId: player.playerId,
        displayName: player.displayName,
        seat: player.seat,
        role: `clocktower:${type}:${player.seenRole}`,
      },
    },
    response: { content, parsed, duration: Date.now() - startTime },
    ...(error ? { error: String(error) } : {}),
  });
}

const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];

// ============ 夜间行动 ============

export async function generateNightAction(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  kind: NightActionKind
): Promise<number[]> {
  const living = state.players.filter((p) => p.alive).map((p) => p.seat);
  const targetsNeeded = kind === "fortuneTeller" ? 2 : 1;
  // 合法目标:僧侣不能自守;小恶魔可自刀;投毒/占卜任意活人
  const validSeats =
    kind === "monk" ? living.filter((s) => s !== player.seat) : living;

  const fallback = (): number[] => {
    const pool = kind === "imp" ? validSeats.filter((s) => s !== player.seat) : validSeats;
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, targetsNeeded);
  };

  const prompt = buildNightActionPrompt(state, player, kind);
  const messages = buildMessages(prompt);
  const startTime = Date.now();
  const example =
    kind === "fortuneTeller" ? JSON.stringify({ targets: [2, 5] }) : JSON.stringify({ target: 3 });

  try {
    const completion = await generateCompletionWithParseRetry(
      modelOptions(player, messages),
      (cleaned) => {
        const parsed = parseLLMJson<{ target?: unknown; targets?: unknown }>(cleaned);
        if (!parsed || typeof parsed !== "object") return parseFail();
        if (kind === "fortuneTeller") {
          if (!Array.isArray(parsed.targets)) return parseFail();
          const seats = [
            ...new Set(
              parsed.targets
                .map((v) => parseDisplaySeat(v, validSeats))
                .filter((s): s is number => s !== null)
            ),
          ];
          if (seats.length !== 2) return parseFail();
          return parseOk(seats);
        }
        const seat = parseDisplaySeat(parsed.target, validSeats);
        if (seat === null) return parseFail();
        return parseOk([seat]);
      },
      jsonRetryInstruction(example)
    );
    const result = completion.parsed ?? fallback();
    await logAction(`night:${kind}`, player, messages, completion.cleaned, result, startTime);
    return result;
  } catch (error) {
    const result = fallback();
    await logAction(`night:${kind}`, player, messages, "", result, startTime, error);
    return result;
  }
}

// ============ 提名 ============

export async function generateNomination(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  eligibleSeats: number[]
): Promise<{ target: number | null; reason: string }> {
  if (eligibleSeats.length === 0) return { target: null, reason: "" };
  const prompt = buildNominationPrompt(state, player, eligibleSeats);
  const messages = buildMessages(prompt);
  const startTime = Date.now();
  const example = JSON.stringify({ target: eligibleSeats[0] + 1, reason: "..." });

  try {
    const completion = await generateCompletionWithParseRetry(
      modelOptions(player, messages),
      (cleaned) => {
        const parsed = parseLLMJson<{ target?: unknown; reason?: unknown }>(cleaned);
        if (!parsed || typeof parsed !== "object") return parseFail();
        const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
        if (parsed.target === null || parsed.target === undefined) {
          return parseOk({ target: null as number | null, reason });
        }
        const seat = parseDisplaySeat(parsed.target, eligibleSeats);
        if (seat === null) return parseFail();
        return parseOk({ target: seat as number | null, reason });
      },
      jsonRetryInstruction(example)
    );
    const result = completion.parsed ?? { target: null, reason: "" }; // 兜底:放弃提名
    await logAction("nomination", player, messages, completion.cleaned, result, startTime);
    return result;
  } catch (error) {
    const result = { target: null, reason: "" };
    await logAction("nomination", player, messages, "", result, startTime, error);
    return result;
  }
}

// ============ 投票 ============

export async function generateClocktowerVote(
  state: ClocktowerGameState,
  voter: ClocktowerPlayer,
  nomination: { nominatorSeat: number; nomineeSeat: number },
  revealedVotes: Array<{ seat: number; vote: boolean }>
): Promise<boolean> {
  const prompt = buildVotePrompt(state, voter, nomination, revealedVotes);
  const messages = buildMessages(prompt);
  const startTime = Date.now();
  const example = JSON.stringify({ vote: true, reason: "..." });

  try {
    const completion = await generateCompletionWithParseRetry(
      modelOptions(voter, messages),
      (cleaned) => {
        const parsed = parseLLMJson<{ vote?: unknown }>(cleaned);
        if (!parsed || typeof parsed !== "object") return parseFail();
        const raw = parsed.vote;
        if (typeof raw === "boolean") return parseOk(raw);
        if (typeof raw === "string") {
          const s = raw.trim().toLowerCase();
          if (["true", "yes", "举手"].includes(s)) return parseOk(true);
          if (["false", "no", "不举手"].includes(s)) return parseOk(false);
        }
        return parseFail();
      },
      jsonRetryInstruction(example)
    );
    // 兜底:活人不举手;死人保鬼票也不举手
    const result = completion.parsed ?? false;
    await logAction("vote", voter, messages, completion.cleaned, result, startTime);
    return result;
  } catch (error) {
    await logAction("vote", voter, messages, "", false, startTime, error);
    return false;
  }
}

// ============ 发言(流式,同阿瓦隆契约) ============

export interface ClocktowerSpeechOptions {
  onSegmentReceived?: (segment: string, index: number) => void;
  onComplete?: (segments: string[]) => void;
  onError?: (error: string) => void;
}

export async function generateClocktowerSpeechStream(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  kind: "discussion" | "defense",
  options: ClocktowerSpeechOptions = {},
  nominatorSeat?: number
): Promise<string[]> {
  const prompt =
    kind === "defense" && nominatorSeat !== undefined
      ? buildDefensePrompt(state, player, nominatorSeat)
      : buildDiscussionPrompt(state, player);
  const messages = buildMessages(prompt);
  const startTime = Date.now();

  const emitted = new Set<string>();
  let emittedCount = 0;
  const emit = (segment: string) => {
    const s = segment.trim();
    if (s && !emitted.has(s)) {
      emitted.add(s);
      options.onSegmentReceived?.(s, emittedCount++);
    }
  };

  const parser = new StreamingSpeechParser({
    onSegmentReceived: emit,
    onError: options.onError,
  });

  try {
    const modelRef = player.agentProfile!.modelRef;
    const stream = generateCompletionStream(
      mergeOptionsFromModelRef(modelRef, {
        model: modelRef.model,
        messages,
        temperature: GAME_TEMPERATURE.SPEECH,
      })
    );

    let accumulated = "";
    for await (const chunk of stream) {
      accumulated += chunk;
      parser.processChunk(chunk);
    }
    let segments = parser.end();

    if (segments.length === 0 && emitted.size === 0) {
      const cleaned = stripMarkdownCodeFences(accumulated);
      const jsonMatch = cleaned.match(/\[[\s\S]*\]/);
      const parsed = jsonMatch ? parseLLMJson<unknown[]>(jsonMatch[0]) : null;
      if (Array.isArray(parsed)) {
        segments = parsed.filter((x): x is string => typeof x === "string" && !!x.trim());
      }
      if (segments.length === 0) {
        segments = cleaned
          .replace(/[\[\]"]/g, "")
          .split(/[。！？!?]+(?=\s|$)|\n+/)
          .map((s) => s.trim())
          .filter((s) => s.length > 2);
      }
      if (segments.length === 0) segments = ["（……）"];
      segments.forEach(emit);
    } else if (segments.length === 0) {
      segments = Array.from(emitted);
    }

    await aiLogger.log({
      type: "speech",
      request: {
        model: player.agentProfile!.modelRef.model,
        messages,
        player: {
          playerId: player.playerId,
          displayName: player.displayName,
          seat: player.seat,
          role: `clocktower:${kind}:${player.seenRole}`,
        },
      },
      response: { content: segments.join("\n"), raw: accumulated, duration: Date.now() - startTime },
    });

    options.onComplete?.(segments);
    return segments;
  } catch (error) {
    await aiLogger.log({
      type: "speech",
      request: {
        model: player.agentProfile!.modelRef.model,
        messages,
        player: {
          playerId: player.playerId,
          displayName: player.displayName,
          seat: player.seat,
          role: `clocktower:${kind}:${player.seenRole}`,
        },
      },
      response: { content: "", duration: Date.now() - startTime },
      error: String(error),
    });
    options.onError?.(String(error));
    const fallback = ["（……）"];
    options.onComplete?.(fallback);
    return fallback;
  }
}

export { pick as pickRandom };
