"use client";

/**
 * 血染钟楼 — 独立路由,复用 wolfcha 设计系统
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslations } from "next-intl";
import type { Player } from "@/types/game";
import { useClocktowerGameLogic } from "@/hooks/useClocktowerGameLogic";
import { useTypewriter } from "@/hooks/useTypewriter";
import { ClocktowerRoleReveal } from "@/components/clocktower/ClocktowerRoleReveal";
import { ClocktowerNightOverlay } from "@/components/clocktower/ClocktowerNightOverlay";
import { PlayerCardCompact } from "@/components/game/PlayerCardCompact";
import { TalkingAvatar } from "@/components/game/TalkingAvatar";
import { GameBackground } from "@/components/game/GameBackground";
import { LocaleSwitcher } from "@/components/game/LocaleSwitcher";
import {
  CLOCKTOWER_MAX_PLAYERS,
  CLOCKTOWER_MIN_PLAYERS,
  TOWNSFOLK_ROLES,
  type ClocktowerPlayer,
  type ClocktowerRole,
} from "@/types/clocktower";
import { canBeNominated, voteThreshold } from "@/game/clocktower/rules";

const PICKABLE_ROLES: ClocktowerRole[] = [...TOWNSFOLK_ROLES, "Poisoner", "Imp"];

function toCardPlayer(p: ClocktowerPlayer): Player {
  return {
    playerId: p.playerId,
    seat: p.seat,
    displayName: p.displayName,
    avatarSeed: p.avatarSeed,
    alive: p.alive,
    role: "Villager",
    alignment: "village",
    isHuman: p.isHuman,
    agentProfile: p.agentProfile,
  };
}

export default function ClocktowerPage() {
  const t = useTranslations();
  const game = useClocktowerGameLogic();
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
    nightPrompt,
    setInputText,
    startGame,
    continueAfterRoleReveal,
    resetGame,
    advanceSpeech,
    markCurrentSegmentCompleted,
    toggleSeatSelection,
    handleConfirmNightTargets,
    handleAckInfo,
    handleHumanSpeech,
    handleFinishSpeaking,
    handleNominate,
    handleVote,
  } = game;

  const [playerCount, setPlayerCount] = useState(6);
  const [preferredRole, setPreferredRole] = useState<ClocktowerRole | "">("");
  const [nominateMode, setNominateMode] = useState(false);

  const inGame = gameState.phase !== "LOBBY";
  const isGameEnd = gameState.phase === "GAME_END";
  const isNightVisual = gameState.phase === "NIGHT" || gameState.phase === "ROLE_REVEAL";

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", "dark");
    return () => {
      document.documentElement.removeAttribute("data-theme");
    };
  }, []);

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

  const lastSystemMsg = useMemo(() => {
    for (let i = gameState.messages.length - 1; i >= 0; i--) {
      if (gameState.messages[i].isSystem) return gameState.messages[i];
    }
    return null;
  }, [gameState.messages]);

  // 提名模式下点座位 = 直接提名
  const seatClick = (p: ClocktowerPlayer) => {
    if (nominateMode && pendingHumanKind === "nominate" && canBeNominated(gameState, p.seat)) {
      setNominateMode(false);
      handleNominate(p.seat);
    }
  };

  if (pendingHumanKind !== "nominate" && nominateMode) {
    // 提名窗口结束时退出提名模式(React 支持的渲染期状态纠正)
    setNominateMode(false);
  }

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
          <Link
            href="/avalon"
            className="rounded-md border-2 border-[var(--border-color)] bg-[var(--bg-card)] px-2 py-1 text-[11px] text-[var(--text-primary)] transition-all hover:bg-[var(--bg-hover)]"
          >
            {t("avalon.title")}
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
              {t("clocktower.title")}
            </h1>
            <p className="mb-8 text-center text-sm text-[var(--text-secondary)]">
              {t("clocktower.subtitle")}
            </p>

            <label className="mb-2 block text-sm text-[var(--text-secondary)]">
              {t("clocktower.lobby.playerCount")}
            </label>
            <div className="mb-6 flex gap-2">
              {Array.from(
                { length: CLOCKTOWER_MAX_PLAYERS - CLOCKTOWER_MIN_PLAYERS + 1 },
                (_, i) => CLOCKTOWER_MIN_PLAYERS + i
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
              {t("clocktower.lobby.preferredRole")}
            </label>
            <select
              value={preferredRole}
              onChange={(e) => setPreferredRole(e.target.value as ClocktowerRole | "")}
              className="mb-8 w-full rounded-md border-2 border-[var(--border-color)] bg-[var(--bg-card)] p-2 text-sm text-[var(--text-primary)]"
            >
              <option value="">{t("clocktower.lobby.noPreference")}</option>
              {PICKABLE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`clocktower.roles.${r}` as never)}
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
              {isLoading ? t("clocktower.lobby.starting") : t("clocktower.lobby.start")}
            </button>
          </motion.div>
        </div>
      </div>
    );
  }

  // ============ 游戏桌面 ============
  const leftPlayers = gameState.players.filter((_, i) => i % 2 === 0);
  const rightPlayers = gameState.players.filter((_, i) => i % 2 === 1);
  const aliveCount = gameState.players.filter((p) => p.alive).length;

  const renderSeat = (p: ClocktowerPlayer, index: number) => {
    const onBlock = gameState.onBlockSeat === p.seat;
    const nominatable =
      nominateMode && pendingHumanKind === "nominate" && canBeNominated(gameState, p.seat);
    return (
      <div key={p.playerId} className="relative">
        <PlayerCardCompact
          player={toCardPlayer(p)}
          isSpeaking={currentSpeaker?.playerId === p.playerId}
          canClick={nominatable}
          isSelected={false}
          onClick={() => seatClick(p)}
          animationDelay={index * 0.05}
          isNight={isNightVisual}
          humanPlayer={humanPlayer ? toCardPlayer(humanPlayer) : null}
          showRoleBadge={false}
          showModel={true}
          selectionTone="vote"
          isInSelectionPhase={nominateMode}
        />
        {onBlock && (
          <span className="absolute -top-1.5 right-2 z-20 rounded-sm border border-black/20 bg-[var(--color-blood)] px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-sm">
            {t("clocktower.system.voteYes")} {gameState.onBlockTally}
          </span>
        )}
        {!p.alive && !p.ghostVote && (
          <span className="absolute -top-1.5 left-2 z-20 rounded-sm border border-black/20 bg-[var(--bg-card)] px-1.5 py-0.5 text-[9px] text-[var(--text-secondary)]">
            {t("clocktower.board.ghostVoteUsed")}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="relative min-h-screen text-[var(--text-primary)]">
      <GameBackground isNight={isNightVisual} />

      {showRoleReveal && humanPlayer && (
        <ClocktowerRoleReveal
          gameState={gameState}
          humanPlayer={humanPlayer}
          onConfirm={continueAfterRoleReveal}
        />
      )}

      {nightPrompt && (
        <ClocktowerNightOverlay
          gameState={gameState}
          nightPrompt={nightPrompt}
          selectedSeats={selectedSeats}
          onToggleSeat={toggleSeatSelection}
          onConfirmTargets={handleConfirmNightTargets}
          onAckInfo={handleAckInfo}
        />
      )}

      <div className="mx-auto flex min-h-screen max-w-6xl flex-col gap-4 p-4 lg:px-6 lg:py-6">
        {/* 顶栏 */}
        <div className="wc-panel flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex items-center gap-3">
            <span className="font-serif text-lg font-bold text-[var(--color-gold)]">
              {gameState.phase === "NIGHT"
                ? t("clocktower.board.night", { n: gameState.nightCount })
                : t("clocktower.board.day", { n: Math.max(1, gameState.dayCount) })}
            </span>
            <span className="rounded-md border border-[var(--border-color)] bg-[var(--bg-card)]/70 px-2 py-1 text-xs text-[var(--text-secondary)]">
              {t("clocktower.board.alive", { count: aliveCount })}
            </span>
            <span className="rounded-md border border-[var(--border-color)] bg-[var(--bg-card)]/70 px-2 py-1 text-xs text-[var(--text-secondary)]">
              {gameState.onBlockSeat !== null
                ? t("clocktower.board.onBlock", {
                    name: `${gameState.onBlockSeat + 1}`,
                    tally: gameState.onBlockTally,
                  })
                : t("clocktower.board.onBlockEmpty")}
            </span>
            <span className="rounded-md border border-[var(--border-color)] bg-[var(--bg-card)]/70 px-2 py-1 text-xs text-[var(--text-secondary)]">
              {t("clocktower.board.threshold", { n: voteThreshold(gameState) })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-md border border-[var(--color-gold)]/50 bg-[var(--color-gold)]/10 px-3 py-1 font-serif text-xs tracking-wide text-[var(--color-gold)]">
              {t(`clocktower.phase.${gameState.phase}` as never)}
            </span>
            <button
              onClick={resetGame}
              className="rounded-md border-2 border-[var(--border-color)] bg-[var(--bg-card)] px-2.5 py-1 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              {t("clocktower.actions.backToLobby")}
            </button>
          </div>
        </div>

        {/* 主区 */}
        <div className="flex flex-1 gap-4 overflow-hidden">
          <div className="hidden w-[220px] shrink-0 flex-col gap-3 overflow-y-auto px-1 pt-2 md:flex lg:w-[240px]">
            <AnimatePresence>{leftPlayers.map((p, i) => renderSeat(p, i))}</AnimatePresence>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="flex gap-2 overflow-x-auto pb-1 md:hidden">
              {gameState.players.map((p, i) => renderSeat(p, i))}
            </div>

            {/* 对话区 */}
            <div className="wc-panel wc-panel--decorated flex min-h-[200px] flex-1 flex-col p-5">
              {currentDialogue ? (
                <div
                  onClick={advanceSpeech}
                  className="flex flex-1 cursor-pointer select-none gap-4"
                >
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
                      {t("clocktower.actions.continue")} ▸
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
                      ? t("clocktower.gameEnd.winner", {
                          alignment: t(`clocktower.alignment.${gameState.winner}` as never),
                        })
                      : ""}
                  </p>
                  {gameState.winReason && (
                    <p className="text-sm text-[var(--text-secondary)]">
                      {t(`clocktower.gameEnd.reason.${gameState.winReason}` as never)}
                    </p>
                  )}
                  {gameState.storytellerLog.length > 0 && (
                    <details className="w-full max-w-lg text-xs text-[var(--text-secondary)]">
                      <summary className="cursor-pointer text-center">
                        {t("clocktower.system.storytellerTitle")}
                      </summary>
                      <ul className="mt-2 space-y-1">
                        {gameState.storytellerLog.map((d, i) => (
                          <li key={i} className="rounded border border-[var(--border-color)] p-2">
                            N{d.night} [{d.kind}] {JSON.stringify(d.decision)}
                            {d.reasoning ? ` — ${d.reasoning}` : ""}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <button onClick={resetGame} className="wc-action-btn wc-action-btn--primary">
                    {t("clocktower.actions.playAgain")}
                  </button>
                </div>
              ) : pendingHumanKind === "speechDone" ? (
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
                    {t("clocktower.actions.sendMessage")}
                  </button>
                  <button
                    onClick={handleFinishSpeaking}
                    className="wc-action-btn wc-action-btn--primary"
                  >
                    {t("clocktower.actions.finishSpeaking")}
                  </button>
                </div>
              ) : pendingHumanKind === "nominate" ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm text-[var(--text-secondary)]">
                    {t("clocktower.actions.nominateHint")}
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setNominateMode(true)}
                      className={`wc-action-btn ${nominateMode ? "wc-action-btn--primary" : ""}`}
                    >
                      {t("clocktower.actions.nominate")}
                    </button>
                    <button
                      onClick={() => {
                        setNominateMode(false);
                        handleNominate(null);
                      }}
                      className="wc-action-btn"
                    >
                      {t("clocktower.actions.skipNominate")}
                    </button>
                  </div>
                </div>
              ) : pendingHumanKind === "vote" ? (
                <div className="flex flex-col items-center gap-2">
                  <div className="flex gap-4">
                    <button
                      onClick={() => handleVote(true)}
                      className="wc-action-btn wc-action-btn--danger"
                    >
                      {t("clocktower.actions.voteYes")}
                    </button>
                    <button
                      onClick={() => handleVote(false)}
                      className="wc-action-btn"
                    >
                      {t("clocktower.actions.voteNo")}
                    </button>
                  </div>
                  {humanPlayer && !humanPlayer.alive && (
                    <p className="text-xs text-[var(--color-blood-light)]">
                      {t("clocktower.actions.ghostVoteWarning")}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-center text-xs text-[var(--text-secondary)]">
                  {t(`clocktower.phase.${gameState.phase}` as never)}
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
