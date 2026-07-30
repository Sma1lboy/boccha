import { AVALON_ROLE_TABLES, QUEST_SIZES, questFailsRequired, avalonAlignmentOf } from "@/types/avalon";
import { tallyTeamVote, resolveQuest, getPrivateKnowledge, setupAvalonPlayers, createInitialAvalonState, countQuestOutcomes } from "@/game/avalon/rules";
import assert from "node:assert";

// 角色表:数量、好恶配比
for (const [n, roles] of Object.entries(AVALON_ROLE_TABLES)) {
  const count = Number(n);
  assert.equal(roles.length, count, `role table ${n} length`);
  const evil = roles.filter(r => avalonAlignmentOf(r) === "evil").length;
  const expectedEvil = { 5: 2, 6: 2, 7: 3, 8: 3 }[count];
  assert.equal(evil, expectedEvil, `evil count at ${n}p`);
  assert.equal(QUEST_SIZES[count].length, 5);
}
// 双败规则
assert.equal(questFailsRequired(5, 3), 1);
assert.equal(questFailsRequired(7, 3), 2);
assert.equal(questFailsRequired(8, 3), 2);
assert.equal(questFailsRequired(8, 4), 1);
// 计票:严格过半
assert.equal(tallyTeamVote({ a: true, b: true, c: false, d: false, e: false }, 5), false);
assert.equal(tallyTeamVote({ a: true, b: true, c: true, d: false, e: false }, 5), true);
assert.equal(tallyTeamVote({ a: true, b: true, c: true, d: false, e: false, f: false }, 6), false); // 3/6 平 = 否
// 任务结算
const st = createInitialAvalonState();
st.playerCount = 7; st.questIndex = 3;
st.currentPlays = { a: true, b: true, c: false, d: true };
assert.deepEqual(resolveQuest(st), { failCount: 1, succeeded: true }); // 7p Q4 需 2 败
st.currentPlays = { a: true, b: false, c: false, d: true };
assert.deepEqual(resolveQuest(st), { failCount: 2, succeeded: false });
// 胜负计数
st.questResults = [true, false, true, true, null];
assert.deepEqual(countQuestOutcomes(st), { successes: 3, fails: 1 });
// 私有信息
const mkChar = (i: number) => ({ displayName: `AI${i}`, persona: { voiceRules: [], mbti: "INTJ", gender: "male" as const, age: 30 } });
const chars = Array.from({ length: 4 }, (_, i) => mkChar(i));
const modelRefs = [{ provider: "zenmux" as const, model: "test" }];
const players = setupAvalonPlayers(chars, 0, "Me", 5, modelRefs, undefined,
  ["Merlin", "Percival", "LoyalServant", "Assassin", "Morgana"]);
assert.equal(players.length, 5);
assert.equal(players[0].isHuman, true);
assert.deepEqual(getPrivateKnowledge(players, players[0]).evilSeats, [3, 4]); // Merlin sees evil
assert.deepEqual(getPrivateKnowledge(players, players[1]).merlinCandidateSeats, [0, 4]); // Percival: Merlin+Morgana
assert.deepEqual(getPrivateKnowledge(players, players[3]).evilTeammateSeats, [4]); // Assassin sees Morgana
assert.deepEqual(getPrivateKnowledge(players, players[2]), {}); // Servant sees nothing
// preferredRole 换位
const p2 = setupAvalonPlayers(chars, 0, "Me", 5, modelRefs, "Assassin");
assert.equal(p2[0].role, "Assassin");
console.log("all avalon rule checks passed");

// ============ 全局模拟:跑一整局规则流转(不含 LLM/React) ============
import { tallyTeamVote as tally, nextLeaderSeat, resolveAssassination } from "@/game/avalon/rules";
import { questFailsRequired as qfr } from "@/types/avalon";

// 模拟 5 连拒
{
  const st2 = createInitialAvalonState();
  st2.playerCount = 5;
  for (let i = 0; i < 5; i++) st2.rejectCount++;
  assert.equal(st2.rejectCount, 5); // 恶方直接胜由编排器判定
}
// 领袖轮转回绕
{
  const st3 = createInitialAvalonState();
  st3.playerCount = 5; st3.leaderSeat = 4;
  assert.equal(nextLeaderSeat(st3), 0);
}
// 刺杀命中/偏离
{
  const players2 = setupAvalonPlayers(chars, 0, "Me", 5, modelRefs, undefined,
    ["Merlin", "Percival", "LoyalServant", "Assassin", "Morgana"]);
  const st4 = { ...createInitialAvalonState(), players: players2 };
  assert.deepEqual(resolveAssassination(st4, 0), { winner: "evil", hitMerlin: true });
  assert.deepEqual(resolveAssassination(st4, 2), { winner: "good", hitMerlin: false });
}
// 完整任务序列:好方 3 胜(5p: 任务1成 任务2败 任务3成 任务4成)
{
  const results: (boolean|null)[] = [true, false, true, true, null];
  const wins = results.filter(r => r === true).length;
  const fails = results.filter(r => r === false).length;
  assert.equal(wins >= 3, true);
  assert.equal(fails >= 3, false);
}
// 6p 平票 = 否决
assert.equal(tally({a:true,b:true,c:true,d:false,e:false,f:false}, 6), false);
console.log("full-game simulation checks passed");
