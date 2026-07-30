/**
 * 钟楼 CLI 测试路线 — 不开浏览器验证游戏逻辑
 *
 *   npx tsx scripts/clocktower-cli.ts --sim 200          # 无头随机代理整局模拟 + 不变量断言(纯规则,无 LLM)
 *   npx tsx scripts/clocktower-cli.ts --sim 20 -v        # 打印每局事件流
 *   npx tsx scripts/clocktower-cli.ts --llm [--players 6] # 真 LLM 整局(走 dev server /api/chat → 本地网关),AI 代打人类
 *
 * --llm 需要 dev server 在跑(默认 http://localhost:3100,可 CLI_BASE_URL 覆盖)。
 */

/* eslint-disable no-console */

import { readFileSync } from "node:fs";

// ---- .env.local 载入(在任何 src import 之前) ----
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch {
  // no .env.local
}

const BASE_URL = process.env.CLI_BASE_URL || "http://localhost:3100";

// 相对路径 fetch 补全到 dev server(llm.ts 里写死 "/api/chat")
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  if (typeof input === "string" && input.startsWith("/")) {
    return realFetch(`${BASE_URL}${input}`, init);
  }
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

// ---- imports(env 就绪后) ----
import assert from "node:assert";
import {
  CLOCKTOWER_DISTRIBUTIONS,
  FIRST_NIGHT_ORDER,
  MINION_ROLES,
  OTHER_NIGHT_ORDER,
  type ClocktowerGameState,
  type ClocktowerPlayer,
  type NightStep,
  type VoteEntry,
} from "@/types/clocktower";
import {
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
  isMalfunctioning,
  killPlayer,
  livingPlayers,
  rolesNotInPlay,
  setupClocktowerPlayers,
  townsfolkNotInPlay,
  voteThreshold,
  wakersForStep,
} from "@/game/clocktower/rules";
import type { GeneratedCharacter } from "@/lib/character-generator";

// ============ 公用:代理接口 ============

interface Agents {
  /** 夜间选目标 */
  nightTargets(
    state: ClocktowerGameState,
    player: ClocktowerPlayer,
    kind: "poisoner" | "monk" | "imp" | "fortuneTeller",
    validSeats: number[],
    count: number
  ): Promise<number[]>;
  nominate(
    state: ClocktowerGameState,
    player: ClocktowerPlayer,
    eligible: number[]
  ): Promise<number | null>;
  vote(
    state: ClocktowerGameState,
    voter: ClocktowerPlayer,
    nomination: { nominatorSeat: number; nomineeSeat: number }
  ): Promise<boolean>;
  /** setup 裁量(sim 用随机;llm 用说书人) */
  storytellerSetup(state: ClocktowerGameState): Promise<{
    drunkSeenRole: string | null;
    redHerringSeat: number;
    bluffs: string[];
  }>;
  falseInfo(
    state: ClocktowerGameState,
    player: ClocktowerPlayer,
    kind: string
  ): Promise<unknown>;
  starpass(state: ClocktowerGameState, candidates: number[]): Promise<number>;
  speech?(state: ClocktowerGameState, player: ClocktowerPlayer, kind: string): Promise<string[]>;
}

const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];

const randomAgents: Agents = {
  async nightTargets(_s, _p, _k, validSeats, count) {
    return [...validSeats].sort(() => Math.random() - 0.5).slice(0, count);
  },
  async nominate(_s, _p, eligible) {
    return Math.random() < 0.5 ? pick(eligible) : null;
  },
  async vote() {
    return Math.random() < 0.5;
  },
  async storytellerSetup(state) {
    const drunkOptions = townsfolkNotInPlay(state);
    const goodSeats = state.players.filter((p) => p.alignment === "good").map((p) => p.seat);
    return {
      drunkSeenRole: state.players.some((p) => p.trueRole === "Drunk")
        ? pick(drunkOptions)
        : null,
      redHerringSeat: pick(goodSeats),
      bluffs: rolesNotInPlay(state).slice(0, 3),
    };
  },
  async falseInfo(_s, _p, kind) {
    if (kind === "chef" || kind === "empath") return { count: Math.floor(Math.random() * 2) };
    if (kind === "fortuneTeller") return { isDemon: Math.random() < 0.5 };
    return {};
  },
  async starpass(_s, candidates) {
    return pick(candidates);
  },
};

