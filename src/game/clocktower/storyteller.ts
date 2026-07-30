/**
 * 说书人 LLM — 唯一能看 grimoire 的调用方
 * 三个裁量:开局 setup、失效假情报、星传
 * 输出强 JSON 形状校验 + 确定性兜底,永不卡死游戏
 */

import {
  generateCompletionWithParseRetry,
  jsonRetryInstruction,
  parseFail,
  parseOk,
} from "@/lib/game-master";
import { GAME_TEMPERATURE } from "@/lib/ai-config";
import { mergeOptionsFromModelRef, type LLMMessage } from "@/lib/llm";
import { parseLLMJson } from "@/lib/llm-json";
import { aiLogger } from "@/lib/ai-logger";
import { getI18n } from "@/i18n/translator";
import {
  TOWNSFOLK_ROLES,
  type ClocktowerGameState,
  type ClocktowerPlayer,
  type ClocktowerRole,
} from "@/types/clocktower";
import {
  isMalfunctioning,
  rolesNotInPlay,
  townsfolkNotInPlay,
} from "@/game/clocktower/rules";

const tDynamic = (key: string, values?: Record<string, unknown>): string => {
  const { t } = getI18n();
  return (t as unknown as (k: string, v?: Record<string, unknown>) => string)(key, values);
};

const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
const roleName = (role: string): string => tDynamic(`clocktower.roles.${role}`);

function buildGrimoirePrompt(state: ClocktowerGameState): string {
  const { t } = getI18n();
  const players = state.players
    .map((p) =>
      t("prompts.clocktower.storyteller.grimoirePlayerLine", {
        seat: p.seat + 1,
        name: p.displayName,
        trueRole: roleName(p.trueRole),
        seenRole: roleName(p.seenRole),
        alive: p.alive
          ? t("prompts.clocktower.storyteller.alive")
          : t("prompts.clocktower.storyteller.dead"),
        malfunction: isMalfunctioning(state, p)
          ? t("prompts.clocktower.storyteller.malfunctioning")
          : t("prompts.clocktower.storyteller.normal"),
      })
    )
    .join("\n");
  const history =
    state.privateLog
      .map((e) => `N${e.night} seat${e.seat + 1} [${e.kind}]: ${e.text}`)
      .join("\n") || "(none)";
  return t("prompts.clocktower.storyteller.grimoire", {
    players,
    redHerring: state.redHerringSeat !== null ? `${state.redHerringSeat + 1}` : "-",
    bluffs: state.demonBluffs.map(roleName).join(", ") || "-",
    night: state.nightCount,
    poisoned: state.poisonedSeat !== null ? `${state.poisonedSeat + 1}` : "-",
    history,
  });
}

function storytellerMessages(state: ClocktowerGameState, task: string): LLMMessage[] {
  const { t } = getI18n();
  return [
    { role: "system", content: t("prompts.clocktower.storyteller.system") },
    { role: "user", content: `${buildGrimoirePrompt(state)}\n\n${task}` },
  ];
}

async function runStoryteller<T>(
  state: ClocktowerGameState,
  kind: string,
  task: string,
  formatHint: string,
  parse: (cleaned: string) => ReturnType<typeof parseOk<T>> | ReturnType<typeof parseFail>,
  fallback: () => T
): Promise<{ value: T; reasoning: string }> {
  const modelRef = state.storytellerModelRef;
  const messages = storytellerMessages(state, task);
  const startTime = Date.now();
  if (!modelRef) return { value: fallback(), reasoning: "(no storyteller model)" };
  try {
    const completion = await generateCompletionWithParseRetry(
      mergeOptionsFromModelRef(modelRef, {
        model: modelRef.model,
        messages,
        temperature: GAME_TEMPERATURE.ACTION,
        response_format: { type: "json_object" },
      }),
      parse as (cleaned: string) => { ok: true; value: T } | { ok: false },
      jsonRetryInstruction(formatHint)
    );
    const value = completion.parsed ?? fallback();
    await aiLogger.log({
      type: "vote",
      request: {
        model: modelRef.model,
        messages,
        player: { playerId: "storyteller", displayName: "Storyteller", seat: -1, role: `clocktower:storyteller:${kind}` },
      },
      response: { content: completion.cleaned, parsed: value, duration: Date.now() - startTime },
    });
    const reasoning =
      (completion.parsed as { reasoning?: string } | null) &&
      typeof (completion.parsed as { reasoning?: string })?.reasoning === "string"
        ? ((completion.parsed as { reasoning?: string }).reasoning as string)
        : "";
    return { value, reasoning };
  } catch (error) {
    const value = fallback();
    await aiLogger.log({
      type: "vote",
      request: {
        model: modelRef.model,
        messages,
        player: { playerId: "storyteller", displayName: "Storyteller", seat: -1, role: `clocktower:storyteller:${kind}` },
      },
      response: { content: "", parsed: value, duration: Date.now() - startTime },
      error: String(error),
    });
    return { value, reasoning: "(fallback)" };
  }
}

