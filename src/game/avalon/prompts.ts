/**
 * 阿瓦隆 prompt 构建 — 平铺函数,返回与狼人杀相同的 PromptResult 契约
 * (5 种 prompt 单一调用方,不需要 GamePhase 子类 + PhaseManager 注册)
 */

import type { Player } from "@/types/game";
import type { PromptResult, SystemPromptPart } from "@/game/core/types";
import { buildPersonaSection } from "@/lib/prompt-utils";
import { getI18n } from "@/i18n/translator";
import {
  QUEST_SIZES,
  questFailsRequired,
  type AvalonGameState,
  type AvalonPlayer,
} from "@/types/avalon";
import { currentQuestSize, getPrivateKnowledge } from "@/game/avalon/rules";

/** 动态拼 key(角色名等)时绕过 next-intl 的字面量键类型 */
const tDynamic = (key: string, values?: Record<string, unknown>): string => {
  const { t } = getI18n();
  return (t as unknown as (k: string, v?: Record<string, unknown>) => string)(key, values);
};

const seatLabel = (state: AvalonGameState, seat: number): string => {
  const { t } = getI18n();
  const p = state.players.find((pl) => pl.seat === seat);
  return t("mentions.playerLabel", { seat: seat + 1, name: p?.displayName ?? "?" });
};

const seatList = (state: AvalonGameState, seats: number[]): string => {
  const { t } = getI18n();
  return seats.map((s) => seatLabel(state, s)).join(t("common.listSeparator"));
};

// ============ 可缓存 system 块 ============

function buildRulesBlock(state: AvalonGameState): string {
  const { t } = getI18n();
  const good = state.players.filter((p) => p.alignment === "good");
  const evil = state.players.filter((p) => p.alignment === "evil");
  const roleNames = (roles: string[]) =>
    [...new Set(roles)].map((r) => tDynamic(`avalon.roles.${r}`)).join(t("common.listSeparator"));
  const sizes = QUEST_SIZES[state.playerCount];
  const failsRequiredText = questFailsRequired(state.playerCount, 3) === 2
    ? t("prompts.avalon.failsRequiredTwo")
    : t("prompts.avalon.failsRequiredOne");
  return t("prompts.avalon.rules", {
    playerCount: state.playerCount,
    goodCount: good.length,
    goodRoles: roleNames(good.map((p) => p.role)),
    evilCount: evil.length,
    evilRoles: roleNames(evil.map((p) => p.role)),
    questSizesText: sizes.join("/"),
    failsRequiredText,
  });
}

function buildIdentityBlock(state: AvalonGameState, player: AvalonPlayer): string {
  const knowledge = getPrivateKnowledge(state.players, player);
  return tDynamic(`prompts.avalon.identity.${player.role}`, {
    evilSeats: knowledge.evilSeats ? seatList(state, knowledge.evilSeats) : "",
    merlinCandidates: knowledge.merlinCandidateSeats
      ? seatList(state, knowledge.merlinCandidateSeats)
      : "",
    evilTeammates: knowledge.evilTeammateSeats
      ? seatList(state, knowledge.evilTeammateSeats)
      : "",
  });
}

function buildCacheableParts(state: AvalonGameState, player: AvalonPlayer): SystemPromptPart[] {
  const { t } = getI18n();
  // ponytail: buildPersonaSection 只读 agentProfile,AvalonPlayer 结构兼容,窄化 cast
  const persona = buildPersonaSection(player as unknown as Player);
  const playersLine = t("prompts.avalon.playersList", {
    list: state.players.map((p) => seatLabel(state, p.seat)).join(t("common.listSeparator")),
  });
  return [
    {
      text: [buildRulesBlock(state), playersLine, buildIdentityBlock(state, player), persona]
        .filter(Boolean)
        .join("\n\n"),
      cacheable: true,
      ttl: "1h",
    },
    { text: t("prompts.avalon.speechStyle") },
  ];
}

// ============ 动态 user 块 ============

function buildBoardSection(state: AvalonGameState): string {
  const { t } = getI18n();
  const sizes = QUEST_SIZES[state.playerCount];
  const questLines = sizes
    .map((size, i) => {
      const r = state.questResults[i];
      let result: string;
      if (r === null) result = t("prompts.avalon.boardResultPending");
      else if (r) result = t("prompts.avalon.boardResultSuccess");
      else {
        const rec = state.questHistory.find((q) => q.questIndex === i);
        result = t("prompts.avalon.boardResultFail", { failCount: rec?.failCount ?? 1 });
      }
      return t("prompts.avalon.boardQuestLine", { n: i + 1, size, result });
    })
    .join("\n");
  const twoFailsNote =
    questFailsRequired(state.playerCount, state.questIndex) === 2
      ? t("prompts.avalon.boardTwoFails")
      : "";
  const leader = state.players.find((p) => p.seat === state.leaderSeat);
  return t("prompts.avalon.board", {
    questLines,
    rejectCount: state.rejectCount,
    round: state.round,
    quest: state.questIndex + 1,
    size: currentQuestSize(state),
    twoFailsNote,
    leaderSeat: state.leaderSeat + 1,
    leaderName: leader?.displayName ?? "?",
  });
}