// ============ 无头引擎(与 useClocktowerGameLogic.runGameLoop 同一套规则调用) ============

interface GameLog {
  events: string[];
  invariantViolations: string[];
}

async function runHeadlessGame(
  playerCount: number,
  agents: Agents,
  verbose: boolean,
  maxNights = 20
): Promise<{ state: ClocktowerGameState; log: GameLog }> {
  const log: GameLog = { events: [], invariantViolations: [] };
  const ev = (msg: string) => {
    log.events.push(msg);
    if (verbose) console.log(`  ${msg}`);
  };
  const violate = (msg: string) => {
    log.invariantViolations.push(msg);
    console.error(`  !! INVARIANT: ${msg}`);
  };

  const characters: GeneratedCharacter[] = Array.from({ length: playerCount - 1 }, (_, i) => ({
    displayName: `AI${i + 1}`,
    persona: { voiceRules: [], mbti: "INTJ", gender: "male", age: 30 },
  }));
  const modelRefs = [{ provider: "tokendance" as const, model: "deepseek-v4-pro" }];
  const players = setupClocktowerPlayers(characters, 0, "CLI", playerCount, modelRefs);
  // 无头模式:人类座位也当 AI 跑
  players.forEach((p) => {
    (p as { isHuman: boolean }).isHuman = false;
    p.agentProfile = p.agentProfile ?? {
      modelRef: modelRefs[0],
      persona: characters[0].persona,
    };
  });

  let state: ClocktowerGameState = {
    ...createInitialClocktowerState(),
    playerCount,
    players,
    phase: "NIGHT",
    startTime: 0,
  };

  const setup = await agents.storytellerSetup(state);
  state = {
    ...state,
    redHerringSeat: setup.redHerringSeat,
    demonBluffs: setup.bluffs as ClocktowerGameState["demonBluffs"],
    players: state.players.map((p) =>
      p.trueRole === "Drunk" && setup.drunkSeenRole
        ? { ...p, seenRole: setup.drunkSeenRole as ClocktowerPlayer["seenRole"] }
        : p
    ),
  };
  ev(
    `setup: roles=[${state.players.map((p) => `${p.seat + 1}:${p.trueRole}`).join(" ")}] redHerring=${setup.redHerringSeat + 1}`
  );

  const applyKill = (
    seat: number,
    cause: "demon" | "execution",
    successorSeat?: number
  ): boolean => {
    const before = state.players.filter((p) => p.alive).length;
    const r = killPlayer(state, seat, cause, successorSeat);
    state = r.state;
    if (r.died) {
      const after = state.players.filter((p) => p.alive).length;
      if (after !== before - 1) violate(`kill changed alive by ${before - after}`);
    }
    // 不变量:恒有且仅有一个存活 Imp,除非 winner 已判
    const imps = state.players.filter((p) => p.alive && p.trueRole === "Imp").length;
    if (!state.winner && imps !== 1) violate(`living imps = ${imps} with no winner`);
    return !!state.winner;
  };

  while (!state.winner && state.nightCount < maxNights) {
    // ---- NIGHT ----
    state = {
      ...state,
      phase: "NIGHT",
      nightCount: state.nightCount + 1,
      poisonedSeat: null,
      protectedSeat: null,
      diedTonight: [],
    };
    const order: NightStep[] = state.nightCount === 1 ? FIRST_NIGHT_ORDER : OTHER_NIGHT_ORDER;
    for (const step of order) {
      if (state.winner) break;
      const wakers = wakersForStep(state, step);
      for (const player of wakers) {
        if (state.winner) break;
        if (step.kind === "minionInfo" || step.kind === "demonInfo") {
          state = addPrivateInfo(state, player.seat, step.kind, "(info)");
          continue;
        }
        const malfunctioning = isMalfunctioning(state, player);
        switch (step.role) {
          case "Poisoner": {
            const living = livingPlayers(state).map((p) => p.seat);
            const [t] = await agents.nightTargets(state, player, "poisoner", living, 1);
            if (!malfunctioning && t !== undefined) state = { ...state, poisonedSeat: t };
            break;
          }
          case "Monk": {
            const valid = livingPlayers(state)
              .map((p) => p.seat)
              .filter((s) => s !== player.seat);
            const [t] = await agents.nightTargets(state, player, "monk", valid, 1);
            if (!malfunctioning && t !== undefined) state = { ...state, protectedSeat: t };
            break;
          }
          case "Imp": {
            const living = livingPlayers(state).map((p) => p.seat);
            const [target] = await agents.nightTargets(state, player, "imp", living, 1);
            if (target === undefined) break;
            const victim = state.players.find((p) => p.seat === target)!;
            if (target === player.seat) {
              const minions = state.players.filter(
                (p) => p.alive && MINION_ROLES.includes(p.trueRole)
              );
              let successor: number | undefined;
              if (minions.length > 0) {
                successor = await agents.starpass(state, minions.map((m) => m.seat));
              }
              ev(`N${state.nightCount}: imp starpass → seat${(successor ?? -1) + 1}`);
              if (applyKill(target, "demon", successor)) break;
              state = { ...state, diedTonight: [...state.diedTonight, target] };
              break;
            }
            const protectedNow = state.protectedSeat === target;
            const soldierSafe =
              victim.trueRole === "Soldier" && !isMalfunctioning(state, victim);
            if (protectedNow || soldierSafe) {
              ev(`N${state.nightCount}: imp kill seat${target + 1} blocked`);
              break;
            }
            ev(`N${state.nightCount}: imp kills seat${target + 1}`);
            if (applyKill(target, "demon")) break;
            state = { ...state, diedTonight: [...state.diedTonight, target] };
            break;
          }
          case "Washerwoman": {
            if (malfunctioning) await agents.falseInfo(state, player, "washerwoman");
            else computeWasherwomanInfo(state, player);
            state = addPrivateInfo(state, player.seat, "washerwoman", "(info)");
            break;
          }
          case "Chef": {
            const c = malfunctioning
              ? ((await agents.falseInfo(state, player, "chef")) as { count?: number }).count ?? 0
              : computeChefInfo(state);
            state = addPrivateInfo(state, player.seat, "chef", `pairs=${c}`);
            break;
          }
          case "Empath": {
            const c = malfunctioning
              ? ((await agents.falseInfo(state, player, "empath")) as { count?: number }).count ?? 0
              : computeEmpathInfo(state, player);
            if (![0, 1, 2].includes(c)) violate(`empath count ${c}`);
            state = addPrivateInfo(state, player.seat, "empath", `evil=${c}`);
            break;
          }
          case "FortuneTeller": {
            const living = livingPlayers(state).map((p) => p.seat);
            const targets = await agents.nightTargets(state, player, "fortuneTeller", living, 2);
            if (targets.length < 2) break;
            const isDemon = malfunctioning
              ? ((await agents.falseInfo(state, player, "fortuneTeller")) as { isDemon?: boolean })
                  .isDemon ?? false
              : computeFortuneTellerInfo(state, [targets[0], targets[1]]);
            state = addPrivateInfo(state, player.seat, "fortuneTeller", `demon=${isDemon}`);
            break;
          }
          case "Undertaker": {
            if (state.lastExecuted) {
              computeUndertakerInfo(state);
              state = addPrivateInfo(state, player.seat, "undertaker", "(info)");
            }
            break;
          }
        }
      }
      if (state.winner) break;
    }
    if (state.winner) break;

    // ---- DAY ----
    state = {
      ...state,
      phase: "DAY_DISCUSSION",
      dayCount: state.dayCount + 1,
      nominationHistory: [...state.nominationHistory, ...state.nominationsToday],
      nominationsToday: [],
      onBlockSeat: null,
      onBlockTally: 0,
      lastExecuted: null,
      diedTonight: [],
    };

    // 提名轮
    const nominators = livingPlayers(state).sort((a, b) => a.seat - b.seat);
    for (const nominator of nominators) {
      if (state.winner) break;
      if (!canNominate(state, nominator.seat)) continue;
      const eligible = state.players
        .filter((p) => canBeNominated(state, p.seat))
        .map((p) => p.seat);
      if (eligible.length === 0) break;
      const target = await agents.nominate(state, nominator, eligible);
      if (target === null || !eligible.includes(target)) continue;
      // 不变量:提名合法性
      if (!canNominate(state, nominator.seat)) violate("double nomination by same player");
      if (!canBeNominated(state, target)) violate("nominee nominated twice");

      const voters = [...state.players]
        .sort((a, b) => a.seat - b.seat)
        .filter((p) => p.alive || p.ghostVote);
      const entries: VoteEntry[] = [];
      for (const voter of voters) {
        const v = await agents.vote(state, voter, {
          nominatorSeat: nominator.seat,
          nomineeSeat: target,
        });
        const usedGhostVote = !voter.alive && v;
        if (usedGhostVote) {
          if (!voter.ghostVote) violate(`seat${voter.seat + 1} ghost-voted twice`);
          state = {
            ...state,
            players: state.players.map((p) =>
              p.seat === voter.seat ? { ...p, ghostVote: false } : p
            ),
          };
        }
        entries.push({ seat: voter.seat, vote: v, usedGhostVote });
      }
      const tally = entries.filter((e) => e.vote).length;
      const blockResult = applyVoteToBlock(state, tally, target);
      state = {
        ...state,
        nominationsToday: [
          ...state.nominationsToday,
          {
            day: state.dayCount,
            nominatorSeat: nominator.seat,
            nomineeSeat: target,
            votes: entries,
            tally,
            metThreshold: blockResult.metThreshold,
          },
        ],
        onBlockSeat: blockResult.onBlockSeat,
        onBlockTally: blockResult.onBlockTally,
      };
      ev(
        `D${state.dayCount}: seat${nominator.seat + 1} nominates seat${target + 1}, tally=${tally}/${voteThreshold(state)}, block=${blockResult.onBlockSeat !== null ? blockResult.onBlockSeat + 1 : "-"}`
      );
    }

    // 处决
    if (!state.winner && state.onBlockSeat !== null) {
      const executed = state.players.find((p) => p.seat === state.onBlockSeat)!;
      state = {
        ...state,
        lastExecuted: { seat: executed.seat, role: executed.trueRole },
      };
      ev(`D${state.dayCount}: executed seat${executed.seat + 1} (${executed.trueRole})`);
      if (applyKill(executed.seat, "execution")) break;
    }
  }

  if (!state.winner) {
    log.invariantViolations.push(`game did not finish in ${maxNights} nights`);
  }
  return { state, log };
}

