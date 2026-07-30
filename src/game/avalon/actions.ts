/**
 * 阿瓦隆 AI 决策 — 复用狼人杀的 JSON + parse-retry 模式,全部有确定性兜底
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
import { getI18n } from "@/i18n/translator";
import type { AvalonGameState, AvalonPlayer } from "@/types/avalon";
import { currentQuestSize } from "@/game/avalon/rules";
import {
  buildAssassinDiscussionPrompt,
  buildAssassinPrompt,
  buildDiscussionPrompt,
  buildProposalPrompt,
  buildQuestPrompt,
  buildVotePrompt,
} from "@/game/avalon/prompts";

function buildMessages(prompt: PromptResult): LLMMessage[] {
  return [
    buildCachedSystemMessageFromParts(prompt.systemParts, prompt.system),
    { role: "user", content: prompt.user },
  ];
}

function modelOptions(player: AvalonPlayer, messages: LLMMessage[], temperature: number) {
  const modelRef = player.agentProfile!.modelRef;
  return mergeOptionsFromModelRef(modelRef, {
    model: modelRef.model,
    messages,
    temperature,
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
  player: AvalonPlayer,
  messages: LLMMessage[],
  content: string,
  parsed: unknown,
  startTime: number,
  error?: unknown
) {
  await aiLogger.log({
    type: "vote", // ai-logger 类型枚举有限,决策类统一记为 vote
    request: {
      model: player.agentProfile!.modelRef.model,
      messages,
      player: {
        playerId: player.playerId,
        displayName: player.displayName,
        seat: player.seat,
        role: `avalon:${type}:${player.role}`,
      },
    },
    response: { content, parsed, duration: Date.now() - startTime },
    ...(error ? { error: String(error) } : {}),
  });
}

// ============ 组队提案 ============

export async function generateTeamProposal(
  state: AvalonGameState,
  leader: AvalonPlayer
): Promise<{ team: number[]; reason: string }> {
  const { t } = getI18n();
  const size = currentQuestSize(state);
  const allSeats = state.players.map((p) => p.seat);
  const fallback = () => {
    // 兜底:领袖自己 + 随机补齐
    const rest = allSeats.filter((s) => s !== leader.seat).sort(() => Math.random() - 0.5);
    return [leader.seat, ...rest].slice(0, size).sort((a, b) => a - b);
  };
  const prompt = buildProposalPrompt(state, leader);
  const messages = buildMessages(prompt);
  const startTime = Date.now();
  const example = JSON.stringify({ team: [1, 3], reason: t("prompts.avalon.proposal.reasonExample") });

  try {
    const completion = await generateCompletionWithParseRetry(
      modelOptions(leader, messages, GAME_TEMPERATURE.ACTION),
      (cleaned) => {
        const parsed = parseLLMJson<{ team?: unknown; reason?: unknown }>(cleaned);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parseFail();
        if (!Array.isArray(parsed.team)) return parseFail();
        const seats = parsed.team
          .map((v) => parseDisplaySeat(v, allSeats))
          .filter((s): s is number => s !== null);
        const unique = [...new Set(seats)];
        if (unique.length !== size) return parseFail();
        const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
        return parseOk({ team: unique.sort((a, b) => a - b), reason });
      },
      jsonRetryInstruction(example)
    );
    const result = completion.parsed ?? { team: fallback(), reason: "" };
    await logAction("proposal", leader, messages, completion.cleaned, result, startTime);
    return result;
  } catch (error) {
    const result = { team: fallback(), reason: "" };
    await logAction("proposal", leader, messages, "", result, startTime, error);
    return result;
  }
}

// ============ 组队表决 ============

export async function generateTeamVote(
  state: AvalonGameState,
  player: AvalonPlayer
): Promise<{ approve: boolean; reason: string }> {
  const { t } = getI18n();
  const prompt = buildVotePrompt(state, player);
  const messages = buildMessages(prompt);
  const startTime = Date.now();
  const example = JSON.stringify({ approve: true, reason: t("prompts.avalon.vote.reasonExample") });

  try {
    const completion = await generateCompletionWithParseRetry(
      modelOptions(player, messages, GAME_TEMPERATURE.ACTION),
      (cleaned) => {
        const parsed = parseLLMJson<{ approve?: unknown; vote?: unknown; reason?: unknown }>(cleaned);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parseFail();
        const raw = parsed.approve ?? parsed.vote;
        let approve: boolean | null = null;
        if (typeof raw === "boolean") approve = raw;
        else if (typeof raw === "string") {
          const s = raw.trim().toLowerCase();
          if (["true", "yes", "approve", "赞成"].includes(s)) approve = true;
          else if (["false", "no", "reject", "反对"].includes(s)) approve = false;
        }
        if (approve === null) return parseFail();
        const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
        return parseOk({ approve, reason });
      },
      jsonRetryInstruction(example)
    );
    const result = completion.parsed ?? { approve: true, reason: "" };
    await logAction("teamVote", player, messages, completion.cleaned, result, startTime);
    return result;
  } catch (error) {
    const result = { approve: true, reason: "" };
    await logAction("teamVote", player, messages, "", result, startTime, error);
    return result;
  }
}

// ============ 任务出票 ============

export async function generateQuestPlay(
  state: AvalonGameState,
  player: AvalonPlayer
): Promise<{ playedSuccess: boolean }> {
  // 规则强制:正义方只能出成功票,不需要问模型
  if (player.alignment === "good") return { playedSuccess: true };

  const { t } = getI18n();
  const prompt = buildQuestPrompt(state, player);
  const messages = buildMessages(prompt);
  const startTime = Date.now();
  const example = JSON.stringify({ play: "success", reason: t("prompts.avalon.quest.reasonExample") });

  try {
    const completion = await generateCompletionWithParseRetry(
      modelOptions(player, messages, GAME_TEMPERATURE.ACTION),
      (cleaned) => {
        const parsed = parseLLMJson<{ play?: unknown; reason?: unknown }>(cleaned);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parseFail();
        const raw = typeof parsed.play === "string" ? parsed.play.trim().toLowerCase() : "";
        if (raw !== "success" && raw !== "fail") return parseFail();
        return parseOk({ playedSuccess: raw === "success" });
      },
      jsonRetryInstruction(example)
    );
    const result = completion.parsed ?? { playedSuccess: false }; // 恶人兜底:破坏
    await logAction("questPlay", player, messages, completion.cleaned, result, startTime);
    return result;
  } catch (error) {
    const result = { playedSuccess: false };
    await logAction("questPlay", player, messages, "", result, startTime, error);
    return result;
  }
}

// ============ 刺杀 ============

export async function generateAssassination(
  state: AvalonGameState,
  assassin: AvalonPlayer
): Promise<{ target: number; reason: string }> {
  const { t } = getI18n();
  const validSeats = state.players
    .filter((p) => p.alignment === "good")
    .map((p) => p.seat);
  const fallback = () => validSeats[Math.floor(Math.random() * validSeats.length)];
  const prompt = buildAssassinPrompt(state, assassin);
  const messages = buildMessages(prompt);
  const startTime = Date.now();
  const example = JSON.stringify({ target: 2, reason: t("prompts.avalon.assassinate.reasonExample") });

  try {
    const completion = await generateCompletionWithParseRetry(
      modelOptions(assassin, messages, GAME_TEMPERATURE.ACTION),
      (cleaned) => {
        const parsed = parseLLMJson<{ target?: unknown; seat?: unknown; reason?: unknown }>(cleaned);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parseFail();
        const seat =
          parseDisplaySeat(parsed.target, validSeats) ?? parseDisplaySeat(parsed.seat, validSeats);
        if (seat === null) return parseFail();
        const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
        return parseOk({ target: seat, reason });
      },
      jsonRetryInstruction(example)
    );
    const result = completion.parsed ?? { target: fallback(), reason: "" };
    await logAction("assassinate", assassin, messages, completion.cleaned, result, startTime);
    return result;
  } catch (error) {
    const result = { target: fallback(), reason: "" };
    await logAction("assassinate", assassin, messages, "", result, startTime, error);
    return result;
  }
}

// ============ 讨论发言(流式) ============

export interface AvalonSpeechOptions {
  onSegmentReceived?: (segment: string, index: number) => void;
  onComplete?: (segments: string[]) => void;
  onError?: (error: string) => void;
}

/**
 * 流式生成讨论发言,契约与狼人杀 generateAISpeechSegmentsStream 一致
 * (JSON 字符串数组增量解析;解析失败回退按句切分)
 */
export async function generateAvalonSpeechStream(
  state: AvalonGameState,
  player: AvalonPlayer,
  kind: "discussion" | "assassinDiscussion",
  options: AvalonSpeechOptions = {}
): Promise<string[]> {
  const prompt =
    kind === "discussion"
      ? buildDiscussionPrompt(state, player)
      : buildAssassinDiscussionPrompt(state, player);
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
      // 回退:整体解析或按句切分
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
          role: `avalon:${kind}:${player.role}`,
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
          role: `avalon:${kind}:${player.role}`,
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
