/**
 * 钟楼状态 atom + 持久化
 * 只在稳定点保存;恢复规整回 NIGHT 起点或 DAY_DISCUSSION 起点
 */

import { atom } from "jotai";
import type { ClocktowerGameState, ClocktowerPhase } from "@/types/clocktower";
import { createInitialClocktowerState } from "@/game/clocktower/rules";

const STORAGE_KEY = "wolfcha.clocktower_state";
const VERSION = 1;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface PersistedClocktowerState {
  version: number;
  state: ClocktowerGameState;
  savedAt: number;
}

const IN_PROGRESS_PHASES: ClocktowerPhase[] = [
  "ROLE_REVEAL",
  "NIGHT",
  "DAWN",
  "DAY_DISCUSSION",
  "NOMINATION",
  "DEFENSE",
  "VOTE",
  "EXECUTION",
];

export function isClocktowerInProgress(
  state: ClocktowerGameState | null | undefined
): boolean {
  return !!state && IN_PROGRESS_PHASES.includes(state.phase);
}

function isValidClocktowerState(state: unknown): state is ClocktowerGameState {
  if (!state || typeof state !== "object") return false;
  const s = state as Record<string, unknown>;
  return (
    typeof s.gameId === "string" &&
    typeof s.phase === "string" &&
    typeof s.playerCount === "number" &&
    Array.isArray(s.players) &&
    s.players.length > 0 &&
    Array.isArray(s.messages) &&
    Array.isArray(s.privateLog) &&
    typeof s.nightCount === "number"
  );
}

/**
 * 恢复策略:夜间中途 → 回本夜起点(夜内瞬态整体清空,AI 重新选择);
 * 白天中途 → 回本日讨论起点(当日提名/台上清空)。
 * killPlayer 幂等 + 只在稳定点保存 ⇒ 不会重复死亡。
 */
function toResumableState(state: ClocktowerGameState): ClocktowerGameState | null {
  switch (state.phase) {
    case "ROLE_REVEAL":
      return state;
    case "NIGHT":
    case "DAWN":
      return {
        ...state,
        phase: "NIGHT",
        // 主循环进 NIGHT 时 nightCount++,这里回退一次
        nightCount: Math.max(0, state.nightCount - 1),
        poisonedSeat: null,
        protectedSeat: null,
        diedTonight: [],
        currentSpeakerSeat: null,
      };
    case "DAY_DISCUSSION":
    case "NOMINATION":
    case "DEFENSE":
    case "VOTE":
    case "EXECUTION":
      return {
        ...state,
        phase: "DAY_DISCUSSION",
        // 主循环进白天时 dayCount++,回退一次
        dayCount: Math.max(0, state.dayCount - 1),
        nominationsToday: [],
        onBlockSeat: null,
        onBlockTally: 0,
        currentNomination: null,
        currentSpeakerSeat: null,
      };
    default:
      return null;
  }
}

export function loadPersistedClocktowerState(): ClocktowerGameState {
  const initial = createInitialClocktowerState();
  if (typeof window === "undefined") return initial;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initial;
    const parsed: PersistedClocktowerState = JSON.parse(raw);
    if (parsed.version !== VERSION || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(STORAGE_KEY);
      return initial;
    }
    if (!isValidClocktowerState(parsed.state) || !isClocktowerInProgress(parsed.state)) {
      localStorage.removeItem(STORAGE_KEY);
      return initial;
    }
    const resumable = toResumableState(parsed.state);
    if (!resumable) {
      localStorage.removeItem(STORAGE_KEY);
      return initial;
    }
    return resumable;
  } catch {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    return initial;
  }
}

function saveClocktowerState(state: ClocktowerGameState): void {
  if (typeof window === "undefined") return;
  try {
    if (!isClocktowerInProgress(state)) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const payload: PersistedClocktowerState = {
      version: VERSION,
      state,
      savedAt: Date.now(),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // quota / private mode
  }
}

export function clearPersistedClocktowerState(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

const rawClocktowerStateAtom = atom<ClocktowerGameState>(createInitialClocktowerState());

export const clocktowerStateAtom = atom(
  (get) => get(rawClocktowerStateAtom),
  (
    get,
    set,
    update: ClocktowerGameState | ((prev: ClocktowerGameState) => ClocktowerGameState)
  ) => {
    const prev = get(rawClocktowerStateAtom);
    const next = typeof update === "function" ? update(prev) : update;
    set(rawClocktowerStateAtom, next);
    saveClocktowerState(next);
  }
);
