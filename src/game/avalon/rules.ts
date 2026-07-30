/**
 * 阿瓦隆纯规则函数 — 无 React、无 LLM 依赖
 */

import { v4 as uuidv4 } from "uuid";
import type { GeneratedCharacter } from "@/lib/character-generator";
import type { ModelRef } from "@/types/game";
import { getI18n } from "@/i18n/translator";
import {
  AVALON_ROLE_TABLES,
  QUEST_SIZES,
  avalonAlignmentOf,
  questFailsRequired,
  type AvalonAlignment,
  type AvalonChatMessage,
  type AvalonGameState,
  type AvalonPhase,
  type AvalonPlayer,
  type AvalonRole,
} from "@/types/avalon";

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function createInitialAvalonState(): AvalonGameState {
  return {
    gameId: uuidv4(),
    phase: "LOBBY",
    playerCount: 5,
    players: [],
    round: 0,
    questIndex: 0,
    questResults: [null, null, null, null, null],
    questHistory: [],
    rejectCount: 0,
    leaderSeat: 0,
    proposedTeam: [],
    voteHistory: [],
    currentVotes: {},
    currentPlays: {},
    currentSpeakerSeat: null,
    messages: [],
    assassinTarget: null,
    winner: null,
    winReason: null,
    startTime: 0,
  };
}

export function setupAvalonPlayers(
  characters: GeneratedCharacter[],
  humanSeat: number,
  humanName: string,
  playerCount: number,
  modelRefs: ModelRef[],
  preferredRole?: AvalonRole,
  forcedRoles?: AvalonRole[]
): AvalonPlayer[] {
  const { t } = getI18n();
  const table = AVALON_ROLE_TABLES[playerCount];
  if (!table) throw new Error(`Unsupported player count: ${playerCount}`);

  const roles =
    forcedRoles && forcedRoles.length === playerCount ? [...forcedRoles] : shuffle(table);

  // 偏好角色:与狼人杀 setupPlayers 相同的换位逻辑
  if (preferredRole && !(forcedRoles && forcedRoles.length === playerCount)) {
    if (roles[humanSeat] !== preferredRole) {
      const idx = roles.findIndex((r, i) => r === preferredRole && i !== humanSeat);
      if (idx !== -1) {
        [roles[idx], roles[humanSeat]] = [roles[humanSeat], roles[idx]];
      }
    }
  }

  const players: AvalonPlayer[] = [];
  for (let seat = 0; seat < playerCount; seat++) {
    const role = roles[seat];
    if (seat === humanSeat) {
      players.push({
        playerId: uuidv4(),
        seat,
        displayName: humanName.trim() || t("common.you"),
        role,
        alignment: avalonAlignmentOf(role),
        isHuman: true,
      });
      continue;
    }
    const charIndex = seat > humanSeat ? seat - 1 : seat;
    const character = characters[charIndex];
    const modelRef = modelRefs[charIndex % modelRefs.length];
    players.push({
      playerId: uuidv4(),
      seat,
      displayName: character.displayName,
      avatarSeed: character.avatarSeed,
      role,
      alignment: avalonAlignmentOf(role),
      isHuman: false,
      agentProfile: {
        modelRef,
        persona: character.persona,
        playerMind: character.playerMind,
      },
    });
  }
  return players;
}

// ============ 私有信息(派生,不存储) ============

export interface AvalonPrivateKnowledge {
  /** 梅林视角:全部恶方座位(v1 无莫德雷德,即所有 evil) */
  evilSeats?: number[];
  /** 派西维尔视角:梅林与莫甘娜座位,乱序,不知谁是谁 */
  merlinCandidateSeats?: number[];
  /** 恶方视角:其他恶方队友座位 */
  evilTeammateSeats?: number[];
}

export function getPrivateKnowledge(
  players: AvalonPlayer[],
  player: AvalonPlayer
): AvalonPrivateKnowledge {
  if (player.role === "Merlin") {
    return {
      evilSeats: players.filter((p) => p.alignment === "evil").map((p) => p.seat),
    };
  }
  if (player.role === "Percival") {
    const seats = players
      .filter((p) => p.role === "Merlin" || p.role === "Morgana")
      .map((p) => p.seat)
      .sort((a, b) => a - b); // 固定排序,避免每次渲染顺序泄露信息
    return { merlinCandidateSeats: seats };
  }
  if (player.alignment === "evil") {
    return {
      evilTeammateSeats: players
        .filter((p) => p.alignment === "evil" && p.playerId !== player.playerId)
        .map((p) => p.seat),
    };
  }
  return {};
}

// ============ 消息 ============

export function addAvalonSystemMessage(
  state: AvalonGameState,
  content: string
): AvalonGameState {
  const msg: AvalonChatMessage = {
    id: uuidv4(),
    playerId: "system",
    playerName: "System",
    content,
    timestamp: Date.now(),
    round: state.round,
    questIndex: state.questIndex,
    phase: state.phase,
    isSystem: true,
  };
  return { ...state, messages: [...state.messages, msg] };
}

export function addAvalonPlayerMessage(
  state: AvalonGameState,
  playerId: string,
  content: string
): AvalonGameState {
  const player = state.players.find((p) => p.playerId === playerId);
  if (!player) return state;
  const msg: AvalonChatMessage = {
    id: uuidv4(),
    playerId,
    playerName: player.displayName,
    content,
    timestamp: Date.now(),
    round: state.round,
    questIndex: state.questIndex,
    phase: state.phase,
  };
  return { ...state, messages: [...state.messages, msg] };
}

export function transitionAvalonPhase(
  state: AvalonGameState,
  phase: AvalonPhase
): AvalonGameState {
  return { ...state, phase };
}

// ============ 回合规则 ============

export function currentQuestSize(state: AvalonGameState): number {
  return QUEST_SIZES[state.playerCount][state.questIndex];
}

export function nextLeaderSeat(state: AvalonGameState): number {
  return (state.leaderSeat + 1) % state.playerCount;
}

/** 赞成票严格过半才通过 */
export function tallyTeamVote(votes: Record<string, boolean>, playerCount: number): boolean {
  const approvals = Object.values(votes).filter(Boolean).length;
  return approvals * 2 > playerCount;
}

/** 根据 currentPlays 结算当前任务,返回 { failCount, succeeded } */
export function resolveQuest(state: AvalonGameState): { failCount: number; succeeded: boolean } {
  const failCount = Object.values(state.currentPlays).filter((success) => !success).length;
  const required = questFailsRequired(state.playerCount, state.questIndex);
  return { failCount, succeeded: failCount < required };
}

/**
 * 任务盘面胜负检查(不含刺杀)。
 * 好方 3 胜 → 进入刺杀,不在这里判 winner。
 */
export function countQuestOutcomes(state: AvalonGameState): { successes: number; fails: number } {
  const successes = state.questResults.filter((r) => r === true).length;
  const fails = state.questResults.filter((r) => r === false).length;
  return { successes, fails };
}

export function checkEvilWinByQuests(state: AvalonGameState): boolean {
  return countQuestOutcomes(state).fails >= 3;
}

export function checkGoodPendingAssassination(state: AvalonGameState): boolean {
  return countQuestOutcomes(state).successes >= 3;
}

export function resolveAssassination(
  state: AvalonGameState,
  targetSeat: number
): { winner: AvalonAlignment; hitMerlin: boolean } {
  const target = state.players.find((p) => p.seat === targetSeat);
  const hitMerlin = target?.role === "Merlin";
  return { winner: hitMerlin ? "evil" : "good", hitMerlin };
}
