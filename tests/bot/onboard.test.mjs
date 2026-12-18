import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { DEFAULT_FEISHU_BOT_MISSION, DEFAULT_FEISHU_BOT_NAME, feishuAssistantPlan } from "../../electron/bot/onboard.mjs";

await test("飞书一条龙：没有飞书 bot 时建一个只读助手（默认名 / 默认职责 / 双通道）", () => {
  const plan = feishuAssistantPlan([], {});
  assert.equal(plan.created, true);
  assert.equal(plan.botName, DEFAULT_FEISHU_BOT_NAME);
  assert.equal(plan.patch.name, DEFAULT_FEISHU_BOT_NAME);
  assert.equal(plan.patch.capability, "read");
  assert.deepEqual(plan.patch.channels, ["local", "feishu"]);
  assert.equal(plan.patch.policy.feishu.enabled, true);
  assert.equal(plan.patch.policy.feishu.chatId, "");
  assert.equal(plan.patch.persona.mission, DEFAULT_FEISHU_BOT_MISSION);

  const named = feishuAssistantPlan([], { botName: "  小Z  " });
  assert.equal(named.botName, "小Z");
  assert.equal(named.patch.name, "小Z");
});

await test("飞书一条龙：已有飞书 bot 时复用，补通道 / 开关但保留原人格与绑定会话", () => {
  const existing = {
    id: "b1", name: "我的助手", capability: "work", channels: ["local", "feishu"],
    policy: { maxTurnsPerHour: 3, feishu: { enabled: false, chatId: "oc_keep" } },
    persona: { mission: "原来的职责" },
  };
  const plan = feishuAssistantPlan([existing], { botName: "新名字" });
  assert.equal(plan.created, false);
  assert.equal(plan.patch.id, "b1");
  assert.equal(plan.patch.name, "我的助手", "不靠扫码改名覆盖已有助手");
  assert.equal(plan.patch.capability, undefined, "不改能力档");
  assert.deepEqual(plan.patch.channels, ["local", "feishu"]);
  assert.equal(plan.patch.policy.feishu.enabled, true);
  assert.equal(plan.patch.policy.feishu.chatId, "oc_keep", "已有绑定会话保留");
  assert.equal(plan.patch.policy.maxTurnsPerHour, 3);
  assert.equal(plan.patch.persona, undefined, "不覆盖原人格");

  // 只有旧 local bot 时：新建，不复用无关 bot
  const plain = { id: "b2", name: "飞书助手", channels: ["local"], policy: {} };
  const fresh = feishuAssistantPlan([plain], {});
  assert.equal(fresh.created, true);
  assert.equal(fresh.patch.id, undefined);
});