// ============ --sim ============

async function runSim(games: number, playerCount: number | null, verbose: boolean) {
  const results: Record<string, number> = {};
  let violations = 0;
  for (let i = 0; i < games; i++) {
    const n = playerCount ?? pick([5, 6, 7, 8]);
    if (verbose) console.log(`--- game ${i + 1} (${n}p) ---`);
    const { state, log } = await runHeadlessGame(n, randomAgents, verbose);
    const key = `${state.winner ?? "unfinished"}:${state.winReason ?? "-"}`;
    results[key] = (results[key] ?? 0) + 1;
    violations += log.invariantViolations.length;
    // 终局不变量
    try {
      if (state.winner === "good") {
        assert.equal(
          state.players.some((p) => p.alive && p.trueRole === "Imp"),
          false,
          "good won but imp alive"
        );
      }
      if (state.winner === "evil" && state.winReason === "evilOutnumber") {
        assert.ok(state.players.filter((p) => p.alive).length <= 2, "evil outnumber but >2 alive");
      }
      // 配比恒定
      const dist = CLOCKTOWER_DISTRIBUTIONS[state.playerCount];
      assert.equal(state.players.length, dist.townsfolk + dist.outsiders + dist.minions + 1);
      // 鬼票守恒:死人 ghostVote 只能是 bool,活人恒 true
      for (const p of state.players) {
        if (p.alive) assert.equal(p.ghostVote, true, `living seat${p.seat + 1} lost ghost vote`);
      }
    } catch (e) {
      violations++;
      console.error(`  !! FINAL: ${(e as Error).message}`);
    }
  }
  console.log(`\n${games} games:`, results);
  console.log(violations === 0 ? "✓ no invariant violations" : `✗ ${violations} violations`);
  process.exit(violations === 0 ? 0 : 1);
}

