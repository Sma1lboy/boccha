/**
 * 钟楼纯规则函数 — 无 React、无 LLM
 * 所有死亡走 killPlayer,所有失效走 isMalfunctioning
 */

import { v4 as uuidv4 } from "uuid";
import type { GeneratedCharacter } from "@/lib/character-generator";
import type { ModelRef } from "@/types/game";
import { getI18n } from "@/i18n/translator";
import {
  CLOCKTOWER_DISTRIBUTIONS,
  DEMON_ROLES,
  MINION_ROLES,
  OUTSIDER_ROLES,
  TOWNSFOLK_ROLES,
  clocktowerAlignmentOf,
  type ClocktowerAlignment,
  type ClocktowerChatMessage,
  type ClocktowerGameState,
  type ClocktowerPhase,
  type ClocktowerPlayer,
  type ClocktowerRole,
  type DeathCause,
  type NightStep,
  type PrivateInfoEntry,
} from "@/types/clocktower";

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function createInitialClocktowerState(): ClocktowerGameState {
  return {
    gameId: uuidv4(),
    phase: "LOBBY",
    playerCount: 6,
    players: [],
    nightCount: 0,
    dayCount: 0,
    poisonedSeat: null,
    protectedSeat: null,
    redHerringSeat: null,
    demonBluffs: [],
    storytellerModelRef: null,
    storytellerLog: [],
    privateLog: [],
    diedTonight: [],
    lastExecuted: null,
    deathRecords: [],
    nominationsToday: [],
    nominationHistory: [],
    onBlockSeat: null,
    onBlockTally: 0,
    currentNomination: null,
    currentSpeakerSeat: null,
    messages: [],
    winner: null,
    winReason: null,
    startTime: 0,
  };
}

/** 按配比抽一套真实角色(不含酒鬼替身处理,seenRole 在 setup 里定) */
export function drawRoleBag(playerCount: number, forcedRoles?: ClocktowerRole[]): ClocktowerRole[] {
  if (forcedRoles && forcedRoles.length === playerCount) return [...forcedRoles];
  const dist = CLOCKTOWER_DISTRIBUTIONS[playerCount];
  if (!dist) throw new Error(`Unsupported player count: ${playerCount}`);
  const bag: ClocktowerRole[] = [
    ...shuffle(TOWNSFOLK_ROLES).slice(0, dist.townsfolk),
    ...shuffle(OUTSIDER_ROLES).slice(0, dist.outsiders),
    ...shuffle(MINION_ROLES).slice(0, dist.minions),
    "Imp",
  ];
  return shuffle(bag);
}

export function setupClocktowerPlayers(
  characters: GeneratedCharacter[],
  humanSeat: number,
  humanName: string,
  playerCount: number,
  modelRefs: ModelRef[],
  preferredRole?: ClocktowerRole,
  forcedRoles?: ClocktowerRole[]
): ClocktowerPlayer[] {
  const { t } = getI18n();
  const roles = drawRoleBag(playerCount, forcedRoles);

  // 偏好角色换位(仅当该角色本局在场且无 forcedRoles)
  if (preferredRole && !(forcedRoles && forcedRoles.length === playerCount)) {
    if (roles[humanSeat] !== preferredRole) {
      const idx = roles.findIndex((r, i) => r === preferredRole && i !== humanSeat);
      if (idx !== -1) [roles[idx], roles[humanSeat]] = [roles[humanSeat], roles[idx]];
    }
  }

  const players: ClocktowerPlayer[] = [];
  for (let seat = 0; seat < playerCount; seat++) {
    const trueRole = roles[seat];
    const base = {
      playerId: uuidv4(),
      seat,
      trueRole,
      // 酒鬼的 seenRole 由说书人 setup 决定,先占位为 trueRole
      seenRole: trueRole,
      alignment: clocktowerAlignmentOf(trueRole),
      alive: true,
      ghostVote: true,
    };
    if (seat === humanSeat) {
      players.push({
        ...base,
        displayName: humanName.trim() || t("common.you"),
        isHuman: true,
      });
      continue;
    }
    const charIndex = seat > humanSeat ? seat - 1 : seat;
    const character = characters[charIndex];
    players.push({
      ...base,
      displayName: character.displayName,
      avatarSeed: character.avatarSeed,
      isHuman: false,
      agentProfile: {
        modelRef: modelRefs[charIndex % modelRefs.length],
        persona: character.persona,
        playerMind: character.playerMind,
      },
    });
  }
  return players;
}

