/**
 * 钟楼玩家 prompt 构建
 * 隐私边界:身份块一律 seenRole,私有信息只取 privateInfoFor(seat),
 * grimoire 字段(trueRole/poisonedSeat/redHerringSeat/storytellerLog)严禁出现
 */

import type { Player } from "@/types/game";
import type { PromptResult, SystemPromptPart } from "@/game/core/types";
import { buildPersonaSection } from "@/lib/prompt-utils";
import { getI18n } from "@/i18n/translator";
import {
  CLOCKTOWER_DISTRIBUTIONS,
  MINION_ROLES,
  OUTSIDER_ROLES,
  TOWNSFOLK_ROLES,
  type ClocktowerGameState,
  type ClocktowerPlayer,
} from "@/types/clocktower";
import { evilKnowledge, privateInfoFor, voteThreshold } from "@/game/clocktower/rules";

const tDynamic = (key: string, values?: Record<string, unknown>): string => {
  const { t } = getI18n();
  return (t as unknown as (k: string, v?: Record<string, unknown>) => string)(key, values);
};

const seatLabel = (state: ClocktowerGameState, seat: number): string => {
  const { t } = getI18n();
  const p = state.players.find((pl) => pl.seat === seat);
  return t("mentions.playerLabel", { seat: seat + 1, name: p?.displayName ?? "?" });
};

const seatList = (state: ClocktowerGameState, seats: number[]): string => {
  const { t } = getI18n();
  return seats.map((s) => seatLabel(state, s)).join(t("common.listSeparator"));
};

const roleName = (role: string): string => tDynamic(`clocktower.roles.${role}`);

// ============ 可缓存 system ============

function buildRulesBlock(state: ClocktowerGameState): string {
  const { t } = getI18n();
  const dist = CLOCKTOWER_DISTRIBUTIONS[state.playerCount];
  const sep = t("common.listSeparator");
  const rolePool = [...TOWNSFOLK_ROLES, ...OUTSIDER_ROLES, ...MINION_ROLES, "Imp"]
    .map(roleName)
    .join(sep);
  return t("prompts.clocktower.rules", {
    playerCount: state.playerCount,
    townsfolk: dist.townsfolk,
    outsiders: dist.outsiders,
    rolePool,
  });
}

function buildIdentityBlock(state: ClocktowerGameState, player: ClocktowerPlayer): string {
  const { t } = getI18n();
  const sep = t("common.listSeparator");
  // 身份块只用 seenRole:酒鬼看到的是镇民身份,零破绽
  const rn = roleName(player.seenRole);
  const rd = tDynamic(`clocktower.roleDesc.${player.seenRole}`);
  if (player.alignment === "evil") {
    const knowledge = evilKnowledge(state, player);
    const parts: string[] = [];
    if (knowledge && knowledge.teammateSeats.length > 0) {
      parts.push(
        t("prompts.clocktower.evilTeamInfo", {
          teammates: seatList(state, knowledge.teammateSeats),
        })
      );
    }
    if (knowledge?.bluffs && knowledge.bluffs.length > 0) {
      parts.push(
        t("prompts.clocktower.demonBluffHint", {
          bluffs: knowledge.bluffs.map(roleName).join(sep),
        })
      );
    }
    return t("prompts.clocktower.identity.evil", {
      roleName: rn,
      roleDesc: rd,
      evilInfo: parts.join("\n"),
    });
  }
  return t("prompts.clocktower.identity.good", { roleName: rn, roleDesc: rd });
}

function buildCacheableParts(
  state: ClocktowerGameState,
  player: ClocktowerPlayer
): SystemPromptPart[] {
  const { t } = getI18n();
  // ponytail: buildPersonaSection 只读 agentProfile,结构兼容
  const persona = buildPersonaSection(player as unknown as Player);
  return [
    {
      text: [buildRulesBlock(state), buildIdentityBlock(state, player), persona]
        .filter(Boolean)
        .join("\n\n"),
      cacheable: true,
      ttl: "1h",
    },
    { text: t("prompts.clocktower.speechStyle") },
  ];
}

// ============ 动态 user ============

function buildTownSection(state: ClocktowerGameState): string {
  const { t } = getI18n();
  const sep = t("common.listSeparator");
  const living = state.players.filter((p) => p.alive);
  const deadRecords = state.deathRecords.map((d) =>
    t("prompts.clocktower.townDeadEntry", {
      name: seatLabel(state, d.seat),
      day: d.day,
      cause:
        d.cause === "execution"
          ? t("prompts.clocktower.causeExecution")
          : t("prompts.clocktower.causeDemon"),
    })
  );
  const dayNight =
    state.phase === "NIGHT"
      ? t("clocktower.board.night", { n: state.nightCount })
      : t("clocktower.board.day", { n: state.dayCount });
  const onBlock =
    state.onBlockSeat !== null
      ? `${seatLabel(state, state.onBlockSeat)}(${state.onBlockTally})`
      : t("clocktower.board.onBlockEmpty");
  return t("prompts.clocktower.town", {
    dayNight,
    aliveCount: living.length,
    aliveList: seatList(state, living.map((p) => p.seat)),
    deadList: deadRecords.join(sep) || t("prompts.clocktower.townNoDead"),
    onBlock,
    threshold: voteThreshold(state),
  });
}

function buildPrivateInfoSection(state: ClocktowerGameState, player: ClocktowerPlayer): string {
  const { t } = getI18n();
  const entries = privateInfoFor(state, player.seat);
  if (entries.length === 0) {
    return t("prompts.clocktower.privateInfo", {
      entries: t("prompts.clocktower.privateInfoEmpty"),
    });
  }
  return t("prompts.clocktower.privateInfo", {
    entries: entries
      .map((e) => t("prompts.clocktower.privateInfoEntry", { night: e.night, text: e.text }))
      .join("\n"),
  });
}