// ============ --llm ============

async function runLLM(playerCount: number) {
  // 真 LLM:走 src/game/clocktower 的 actions + storyteller,fetch 已补全到 dev server
  const { generateNightAction, generateNomination, generateClocktowerVote } = await import(
    "@/game/clocktower/actions"
  );
  const { storytellerSetup, storytellerFalseInfo, storytellerStarpass } = await import(
    "@/game/clocktower/storyteller"
  );

  const llmAgents: Agents = {
    async nightTargets(state, player, kind, _valid, _count) {
      return generateNightAction(state, player, kind);
    },
    async nominate(state, player, eligible) {
      const r = await generateNomination(state, player, eligible);
      return r.target;
    },
    async vote(state, voter, nomination) {
      return generateClocktowerVote(state, voter, nomination, []);
    },
    async storytellerSetup(state) {
      const { value } = await storytellerSetup(state);
      return value as unknown as {
        drunkSeenRole: string | null;
        redHerringSeat: number;
        bluffs: string[];
      };
    },
    async falseInfo(state, player, kind) {
      const { value } = await storytellerFalseInfo(
        state,
        player,
        kind as Parameters<typeof storytellerFalseInfo>[2]
      );
      return value;
    },
    async starpass(state) {
      const { value } = await storytellerStarpass(state);
      return value.newImpSeat;
    },
  };

  console.log(`LLM full game (${playerCount}p) via ${BASE_URL} — this is slow, watch the events:`);
  const { state, log } = await runHeadlessGame(playerCount, llmAgents, true, 12);
  console.log(`\nwinner: ${state.winner} (${state.winReason})`);
  console.log(
    log.invariantViolations.length === 0
      ? "✓ no invariant violations"
      : `✗ violations:\n${log.invariantViolations.join("\n")}`
  );
  process.exit(log.invariantViolations.length === 0 ? 0 : 1);
}

// ============ main ============

const args = process.argv.slice(2);
const verbose = args.includes("-v") || args.includes("--verbose");
const playersArg = args.indexOf("--players");
const playerCount = playersArg !== -1 ? Number(args[playersArg + 1]) : null;

const simArg = args.indexOf("--sim");
if (simArg !== -1) {
  const games = Number(args[simArg + 1]) || 100;
  void runSim(games, playerCount, verbose);
} else if (args.includes("--llm")) {
  void runLLM(playerCount ?? 6);
} else {
  console.log("usage: npx tsx scripts/clocktower-cli.ts --sim N [-v] [--players 5..8] | --llm [--players 6]");
  process.exit(1);
}