// ============ 开局裁量 ============

export interface StorytellerSetupResult {
  drunkSeenRole: ClocktowerRole | null;
  redHerringSeat: number;
  bluffs: ClocktowerRole[];
}

export async function storytellerSetup(
  state: ClocktowerGameState
): Promise<{ value: StorytellerSetupResult; reasoning: string }> {
  const { t } = getI18n();
  const hasDrunk = state.players.some((p) => p.trueRole === "Drunk");
  const drunkOptions = townsfolkNotInPlay(state);
  const bluffOptions = rolesNotInPlay(state);
  const goodSeats = state.players.filter((p) => p.alignment === "good").map((p) => p.seat);

  const fallback = (): StorytellerSetupResult => {
    const shuffledBluffs = [...bluffOptions].sort(() => Math.random() - 0.5);
    return {
      drunkSeenRole: hasDrunk ? pick(drunkOptions) : null,
      redHerringSeat: pick(goodSeats),
      bluffs: shuffledBluffs.slice(0, 3),
    };
  };

  const task = t("prompts.clocktower.storyteller.setupTask", {
    drunkOptions: drunkOptions.map(roleName).join(", ") || "-",
    bluffOptions: bluffOptions.map(roleName).join(", "),
  });
  const example = JSON.stringify({
    drunkSeenRole: hasDrunk ? drunkOptions[0] : null,
    redHerringSeat: goodSeats[0] + 1,
    bluffs: bluffOptions.slice(0, 3),
    reasoning: "...",
  });
  const format = t("prompts.clocktower.storyteller.setupFormat", { example });

  return runStoryteller<StorytellerSetupResult>(
    state,
    "setup",
    `${task}\n\n${format}`,
    example,
    (cleaned) => {
      const parsed = parseLLMJson<{
        drunkSeenRole?: unknown;
        redHerringSeat?: unknown;
        bluffs?: unknown;
      }>(cleaned);
      if (!parsed || typeof parsed !== "object") return parseFail();
      // 校验酒鬼替身
      let drunkSeenRole: ClocktowerRole | null = null;
      if (hasDrunk) {
        if (
          typeof parsed.drunkSeenRole !== "string" ||
          !drunkOptions.includes(parsed.drunkSeenRole as ClocktowerRole)
        )
          return parseFail();
        drunkSeenRole = parsed.drunkSeenRole as ClocktowerRole;
      }
      // 红鲱鱼:1-based → 0-based,必须是好人
      const rh = typeof parsed.redHerringSeat === "number" ? parsed.redHerringSeat - 1 : NaN;
      if (!goodSeats.includes(rh)) return parseFail();
      // 伪装:3 个不在场好人角色
      if (!Array.isArray(parsed.bluffs)) return parseFail();
      const bluffs = [
        ...new Set(
          parsed.bluffs.filter(
            (b): b is ClocktowerRole =>
              typeof b === "string" && bluffOptions.includes(b as ClocktowerRole)
          )
        ),
      ];
      if (bluffs.length < 3) return parseFail();
      return parseOk({ drunkSeenRole, redHerringSeat: rh, bluffs: bluffs.slice(0, 3) });
    },
    fallback
  );
}

// ============ 失效假情报 ============

export type FalseInfoKind = "washerwoman" | "chef" | "empath" | "fortuneTeller" | "undertaker";

export type FalseInfoPayload =
  | { kind: "washerwoman"; seatA: number; seatB: number; role: ClocktowerRole }
  | { kind: "chef"; count: number }
  | { kind: "empath"; count: number }
  | { kind: "fortuneTeller"; isDemon: boolean }
  | { kind: "undertaker"; role: ClocktowerRole };