/** 不在场镇民角色(酒鬼替身/恶魔伪装候选池) */
export function rolesNotInPlay(state: ClocktowerGameState): ClocktowerRole[] {
  const inPlay = new Set(state.players.map((p) => p.trueRole));
  return [...TOWNSFOLK_ROLES, ...OUTSIDER_ROLES].filter((r) => !inPlay.has(r));
}

export function townsfolkNotInPlay(state: ClocktowerGameState): ClocktowerRole[] {
  const inPlay = new Set(state.players.map((p) => p.trueRole));
  return TOWNSFOLK_ROLES.filter((r) => !inPlay.has(r));
}

// ============ 失效与注册 ============

export function isDrunk(player: ClocktowerPlayer): boolean {
  return player.trueRole === "Drunk";
}

export function isMalfunctioning(state: ClocktowerGameState, player: ClocktowerPlayer): boolean {
  return isDrunk(player) || state.poisonedSeat === player.seat;
}

/**
 * 隐士读取时可能注册为恶/恶魔。
 * ponytail: 掷币,升级路径 = 说书人裁量
 */
export function registersEvil(player: ClocktowerPlayer): boolean {
  if (player.trueRole === "Recluse") return Math.random() < 0.5;
  return player.alignment === "evil";
}

export function registersAsDemon(player: ClocktowerPlayer): boolean {
  if (player.trueRole === "Recluse") return Math.random() < 0.35;
  return player.trueRole === "Imp";
}

// ============ 夜序引擎 ============

/** 本步骤要醒的玩家(镇民步按 seenRole 匹配 — 酒鬼以为自己是那个角色) */
export function wakersForStep(
  state: ClocktowerGameState,
  step: NightStep
): ClocktowerPlayer[] {
  const living = state.players.filter((p) => p.alive);
  switch (step.kind) {
    case "minionInfo":
      return living.filter((p) => MINION_ROLES.includes(p.trueRole));
    case "demonInfo":
      return living.filter((p) => DEMON_ROLES.includes(p.trueRole));
    case "roleAction": {
      const evilStep = MINION_ROLES.includes(step.role) || DEMON_ROLES.includes(step.role);
      return living.filter((p) =>
        evilStep ? p.trueRole === step.role : p.seenRole === step.role
      );
    }
  }
}

// ============ 真情报计算(注册掷币在调用处固定一次传入) ============

const seatLabel = (state: ClocktowerGameState, seat: number): string => {
  const { t } = getI18n();
  const p = state.players.find((pl) => pl.seat === seat);
  return t("mentions.playerLabel", { seat: seat + 1, name: p?.displayName ?? "?" });
};

/** 洗衣妇:两名玩家其一是某镇民 */
export function computeWasherwomanInfo(
  state: ClocktowerGameState,
  self: ClocktowerPlayer
): { seatA: number; seatB: number; role: ClocktowerRole } | null {
  const townsfolk = state.players.filter(
    (p) => p.playerId !== self.playerId && TOWNSFOLK_ROLES.includes(p.trueRole)
  );
  if (townsfolk.length === 0) return null;
  const target = townsfolk[Math.floor(Math.random() * townsfolk.length)];
  const others = state.players.filter(
    (p) => p.playerId !== self.playerId && p.playerId !== target.playerId
  );
  const decoy = others[Math.floor(Math.random() * others.length)];
  const [a, b] = shuffle([target.seat, decoy.seat]);
  return { seatA: a, seatB: b, role: target.trueRole };
}

/** 厨师:相邻恶人对数(环形) */
export function computeChefInfo(state: ClocktowerGameState): number {
  const seats = [...state.players].sort((a, b) => a.seat - b.seat);
  let pairs = 0;
  for (let i = 0; i < seats.length; i++) {
    const cur = seats[i];
    const next = seats[(i + 1) % seats.length];
    if (registersEvil(cur) && registersEvil(next)) pairs++;
  }
  return pairs;
}

