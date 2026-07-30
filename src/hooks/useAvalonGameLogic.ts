"use client";

/**
 * 阿瓦隆编排器 — 单个线性 async 驱动 runGameLoop,替代狼人杀的 ref 续延网
 * 人类输入 = 单个 pendingHumanActionRef Promise;每个 await 后检查 FlowToken
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom } from "jotai";
import type { Player } from "@/types/game";
import {
  avalonStateAtom,
  clearPersistedAvalonState,
  isAvalonInProgress,
  loadPersistedAvalonState,
} from "@/store/avalon-machine";
import {
  addAvalonPlayerMessage,
  addAvalonSystemMessage,
  createInitialAvalonState,
  currentQuestSize,
  nextLeaderSeat,
  resolveAssassination,
  resolveQuest,
  setupAvalonPlayers,
  tallyTeamVote,
  transitionAvalonPhase,
} from "@/game/avalon/rules";
import {
  generateAssassination,
  generateAvalonSpeechStream,
  generateQuestPlay,
  generateTeamProposal,
  generateTeamVote,
} from "@/game/avalon/actions";
import { AsyncFlowController, delay, type FlowToken } from "@/lib/game-flow-controller";
import { useDialogueManager } from "@/hooks/useDialogueManager";
import { generateCharacters, sampleModelRefs } from "@/lib/character-generator";
import { audioManager, makeAudioTaskId } from "@/lib/audio-manager";
import { resolveVoiceId, type AppLocale } from "@/lib/voice-constants";
import { getLocale } from "@/i18n/locale-store";
import { getI18n } from "@/i18n/translator";
import type {
  AvalonGameState,
  AvalonPhase,
  AvalonPlayer,
  StartAvalonOptions,
} from "@/types/avalon";

export type AvalonHumanAction =
  | { kind: "propose"; team: number[] }
  | { kind: "speechDone" }
  | { kind: "vote"; approve: boolean }
  | { kind: "questPlay"; playedSuccess: boolean }
  | { kind: "assassinate"; target: number };

type PendingHuman = {
  kind: AvalonHumanAction["kind"];
  resolve: (action: AvalonHumanAction) => void;
};

export function useAvalonGameLogic() {
  const [gameState, setGameState] = useAtom(avalonStateAtom);
  const [isLoading, setIsLoading] = useState(false);
  const [inputText, setInputText] = useState("");
  const [selectedSeats, setSelectedSeats] = useState<number[]>([]);
  const [showRoleReveal, setShowRoleReveal] = useState(false);
  const [pendingHumanKind, setPendingHumanKind] = useState<AvalonHumanAction["kind"] | null>(null);

  const dialogue = useDialogueManager();
  const {
    currentDialogue,
    isWaitingForAI,
    setIsWaitingForAI,
    setDialogue,
    clearDialogue,
    initStreamingSpeechQueue,
    appendToSpeechQueue,
    finalizeSpeechQueue,
    getSpeechQueue,
    advanceSpeechQueue,
    clearSpeechQueue,
    isCurrentSegmentCompleted,
    markCurrentSegmentCompleted,
    isCurrentSegmentCommitted,
    markCurrentSegmentCommitted,
    resetDialogueState,
  } = dialogue;

  const flowControllerRef = useRef(new AsyncFlowController());
  const stateRef = useRef(gameState);
  stateRef.current = gameState;
  const pendingHumanRef = useRef<PendingHuman | null>(null);
  const gameLoopRunningRef = useRef(false);

  const humanPlayer = useMemo(
    () => gameState.players.find((p) => p.isHuman) ?? null,
    [gameState.players]
  );

  // ============ 状态更新助手 ============

  const updateState = useCallback(
    (updater: (prev: AvalonGameState) => AvalonGameState): AvalonGameState => {
      let next: AvalonGameState = stateRef.current;
      setGameState((prev) => {
        next = updater(prev);
        return next;
      });
      stateRef.current = next;
      return next;
    },
    [setGameState]
  );

  const sysMsg = useCallback(
    (content: string) => updateState((prev) => addAvalonSystemMessage(prev, content)),
    [updateState]
  );

  const setPhase = useCallback(
    (phase: AvalonPhase) => updateState((prev) => transitionAvalonPhase(prev, phase)),
    [updateState]
  );

  // ============ 人类输入 ============

  const waitForHuman = useCallback(
    (kind: AvalonHumanAction["kind"]): Promise<AvalonHumanAction> =>
      new Promise((resolve) => {
        pendingHumanRef.current = { kind, resolve };
        setPendingHumanKind(kind);
      }),
    []
  );

  const resolveHuman = useCallback((action: AvalonHumanAction) => {
    const pending = pendingHumanRef.current;
    if (!pending || pending.kind !== action.kind) return false;
    pendingHumanRef.current = null;
    setPendingHumanKind(null);
    pending.resolve(action);
    return true;
  }, []);

  // ============ AI 发言(流式 + TTS,精简版 runAISpeech) ============

  const runAvalonSpeech = useCallback(
    async (
      state: AvalonGameState,
      player: AvalonPlayer,
      kind: "discussion" | "assassinDiscussion",
      token: FlowToken
    ): Promise<void> => {
      const { t: ti } = getI18n();
      const locale = getLocale() as AppLocale;
      const voiceId = resolveVoiceId(
        player.agentProfile?.persona?.voiceId,
        player.agentProfile?.persona?.gender,
        player.agentProfile?.persona?.age,
        locale
      );

      setIsWaitingForAI(true);
      setDialogue(player.displayName, ti("dayPhase.organizing"), true);

      const segments: string[] = [];
      let hasFirst = false;
      let audioChain = Promise.resolve();

      // 发言结束后由 advanceSpeech 驱动;这里等待队列播完
      let queueDone: () => void;
      const queueDonePromise = new Promise<void>((res) => {
        queueDone = res;
      });

      initStreamingSpeechQueue(player as unknown as Player, async () => {
        queueDone();
      });

      const ttsEnabled = audioManager.isEnabled();

      await generateAvalonSpeechStream(state, player, kind, {
        onSegmentReceived: (segment) => {
          if (!token.isValid()) return;
          segments.push(segment);
          const task = {
            id: makeAudioTaskId(voiceId, segment),
            text: segment,
            voiceId,
            playerId: player.playerId,
          };
          if (!hasFirst) {
            hasFirst = true;
            if (ttsEnabled) {
              audioChain = audioChain.then(() =>
                audioManager
                  .ensureReady(task)
                  .then(() => {
                    if (!token.isValid()) return;
                    setIsWaitingForAI(false);
                    appendToSpeechQueue(segment);
                    audioManager.addToQueue(task);
                  })
                  .catch(() => {
                    setIsWaitingForAI(false);
                    appendToSpeechQueue(segment);
                  })
              );
            } else {
              setIsWaitingForAI(false);
              appendToSpeechQueue(segment);
            }
          } else {
            appendToSpeechQueue(segment);
            if (ttsEnabled) {
              audioChain = audioChain.then(() =>
                audioManager
                  .ensureReady(task)
                  .then(() => audioManager.addToQueue(task))
                  .catch(() => {})
              );
            }
          }
        },
        onComplete: () => {
          finalizeSpeechQueue();
        },
        onError: () => {
          if (!hasFirst) {
            setIsWaitingForAI(false);
            appendToSpeechQueue(ti("dayPhase.interrupted"));
            finalizeSpeechQueue();
          }
        },
      });

      if (!token.isValid()) return;
      setIsWaitingForAI(false);

      // 若流结束但一个段落都没有(极端情况),直接放行
      if (segments.length === 0) {
        clearSpeechQueue();
        clearDialogue();
        return;
      }

      // 等待玩家点完全部段落(advanceSpeech 会触发 afterSpeech → queueDone)
      await queueDonePromise;
    },
    [
      appendToSpeechQueue,
      clearDialogue,
      clearSpeechQueue,
      finalizeSpeechQueue,
      initStreamingSpeechQueue,
      setDialogue,
      setIsWaitingForAI,
    ]
  );

  /** 点击推进发言;提交当前段落进消息记录 */
  const advanceSpeech = useCallback(() => {
    const queue = getSpeechQueue();
    if (!queue) return;
    if (queue.isStreaming && !isCurrentSegmentCompleted()) return;

    const segment = queue.segments[queue.currentIndex];
    if (segment && !isCurrentSegmentCommitted()) {
      updateState((prev) => addAvalonPlayerMessage(prev, queue.player.playerId, segment));
      markCurrentSegmentCommitted();
    }
    const result = advanceSpeechQueue();
    if (result?.finished && result.afterSpeech) {
      void result.afterSpeech(stateRef.current);
    }
  }, [
    advanceSpeechQueue,
    getSpeechQueue,
    isCurrentSegmentCommitted,
    isCurrentSegmentCompleted,
    markCurrentSegmentCommitted,
    updateState,
  ]);

  // ============ 游戏主循环 ============

  const endGame = useCallback(
    (winner: "good" | "evil", winReason: NonNullable<AvalonGameState["winReason"]>) => {
      const { t: ti } = getI18n();
      const tAny = ti as unknown as (k: string, v?: Record<string, unknown>) => string;
      const s = updateState((prev) => ({ ...prev, winner, winReason, phase: "GAME_END" }));
      const sep = ti("common.listSeparator");
      const list = s.players
        .map(
          (p) =>
            ti("mentions.playerLabel", { seat: p.seat + 1, name: p.displayName }) +
            `(${tAny(`avalon.roles.${p.role}`)})`
        )
        .join(sep);
      sysMsg(winner === "good" ? ti("avalon.system.goodWins") : ti("avalon.system.evilWins"));
      sysMsg(ti("avalon.system.roleRevealAll", { list }));
    },
    [sysMsg, updateState]
  );

  const seatLabelOf = useCallback((state: AvalonGameState, seat: number) => {
    const { t: ti } = getI18n();
    const p = state.players.find((pl) => pl.seat === seat);
    return ti("mentions.playerLabel", { seat: seat + 1, name: p?.displayName ?? "?" });
  }, []);

  const teamLabel = useCallback(
    (state: AvalonGameState, seats: number[]) => {
      const { t: ti } = getI18n();
      return seats.map((s) => seatLabelOf(state, s)).join(ti("common.listSeparator"));
    },
    [seatLabelOf]
  );

  const runAssassinationSequence = useCallback(
    async (token: FlowToken) => {
      const { t: ti } = getI18n();
      const check = () => token.isValid();

      setPhase("ASSASSIN_DISCUSSION");
      sysMsg(ti("avalon.system.assassinDiscussion"));
      const evilPlayers = stateRef.current.players.filter((p) => p.alignment === "evil");
      for (const p of evilPlayers) {
        if (!check()) return;
        updateState((prev) => ({ ...prev, currentSpeakerSeat: p.seat }));
        if (p.isHuman) {
          await waitForHuman("speechDone");
        } else {
          await runAvalonSpeech(stateRef.current, p, "assassinDiscussion", token);
        }
      }
      updateState((prev) => ({ ...prev, currentSpeakerSeat: null }));
      if (!check()) return;

      setPhase("ASSASSINATION");
      const assassin = stateRef.current.players.find((p) => p.role === "Assassin")!;
      sysMsg(
        ti("avalon.system.assassinReveal", {
          seat: assassin.seat + 1,
          name: assassin.displayName,
        })
      );
      let target: number;
      if (assassin.isHuman) {
        const action = await waitForHuman("assassinate");
        target = (action as Extract<AvalonHumanAction, { kind: "assassinate" }>).target;
      } else {
        setIsWaitingForAI(true);
        const result = await generateAssassination(stateRef.current, assassin);
        setIsWaitingForAI(false);
        target = result.target;
      }
      if (!check()) return;

      const s2 = updateState((prev) => ({ ...prev, assassinTarget: target }));
      sysMsg(
        ti("avalon.system.assassinChose", {
          seat: target + 1,
          name: s2.players.find((p) => p.seat === target)?.displayName ?? "?",
        })
      );
      await delay(1500);
      const { winner, hitMerlin } = resolveAssassination(s2, target);
      sysMsg(
        hitMerlin
          ? ti("avalon.system.hitMerlin", { seat: target + 1 })
          : ti("avalon.system.missedMerlin", { seat: target + 1 })
      );
      endGame(winner, hitMerlin ? "assassination" : "threeQuests");
    },
    [endGame, runAvalonSpeech, setIsWaitingForAI, setPhase, sysMsg, updateState, waitForHuman]
  );

  const runGameLoop = useCallback(
    async (token: FlowToken) => {
      if (gameLoopRunningRef.current) return;
      gameLoopRunningRef.current = true;
      const { t: ti } = getI18n();
      const check = () => token.isValid();

      try {
        while (true) {
          if (!check()) return;
          let s = stateRef.current;
          if (s.winner) return;

          // 恢复场景:已 3 胜(持久化在刺杀阶段)直接进入刺杀序列
          if (s.questResults.filter((r) => r === true).length >= 3) {
            await runAssassinationSequence(token);
            return;
          }

          // ---- TEAM_PROPOSAL ----
          s = updateState((prev) => ({
            ...prev,
            phase: "TEAM_PROPOSAL",
            round: prev.round + 1,
            proposedTeam: [],
            currentVotes: {},
            currentPlays: {},
            currentSpeakerSeat: null,
          }));
          const leader = s.players.find((p) => p.seat === s.leaderSeat)!;
          sysMsg(
            ti("avalon.system.leaderIs", {
              round: s.round,
              seat: s.leaderSeat + 1,
              name: leader.displayName,
              size: currentQuestSize(s),
              quest: s.questIndex + 1,
            })
          );

          let team: number[];
          let proposalReason = "";
          if (leader.isHuman) {
            const action = await waitForHuman("propose");
            if (!check()) return;
            team = (action as Extract<AvalonHumanAction, { kind: "propose" }>).team;
          } else {
            setIsWaitingForAI(true);
            const proposal = await generateTeamProposal(s, leader);
            setIsWaitingForAI(false);
            if (!check()) return;
            team = proposal.team;
            proposalReason = proposal.reason;
          }

          s = updateState((prev) => ({ ...prev, proposedTeam: team }));
          sysMsg(
            ti("avalon.system.proposedTeam", {
              seat: leader.seat + 1,
              name: leader.displayName,
              team: teamLabel(s, team),
            })
          );
          if (proposalReason) {
            updateState((prev) => addAvalonPlayerMessage(prev, leader.playerId, proposalReason));
          }

          // ---- TEAM_DISCUSSION ----
          setPhase("TEAM_DISCUSSION");
          sysMsg(ti("avalon.system.discussionStart"));
          const order = Array.from(
            { length: s.playerCount },
            (_, i) => (s.leaderSeat + 1 + i) % s.playerCount
          );
          for (const seat of order) {
            if (!check()) return;
            const speaker = stateRef.current.players.find((p) => p.seat === seat)!;
            updateState((prev) => ({ ...prev, currentSpeakerSeat: seat }));
            if (speaker.isHuman) {
              await waitForHuman("speechDone");
            } else {
              await runAvalonSpeech(stateRef.current, speaker, "discussion", token);
            }
            if (!check()) return;
          }
          updateState((prev) => ({ ...prev, currentSpeakerSeat: null }));

          // ---- TEAM_VOTE ----
          setPhase("TEAM_VOTE");
          sysMsg(ti("avalon.system.voteStart"));
          s = stateRef.current;
          const aiVoters = s.players.filter((p) => !p.isHuman);
          const votePromise = Promise.all(
            aiVoters.map(async (p) => [p.playerId, (await generateTeamVote(s, p)).approve] as const)
          );
          // 从 stateRef 取人类玩家:恢复场景下 mount 时闭包里的 humanPlayer 还是 null
          const human = stateRef.current.players.find((p) => p.isHuman) ?? null;
          let humanVote: boolean | null = null;
          if (human) {
            const action = await waitForHuman("vote");
            humanVote = (action as Extract<AvalonHumanAction, { kind: "vote" }>).approve;
          }
          setIsWaitingForAI(true);
          const aiVotes = await votePromise;
          setIsWaitingForAI(false);
          if (!check()) return;

          const votes: Record<string, boolean> = Object.fromEntries(aiVotes);
          if (human && humanVote !== null) votes[human.playerId] = humanVote;

          s = updateState((prev) => ({
            ...prev,
            currentVotes: votes,
            voteHistory: [
              ...prev.voteHistory,
              {
                proposalId: `${prev.gameId}-${prev.round}`,
                questIndex: prev.questIndex,
                leaderSeat: prev.leaderSeat,
                teamSeats: team,
                votes,
                approved: tallyTeamVote(votes, prev.playerCount),
              },
            ],
          }));
          const approved = tallyTeamVote(votes, s.playerCount);
          const approvals = Object.values(votes).filter(Boolean).length;
          const sep = ti("common.listSeparator");
          const detail = s.players
            .map((p) =>
              ti("avalon.system.voteDetail", {
                name: ti("mentions.playerLabel", { seat: p.seat + 1, name: p.displayName }),
                vote: votes[p.playerId]
                  ? ti("avalon.system.voteApprove")
                  : ti("avalon.system.voteReject"),
              })
            )
            .join(sep);
          sysMsg(
            ti("avalon.system.voteResult", {
              approvals,
              rejections: s.playerCount - approvals,
              detail,
            })
          );

          if (!approved) {
            s = updateState((prev) => ({
              ...prev,
              rejectCount: prev.rejectCount + 1,
              leaderSeat: nextLeaderSeat(prev),
            }));
            sysMsg(ti("avalon.system.rejected", { count: s.rejectCount }));
            if (s.rejectCount >= 5) {
              endGame("evil", "fiveRejects");
              sysMsg(ti("avalon.system.fiveRejects"));
              return;
            }
            await delay(800);
            continue;
          }

          s = updateState((prev) => ({ ...prev, rejectCount: 0 }));
          sysMsg(
            ti("avalon.system.approved", { team: teamLabel(s, team), quest: s.questIndex + 1 })
          );

          // ---- QUEST ----
          setPhase("QUEST");
          s = stateRef.current;
          const teamPlayers = s.players.filter((p) => team.includes(p.seat));
          const aiTeam = teamPlayers.filter((p) => !p.isHuman);
          const humanOnTeam = teamPlayers.find((p) => p.isHuman) ?? null;

          const playPromise = Promise.all(
            aiTeam.map(async (p) => [p.playerId, (await generateQuestPlay(s, p)).playedSuccess] as const)
          );
          let humanPlay: boolean | null = null;
          if (humanOnTeam) {
            sysMsg(ti("avalon.system.humanOnQuest"));
            const action = await waitForHuman("questPlay");
            const played = (action as Extract<AvalonHumanAction, { kind: "questPlay" }>).playedSuccess;
            // 规则强制:好人只能成功
            humanPlay = humanOnTeam.alignment === "good" ? true : played;
          }
          setIsWaitingForAI(true);
          const aiPlays = await playPromise;
          setIsWaitingForAI(false);
          if (!check()) return;

          const plays: Record<string, boolean> = Object.fromEntries(aiPlays);
          if (humanOnTeam && humanPlay !== null) plays[humanOnTeam.playerId] = humanPlay;

          s = updateState((prev) => ({ ...prev, currentPlays: plays }));

          // ---- QUEST_REVEAL ----
          setPhase("QUEST_REVEAL");
          const { failCount, succeeded } = resolveQuest(stateRef.current);
          const successCount = Object.keys(plays).length - failCount;
          s = updateState((prev) => {
            const questResults = [...prev.questResults];
            questResults[prev.questIndex] = succeeded;
            return {
              ...prev,
              questResults,
              questHistory: [
                ...prev.questHistory,
                {
                  questIndex: prev.questIndex,
                  teamSeats: team,
                  leaderSeat: prev.leaderSeat,
                  failCount,
                  succeeded,
                  plays,
                },
              ],
            };
          });
          sysMsg(
            ti("avalon.system.questResult", {
              quest: s.questIndex + 1,
              successCount,
              failCount,
              outcome: succeeded
                ? ti("avalon.system.questSuccess")
                : ti("avalon.system.questFail"),
            })
          );
          await delay(1200);
          if (!check()) return;

          const fails = s.questResults.filter((r) => r === false).length;
          const successes = s.questResults.filter((r) => r === true).length;

          if (fails >= 3) {
            endGame("evil", "threeFails");
            sysMsg(ti("avalon.system.threeFails"));
            return;
          }

          if (successes >= 3) {
            sysMsg(ti("avalon.system.threeQuests"));
            await runAssassinationSequence(token);
            return;
          }

          // 下一个任务
          updateState((prev) => ({
            ...prev,
            questIndex: prev.questIndex + 1,
            leaderSeat: nextLeaderSeat(prev),
          }));
          await delay(600);
        }
      } finally {
        gameLoopRunningRef.current = false;
      }
    },
    [
      endGame,
      runAssassinationSequence,
      runAvalonSpeech,
      setIsWaitingForAI,
      setPhase,
      sysMsg,
      teamLabel,
      updateState,
      waitForHuman,
    ]
  );

  // ============ 开局 / 重置 ============

  const startGame = useCallback(
    async (options: StartAvalonOptions = {}) => {
      const { t: ti } = getI18n();
      const playerCount = options.playerCount ?? 5;
      setIsLoading(true);
      try {
        flowControllerRef.current.interrupt();
        clearPersistedAvalonState();
        resetDialogueState();

        const characters = await generateCharacters(playerCount - 1);
        const modelRefs = sampleModelRefs(playerCount - 1);
        const players = setupAvalonPlayers(
          characters,
          0,
          "",
          playerCount,
          modelRefs,
          options.preferredRole,
          options.forcedRoles
        );

        let s = createInitialAvalonState();
        s = {
          ...s,
          playerCount,
          players,
          phase: "ROLE_REVEAL",
          leaderSeat: Math.floor(Math.random() * playerCount),
          startTime: Date.now(),
        };
        s = addAvalonSystemMessage(s, ti("avalon.system.gameStart", { playerCount }));
        setGameState(s);
        stateRef.current = s;
        setShowRoleReveal(true);
      } finally {
        setIsLoading(false);
      }
    },
    [resetDialogueState, setGameState]
  );

  /** 角色确认后进入主循环 */
  const continueAfterRoleReveal = useCallback(() => {
    setShowRoleReveal(false);
    const token = flowControllerRef.current.getToken();
    void runGameLoop(token);
  }, [runGameLoop]);

  const resetGame = useCallback(() => {
    flowControllerRef.current.interrupt();
    pendingHumanRef.current = null;
    setPendingHumanKind(null);
    gameLoopRunningRef.current = false;
    clearPersistedAvalonState();
    resetDialogueState();
    setSelectedSeats([]);
    setInputText("");
    const s = createInitialAvalonState();
    setGameState(s);
    stateRef.current = s;
  }, [resetDialogueState, setGameState]);

  // ============ 恢复:挂载时若有进行中的局(从持久化加载),重启主循环 ============

  const resumedRef = useRef(false);
  useEffect(() => {
    if (resumedRef.current) return;
    resumedRef.current = true;
    if (typeof window === "undefined") return;
    // atom 初始值是空局;持久化恢复在这里做一次(恢复点统一规整为当轮 TEAM_PROPOSAL)
    const persisted = loadPersistedAvalonState();
    if (isAvalonInProgress(persisted) && persisted.players.length > 0) {
      setGameState(persisted);
      stateRef.current = persisted;
      if (persisted.phase === "ROLE_REVEAL") {
        setShowRoleReveal(true);
      } else {
        const token = flowControllerRef.current.getToken();
        void runGameLoop(token);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ============ 人类操作 handlers ============

  const handleProposeTeam = useCallback(() => {
    const s = stateRef.current;
    if (selectedSeats.length !== currentQuestSize(s)) return;
    const team = [...selectedSeats].sort((a, b) => a - b);
    setSelectedSeats([]);
    resolveHuman({ kind: "propose", team });
  }, [resolveHuman, selectedSeats]);

  const toggleSeatSelection = useCallback((seat: number) => {
    const s = stateRef.current;
    const size = currentQuestSize(s);
    setSelectedSeats((prev) => {
      if (prev.includes(seat)) return prev.filter((x) => x !== seat);
      if (prev.length >= size) return prev;
      return [...prev, seat];
    });
  }, []);

  const handleHumanSpeech = useCallback(() => {
    const text = inputText.trim();
    if (!text || !humanPlayer) return;
    updateState((prev) => addAvalonPlayerMessage(prev, humanPlayer.playerId, text));
    setInputText("");
  }, [humanPlayer, inputText, updateState]);

  const handleFinishSpeaking = useCallback(() => {
    // 未发送的输入一并提交
    if (inputText.trim()) handleHumanSpeech();
    resolveHuman({ kind: "speechDone" });
  }, [handleHumanSpeech, inputText, resolveHuman]);

  const handleTeamVote = useCallback(
    (approve: boolean) => resolveHuman({ kind: "vote", approve }),
    [resolveHuman]
  );

  const handleQuestPlay = useCallback(
    (playedSuccess: boolean) => resolveHuman({ kind: "questPlay", playedSuccess }),
    [resolveHuman]
  );

  const handleAssassinate = useCallback(
    (target: number) => resolveHuman({ kind: "assassinate", target }),
    [resolveHuman]
  );

  return {
    // state
    gameState,
    humanPlayer,
    isLoading,
    isWaitingForAI,
    currentDialogue,
    showRoleReveal,
    inputText,
    selectedSeats,
    pendingHumanKind,
    // setters
    setInputText,
    // lifecycle
    startGame,
    continueAfterRoleReveal,
    resetGame,
    // speech
    advanceSpeech,
    // human actions
    toggleSeatSelection,
    handleProposeTeam,
    handleHumanSpeech,
    handleFinishSpeaking,
    handleTeamVote,
    handleQuestPlay,
    handleAssassinate,
    // 打字机完成回调用
    markCurrentSegmentCompleted,
    getSpeechQueue,
  };
}
