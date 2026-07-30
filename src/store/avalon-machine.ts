/**
 * 阿瓦隆状态 atom + localStorage 持久化
 * 镜像 game-machine.ts 的包装模式,但只在稳定点保存、单一恢复入口(当轮 TEAM_PROPOSAL)
 */

import { atom } from "jotai";
import type { AvalonGameState, AvalonPhase } from "@/types/avalon";
import { createInitialAvalonState } from "@/game/avalon/rules";

const STORAGE_KEY = "wolfcha.avalon_state";
const VERSION = 1;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface PersistedAvalonState {
  version: number;
  state: AvalonGameState;
  savedAt: number;
}

const IN_PROGRESS_PHASES: AvalonPhase[] = [
  "ROLE_REVEAL",
  "TEAM_PROPOSAL",
  "TEAM_DISCUSSION",
  "TEAM_VOTE",
  "QUEST",
  "QUEST_REVEAL",
  "ASSASSIN_DISCUSSION",
  "ASSASSINATION",
];

export function isAvalonInProgress(state: AvalonGameState | null | undefined): boolean {
  return !!state && IN_PROGRESS_PHASES.includes(state.phase);
}

function isValidAvalonState(state: unknown): state is AvalonGameState {
  if (!state || typeof state !== "object") return false;
  const s = state as Record<string, unknown>;
  return (
    typeof s.gameId === "string" &&
    typeof s.phase === "string" &&
    typeof s.playerCount === "number" &&
    Array.isArray(s.players) &&
    s.players.length > 0 &&
    Array.isArray(s.questResults) &&
    Array.isArray(s.messages) &&
    typeof s.leaderSeat === "number" &&
    typeof s.questIndex === "number"
  );
}

/**
 * 恢复策略:只从当轮 TEAM_PROPOSAL 重新进入。
 * 保存时把进行中阶段规整回 TEAM_PROPOSAL(丢弃当轮讨论/投票的中间态)。
 * ponytail: 最坏情况玩家重玩一轮讨论;比狼人杀那套 265 行 resume switch 划算
 */
function toResumableState(state: AvalonGameState): AvalonGameState | null {
  // 编排器主循环进入 TEAM_PROPOSAL 时会 round+1,这里回退一次避免重复计数
  const backToProposal = (extra: Partial<AvalonGameState>): AvalonGameState => ({
    ...state,
    phase: "TEAM_PROPOSAL",
    round: Math.max(0, state.round - 1),
    proposedTeam: [],
    currentVotes: {},
    currentSpeakerSeat: null,
    ...extra,
  });
  switch (state.phase) {
    case "TEAM_PROPOSAL":
      return backToProposal({});
    case "TEAM_DISCUSSION":
    case "TEAM_VOTE":
      return backToProposal({});
    case "QUEST":
    case "QUEST_REVEAL":
      // 任务进行中刷新 → 回到本任务的提案(队伍已批准也重提,规则上无信息损失)
      return backToProposal({ currentPlays: {} });
    case "ASSASSIN_DISCUSSION":
    case "ASSASSINATION":
      return { ...state, phase: "ASSASSINATION", currentSpeakerSeat: null };
    default:
      return null;
  }
}

export function loadPersistedAvalonState(): AvalonGameState {
  const initial = createInitialAvalonState();
  if (typeof window === "undefined") return initial;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initial;
    const parsed: PersistedAvalonState = JSON.parse(raw);
    if (parsed.version !== VERSION || Date.now() - parsed.savedAt > MAX_AGE_MS) {
      localStorage.removeItem(STORAGE_KEY);
      return initial;
    }
    if (!isValidAvalonState(parsed.state) || !isAvalonInProgress(parsed.state)) {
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

function saveAvalonState(state: AvalonGameState): void {
  if (typeof window === "undefined") return;
  try {
    if (!isAvalonInProgress(state)) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const payload: PersistedAvalonState = { version: VERSION, state, savedAt: Date.now() };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // quota / private mode — 忽略
  }
}

export function clearPersistedAvalonState(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

const rawAvalonStateAtom = atom<AvalonGameState>(createInitialAvalonState());

export const avalonStateAtom = atom(
  (get) => get(rawAvalonStateAtom),
  (
    get,
    set,
    update: AvalonGameState | ((prev: AvalonGameState) => AvalonGameState)
  ) => {
    const prev = get(rawAvalonStateAtom);
    const next = typeof update === "function" ? update(prev) : update;
    set(rawAvalonStateAtom, next);
    saveAvalonState(next);
  }
);