/** 共情者:存活邻座中恶人数(0/1/2) */
export function computeEmpathInfo(state: ClocktowerGameState, self: ClocktowerPlayer): number {
  const living = state.players.filter((p) => p.alive).sort((a, b) => a.seat - b.seat);
  const idx = living.findIndex((p) => p.playerId === self.playerId);
  if (idx === -1 || living.length < 3) return 0;
  const left = living[(idx - 1 + living.length) % living.length];
  const right = living[(idx + 1) % living.length];
  return (registersEvil(left) ? 1 : 0) + (registersEvil(right) ? 1 : 0);
}

/** 占卜师:两座位中是否有恶魔(红鲱鱼恒真) */
export function computeFortuneTellerInfo(
  state: ClocktowerGameState,
  targets: [number, number]
): boolean {
  return targets.some((seat) => {
    if (seat === state.redHerringSeat) return true;
    const p = state.players.find((pl) => pl.seat === seat);
    return p ? registersAsDemon(p) : false;
  });
}

/** 掘墓人:昨日被处决者的角色(酒鬼显示为酒鬼 — 官方规则,处决后翻真牌) */
export function computeUndertakerInfo(state: ClocktowerGameState): ClocktowerRole | null {
  return state.lastExecuted?.role ?? null;
}

// ============ 白天数学 ============

export function livingPlayers(state: ClocktowerGameState): ClocktowerPlayer[] {
  return state.players.filter((p) => p.alive);
}

export function voteThreshold(state: ClocktowerGameState): number {
  return Math.ceil(livingPlayers(state).length / 2);
}

/** 上台判定:达门槛且严格高于当前台上;平最高清台 */
export function applyVoteToBlock(
  state: ClocktowerGameState,
  tally: number,
  nomineeSeat: number
): { onBlockSeat: number | null; onBlockTally: number; metThreshold: boolean } {
  const threshold = voteThreshold(state);
  if (tally < threshold) {
    return {
      onBlockSeat: state.onBlockSeat,
      onBlockTally: state.onBlockTally,
      metThreshold: false,
    };
  }
  if (tally > state.onBlockTally) {
    return { onBlockSeat: nomineeSeat, onBlockTally: tally, metThreshold: true };
  }
  if (tally === state.onBlockTally && state.onBlockSeat !== null) {
    // 平最高:清台
    return { onBlockSeat: null, onBlockTally: tally, metThreshold: true };
  }
  return { onBlockSeat: state.onBlockSeat, onBlockTally: state.onBlockTally, metThreshold: true };
}

export function canNominate(state: ClocktowerGameState, seat: number): boolean {
  const p = state.players.find((pl) => pl.seat === seat);
  if (!p?.alive) return false;
  return !state.nominationsToday.some((n) => n.nominatorSeat === seat);
}

export function canBeNominated(state: ClocktowerGameState, seat: number): boolean {
  const p = state.players.find((pl) => pl.seat === seat);
  if (!p?.alive) return false;
  return !state.nominationsToday.some((n) => n.nomineeSeat === seat);
}

// ============ 死亡管线(唯一入口) ============

export interface KillResult {
  state: ClocktowerGameState;
  died: boolean;
  /** 红衣女郎接任小恶魔的座位(需私密通知) */
  scarletPromotedSeat?: number;
  winner?: ClocktowerAlignment;
  winReason?: "demonKilled" | "evilOutnumber";
}

