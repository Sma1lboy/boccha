/**
 * 阿瓦隆(The Resistance: Avalon)类型定义
 * 与狼人杀的 GameState/Phase 完全平行,只复用 AgentProfile/ModelRef 等通用类型
 */

import type { AgentProfile } from "@/types/game";

export type AvalonRole =
  | "Merlin"
  | "Percival"
  | "LoyalServant"
  | "Assassin"
  | "Morgana"
  | "Minion";

export type AvalonAlignment = "good" | "evil";

export function avalonAlignmentOf(role: AvalonRole): AvalonAlignment {
  return role === "Assassin" || role === "Morgana" || role === "Minion" ? "evil" : "good";
}

export type AvalonPhase =
  | "LOBBY"
  | "ROLE_REVEAL"          // 玩家查看角色与私有信息
  | "TEAM_PROPOSAL"        // 领袖组队
  | "TEAM_DISCUSSION"      // 全桌讨论
  | "TEAM_VOTE"            // 全员公开投票 赞成/反对
  | "QUEST"                // 队员秘密出票 成功/失败
  | "QUEST_REVEAL"         // 乱序公布结果
  | "ASSASSIN_DISCUSSION"  // 恶方公开商议刺杀目标
  | "ASSASSINATION"        // 刺客指认梅林
  | "GAME_END";

export interface AvalonPlayer {
  playerId: string;
  seat: number; // 0-based;所有 LLM JSON 与展示用 seat+1
  displayName: string;
  avatarSeed?: string;
  role: AvalonRole;
  alignment: AvalonAlignment;
  isHuman: boolean;
  agentProfile?: AgentProfile;
}

export interface TeamVoteRecord {
  proposalId: string;
  questIndex: number; // 0..4
  leaderSeat: number;
  teamSeats: number[];
  votes: Record<string, boolean>; // playerId -> approve
  approved: boolean;
}

export interface QuestRecord {
  questIndex: number;
  teamSeats: number[];
  leaderSeat: number;
  failCount: number; // 公开信息
  succeeded: boolean;
  /** 秘密出票,仅终局复盘展示,严禁进入 prompt */
  plays: Record<string, boolean>; // playerId -> playedSuccess
}

export interface AvalonChatMessage {
  id: string;
  playerId: string;
  playerName: string;
  content: string;
  timestamp: number;
  round: number; // 第几次组队提案(全局递增)
  questIndex: number;
  phase: AvalonPhase;
  isSystem?: boolean;
  isStreaming?: boolean;
}

export interface AvalonGameState {
  gameId: string;
  phase: AvalonPhase;
  playerCount: number; // 5..8
  players: AvalonPlayer[];
  round: number; // 提案序号,从 1 开始
  questIndex: number; // 当前任务 0..4
  questResults: (boolean | null)[]; // 长度 5
  questHistory: QuestRecord[];
  rejectCount: number; // 连续否决次数,5 = 恶方直接获胜
  leaderSeat: number;
  proposedTeam: number[]; // seats
  voteHistory: TeamVoteRecord[];
  currentVotes: Record<string, boolean>; // 进行中的组队投票
  currentPlays: Record<string, boolean>; // 进行中的任务出票(秘密)
  currentSpeakerSeat: number | null;
  messages: AvalonChatMessage[];
  assassinTarget: number | null; // seat
  winner: AvalonAlignment | null;
  winReason: "threeQuests" | "assassination" | "fiveRejects" | "threeFails" | null;
  startTime: number;
}

export interface StartAvalonOptions {
  playerCount?: number; // 5..8, 默认 5
  preferredRole?: AvalonRole;
  /** 测试用:按座位强制指定全部角色(长度须等于 playerCount) */
  forcedRoles?: AvalonRole[];
}

// ============ 静态规则表 ============

export const AVALON_ROLE_TABLES: Record<number, AvalonRole[]> = {
  5: ["Merlin", "Percival", "LoyalServant", "Assassin", "Morgana"],
  6: ["Merlin", "Percival", "LoyalServant", "LoyalServant", "Assassin", "Morgana"],
  7: ["Merlin", "Percival", "LoyalServant", "LoyalServant", "Assassin", "Morgana", "Minion"],
  8: ["Merlin", "Percival", "LoyalServant", "LoyalServant", "LoyalServant", "Assassin", "Morgana", "Minion"],
};

export const QUEST_SIZES: Record<number, number[]> = {
  5: [2, 3, 2, 3, 3],
  6: [2, 3, 4, 3, 4],
  7: [2, 3, 3, 4, 4],
  8: [3, 4, 4, 5, 5],
};

/** 第 4 个任务(questIndex 3)在 7 人及以上需要 2 张失败票 */
export function questFailsRequired(playerCount: number, questIndex: number): number {
  return questIndex === 3 && playerCount >= 7 ? 2 : 1;
}

export const AVALON_MIN_PLAYERS = 5;
export const AVALON_MAX_PLAYERS = 8;
