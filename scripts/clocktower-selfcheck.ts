import assert from "node:assert";
import {
  CLOCKTOWER_DISTRIBUTIONS, FIRST_NIGHT_ORDER, OTHER_NIGHT_ORDER,
  clocktowerAlignmentOf,
} from "@/types/clocktower";
import {
  createInitialClocktowerState, drawRoleBag, setupClocktowerPlayers,
  voteThreshold, applyVoteToBlock, canNominate, canBeNominated,
  killPlayer, wakersForStep, computeChefInfo, computeEmpathInfo,
  computeFortuneTellerInfo, isMalfunctioning, townsfolkNotInPlay,
} from "@/game/clocktower/rules";
import type { ClocktowerGameState, ClocktowerRole } from "@/types/clocktower";

// 配比
for (const [n, d] of Object.entries(CLOCKTOWER_DISTRIBUTIONS)) {
  const total = d.townsfolk + d.outsiders + d.minions + 1;
  assert.equal(total, Number(n), `distribution ${n}`);
}
// 抽袋:数量与恶方数
for (const n of [5, 6, 7, 8]) {
  const bag = drawRoleBag(n);
  assert.equal(bag.length, n);
  const evil = bag.filter((r) => clocktowerAlignmentOf(r) === "evil");
  assert.equal(evil.length, 2, `evil count at ${n}p (1 minion + imp)`);
  assert.equal(bag.filter((r) => r === "Imp").length, 1);
}
// setup:强制角色 + 酒鬼占位
const mkChar = (i: number) => ({ displayName: `AI${i}`, persona: { voiceRules: [], mbti: "INTJ", gender: "male" as const, age: 30 } });
const chars = Array.from({ length: 5 }, (_, i) => mkChar(i));
const modelRefs = [{ provider: "zenmux" as const, model: "test" }];
const forced: ClocktowerRole[] = ["FortuneTeller", "Empath", "Drunk", "Soldier", "Poisoner", "Imp"];
const players = setupClocktowerPlayers(chars, 0, "Me", 6, modelRefs, undefined, forced);
assert.equal(players.length, 6);
assert.equal(players[2].trueRole, "Drunk");
assert.equal(players[2].alignment, "good");
assert.equal(players[4].alignment, "evil");

function mkState(): ClocktowerGameState {
  return { ...createInitialClocktowerState(), playerCount: 6, players: players.map(p => ({...p, alive: true})) };
}

// 酒鬼以 seenRole 醒 + 失效判定
{
  const st = mkState();
  st.players[2].seenRole = "Monk";
  const wakers = wakersForStep(st, { kind: "roleAction", role: "Monk" });
  assert.deepEqual(wakers.map(w => w.seat), [2]);
  assert.equal(isMalfunctioning(st, st.players[2]), true);
  assert.equal(isMalfunctioning(st, st.players[1]), false);
  st.poisonedSeat = 1;
  assert.equal(isMalfunctioning(st, st.players[1]), true);
}
// 投票门槛与上台
{
  const st = mkState();
  assert.equal(voteThreshold(st), 3);
  let r = applyVoteToBlock(st, 2, 3);
  assert.equal(r.onBlockSeat, null);
  r = applyVoteToBlock(st, 3, 3);
  assert.equal(r.onBlockSeat, 3);
  const st2 = { ...st, onBlockSeat: 3, onBlockTally: 3 };
  r = applyVoteToBlock(st2, 3, 4);
  assert.equal(r.onBlockSeat, null); // 平最高清台
  r = applyVoteToBlock({ ...st2 }, 4, 4);
  assert.equal(r.onBlockSeat, 4);
}
// 限提一次/限被提一次
{
  const st = mkState();
  st.nominationsToday = [{ day: 1, nominatorSeat: 0, nomineeSeat: 3, votes: [], tally: 0, metThreshold: false }];
  assert.equal(canNominate(st, 0), false);
  assert.equal(canNominate(st, 1), true);
  assert.equal(canBeNominated(st, 3), false);
  assert.equal(canBeNominated(st, 4), true);
}
// killPlayer:处决小恶魔 → 好人胜(无红衣女郎)
{
  const st = mkState();
  const r = killPlayer(st, 5, "execution");
  assert.equal(r.winner, "good");
  assert.equal(r.state.winReason, "demonKilled");
}
// killPlayer 幂等
{
  const st = mkState();
  st.players[1].alive = false;
  const r = killPlayer(st, 1, "demon");
  assert.equal(r.died, false);
}
// 红衣女郎接任(6 活 ≥5)
{
  const st = mkState();
  st.players[4].trueRole = "ScarletWoman"; st.players[4].seenRole = "ScarletWoman";
  const r = killPlayer(st, 5, "execution");
  assert.equal(r.scarletPromotedSeat, 4);
  assert.equal(r.state.players[4].trueRole, "Imp");
  assert.equal(r.state.winner, null);
}
// 红衣女郎不接任(4 活 <5)→ 好人胜
{
  const st = mkState();
  st.players[4].trueRole = "ScarletWoman"; st.players[4].seenRole = "ScarletWoman";
  st.players[1].alive = false; st.players[2].alive = false;
  const r = killPlayer(st, 5, "execution");
  assert.equal(r.winner, "good");
}
// 恶方碾压
{
  const st = mkState();
  st.players[1].alive = false; st.players[2].alive = false; st.players[3].alive = false;
  const r = killPlayer(st, 0, "demon");
  assert.equal(r.winner, "evil");
  assert.equal(r.winReason, "evilOutnumber");
}
// 共情者(本局无隐士,registersEvil 无随机)
{
  const st = mkState();
  assert.equal(computeEmpathInfo(st, st.players[1]), 0); // 邻 0,2 都好
  assert.equal(computeEmpathInfo(st, st.players[3]), 1); // 邻 2好,4恶
}
// 厨师:4-5 一对
{
  const st = mkState();
  assert.equal(computeChefInfo(st), 1);
}
// 占卜师
{
  const st = mkState();
  st.redHerringSeat = 1;
  assert.equal(computeFortuneTellerInfo(st, [1, 2]), true);
  assert.equal(computeFortuneTellerInfo(st, [5, 0]), true);
  assert.equal(computeFortuneTellerInfo(st, [2, 3]), false);
}
// 夜序表
assert.equal(FIRST_NIGHT_ORDER.length, 7);
assert.equal(OTHER_NIGHT_ORDER.length, 6);
assert.equal(FIRST_NIGHT_ORDER.some(s => s.kind === "roleAction" && s.role === "Imp"), false);
assert.equal(OTHER_NIGHT_ORDER.some(s => s.kind === "roleAction" && s.role === "Imp"), true);
// 酒鬼替身池
{
  const st = mkState();
  assert.deepEqual(townsfolkNotInPlay(st).sort(), ["Chef", "Monk", "Undertaker", "Washerwoman"].sort());
}
console.log("all clocktower rule checks passed");

// 星传:successorSeat 指定继任者(即使红衣女郎条件也满足)
{
  const st = mkState(); // seat4=Poisoner, seat5=Imp
  const r = killPlayer(st, 5, "demon", 4);
  assert.equal(r.scarletPromotedSeat, 4);
  assert.equal(r.state.players[4].trueRole, "Imp");
  assert.equal(r.state.winner, null);
}
// 星传:继任者已死 → 回退默认逻辑(无红衣女郎 → 好人胜)
{
  const st = mkState();
  st.players[4].alive = false;
  const r = killPlayer(st, 5, "demon", 4);
  assert.equal(r.winner, "good");
}
console.log("starpass checks passed");