export function killPlayer(
  state: ClocktowerGameState,
  seat: number,
  cause: DeathCause,
  /** 自刀星传:说书人已指定的继任者座位。传入时跳过红衣女郎自动接任逻辑 */
  successorSeat?: number
): KillResult {
  const player = state.players.find((p) => p.seat === seat);
  if (!player || !player.alive) return { state, died: false }; // 幂等

  let next: ClocktowerGameState = {
    ...state,
    players: state.players.map((p) =>
      p.seat === seat ? { ...p, alive: false } : p
    ),
    deathRecords: [...state.deathRecords, { seat, day: state.dayCount, cause }],
  };

  let scarletPromotedSeat: number | undefined;

  if (player.trueRole === "Imp") {
    const successor =
      successorSeat !== undefined
        ? next.players.find((p) => p.seat === successorSeat && p.alive && p.alignment === "evil")
        : undefined;
    if (successor) {
      // 星传:继任者由说书人指定
      scarletPromotedSeat = successor.seat;
      next = {
        ...next,
        players: next.players.map((p) =>
          p.seat === successor.seat ? { ...p, trueRole: "Imp", seenRole: "Imp" } : p
        ),
      };
    } else {
      // 红衣女郎接任:存活且死前 ≥5 人存活
      const livingBefore = state.players.filter((p) => p.alive).length;
      const scarlet = next.players.find((p) => p.trueRole === "ScarletWoman" && p.alive);
      if (scarlet && livingBefore >= 5) {
        scarletPromotedSeat = scarlet.seat;
        next = {
          ...next,
          players: next.players.map((p) =>
            p.seat === scarlet.seat ? { ...p, trueRole: "Imp", seenRole: "Imp" } : p
          ),
        };
      } else {
        return { state: { ...next, winner: "good", winReason: "demonKilled", phase: "GAME_END" }, died: true, winner: "good", winReason: "demonKilled" };
      }
    }
  }

  // 恶方碾压:存活≤2 且恶魔在场
  const living = next.players.filter((p) => p.alive);
  const demonAlive = living.some((p) => p.trueRole === "Imp");
  if (living.length <= 2 && demonAlive) {
    return { state: { ...next, winner: "evil", winReason: "evilOutnumber", phase: "GAME_END" }, died: true, winner: "evil", winReason: "evilOutnumber", scarletPromotedSeat };
  }

  return { state: next, died: true, scarletPromotedSeat };
}

// ============ 消息 / 私有情报 ============

export function addClocktowerSystemMessage(
  state: ClocktowerGameState,
  content: string
): ClocktowerGameState {
  const msg: ClocktowerChatMessage = {
    id: uuidv4(),
    playerId: "system",
    playerName: "System",
    content,
    timestamp: Date.now(),
    day: state.dayCount,
    phase: state.phase,
    isSystem: true,
  };
  return { ...state, messages: [...state.messages, msg] };
}

export function addClocktowerPlayerMessage(
  state: ClocktowerGameState,
  playerId: string,
  content: string
): ClocktowerGameState {
  const player = state.players.find((p) => p.playerId === playerId);
  if (!player) return state;
  const msg: ClocktowerChatMessage = {
    id: uuidv4(),
    playerId,
    playerName: player.displayName,
    content,
    timestamp: Date.now(),
    day: state.dayCount,
    phase: state.phase,
  };
  return { ...state, messages: [...state.messages, msg] };
}

export function addPrivateInfo(
  state: ClocktowerGameState,
  seat: number,
  kind: string,
  text: string
): ClocktowerGameState {
  const entry: PrivateInfoEntry = {
    id: uuidv4(),
    night: state.nightCount,
    seat,
    kind,
    text,
  };
  return { ...state, privateLog: [...state.privateLog, entry] };
}

export function transitionClocktowerPhase(
  state: ClocktowerGameState,
  phase: ClocktowerPhase
): ClocktowerGameState {
  return { ...state, phase };
}

// ============ 玩家视图(prompt 隐私边界) ============

/** 玩家 prompt 可见的私有情报:仅自己座位的条目 */
export function privateInfoFor(state: ClocktowerGameState, seat: number): PrivateInfoEntry[] {
  return state.privateLog.filter((e) => e.seat === seat);
}

/** 恶方私有认知(首夜互认内容,派生) */
export function evilKnowledge(
  state: ClocktowerGameState,
  player: ClocktowerPlayer
): { teammateSeats: number[]; bluffs?: ClocktowerRole[] } | null {
  if (player.alignment !== "evil") return null;
  const teammateSeats = state.players
    .filter((p) => p.alignment === "evil" && p.playerId !== player.playerId)
    .map((p) => p.seat);
  return player.trueRole === "Imp"
    ? { teammateSeats, bluffs: state.demonBluffs }
    : { teammateSeats };
}

export { seatLabel as clocktowerSeatLabel };
