"use client";

/**
 * 钟楼编排器 — 线性 runGameLoop + 单 pendingHumanRef(模式同 useAvalonGameLogic)
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom } from "jotai";
import type { Player } from "@/types/game";
import {
  clocktowerStateAtom,
  clearPersistedClocktowerState,
  isClocktowerInProgress,
  loadPersistedClocktowerState,
} from "@/store/clocktower-machine";
import {
  addClocktowerPlayerMessage,
  addClocktowerSystemMessage,
  addPrivateInfo,
  applyVoteToBlock,
  canBeNominated,
  canNominate,
  computeChefInfo,
  computeEmpathInfo,
  computeFortuneTellerInfo,
  computeUndertakerInfo,
  computeWasherwomanInfo,
  createInitialClocktowerState,
  evilKnowledge,
  isMalfunctioning,
  killPlayer,
  livingPlayers,
  setupClocktowerPlayers,
  transitionClocktowerPhase,
  voteThreshold,
  wakersForStep,
  type KillResult,
} from "@/game/clocktower/rules";
import {
  generateClocktowerSpeechStream,
  generateClocktowerVote,
  generateNightAction,
  generateNomination,
} from "@/game/clocktower/actions";
import {
  storytellerFalseInfo,
  storytellerSetup,
  storytellerStarpass,
  type FalseInfoPayload,
} from "@/game/clocktower/storyteller";
import type { NightActionKind } from "@/game/clocktower/prompts";
import { AsyncFlowController, delay, type FlowToken } from "@/lib/game-flow-controller";
import { useDialogueManager } from "@/hooks/useDialogueManager";
import { generateCharacters, sampleModelRefs } from "@/lib/character-generator";
import { audioManager, makeAudioTaskId } from "@/lib/audio-manager";
import { resolveVoiceId, type AppLocale } from "@/lib/voice-constants";
import { getLocale } from "@/i18n/locale-store";
import { getI18n } from "@/i18n/translator";
import {
  FIRST_NIGHT_ORDER,
  MINION_ROLES,
  OTHER_NIGHT_ORDER,
  type ClocktowerGameState,
  type ClocktowerPhase,
  type ClocktowerPlayer,
  type ClocktowerRole,
  type NightStep,
  type StartClocktowerOptions,
  type VoteEntry,
} from "@/types/clocktower";

export type ClocktowerHumanAction =
  | { kind: "speechDone" }
  | { kind: "nominate"; target: number | null }
  | { kind: "vote"; vote: boolean }
  | { kind: "nightTarget"; targets: number[] }
  | { kind: "ackInfo" };

type PendingHuman = {
  kind: ClocktowerHumanAction["kind"];
  resolve: (action: ClocktowerHumanAction) => void;
};

/** 夜间浮层给 UI 的描述 */
export interface NightPrompt {
  mode: "pickTargets" | "showInfo";
  targetsNeeded?: number;
  validSeats?: number[];
  infoText?: string;
  actionKind?: NightActionKind;
}

const tDyn = (key: string, values?: Record<string, unknown>): string => {
  const { t } = getI18n();
  return (t as unknown as (k: string, v?: Record<string, unknown>) => string)(key, values);
};

