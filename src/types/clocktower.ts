/**
 * 血染钟楼(Trouble Brewing 精简版)类型定义
 * 平行于狼人杀/阿瓦隆,只复用 AgentProfile/ModelRef
 */

import type { AgentProfile, ModelRef } from "@/types/game";

export type ClocktowerRole =
  // 镇民
  | "Washerwoman"
  | "Chef"
  | "Empath"
  | "FortuneTeller"
  | "Monk"
  | "Undertaker"
  | "Soldier"
  // 外来者
  | "Drunk"
  | "Recluse"
  // 爪牙
  | "Poisoner"
  | "ScarletWoman"
  // 恶魔
  | "Imp";

export type ClocktowerAlignment = "good" | "evil";

export const TOWNSFOLK_ROLES: ClocktowerRole[] = [
  "Washerwoman",
  "Chef",
  "Empath",
  "FortuneTeller",
  "Monk",
  "Undertaker",
  "Soldier",
];
export const OUTSIDER_ROLES: ClocktowerRole[] = ["Drunk", "Recluse"];
export const MINION_ROLES: ClocktowerRole[] = ["Poisoner", "ScarletWoman"];
export const DEMON_ROLES: ClocktowerRole[] = ["Imp"];

export function clocktowerAlignmentOf(role: ClocktowerRole): ClocktowerAlignment {
  return MINION_ROLES.includes(role) || DEMON_ROLES.includes(role) ? "evil" : "good";
}

export type ClocktowerPhase =
  | "LOBBY"
  | "ROLE_REVEAL"
  | "NIGHT"
  | "DAWN"
  | "DAY_DISCUSSION"
  | "NOMINATION"
  | "DEFENSE"
  | "VOTE"
  | "EXECUTION"
  | "GAME_END";

export interface ClocktowerPlayer {
  playerId: string;
  seat: number; // 0-based;prompt/展示用 seat+1
  displayName: string;
  avatarSeed?: string;
  /** 真实角色(grimoire 真值)。玩家 prompt 严禁使用 */
  trueRole: ClocktowerRole;
  /** 玩家自认为的角色。酒鬼 = 某个不在场镇民;其余 === trueRole。prompt/UI 一律用它 */
  seenRole: ClocktowerRole;
  alignment: ClocktowerAlignment;
  alive: boolean;
  /** 死亡后终身一枚鬼票,投过即 false */
  ghostVote: boolean;
  isHuman: boolean;
  agentProfile?: AgentProfile;
}

export interface VoteEntry {
  seat: number;
  vote: boolean;
  usedGhostVote: boolean;
}

export interface NominationRecord {
  day: number;
  nominatorSeat: number;
  nomineeSeat: number;
  votes: VoteEntry[];
  tally: number;
  metThreshold: boolean;
}

/** 夜间私有情报,只有 seat 匹配的玩家 prompt 可见 */
export interface PrivateInfoEntry {
  id: string;
  night: number;
  seat: number;
  kind: string; // "washerwoman" | "empath" | "minionInfo" | ...
  text: string; // 已渲染好的展示文本
}

/** 说书人裁量记录,终局复盘用,严禁进玩家 prompt */
export interface StorytellerDecision {
  night: number;
  kind: string;
  decision: unknown;
  reasoning: string;
}

export type DeathCause = "demon" | "execution";

export interface ClocktowerChatMessage {
  id: string;
  playerId: string;
  playerName: string;
  content: string;
  timestamp: number;
  day: number;
  phase: ClocktowerPhase;
  isSystem?: boolean;
}

export interface ClocktowerGameState {
  gameId: string;
  phase: ClocktowerPhase;
  playerCount: number; // 5..8
  players: ClocktowerPlayer[];
  nightCount: number; // 第几夜,从 1 开始
  dayCount: number;
  // ---- grimoire 真值(仅说书人 prompt / 终局复盘) ----
  poisonedSeat: number | null; // 今晚被毒
  protectedSeat: number | null; // 今晚被僧侣守护
  redHerringSeat: number | null; // 占卜师红鲱鱼(开局定,好人)
  demonBluffs: ClocktowerRole[]; // 恶魔的 3 个不在场好人伪装
  storytellerModelRef: ModelRef | null;
  storytellerLog: StorytellerDecision[];
  privateLog: PrivateInfoEntry[];
  diedTonight: number[]; // DAWN 公布后清
  lastExecuted: { seat: number; role: ClocktowerRole } | null; // 掘墓人读(role=seenRole 口径见 rules)
  deathRecords: Array<{ seat: number; day: number; cause: DeathCause }>;
  // ---- 白天 ----
  nominationsToday: NominationRecord[];
  nominationHistory: NominationRecord[];
  onBlockSeat: number | null;
  onBlockTally: number;
  currentNomination: { nominatorSeat: number; nomineeSeat: number } | null;
  currentSpeakerSeat: number | null;
  messages: ClocktowerChatMessage[];
  winner: ClocktowerAlignment | null;
  winReason: "demonKilled" | "evilOutnumber" | null;
  startTime: number;
}

export interface StartClocktowerOptions {
  playerCount?: number;
  preferredRole?: ClocktowerRole;
  /** 测试用:按座位强制指定全部真实角色 */
  forcedRoles?: ClocktowerRole[];
}

// ============ 静态规则表 ============

/** 官方 TB 配比 {镇民,外来者,爪牙,恶魔=1} */
export const CLOCKTOWER_DISTRIBUTIONS: Record<
  number,
  { townsfolk: number; outsiders: number; minions: number }
> = {
  5: { townsfolk: 3, outsiders: 0, minions: 1 },
  6: { townsfolk: 3, outsiders: 1, minions: 1 },
  7: { townsfolk: 5, outsiders: 0, minions: 1 },
  8: { townsfolk: 5, outsiders: 1, minions: 1 },
};

export type NightStep =
  | { kind: "minionInfo" }
  | { kind: "demonInfo" }
  | { kind: "roleAction"; role: ClocktowerRole };

const roleAction = (role: ClocktowerRole): NightStep => ({ kind: "roleAction", role });

/** 首夜顺序(官方相对序,限本子集;首夜恶魔不刀) */
export const FIRST_NIGHT_ORDER: NightStep[] = [
  { kind: "minionInfo" },
  { kind: "demonInfo" },
  roleAction("Poisoner"),
  roleAction("Washerwoman"),
  roleAction("Chef"),
  roleAction("Empath"),
  roleAction("FortuneTeller"),
];

/** 其余夜顺序 */
export const OTHER_NIGHT_ORDER: NightStep[] = [
  roleAction("Poisoner"),
  roleAction("Monk"),
  roleAction("Imp"),
  roleAction("Undertaker"),
  roleAction("Empath"),
  roleAction("FortuneTeller"),
];

export const CLOCKTOWER_MIN_PLAYERS = 5;
export const CLOCKTOWER_MAX_PLAYERS = 8;
