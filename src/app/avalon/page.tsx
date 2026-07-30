"use client";

/**
 * 阿瓦隆 — 独立路由,复用 wolfcha 的设计系统(wc-panel/wc-action-btn/PlayerCardCompact/GameBackground)
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslations } from "next-intl";
import type { Player } from "@/types/game";
import { useAvalonGameLogic } from "@/hooks/useAvalonGameLogic";
import { useTypewriter } from "@/hooks/useTypewriter";
import { QuestBoard } from "@/components/avalon/QuestBoard";
import { AvalonRoleReveal } from "@/components/avalon/AvalonRoleReveal";
import { PlayerCardCompact } from "@/components/game/PlayerCardCompact";
import { TalkingAvatar } from "@/components/game/TalkingAvatar";
import { GameBackground } from "@/components/game/GameBackground";
import { LocaleSwitcher } from "@/components/game/LocaleSwitcher";
import {
  AVALON_MAX_PLAYERS,
  AVALON_MIN_PLAYERS,
  type AvalonPlayer,
  type AvalonRole,
} from "@/types/avalon";
import { currentQuestSize } from "@/game/avalon/rules";

const PICKABLE_ROLES: AvalonRole[] = [
  "Merlin",
  "Percival",
  "LoyalServant",
  "Assassin",
  "Morgana",
];

/** 把 AvalonPlayer 映射成狼人杀 Player 供 PlayerCardCompact 渲染(alive/role 是占位) */
function toCardPlayer(p: AvalonPlayer): Player {
  return {
    playerId: p.playerId,
    seat: p.seat,
    displayName: p.displayName,
    avatarSeed: p.avatarSeed,
    alive: true,
    role: "Villager",
    alignment: "village",
    isHuman: p.isHuman,
    agentProfile: p.agentProfile,
  };
}