export function useClocktowerGameLogic() {
  const [gameState, setGameState] = useAtom(clocktowerStateAtom);
  const [isLoading, setIsLoading] = useState(false);
  const [inputText, setInputText] = useState("");
  const [selectedSeats, setSelectedSeats] = useState<number[]>([]);
  const [showRoleReveal, setShowRoleReveal] = useState(false);
  const [pendingHumanKind, setPendingHumanKind] =
    useState<ClocktowerHumanAction["kind"] | null>(null);
  const [nightPrompt, setNightPrompt] = useState<NightPrompt | null>(null);
  /** 当前投票的已亮票(UI 展示) */
  const [revealedVotes, setRevealedVotes] = useState<VoteEntry[]>([]);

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

  const updateState = useCallback(
    (updater: (prev: ClocktowerGameState) => ClocktowerGameState): ClocktowerGameState => {
      let next: ClocktowerGameState = stateRef.current;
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
    (content: string) => updateState((prev) => addClocktowerSystemMessage(prev, content)),
    [updateState]
  );

  const setPhase = useCallback(
    (phase: ClocktowerPhase) =>
      updateState((prev) => transitionClocktowerPhase(prev, phase)),
    [updateState]
  );

  const seatLabelOf = useCallback((state: ClocktowerGameState, seat: number) => {
    const { t } = getI18n();
    const p = state.players.find((pl) => pl.seat === seat);
    return t("mentions.playerLabel", { seat: seat + 1, name: p?.displayName ?? "?" });
  }, []);

  const namesOf = useCallback(
    (state: ClocktowerGameState, seats: number[]) => {
      const { t } = getI18n();
      return seats.map((s) => seatLabelOf(state, s)).join(t("common.listSeparator"));
    },
    [seatLabelOf]
  );

  // ============ 人类输入 ============

  const waitForHuman = useCallback(
    (kind: ClocktowerHumanAction["kind"]): Promise<ClocktowerHumanAction> =>
      new Promise((resolve) => {
        pendingHumanRef.current = { kind, resolve };
        setPendingHumanKind(kind);
      }),
    []
  );

  const resolveHuman = useCallback((action: ClocktowerHumanAction) => {
    const pending = pendingHumanRef.current;
    if (!pending || pending.kind !== action.kind) return false;
    pendingHumanRef.current = null;
    setPendingHumanKind(null);
    pending.resolve(action);
    return true;
  }, []);

  // ============ AI 发言(同阿瓦隆 runAvalonSpeech) ============

  const runClocktowerSpeech = useCallback(
    async (
      state: ClocktowerGameState,
      player: ClocktowerPlayer,
      kind: "discussion" | "defense",
      token: FlowToken,
      nominatorSeat?: number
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

      let queueDone: () => void;
      const queueDonePromise = new Promise<void>((res) => {
        queueDone = res;
      });

      initStreamingSpeechQueue(player as unknown as Player, async () => {
        queueDone();
      });

      const ttsEnabled = audioManager.isEnabled();

      await generateClocktowerSpeechStream(
        state,
        player,
        kind,
        {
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
        },
        nominatorSeat
      );

      if (!token.isValid()) return;
      setIsWaitingForAI(false);

      if (segments.length === 0) {
        clearSpeechQueue();
        clearDialogue();
        return;
      }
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

  const advanceSpeech = useCallback(() => {
    const queue = getSpeechQueue();
    if (!queue) return;
    if (queue.isStreaming && !isCurrentSegmentCompleted()) return;

    const segment = queue.segments[queue.currentIndex];
    if (segment && !isCurrentSegmentCommitted()) {
      updateState((prev) => addClocktowerPlayerMessage(prev, queue.player.playerId, segment));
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

  // ============ 终局 ============

  const finishGame = useCallback(
    (result: KillResult) => {
      const { t: ti } = getI18n();
      const sep = ti("common.listSeparator");
      const s = result.state;
      const list = s.players
        .map(
          (p) =>
            seatLabelOf(s, p.seat) + `(${tDyn(`clocktower.roles.${p.trueRole}`)})`
        )
        .join(sep);
      sysMsg(
        result.winner === "good"
          ? ti("clocktower.system.goodWins")
          : ti("clocktower.system.evilWins")
      );
      sysMsg(ti("clocktower.system.roleRevealAll", { list }));
    },
    [seatLabelOf, sysMsg]
  );

  /** 应用 killPlayer 结果:写 state、处理红衣女郎、若终局发消息。返回是否游戏结束 */
  const applyKill = useCallback(
    (
      seat: number,
      cause: "demon" | "execution",
      successorSeat?: number
    ): { died: boolean; gameOver: boolean } => {
      const { t: ti } = getI18n();
      const result = killPlayer(stateRef.current, seat, cause, successorSeat);
      updateState(() => result.state);
      if (result.scarletPromotedSeat !== undefined) {
        // 私密通知新恶魔
        updateState((prev) =>
          addPrivateInfo(
            prev,
            result.scarletPromotedSeat!,
            "scarletPromoted",
            ti("clocktower.system.scarletPromoted")
          )
        );
      }
      if (result.winner) {
        finishGame(result);
        return { died: result.died, gameOver: true };
      }
      return { died: result.died, gameOver: false };
    },
    [finishGame, updateState]
  );

  // ============ 夜间 ============

  /** 给人类展示信息浮层并等确认 */
  const showHumanInfo = useCallback(
    async (text: string) => {
      setNightPrompt({ mode: "showInfo", infoText: text });
      await waitForHuman("ackInfo");
      setNightPrompt(null);
    },
    [waitForHuman]
  );

  /** 人类选目标 */
  const askHumanTargets = useCallback(
    async (
      actionKind: NightActionKind,
      targetsNeeded: number,
      validSeats: number[]
    ): Promise<number[]> => {
      setSelectedSeats([]);
      setNightPrompt({ mode: "pickTargets", targetsNeeded, validSeats, actionKind });
      const action = await waitForHuman("nightTarget");
      setNightPrompt(null);
      return (action as Extract<ClocktowerHumanAction, { kind: "nightTarget" }>).targets;
    },
    [waitForHuman]
  );

  /** 发一条私有信息;人类的话弹浮层 */
  const deliverInfo = useCallback(
    async (player: ClocktowerPlayer, kind: string, text: string) => {
      updateState((prev) => addPrivateInfo(prev, player.seat, kind, text));
      if (player.isHuman) await showHumanInfo(text);
    },
    [showHumanInfo, updateState]
  );

  const renderFalseInfo = useCallback(
    (state: ClocktowerGameState, payload: FalseInfoPayload): string => {
      const { t: ti } = getI18n();
      switch (payload.kind) {
        case "washerwoman":
          return ti("clocktower.night.washerwomanInfo", {
            seatA: seatLabelOf(state, payload.seatA),
            seatB: seatLabelOf(state, payload.seatB),
            role: tDyn(`clocktower.roles.${payload.role}`),
          });
        case "chef":
          return ti("clocktower.night.chefInfo", { count: payload.count });
        case "empath":
          return ti("clocktower.night.empathInfo", { count: payload.count });
        case "fortuneTeller":
          // 目标座位在调用处拼接
          return "";
        case "undertaker":
          return ti("clocktower.night.undertakerInfo", {
            name: state.lastExecuted ? seatLabelOf(state, state.lastExecuted.seat) : "?",
            role: tDyn(`clocktower.roles.${payload.role}`),
          });
      }
    },
    [seatLabelOf]
  );

  const logStoryteller = useCallback(
    (kind: string, decision: unknown, reasoning: string) => {
      updateState((prev) => ({
        ...prev,
        storytellerLog: [
          ...prev.storytellerLog,
          { night: prev.nightCount, kind, decision, reasoning },
        ],
      }));
    },
    [updateState]
  );

  const runNightStep = useCallback(
    async (step: NightStep, token: FlowToken): Promise<{ gameOver: boolean }> => {
      const { t: ti } = getI18n();
      const s0 = stateRef.current;
      const wakers = wakersForStep(s0, step);
      if (wakers.length === 0) return { gameOver: false };

      if (step.kind === "minionInfo") {
        for (const minion of wakers) {
          const s = stateRef.current;
          const demon = s.players.find((p) => p.trueRole === "Imp");
          const others = wakers.filter((w) => w.playerId !== minion.playerId);
          const text = ti("clocktower.night.minionInfo", {
            demon: demon ? seatLabelOf(s, demon.seat) : "?",
            teammates:
              others.length > 0
                ? ti("clocktower.night.minionTeammates", {
                    names: namesOf(s, others.map((o) => o.seat)),
                  })
                : ti("clocktower.night.minionNone"),
          });
          await deliverInfo(minion, "minionInfo", text);
          if (!token.isValid()) return { gameOver: false };
        }
        return { gameOver: false };
      }

      if (step.kind === "demonInfo") {
        for (const demon of wakers) {
          const s = stateRef.current;
          const knowledge = evilKnowledge(s, demon);
          const text = ti("clocktower.night.demonInfo", {
            minions: knowledge ? namesOf(s, knowledge.teammateSeats) : "?",
            bluffs: (knowledge?.bluffs ?? [])
              .map((b) => tDyn(`clocktower.roles.${b}`))
              .join(ti("common.listSeparator")),
          });
          await deliverInfo(demon, "demonInfo", text);
          if (!token.isValid()) return { gameOver: false };
        }
        return { gameOver: false };
      }

      // roleAction
      const role = step.role;
      for (const player of wakers) {
        if (!token.isValid()) return { gameOver: false };
        const s = stateRef.current;
        const malfunctioning = isMalfunctioning(s, player);

        switch (role) {
          case "Poisoner": {
            const living = livingPlayers(s).map((p) => p.seat);
            const targets = player.isHuman
              ? await askHumanTargets("poisoner", 1, living)
              : await generateNightAction(s, player, "poisoner");
            if (!token.isValid()) return { gameOver: false };
            // 投毒者自己被毒/醉不影响毒(TB:投毒者能力本身不算情报;简化:失效则毒无效)
            if (!malfunctioning && targets[0] !== undefined) {
              updateState((prev) => ({ ...prev, poisonedSeat: targets[0] }));
            }
            break;
          }
          case "Monk": {
            const valid = livingPlayers(s)
              .map((p) => p.seat)
              .filter((seat) => seat !== player.seat);
            const targets = player.isHuman
              ? await askHumanTargets("monk", 1, valid)
              : await generateNightAction(s, player, "monk");
            if (!token.isValid()) return { gameOver: false };
            if (!malfunctioning && targets[0] !== undefined) {
              updateState((prev) => ({ ...prev, protectedSeat: targets[0] }));
            }
            break;
          }
          case "Imp": {
            const living = livingPlayers(s).map((p) => p.seat);
            const targets = player.isHuman
              ? await askHumanTargets("imp", 1, living)
              : await generateNightAction(s, player, "imp");
            if (!token.isValid()) return { gameOver: false };
            const target = targets[0];
            if (target === undefined) break;
            const cur = stateRef.current;
            const victim = cur.players.find((p) => p.seat === target);
            if (!victim) break;

            if (target === player.seat) {
              // 自刀星传:先问说书人继任者,再带 successorSeat 杀,避免 killPlayer
              // 自动走红衣女郎接任/好人胜分支
              const livingMinions = cur.players.filter(
                (p) => p.alive && MINION_ROLES.includes(p.trueRole)
              );
              let successorSeat: number | undefined;
              if (livingMinions.length > 0) {
                const { value, reasoning } = await storytellerStarpass(cur);
                if (!token.isValid()) return { gameOver: false };
                logStoryteller("starpass", value, reasoning);
                successorSeat = value.newImpSeat;
              }
              const kill = applyKill(target, "demon", successorSeat);
              if (kill.died) {
                updateState((prev) => ({
                  ...prev,
                  diedTonight: [...prev.diedTonight, target],
                }));
              }
              if (kill.gameOver) return { gameOver: true };
              break;
            }

            // 守护(有效)或士兵(有效)免死
            const protectedNow =
              cur.protectedSeat === target; // protectedSeat 只有僧侣有效时才被写入
            const soldierSafe =
              victim.trueRole === "Soldier" && !isMalfunctioning(cur, victim);
            if (protectedNow || soldierSafe) break;

            const kill = applyKill(target, "demon");
            if (kill.gameOver) return { gameOver: true };
            if (kill.died) {
              updateState((prev) => ({
                ...prev,
                diedTonight: [...prev.diedTonight, target],
              }));
            }
            break;
          }
          case "Washerwoman": {
            let text: string;
            if (malfunctioning) {
              const { value, reasoning } = await storytellerFalseInfo(s, player, "washerwoman");
              logStoryteller(`falseInfo:washerwoman:seat${player.seat}`, value, reasoning);
              text = renderFalseInfo(s, value);
            } else {
              const info = computeWasherwomanInfo(s, player);
              if (!info) break;
              text = ti("clocktower.night.washerwomanInfo", {
                seatA: seatLabelOf(s, info.seatA),
                seatB: seatLabelOf(s, info.seatB),
                role: tDyn(`clocktower.roles.${info.role}`),
              });
            }
            await deliverInfo(player, "washerwoman", text);
            break;
          }
          case "Chef": {
            let count: number;
            if (malfunctioning) {
              const { value, reasoning } = await storytellerFalseInfo(s, player, "chef");
              logStoryteller(`falseInfo:chef:seat${player.seat}`, value, reasoning);
              count = value.kind === "chef" ? value.count : 0;
            } else {
              count = computeChefInfo(s);
            }
            await deliverInfo(player, "chef", ti("clocktower.night.chefInfo", { count }));
            break;
          }
          case "Empath": {
            let count: number;
            if (malfunctioning) {
              const { value, reasoning } = await storytellerFalseInfo(s, player, "empath");
              logStoryteller(`falseInfo:empath:seat${player.seat}`, value, reasoning);
              count = value.kind === "empath" ? value.count : 0;
            } else {
              count = computeEmpathInfo(s, player);
            }
            await deliverInfo(player, "empath", ti("clocktower.night.empathInfo", { count }));
            break;
          }
          case "FortuneTeller": {
            const living = livingPlayers(s).map((p) => p.seat);
            const targets = player.isHuman
              ? await askHumanTargets("fortuneTeller", 2, living)
              : await generateNightAction(s, player, "fortuneTeller");
            if (!token.isValid()) return { gameOver: false };
            if (targets.length < 2) break;
            let isDemon: boolean;
            if (malfunctioning) {
              const { value, reasoning } = await storytellerFalseInfo(s, player, "fortuneTeller");
              logStoryteller(`falseInfo:fortuneTeller:seat${player.seat}`, value, reasoning);
              isDemon = value.kind === "fortuneTeller" ? value.isDemon : false;
            } else {
              isDemon = computeFortuneTellerInfo(s, [targets[0], targets[1]]);
            }
            const text = ti("clocktower.night.fortuneInfo", {
              seatA: seatLabelOf(s, targets[0]),
              seatB: seatLabelOf(s, targets[1]),
              result: isDemon
                ? ti("clocktower.night.fortuneYes")
                : ti("clocktower.night.fortuneNo"),
            });
            await deliverInfo(player, "fortuneTeller", text);
            break;
          }
          case "Undertaker": {
            if (!s.lastExecuted) break;
            let roleShown: ClocktowerRole;
            if (malfunctioning) {
              const { value, reasoning } = await storytellerFalseInfo(s, player, "undertaker");
              logStoryteller(`falseInfo:undertaker:seat${player.seat}`, value, reasoning);
              roleShown = value.kind === "undertaker" ? value.role : "Soldier";
            } else {
              const info = computeUndertakerInfo(s);
              if (!info) break;
              roleShown = info;
            }
            const text = ti("clocktower.night.undertakerInfo", {
              name: seatLabelOf(s, s.lastExecuted.seat),
              role: tDyn(`clocktower.roles.${roleShown}`),
            });
            await deliverInfo(player, "undertaker", text);
            break;
          }
          default:
            break;
        }
      }
      return { gameOver: false };
    },
    [
      applyKill,
      askHumanTargets,
      deliverInfo,
      logStoryteller,
      namesOf,
      renderFalseInfo,
      seatLabelOf,
      updateState,
    ]
  );

  // ============ 白天 ============

  const runVoteOnNomination = useCallback(
    async (
      nomination: { nominatorSeat: number; nomineeSeat: number },
      token: FlowToken
    ): Promise<{ gameOver: boolean }> => {
      const { t: ti } = getI18n();
      setPhase("VOTE");
      const s = stateRef.current;
      const nominee = s.players.find((p) => p.seat === nomination.nomineeSeat)!;
      sysMsg(ti("clocktower.system.voteStart", { name: seatLabelOf(s, nominee.seat) }));

      // 有票权者:活人 + 有鬼票的死人;按座位顺序亮票
      const voters = [...s.players]
        .sort((a, b) => a.seat - b.seat)
        .filter((p) => p.alive || p.ghostVote);

      // ponytail: AI 票并行生成、顺序亮;升级路径=把已亮票喂进后续 prompt 串行化
      setIsWaitingForAI(true);
      const aiVotePromise = Promise.all(
        voters
          .filter((p) => !p.isHuman)
          .map(async (p) => [p.seat, await generateClocktowerVote(s, p, nomination, [])] as const)
      );
      const aiVotes = new Map<number, boolean>();
      // 人类投票在亮票到它座位时进行,这里先把 AI 票拿到
      for (const [seat, vote] of await aiVotePromise) aiVotes.set(seat, vote);
      setIsWaitingForAI(false);
      if (!token.isValid()) return { gameOver: false };

      const entries: VoteEntry[] = [];
      setRevealedVotes([]);
      for (const voter of voters) {
        if (!token.isValid()) return { gameOver: false };
        let vote: boolean;
        if (voter.isHuman) {
          const action = await waitForHuman("vote");
          vote = (action as Extract<ClocktowerHumanAction, { kind: "vote" }>).vote;
        } else {
          vote = aiVotes.get(voter.seat) ?? false;
        }
        const usedGhostVote = !voter.alive && vote;
        if (usedGhostVote) {
          updateState((prev) => ({
            ...prev,
            players: prev.players.map((p) =>
              p.seat === voter.seat ? { ...p, ghostVote: false } : p
            ),
          }));
        }
        const entry: VoteEntry = { seat: voter.seat, vote, usedGhostVote };
        entries.push(entry);
        setRevealedVotes([...entries]);
        sysMsg(
          ti("clocktower.system.voteCast", {
            name: seatLabelOf(stateRef.current, voter.seat),
            vote: vote
              ? ti("clocktower.system.voteYes") +
                (usedGhostVote ? ti("clocktower.system.ghostVoteSpent") : "")
              : ti("clocktower.system.voteNo"),
          })
        );
        await delay(350);
      }
      setRevealedVotes([]);

      const tally = entries.filter((e) => e.vote).length;
      const s2 = stateRef.current;
      const threshold = voteThreshold(s2);
      const blockResult = applyVoteToBlock(s2, tally, nomination.nomineeSeat);
      const record = {
        day: s2.dayCount,
        nominatorSeat: nomination.nominatorSeat,
        nomineeSeat: nomination.nomineeSeat,
        votes: entries,
        tally,
        metThreshold: blockResult.metThreshold,
      };
      updateState((prev) => ({
        ...prev,
        nominationsToday: [...prev.nominationsToday, record],
        onBlockSeat: blockResult.onBlockSeat,
        onBlockTally: blockResult.onBlockTally,
        currentNomination: null,
      }));

      sysMsg(
        ti("clocktower.system.voteResult", {
          name: seatLabelOf(s2, nomination.nomineeSeat),
          tally,
          threshold,
        })
      );
      if (!blockResult.metThreshold) {
        sysMsg(ti("clocktower.system.notEnoughVotes", { name: seatLabelOf(s2, nomination.nomineeSeat) }));
      } else if (blockResult.onBlockSeat === nomination.nomineeSeat) {
        sysMsg(ti("clocktower.system.onBlock", { name: seatLabelOf(s2, nomination.nomineeSeat) }));
      } else if (blockResult.onBlockSeat === null && s2.onBlockSeat !== null) {
        sysMsg(ti("clocktower.system.blockCleared"));
      }
      return { gameOver: false };
    },
    [seatLabelOf, setIsWaitingForAI, setPhase, sysMsg, updateState, waitForHuman]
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
          if (stateRef.current.winner) return;

          // ---- NIGHT ----
          updateState((prev) => ({
            ...prev,
            phase: "NIGHT",
            nightCount: prev.nightCount + 1,
            poisonedSeat: null,
            protectedSeat: null,
            diedTonight: [],
            currentSpeakerSeat: null,
          }));
          sysMsg(ti("clocktower.system.nightFalls", { n: stateRef.current.nightCount }));
          const order =
            stateRef.current.nightCount === 1 ? FIRST_NIGHT_ORDER : OTHER_NIGHT_ORDER;
          for (const step of order) {
            if (!check()) return;
            const { gameOver } = await runNightStep(step, token);
            if (gameOver) return;
          }

          // ---- DAWN ----
          setPhase("DAWN");
          {
            const s = stateRef.current;
            if (s.diedTonight.length > 0) {
              sysMsg(
                ti("clocktower.system.dawnDeaths", { names: namesOf(s, s.diedTonight) })
              );
            } else {
              sysMsg(ti("clocktower.system.dawnPeaceful"));
            }
            // 掘墓人读完上日处决后清除
            updateState((prev) => ({ ...prev, diedTonight: [] }));
          }
          await delay(800);
          if (!check()) return;

          // ---- DAY_DISCUSSION ----
          updateState((prev) => ({
            ...prev,
            phase: "DAY_DISCUSSION",
            dayCount: prev.dayCount + 1,
            // 昨日提名记录归档,AI prompt 才能看到历史投票行为
            nominationHistory: [...prev.nominationHistory, ...prev.nominationsToday],
            nominationsToday: [],
            onBlockSeat: null,
            onBlockTally: 0,
            lastExecuted: null,
          }));
          sysMsg(ti("clocktower.system.discussionStart", { n: stateRef.current.dayCount }));
          const speakers = [...stateRef.current.players].sort((a, b) => a.seat - b.seat);
          for (const speaker of speakers) {
            if (!check()) return;
            updateState((prev) => ({ ...prev, currentSpeakerSeat: speaker.seat }));
            if (speaker.isHuman) {
              await waitForHuman("speechDone");
            } else {
              await runClocktowerSpeech(stateRef.current, speaker, "discussion", token);
            }
          }
          updateState((prev) => ({ ...prev, currentSpeakerSeat: null }));

          // ---- NOMINATION 轮 ----
          setPhase("NOMINATION");
          sysMsg(
            ti("clocktower.system.nominationStart", {
              threshold: voteThreshold(stateRef.current),
            })
          );
          const nominators = livingPlayers(stateRef.current).sort((a, b) => a.seat - b.seat);
          for (const nominator of nominators) {
            if (!check()) return;
            const s = stateRef.current;
            if (s.winner) return;
            if (!canNominate(s, nominator.seat)) continue;
            const eligible = s.players
              .filter((p) => canBeNominated(s, p.seat))
              .map((p) => p.seat);
            if (eligible.length === 0) break;

            updateState((prev) => ({ ...prev, currentSpeakerSeat: nominator.seat }));
            let target: number | null;
            let reason = "";
            if (nominator.isHuman) {
              setSelectedSeats([]);
              const action = await waitForHuman("nominate");
              target = (action as Extract<ClocktowerHumanAction, { kind: "nominate" }>).target;
            } else {
              setIsWaitingForAI(true);
              const result = await generateNomination(s, nominator, eligible);
              setIsWaitingForAI(false);
              target = result.target;
              reason = result.reason;
            }
            if (!check()) return;
            if (target === null || !eligible.includes(target)) {
              sysMsg(
                ti("clocktower.system.noNomination", {
                  name: seatLabelOf(stateRef.current, nominator.seat),
                })
              );
              continue;
            }

            const nomination = { nominatorSeat: nominator.seat, nomineeSeat: target };
            updateState((prev) => ({ ...prev, currentNomination: nomination }));
            sysMsg(
              ti("clocktower.system.nominated", {
                nominator: seatLabelOf(stateRef.current, nominator.seat),
                nominee: seatLabelOf(stateRef.current, target),
              })
            );
            if (reason) {
              updateState((prev) =>
                addClocktowerPlayerMessage(prev, nominator.playerId, reason)
              );
            }

            // ---- DEFENSE ----
            setPhase("DEFENSE");
            const nominee = stateRef.current.players.find((p) => p.seat === target)!;
            sysMsg(
              ti("clocktower.system.defenseStart", {
                name: seatLabelOf(stateRef.current, target),
              })
            );
            updateState((prev) => ({ ...prev, currentSpeakerSeat: target }));
            if (nominee.isHuman) {
              await waitForHuman("speechDone");
            } else {
              await runClocktowerSpeech(
                stateRef.current,
                nominee,
                "defense",
                token,
                nominator.seat
              );
            }
            if (!check()) return;
            updateState((prev) => ({ ...prev, currentSpeakerSeat: null }));

            // ---- VOTE ----
            const voteResult = await runVoteOnNomination(nomination, token);
            if (voteResult.gameOver) return;
            setPhase("NOMINATION");
          }
          updateState((prev) => ({ ...prev, currentSpeakerSeat: null }));
          sysMsg(ti("clocktower.system.nominationEnd"));

          // ---- EXECUTION ----
          setPhase("EXECUTION");
          {
            const s = stateRef.current;
            if (s.onBlockSeat !== null) {
              const executedSeat = s.onBlockSeat;
              const executed = s.players.find((p) => p.seat === executedSeat)!;
              // 掘墓人口径:处决后翻真牌(酒鬼显示酒鬼)
              updateState((prev) => ({
                ...prev,
                lastExecuted: { seat: executedSeat, role: executed.trueRole },
              }));
              sysMsg(
                ti("clocktower.system.executedRole", {
                  name: seatLabelOf(s, executedSeat),
                  role: tDyn(`clocktower.roles.${executed.trueRole}`),
                })
              );
              const kill = applyKill(executedSeat, "execution");
              if (kill.gameOver) return;
            } else {
              sysMsg(ti("clocktower.system.noExecution"));
            }
          }
          await delay(800);
        }
      } finally {
        gameLoopRunningRef.current = false;
      }
    },
    [
      applyKill,
      namesOf,
      runClocktowerSpeech,
      runNightStep,
      runVoteOnNomination,
      seatLabelOf,
      setIsWaitingForAI,
      setPhase,
      sysMsg,
      updateState,
      waitForHuman,
    ]
  );

  // ============ 开局 / 重置 / 恢复 ============

  const startGame = useCallback(
    async (options: StartClocktowerOptions = {}) => {
      const { t: ti } = getI18n();
      const playerCount = options.playerCount ?? 6;
      setIsLoading(true);
      try {
        flowControllerRef.current.interrupt();
        clearPersistedClocktowerState();
        resetDialogueState();

        const characters = await generateCharacters(playerCount - 1);
        const modelRefs = sampleModelRefs(playerCount - 1);
        const storytellerModelRef = sampleModelRefs(1)[0] ?? modelRefs[0] ?? null;
        const players = setupClocktowerPlayers(
          characters,
          0,
          "",
          playerCount,
          modelRefs,
          options.preferredRole,
          options.forcedRoles
        );

        let s = createInitialClocktowerState();
        s = {
          ...s,
          playerCount,
          players,
          storytellerModelRef,
          phase: "ROLE_REVEAL",
          startTime: Date.now(),
        };

        // 说书人开局裁量
        const { value: setup, reasoning } = await storytellerSetup(s);
        s = {
          ...s,
          redHerringSeat: setup.redHerringSeat,
          demonBluffs: setup.bluffs,
          players: s.players.map((p) =>
            p.trueRole === "Drunk" && setup.drunkSeenRole
              ? { ...p, seenRole: setup.drunkSeenRole }
              : p
          ),
          storytellerLog: [{ night: 0, kind: "setup", decision: setup, reasoning }],
        };
        s = addClocktowerSystemMessage(s, ti("clocktower.system.gameStart", { playerCount }));
        setGameState(s);
        stateRef.current = s;
        setShowRoleReveal(true);
      } finally {
        setIsLoading(false);
      }
    },
    [resetDialogueState, setGameState]
  );

  const continueAfterRoleReveal = useCallback(() => {
    setShowRoleReveal(false);
    const token = flowControllerRef.current.getToken();
    void runGameLoop(token);
  }, [runGameLoop]);

  const resetGame = useCallback(() => {
    flowControllerRef.current.interrupt();
    pendingHumanRef.current = null;
    setPendingHumanKind(null);
    setNightPrompt(null);
    setRevealedVotes([]);
    gameLoopRunningRef.current = false;
    clearPersistedClocktowerState();
    resetDialogueState();
    setSelectedSeats([]);
    setInputText("");
    const s = createInitialClocktowerState();
    setGameState(s);
    stateRef.current = s;
  }, [resetDialogueState, setGameState]);

  const resumedRef = useRef(false);
  useEffect(() => {
    if (resumedRef.current) return;
    resumedRef.current = true;
    if (typeof window === "undefined") return;
    const persisted = loadPersistedClocktowerState();
    if (isClocktowerInProgress(persisted) && persisted.players.length > 0) {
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

  const toggleSeatSelection = useCallback(
    (seat: number) => {
      const needed = nightPrompt?.targetsNeeded ?? 1;
      const valid = nightPrompt?.validSeats;
      if (valid && !valid.includes(seat)) return;
      setSelectedSeats((prev) => {
        if (prev.includes(seat)) return prev.filter((x) => x !== seat);
        if (prev.length >= needed) return needed === 1 ? [seat] : prev;
        return [...prev, seat];
      });
    },
    [nightPrompt]
  );

  const handleConfirmNightTargets = useCallback(() => {
    const needed = nightPrompt?.targetsNeeded ?? 1;
    if (selectedSeats.length !== needed) return;
    const targets = [...selectedSeats];
    setSelectedSeats([]);
    resolveHuman({ kind: "nightTarget", targets });
  }, [nightPrompt, resolveHuman, selectedSeats]);

  const handleAckInfo = useCallback(() => {
    resolveHuman({ kind: "ackInfo" });
  }, [resolveHuman]);

  const handleHumanSpeech = useCallback(() => {
    const text = inputText.trim();
    if (!text || !humanPlayer) return;
    updateState((prev) => addClocktowerPlayerMessage(prev, humanPlayer.playerId, text));
    setInputText("");
  }, [humanPlayer, inputText, updateState]);

  const handleFinishSpeaking = useCallback(() => {
    if (inputText.trim()) handleHumanSpeech();
    resolveHuman({ kind: "speechDone" });
  }, [handleHumanSpeech, inputText, resolveHuman]);

  const handleNominate = useCallback(
    (target: number | null) => resolveHuman({ kind: "nominate", target }),
    [resolveHuman]
  );

  const handleVote = useCallback(
    (vote: boolean) => resolveHuman({ kind: "vote", vote }),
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
    nightPrompt,
    revealedVotes,
    // setters
    setInputText,
    // lifecycle
    startGame,
    continueAfterRoleReveal,
    resetGame,
    // speech
    advanceSpeech,
    markCurrentSegmentCompleted,
    // human actions
    toggleSeatSelection,
    handleConfirmNightTargets,
    handleAckInfo,
    handleHumanSpeech,
    handleFinishSpeaking,
    handleNominate,
    handleVote,
  };
}