function buildNominationSection(state: ClocktowerGameState): string {
  const { t } = getI18n();
  const all = [...state.nominationHistory, ...state.nominationsToday];
  if (all.length === 0) {
    return t("prompts.clocktower.nominationRecords", {
      records: t("prompts.clocktower.nominationRecordsEmpty"),
    });
  }
  const records = all
    .map((n) =>
      t("prompts.clocktower.nominationLine", {
        day: n.day,
        nominator: seatLabel(state, n.nominatorSeat),
        nominee: seatLabel(state, n.nomineeSeat),
        tally: n.tally,
        result: n.metThreshold
          ? t("prompts.clocktower.nominationExecuted")
          : t("prompts.clocktower.nominationSafe"),
        yesVoters:
          n.votes
            .filter((v) => v.vote)
            .map((v) => `${v.seat + 1}`)
            .join(" ") || "—",
      })
    )
    .join("\n");
  return t("prompts.clocktower.nominationRecords", { records });
}

function buildTranscriptSection(state: ClocktowerGameState): string {
  const { t } = getI18n();
  const speeches = state.messages.filter((m) => !m.isSystem);
  if (speeches.length === 0) {
    return t("prompts.clocktower.transcript", {
      transcript: t("prompts.clocktower.transcriptEmpty"),
    });
  }
  const bySeat = new Map(state.players.map((p) => [p.playerId, p]));
  const transcript = speeches
    .map((m) => {
      const p = bySeat.get(m.playerId);
      return t("prompts.clocktower.transcriptLine", {
        seat: (p?.seat ?? -1) + 1,
        name: m.playerName,
        deadMark: p && !p.alive ? t("prompts.clocktower.deadMark") : "",
        content: m.content,
      });
    })
    .join("\n");
  return t("prompts.clocktower.transcript", { transcript });
}

function buildContext(state: ClocktowerGameState, player: ClocktowerPlayer): string {
  return [
    buildTownSection(state),
    buildPrivateInfoSection(state, player),
    buildNominationSection(state),
    buildTranscriptSection(state),
  ].join("\n\n");
}

function assemble(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  taskAndFormat: string
): PromptResult {
  const systemParts = buildCacheableParts(state, player);
  return {
    system: systemParts.map((p) => p.text).join("\n\n"),
    user: `${buildContext(state, player)}\n\n${taskAndFormat}`,
    systemParts,
  };
}

// ============ 各场景 prompt ============

export function buildDiscussionPrompt(
  state: ClocktowerGameState,
  player: ClocktowerPlayer
): PromptResult {
  const { t } = getI18n();
  return assemble(
    state,
    player,
    `${t("prompts.clocktower.discussion.task")}\n\n${t("prompts.clocktower.discussion.format")}`
  );
}

export function buildDefensePrompt(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  nominatorSeat: number
): PromptResult {
  const { t } = getI18n();
  const task = t("prompts.clocktower.defense.task", {
    nominator: seatLabel(state, nominatorSeat),
  });
  return assemble(state, player, `${task}\n\n${t("prompts.clocktower.discussion.format")}`);
}

export function buildNominationPrompt(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  eligibleSeats: number[]
): PromptResult {
  const { t } = getI18n();
  const task = t("prompts.clocktower.nomination.task", {
    eligible: seatList(state, eligibleSeats),
    threshold: voteThreshold(state),
  });
  const format = t("prompts.clocktower.nomination.format", {
    example: JSON.stringify({
      target: 3,
      reason: t("prompts.clocktower.nomination.reasonExample"),
    }),
  });
  return assemble(state, player, `${task}\n\n${format}`);
}

export function buildVotePrompt(
  state: ClocktowerGameState,
  voter: ClocktowerPlayer,
  nomination: { nominatorSeat: number; nomineeSeat: number },
  revealedVotes: Array<{ seat: number; vote: boolean }>
): PromptResult {
  const { t } = getI18n();
  const sep = t("common.listSeparator");
  const revealed =
    revealedVotes.length > 0
      ? revealedVotes
          .map(
            (v) =>
              `${v.seat + 1}:${v.vote ? t("clocktower.system.voteYes") : t("clocktower.system.voteNo")}`
          )
          .join(sep)
      : t("prompts.clocktower.vote.revealedNone");
  const task = t("prompts.clocktower.vote.task", {
    nominator: seatLabel(state, nomination.nominatorSeat),
    nominee: seatLabel(state, nomination.nomineeSeat),
    revealed,
    threshold: voteThreshold(state),
    ghostNote: voter.alive ? "" : t("prompts.clocktower.vote.ghostNote"),
  });
  const format = t("prompts.clocktower.vote.format", {
    example: JSON.stringify({ vote: true, reason: t("prompts.clocktower.vote.reasonExample") }),
  });
  return assemble(state, voter, `${task}\n\n${format}`);
}

export type NightActionKind = "poisoner" | "monk" | "imp" | "fortuneTeller";

export function buildNightActionPrompt(
  state: ClocktowerGameState,
  player: ClocktowerPlayer,
  kind: NightActionKind
): PromptResult {
  const { t } = getI18n();
  const task = tDynamic(`prompts.clocktower.nightAction.${kind}`);
  const example =
    kind === "fortuneTeller"
      ? JSON.stringify({ targets: [2, 5] })
      : JSON.stringify({ target: 3 });
  const format = t("prompts.clocktower.nightAction.format", { example });
  return assemble(state, player, `${task}\n\n${format}`);
}