function buildVoteRecordsSection(state: AvalonGameState): string {
  const { t } = getI18n();
  if (state.voteHistory.length === 0) {
    return t("prompts.avalon.voteRecords", { records: t("prompts.avalon.voteRecordsEmpty") });
  }
  const byId = new Map(state.players.map((p) => [p.playerId, p]));
  const seatShort = (seat: number) => t("prompts.avalon.seatShort", { n: seat + 1 });
  const records = state.voteHistory
    .map((rec, i) => {
      const approvers: string[] = [];
      const rejecters: string[] = [];
      for (const [pid, approve] of Object.entries(rec.votes)) {
        const p = byId.get(pid);
        if (!p) continue;
        (approve ? approvers : rejecters).push(seatShort(p.seat));
      }
      return t("prompts.avalon.voteRecordLine", {
        round: i + 1,
        leaderSeat: rec.leaderSeat + 1,
        team: rec.teamSeats.map(seatShort).join(t("common.listSeparator")),
        result: rec.approved
          ? t("prompts.avalon.voteRecordApproved")
          : t("prompts.avalon.voteRecordRejected"),
        approvers: approvers.join(" ") || "—",
        rejecters: rejecters.join(" ") || "—",
      });
    })
    .join("\n");
  return t("prompts.avalon.voteRecords", { records });
}

function buildTranscriptSection(state: AvalonGameState): string {
  const { t } = getI18n();
  const speeches = state.messages.filter((m) => !m.isSystem);
  if (speeches.length === 0) {
    return t("prompts.avalon.transcript", { transcript: t("prompts.avalon.transcriptEmpty") });
  }
  const bySeat = new Map(state.players.map((p) => [p.playerId, p.seat]));
  const transcript = speeches
    .map((m) =>
      t("prompts.avalon.transcriptLine", {
        seat: (bySeat.get(m.playerId) ?? -1) + 1,
        name: m.playerName,
        content: m.content,
      })
    )
    .join("\n");
  return t("prompts.avalon.transcript", { transcript });
}

function buildContext(state: AvalonGameState): string {
  return [buildBoardSection(state), buildVoteRecordsSection(state), buildTranscriptSection(state)].join(
    "\n\n"
  );
}

function assemble(
  state: AvalonGameState,
  player: AvalonPlayer,
  taskAndFormat: string
): PromptResult {
  const systemParts = buildCacheableParts(state, player);
  return {
    system: systemParts.map((p) => p.text).join("\n\n"),
    user: `${buildContext(state)}\n\n${taskAndFormat}`,
    systemParts,
  };
}

// ============ 五种 prompt ============

export function buildProposalPrompt(state: AvalonGameState, player: AvalonPlayer): PromptResult {
  const { t } = getI18n();
  const task = t("prompts.avalon.proposal.task", {
    size: currentQuestSize(state),
    quest: state.questIndex + 1,
  });
  const format = t("prompts.avalon.proposal.format", {
    example: JSON.stringify({
      team: [1, 3],
      reason: t("prompts.avalon.proposal.reasonExample"),
    }),
  });
  return assemble(state, player, `${task}\n\n${format}`);
}

export function buildDiscussionPrompt(state: AvalonGameState, player: AvalonPlayer): PromptResult {
  const { t } = getI18n();
  const task = t("prompts.avalon.discussion.task", {
    team: seatList(state, state.proposedTeam),
  });
  const format = t("prompts.avalon.discussion.format");
  return assemble(state, player, `${task}\n\n${format}`);
}

export function buildVotePrompt(state: AvalonGameState, player: AvalonPlayer): PromptResult {
  const { t } = getI18n();
  const task = t("prompts.avalon.vote.task", {
    team: seatList(state, state.proposedTeam),
    rejectCount: state.rejectCount,
  });
  const format = t("prompts.avalon.vote.format", {
    example: JSON.stringify({ approve: true, reason: t("prompts.avalon.vote.reasonExample") }),
  });
  return assemble(state, player, `${task}\n\n${format}`);
}

export function buildQuestPrompt(state: AvalonGameState, player: AvalonPlayer): PromptResult {
  const { t } = getI18n();
  const evilOnQuest = state.players.filter(
    (p) =>
      p.alignment === "evil" &&
      p.playerId !== player.playerId &&
      state.proposedTeam.includes(p.seat)
  );
  const coordination =
    player.alignment === "evil" && evilOnQuest.length > 0
      ? t("prompts.avalon.quest.coordination", {
          evilTeammatesOnQuest: seatList(state, evilOnQuest.map((p) => p.seat)),
        })
      : "";
  const task = t("prompts.avalon.quest.task", {
    quest: state.questIndex + 1,
    alignmentText: tDynamic(`avalon.alignment.${player.alignment}`),
    coordination,
  });
  const format = t("prompts.avalon.quest.format", {
    example: JSON.stringify({ play: "success", reason: t("prompts.avalon.quest.reasonExample") }),
  });
  return assemble(state, player, `${task}\n\n${format}`);
}

export function buildAssassinDiscussionPrompt(
  state: AvalonGameState,
  player: AvalonPlayer
): PromptResult {
  const { t } = getI18n();
  const task = t("prompts.avalon.assassinDiscussion.task", {
    roleText: tDynamic(`avalon.roles.${player.role}`),
  });
  const format = t("prompts.avalon.discussion.format");
  return assemble(state, player, `${task}\n\n${format}`);
}

export function buildAssassinPrompt(state: AvalonGameState, player: AvalonPlayer): PromptResult {
  const { t } = getI18n();
  const task = t("prompts.avalon.assassinate.task");
  const format = t("prompts.avalon.assassinate.format", {
    example: JSON.stringify({ target: 2, reason: t("prompts.avalon.assassinate.reasonExample") }),
  });
  return assemble(state, player, `${task}\n\n${format}`);
}
