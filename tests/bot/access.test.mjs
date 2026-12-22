/**
 * 谁能找它（P1-4）：三档兼容 + 按人授权 members[] + 稳定拒绝码。
 */
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { canBotReach, canEnterGroup, normalizeWhoCanAsk, whoCanAskSummary } from "../../electron/bot/access.mjs";

await test("访问控制：旧字符串与新对象都归一化，members 去重封顶", () => {
  assert.deepEqual(normalizeWhoCanAsk("owner"), { mode: "owner", members: [] });
  assert.deepEqual(normalizeWhoCanAsk("nope"), { mode: "group", members: [] });
  const res = normalizeWhoCanAsk({ mode: "group", members: [" b1 ", "b1", "", "b2"] });
  assert.deepEqual(res, { mode: "group", members: ["b1", "b2"] });
  assert.equal(canEnterGroup({ policy: { whoCanAsk: "owner" } }), false);
  assert.equal(canEnterGroup({ policy: { whoCanAsk: { mode: "group", members: ["b2"] } } }), true);
  assert.match(whoCanAskSummary({ mode: "group", members: ["b1", "b2"] }), /2 个指定机器人/);
});

await test("访问控制：owner / paused / 名单外 / 自己 都有稳定拒绝码", () => {
  const target = { id: "b2", name: "知识", status: "active", policy: { whoCanAsk: { mode: "group", members: ["b1"] } } };
  assert.equal(canBotReach(target, { id: "b1", name: "PM" }).ok, true);
  const denied = canBotReach(target, { id: "b3", name: "DE-A" });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "bot_not_member");
  assert.match(denied.error, /只接受指定成员/);
  assert.equal(canBotReach(target, { id: "b2" }).code, "bot_self");
  assert.equal(canBotReach({ ...target, status: "paused" }, { id: "b1" }).code, "bot_paused");
  const ownerOnly = { id: "b4", name: "私人", status: "active", policy: { whoCanAsk: "owner" } };
  assert.equal(canBotReach(ownerOnly, { id: "b1" }).code, "bot_owner_only");
  assert.equal(canBotReach(ownerOnly, { id: "human", human: true }).ok, true, "主人不受限");
  assert.equal(canBotReach(null, { id: "b1" }).code, "bot_not_found");
});