export default function AvalonPage() {
  const t = useTranslations();
  const game = useAvalonGameLogic();
  const {
    gameState,
    humanPlayer,
    isLoading,
    isWaitingForAI,
    currentDialogue,
    showRoleReveal,
    inputText,
    selectedSeats,
    pendingHumanKind,
    setInputText,
    startGame,
    continueAfterRoleReveal,
    resetGame,
    advanceSpeech,
    toggleSeatSelection,
    handleProposeTeam,
    handleHumanSpeech,
    handleFinishSpeaking,
    handleTeamVote,
    handleQuestPlay,
    handleAssassinate,
    markCurrentSegmentCompleted,
  } = game;

  const [playerCount, setPlayerCount] = useState(5);
  const [preferredRole, setPreferredRole] = useState<AvalonRole | "">("");

  const inGame = gameState.phase !== "LOBBY";
  const isGameEnd = gameState.phase === "GAME_END";

  // 与狼人杀一致:通过 data-theme 驱动 CSS 变量(阿瓦隆固定夜色)
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", "dark");
    return () => {
      document.documentElement.removeAttribute("data-theme");
    };
  }, []);

  // 打字机
  const { displayedText, completedText } = useTypewriter({
    text: currentDialogue?.text || "",
    speed: 25,
    enabled: !!currentDialogue?.isStreaming,
  });
  useEffect(() => {
    if (!currentDialogue?.isStreaming || !completedText) return;
    if (completedText !== currentDialogue.text) return;
    markCurrentSegmentCompleted();
  }, [completedText, currentDialogue, markCurrentSegmentCompleted]);

  const canPickSeats = pendingHumanKind === "propose";
  const canAssassinate = pendingHumanKind === "assassinate";
  const isHumanTurnToSpeak = pendingHumanKind === "speechDone";

  const currentSpeaker = useMemo(
    () =>
      gameState.currentSpeakerSeat !== null
        ? gameState.players.find((p) => p.seat === gameState.currentSpeakerSeat) ?? null
        : null,
    [gameState.currentSpeakerSeat, gameState.players]
  );

  const speakerPlayer = useMemo(
    () =>
      currentDialogue
        ? gameState.players.find((p) => p.displayName === currentDialogue.speaker) ?? null
        : null,
    [currentDialogue, gameState.players]
  );

  const seatClick = (p: AvalonPlayer) => {
    if (canPickSeats) toggleSeatSelection(p.seat);
    else if (canAssassinate && p.alignment !== "evil") handleAssassinate(p.seat);
  };

  const lastSystemMsg = useMemo(() => {
    for (let i = gameState.messages.length - 1; i >= 0; i--) {
      if (gameState.messages[i].isSystem) return gameState.messages[i];
    }
    return null;
  }, [gameState.messages]);

  // ============ Lobby ============
  if (!inGame) {
    return (
      <div className="relative min-h-screen text-[var(--text-primary)]">
        <GameBackground isNight={true} />
        <div className="absolute right-5 top-5 z-20 flex items-center gap-2">
          <Link
            href="/"
            className="rounded-md border-2 border-[var(--border-color)] bg-[var(--bg-card)] px-2 py-1 text-[11px] text-[var(--text-primary)] transition-all hover:bg-[var(--bg-hover)]"
          >
            Wolfcha
          </Link>
          <LocaleSwitcher />
        </div>
        <div className="flex min-h-screen items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: "easeOut" }}
            className="wc-panel wc-panel--strong wc-panel--decorated w-full max-w-md p-8"
          >
            <h1 className="mb-1 text-center font-serif text-3xl font-bold text-[var(--color-gold)]">
              {t("avalon.title")}
            </h1>
            <p className="mb-8 text-center text-sm text-[var(--text-secondary)]">
              {t("avalon.subtitle")}
            </p>

            <label className="mb-2 block text-sm text-[var(--text-secondary)]">
              {t("avalon.lobby.playerCount")}
            </label>
            <div className="mb-6 flex gap-2">
              {Array.from(
                { length: AVALON_MAX_PLAYERS - AVALON_MIN_PLAYERS + 1 },
                (_, i) => AVALON_MIN_PLAYERS + i
              ).map((n) => (
                <button
                  key={n}
                  onClick={() => setPlayerCount(n)}
                  className={[
                    "h-10 w-10 rounded-md border-2 text-sm font-bold transition-all",
                    n === playerCount
                      ? "border-[var(--color-gold)] bg-[var(--color-gold)] text-[#1a1614] shadow-[0_0_12px_rgba(197,160,89,0.3)]"
                      : "border-[var(--border-color)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:border-[var(--color-gold)]/60",
                  ].join(" ")}
                >
                  {n}
                </button>
              ))}
            </div>

            <label className="mb-2 block text-sm text-[var(--text-secondary)]">
              {t("avalon.lobby.preferredRole")}
            </label>
            <select
              value={preferredRole}
              onChange={(e) => setPreferredRole(e.target.value as AvalonRole | "")}
              className="mb-8 w-full rounded-md border-2 border-[var(--border-color)] bg-[var(--bg-card)] p-2 text-sm text-[var(--text-primary)]"
            >
              <option value="">{t("avalon.lobby.noPreference")}</option>
              {PICKABLE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`avalon.roles.${r}` as never)}
                </option>
              ))}
            </select>

            <button
              disabled={isLoading}
              onClick={() =>
                void startGame({
                  playerCount,
                  preferredRole: preferredRole || undefined,
                })
              }
              className="wc-action-btn wc-action-btn--primary w-full justify-center disabled:opacity-50"
            >
              {isLoading ? t("avalon.lobby.starting") : t("avalon.lobby.start")}
            </button>
          </motion.div>
        </div>
      </div>
    );
  }

  // ============ 游戏桌面 ============
  const leftPlayers = gameState.players.filter((_, i) => i % 2 === 0);
  const rightPlayers = gameState.players.filter((_, i) => i % 2 === 1);

  const renderSeat = (p: AvalonPlayer, index: number) => {
    const isLeader = p.seat === gameState.leaderSeat;
    const onTeam = gameState.proposedTeam.includes(p.seat);
    const clickable = canPickSeats || (canAssassinate && p.alignment !== "evil");
    return (
      <div key={p.playerId} className="relative">
        <PlayerCardCompact
          player={toCardPlayer(p)}
          isSpeaking={currentSpeaker?.playerId === p.playerId}
          canClick={clickable}
          isSelected={selectedSeats.includes(p.seat)}
          onClick={() => seatClick(p)}
          animationDelay={index * 0.05}
          isNight={true}
          humanPlayer={humanPlayer ? toCardPlayer(humanPlayer) : null}
          showRoleBadge={false}
          showModel={true}
          selectionTone={canAssassinate ? "wolf" : "vote"}
          isInSelectionPhase={canPickSeats || canAssassinate}
        />
        {isLeader && (
          <span
            title={t("avalon.board.leader")}
            className="absolute -top-2 -left-2 z-20 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--color-gold)] bg-[var(--bg-card)] text-xs shadow-[0_0_8px_rgba(197,160,89,0.4)]"
          >
            👑
          </span>
        )}
        {onTeam && (
          <span className="absolute -top-1.5 right-2 z-20 rounded-sm border border-black/20 bg-[var(--color-gold)] px-1.5 py-0.5 text-[10px] font-semibold text-[#1a1614] shadow-sm">
            {t("avalon.board.team")}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="relative min-h-screen text-[var(--text-primary)]">
      <GameBackground isNight={true} />

      {showRoleReveal && humanPlayer && (
        <AvalonRoleReveal
          players={gameState.players}
          humanPlayer={humanPlayer}
          onConfirm={continueAfterRoleReveal}
        />
      )}

      <div className="mx-auto flex min-h-screen max-w-6xl flex-col gap-4 p-4 lg:px-6 lg:py-6">
        {/* 顶栏:任务盘 + 阶段 + 返回 */}
        <div className="wc-panel flex flex-wrap items-center justify-between gap-3 p-4">
          <QuestBoard gameState={gameState} />
          <div className="flex items-center gap-2">
            <span className="rounded-md border border-[var(--color-gold)]/50 bg-[var(--color-gold)]/10 px-3 py-1 font-serif text-xs tracking-wide text-[var(--color-gold)]">
              {t(`avalon.phase.${gameState.phase}` as never)}
            </span>
            <button
              onClick={resetGame}
              className="rounded-md border-2 border-[var(--border-color)] bg-[var(--bg-card)] px-2.5 py-1 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              {t("avalon.actions.backToLobby")}
            </button>
          </div>
        </div>

        {/* 主区:两列座位 + 中央对话 */}
        <div className="flex flex-1 gap-4 overflow-hidden">
          <div className="hidden w-[220px] shrink-0 flex-col gap-3 overflow-y-auto px-1 pt-2 md:flex lg:w-[240px]">
            <AnimatePresence>{leftPlayers.map((p, i) => renderSeat(p, i))}</AnimatePresence>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {/* 移动端座位:横向滚动 */}
            <div className="flex gap-2 overflow-x-auto pb-1 md:hidden">
              {gameState.players.map((p, i) => renderSeat(p, i))}
            </div>

            {/* 对话区 */}
            <div className="wc-panel wc-panel--decorated flex min-h-[200px] flex-1 flex-col p-5">
              {currentDialogue ? (
                <div onClick={advanceSpeech} className="flex flex-1 cursor-pointer select-none gap-4">
                  {speakerPlayer && !speakerPlayer.isHuman && (
                    <div className="hidden h-20 w-20 shrink-0 overflow-hidden rounded-md border border-[var(--border-color)] sm:block">
                      <TalkingAvatar
                        seed={speakerPlayer.avatarSeed ?? speakerPlayer.playerId}
                        gender={speakerPlayer.agentProfile?.persona?.gender}
                        isTalking={!!currentDialogue.isStreaming}
                        scale={115}
                      />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="mb-1 font-serif text-sm font-bold text-[var(--color-gold)]">
                      {currentDialogue.speaker}
                    </p>
                    <p className="whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
                      {currentDialogue.isStreaming ? displayedText : currentDialogue.text}
                    </p>
                    <p className="mt-3 text-right text-[10px] text-[var(--text-secondary)]">
                      {t("avalon.actions.continue")} ▸
                    </p>
                  </div>
                </div>
              ) : lastSystemMsg ? (
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-secondary)]">
                  {lastSystemMsg.content}
                </p>
              ) : null}
              {isWaitingForAI && !currentDialogue && (
                <p className="mt-2 animate-pulse text-xs text-[var(--text-secondary)]">…</p>
              )}
            </div>

            {/* 操作面板 */}
            <div className="wc-panel p-4">
              {isGameEnd ? (
                <div className="flex flex-col items-center gap-3">
                  <p className="font-serif text-xl font-bold text-[var(--color-gold)]">
                    {gameState.winner
                      ? t("avalon.gameEnd.winner", {
                          alignment: t(`avalon.alignment.${gameState.winner}` as never),
                        })
                      : ""}
                  </p>
                  {gameState.winReason && (
                    <p className="text-sm text-[var(--text-secondary)]">
                      {t(`avalon.gameEnd.reason.${gameState.winReason}` as never)}
                    </p>
                  )}
                  <button onClick={resetGame} className="wc-action-btn wc-action-btn--primary">
                    {t("avalon.actions.playAgain")}
                  </button>
                </div>
              ) : canPickSeats ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm text-[var(--text-secondary)]">
                    {t("avalon.actions.pickTeamHint", {
                      size: currentQuestSize(gameState),
                      picked: selectedSeats.length,
                    })}
                  </span>
                  <button
                    disabled={selectedSeats.length !== currentQuestSize(gameState)}
                    onClick={handleProposeTeam}
                    className="wc-action-btn wc-action-btn--primary disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t("avalon.actions.confirmTeam")}
                  </button>
                </div>
              ) : isHumanTurnToSpeak ? (
                <div className="flex gap-2">
                  <input
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) handleHumanSpeech();
                    }}
                    className="min-w-0 flex-1 rounded-md border-2 border-[var(--border-color)] bg-[var(--bg-card)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--color-gold)]/60 focus:outline-none"
                  />
                  <button onClick={handleHumanSpeech} className="wc-action-btn">
                    {t("avalon.actions.sendMessage")}
                  </button>
                  <button onClick={handleFinishSpeaking} className="wc-action-btn wc-action-btn--primary">
                    {t("avalon.actions.finishSpeaking")}
                  </button>
                </div>
              ) : pendingHumanKind === "vote" ? (
                <div className="flex justify-center gap-4">
                  <button
                    onClick={() => handleTeamVote(true)}
                    className="wc-action-btn wc-action-btn--primary"
                  >
                    {t("avalon.actions.approve")}
                  </button>
                  <button
                    onClick={() => handleTeamVote(false)}
                    className="wc-action-btn wc-action-btn--danger"
                  >
                    {t("avalon.actions.reject")}
                  </button>
                </div>
              ) : pendingHumanKind === "questPlay" ? (
                <div className="flex flex-col items-center gap-2">
                  <div className="flex gap-4">
                    <button
                      onClick={() => handleQuestPlay(true)}
                      className="wc-action-btn wc-action-btn--primary"
                    >
                      {t("avalon.actions.playSuccess")}
                    </button>
                    <button
                      onClick={() => handleQuestPlay(false)}
                      disabled={humanPlayer?.alignment === "good"}
                      title={
                        humanPlayer?.alignment === "good"
                          ? t("avalon.actions.goodMustSucceed")
                          : undefined
                      }
                      className="wc-action-btn wc-action-btn--danger disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {t("avalon.actions.playFail")}
                    </button>
                  </div>
                  {humanPlayer?.alignment === "good" && (
                    <p className="text-xs text-[var(--text-secondary)]">
                      {t("avalon.actions.goodMustSucceed")}
                    </p>
                  )}
                </div>
              ) : canAssassinate ? (
                <p className="text-center text-sm text-[var(--color-gold)]">
                  {t("avalon.actions.assassinateHint")}
                </p>
              ) : (
                <p className="text-center text-xs text-[var(--text-secondary)]">
                  {t(`avalon.phase.${gameState.phase}` as never)}
                </p>
              )}
            </div>
          </div>

          <div className="hidden w-[220px] shrink-0 flex-col gap-3 overflow-y-auto px-1 pt-2 md:flex lg:w-[240px]">
            <AnimatePresence>{rightPlayers.map((p, i) => renderSeat(p, i))}</AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
}