export async function storytellerFalseInfo(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  kind: FalseInfoKind
): Promise<{ value: FalseInfoPayload; reasoning: string }> {
  const { t } = getI18n();
  const otherSeats = state.players.filter((p) => p.seat !== player.seat).map((p) => p.seat);
  const maxChefPairs = Math.floor(state.players.length / 2);

  const fallback = (): FalseInfoPayload => {
    switch (kind) {
      case "washerwoman": {
        const [a, b] = [...otherSeats].sort(() => Math.random() - 0.5);
        return { kind, seatA: a, seatB: b, role: pick(TOWNSFOLK_ROLES) };
      }
      case "chef":
        return { kind, count: Math.floor(Math.random() * 2) };
      case "empath":
        return { kind, count: Math.floor(Math.random() * 2) };
      case "fortuneTeller":
        return { kind, isDemon: Math.random() < 0.5 };
      case "undertaker":
        return { kind, role: pick(TOWNSFOLK_ROLES) };
    }
  };

  const examples: Record<FalseInfoKind, string> = {
    washerwoman: JSON.stringify({ seatA: 2, seatB: 5, role: "Chef", reasoning: "..." }),
    chef: JSON.stringify({ count: 1, reasoning: "..." }),
    empath: JSON.stringify({ count: 0, reasoning: "..." }),
    fortuneTeller: JSON.stringify({ isDemon: false, reasoning: "..." }),
    undertaker: JSON.stringify({ role: "Soldier", reasoning: "..." }),
  };
  const task = t("prompts.clocktower.storyteller.falseInfoTask", {
    seat: player.seat + 1,
    name: player.displayName,
    seenRole: roleName(player.seenRole),
    infoKind: kind,
  });
  const format = t("prompts.clocktower.storyteller.falseInfoFormat", { example: examples[kind] });

  return runStoryteller<FalseInfoPayload>(
    state,
    `falseInfo:${kind}`,
    `${task}\n\n${format}`,
    examples[kind],
    (cleaned) => {
      const parsed = parseLLMJson<Record<string, unknown>>(cleaned);
      if (!parsed || typeof parsed !== "object") return parseFail();
      switch (kind) {
        case "washerwoman": {
          const a = typeof parsed.seatA === "number" ? parsed.seatA - 1 : NaN;
          const b = typeof parsed.seatB === "number" ? parsed.seatB - 1 : NaN;
          const role = parsed.role;
          if (!otherSeats.includes(a) || !otherSeats.includes(b) || a === b) return parseFail();
          if (typeof role !== "string" || !TOWNSFOLK_ROLES.includes(role as ClocktowerRole))
            return parseFail();
          return parseOk({ kind, seatA: a, seatB: b, role: role as ClocktowerRole });
        }
        case "chef": {
          const count = parsed.count;
          if (typeof count !== "number" || count < 0 || count > maxChefPairs) return parseFail();
          return parseOk({ kind, count });
        }
        case "empath": {
          const count = parsed.count;
          if (typeof count !== "number" || ![0, 1, 2].includes(count)) return parseFail();
          return parseOk({ kind, count });
        }
        case "fortuneTeller": {
          if (typeof parsed.isDemon !== "boolean") return parseFail();
          return parseOk({ kind, isDemon: parsed.isDemon });
        }
        case "undertaker": {
          const role = parsed.role;
          if (typeof role !== "string" || !TOWNSFOLK_ROLES.includes(role as ClocktowerRole))
            return parseFail();
          return parseOk({ kind, role: role as ClocktowerRole });
        }
      }
    },
    fallback
  );
}

// ============ 星传 ============

export async function storytellerStarpass(
  state: ClocktowerGameState
): Promise<{ value: { newImpSeat: number }; reasoning: string }> {
  const { t } = getI18n();
  const candidates = state.players.filter(
    (p) => p.alive && p.alignment === "evil" && p.trueRole !== "Imp"
  );
  const fallback = () => {
    const scarlet = candidates.find((p) => p.trueRole === "ScarletWoman");
    return { newImpSeat: (scarlet ?? pick(candidates)).seat };
  };
  if (candidates.length <= 1) {
    return { value: fallback(), reasoning: "(only choice)" };
  }
  const task = t("prompts.clocktower.storyteller.starpassTask", {
    candidates: candidates.map((p) => `${p.seat + 1}`).join(", "),
  });
  const example = JSON.stringify({ newImpSeat: candidates[0].seat + 1, reasoning: "..." });
  const format = t("prompts.clocktower.storyteller.starpassFormat", { example });
  return runStoryteller<{ newImpSeat: number }>(
    state,
    "starpass",
    `${task}\n\n${format}`,
    example,
    (cleaned) => {
      const parsed = parseLLMJson<{ newImpSeat?: unknown }>(cleaned);
      if (!parsed || typeof parsed !== "object") return parseFail();
      const seat = typeof parsed.newImpSeat === "number" ? parsed.newImpSeat - 1 : NaN;
      if (!candidates.some((p) => p.seat === seat)) return parseFail();
      return parseOk({ newImpSeat: seat });
    },
    fallback
  );
}
