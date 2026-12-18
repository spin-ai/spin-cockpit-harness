import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { feishuConfigOf, routeFeishuMessage, stripBotMention, withFeishuBinding } from "../../electron/bot/channel.mjs";

const bots = () => [
  { id: "b1", name: "PM · 项目经理", status: "active", channels: ["local", "feishu"], policy: { feishu: { enabled: true, chatId: "" } } },
  { id: "b2", name: "DE-A", status: "active", channels: ["local", "feishu"], policy: { feishu: { enabled: true, chatId: "oc_team" } } },
  { id: "b3", name: "DE-B", status: "active", channels: ["local"], policy: { feishu: { enabled: false } } },
];

await test("飞书通道：单聊只有一个未绑定 bot 时自动绑这个会话；绑定后回到同一会话", () => {
  const list = bots();
  const auto = routeFeishuMessage({ text: "在吗", chatId: "oc_p2p_1", openId: "ou_owner", chatType: "p2p", bots: list });
  assert.equal(auto.targets.length, 1);
  assert.equal(auto.targets[0].botId, "b1");
  assert.equal(auto.targets[0].bind, "oc_p2p_1");
  assert.equal(auto.targets[0].chatId, "oc_p2p_1");

  // 绑上后还是同一个 bot；把 b1 关掉后 b2 的群绑定不影响单聊（别的会话不再乱绑）
  const bound = routeFeishuMessage({ text: "在吗", chatId: "oc_p2p_1", openId: "ou_owner", chatType: "p2p", bots: [
    { ...list[0], policy: { feishu: { enabled: true, chatId: "oc_p2p_1" } } }, list[1],
  ] });
  assert.equal(bound.targets[0].botId, "b1");
  assert.equal(bound.targets[0].bind, false);

  // 多个都未绑定 → 歧义，不乱选
  const ambiguous = routeFeishuMessage({ text: "在吗", chatId: "oc_p2p_2", openId: "ou_owner", chatType: "p2p", bots: [
    list[0], { ...list[1], policy: { feishu: { enabled: true, chatId: "" } } },
  ] });
  assert.deepEqual(ambiguous.targets, []);
  assert.equal(ambiguous.reason, "ambiguous");
});

await test("飞书通道：群里只回被 @ 的成员，且必须绑定到这个群", () => {
  const list = bots();
  const unmentioned = routeFeishuMessage({ text: "大家好", chatId: "oc_team", openId: "ou_owner", chatType: "group", bots: list });
  assert.deepEqual(unmentioned.targets, []);
  assert.equal(unmentioned.reason, "not-mentioned");

  const hit = routeFeishuMessage({ text: "@DE-A 查一下 CI", chatId: "oc_team", openId: "ou_owner", chatType: "group", bots: list });
  assert.equal(hit.targets.length, 1);
  assert.equal(hit.targets[0].botId, "b2");
  assert.equal(hit.targets[0].chatId, "oc_team");

  // @ 到没绑定这个群的 b1：不动（不能把别群绑定的 bot 拉进来）
  const unbound = routeFeishuMessage({ text: "@PM 在吗", chatId: "oc_team", openId: "ou_owner", chatType: "group", bots: list });
  assert.deepEqual(unbound.targets, []);
  assert.equal(unbound.reason, "group-not-bound");

  // 代码块 / 引用里的 @ 不算
  const quoted = routeFeishuMessage({ text: "```\n@DE-A\n```", chatId: "oc_team", openId: "ou_owner", chatType: "group", bots: list });
  assert.deepEqual(quoted.targets, []);
});

await test("飞书通道：@everyone 叫醒绑定到该群的成员；停用 / 未启用 / 未加通道的忽略", () => {
  const list = bots();
  const all = routeFeishuMessage({ text: "@everyone 同步一下", chatId: "oc_team", openId: "ou_owner", chatType: "group", bots: list });
  assert.equal(all.targets.length, 1);
  assert.equal(all.targets[0].botId, "b2", "只有 b2 绑了 oc_team");

  const paused = routeFeishuMessage({ text: "@DE-A hi", chatId: "oc_team", openId: "ou_owner", chatType: "group", bots: [{ ...list[1], status: "paused" }] });
  assert.deepEqual(paused.targets, []);
  const noChannel = routeFeishuMessage({ text: "@DE-B hi", chatId: "oc_team", openId: "ou_owner", chatType: "group", bots: [{ ...list[2], status: "active" }] });
  assert.deepEqual(noChannel.targets, [], "channels 不含 feishu 不算启用");
});

await test("飞书通道：绑定写回形状 / 去掉 @ 前缀", () => {
  const bound = withFeishuBinding({ policy: { maxTurnsPerHour: 3 }, channels: ["local"] }, "oc_team");
  assert.equal(bound.policy.feishu.enabled, true);
  assert.equal(bound.policy.feishu.chatId, "oc_team");
  assert.equal(bound.policy.maxTurnsPerHour, 3);
  assert.deepEqual(bound.channels.sort(), ["feishu", "local"]);
  assert.equal(feishuConfigOf({ channels: ["feishu"], policy: { feishu: { enabled: true, chatId: "oc_team" } } }).chatId, "oc_team");

  assert.equal(stripBotMention("@DE-A 查一下 CI", { name: "DE-A" }), "查一下 CI");
  assert.equal(stripBotMention("@PM · 项目经理 今天有什么", { name: "PM · 项目经理" }), "今天有什么");
  assert.equal(stripBotMention("@DE-A", { name: "DE-A" }), "@DE-A", "只剩 @ 时保留原文，别发空消息");
});
