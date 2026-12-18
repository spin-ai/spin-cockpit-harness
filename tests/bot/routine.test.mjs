import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOUR, MIN, NOON, at, bot, makeBot, test } from "./_harness.mjs";
import { buildSystemPrompt, collectBotData, collectCandidates, createBots, dropBotData, gatesFor, quietActive, scoreCandidate, DEFAULT_POLICY } from "../../electron/bot/index.mjs";
import { parseSseDelta } from "../../electron/knowledge/ark.mjs";
import { createMemory } from "../../electron/memory/index.mjs";
import { hasSecret, redactSecrets } from "../../electron/redact.mjs";
import { similarity, suppressionReason } from "../../electron/bot/guard.mjs";
import { NOTIFY_MAX_CHARS, notifyDecision } from "../../electron/bot/notify.mjs";
import { WAIT_LIMIT_MS, describeRoutine, nextRunAt, normalizeRoutine, routineDue, todayAt } from "../../electron/bot/routine.mjs";

// 日程：判定、真的开口、落点（alongside / in-chat）

await test("日程：每天到点 / 未到点 / 今天已跑；间隔；变化才跑先建基线", () => {
  const noon = at(12).getTime();
  const daily = normalizeRoutine({ kind: "daily", atHour: 9, name: "早报" });
  assert.equal(routineDue(daily, { now: noon }).due, true);
  assert.equal(routineDue(daily, { now: at(8, 30).getTime() }).due, false);
  assert.equal(routineDue({ ...daily, lastFiredAt: todayAt(9, noon) + 1 }, { now: noon }).due, false);

  const every = normalizeRoutine({ kind: "every", everyMs: 30 * 60 * 1000, lastFiredAt: noon - 10 * 60 * 1000 });
  assert.equal(routineDue(every, { now: noon }).due, false);
  assert.equal(routineDue({ ...every, lastFiredAt: noon - 40 * 60 * 1000 }, { now: noon }).due, true);

  const watch = normalizeRoutine({ kind: "watch", watch: { kind: "file", path: "/tmp/x" } });
  const first = routineDue(watch, { now: noon, probe: () => ({ hash: "h1" }) });
  assert.equal(first.due, false);
  assert.equal(first.baseline, true, "第一次只建基线，不该立刻跑");
  const same = routineDue({ ...watch, lastHash: "h1" }, { now: noon, probe: () => ({ hash: "h1" }) });
  assert.equal(same.due, false);
  const changed = routineDue({ ...watch, lastHash: "h1" }, { now: noon, probe: () => ({ hash: "h2" }) });
  assert.equal(changed.due, true);
  assert.equal(describeRoutine(daily), "每天 09:00");
  assert.ok(nextRunAt({ ...daily, atHour: 20 }, noon) > noon);
});

await test("建日程时今天的点已经过了：不补跑，从明天开始", () => {
  const evening = at(22).getTime();
  const created = normalizeRoutine({ kind: "daily", atHour: 9, name: "早报", createdAt: evening });
  const verdict = routineDue(created, { now: evening + 60_000 });
  assert.equal(verdict.due, false, "22:00 建的 9:00 日程不能当场补跑");
  assert.match(verdict.reason, /从明天开始|建日程/);
  assert.equal(routineDue(created, { now: at(9, 1).getTime() + 24 * 3600_000 }).due, true, "第二天 9:01 要跑");
  assert.equal(nextRunAt(created, evening + 60_000), todayAt(9, evening) + 24 * 3600_000, "UI 上的「下次」要说明天 9 点");
});

await test("日程真的会替 bot 开口，并记账 lastFiredAt", async () => {
  const rtStore = { state: { bots: [], botTurns: [], routines: [], todos: [] }, persist() {} };
  const rtBots = createBots({
    store: rtStore,
    now: () => at(12).getTime(),
    memory: () => ({ inject: () => ({ items: [], markdown: "" }), usage: () => ({ ratio: 0, chars: 0, budget: 2400, entries: 0, notes: 0, dropped: 0 }) }),
    chat: async () => ({ text: "今天有两项待确认。", usage: { totalTokens: 11 } }),
    probeWatch: () => ({ hash: "h1" }),
    key: () => "k",
  });
  const b = makeBot(rtBots);
  rtBots.saveRoutine({ botId: b.id, kind: "daily", atHour: 9, name: "早报", createdAt: at(8).getTime() });
  const turns = await rtBots.tick({ botId: b.id });
  const turn = turns.at(-1);
  assert.equal(turn.trigger.kind, "routine");
  assert.match(turn.reply, /待确认|早报/);
  assert.ok(rtStore.state.routines[0].lastFiredAt > 0, "跑过要记账，否则同一小时内会重复跑");
  const again = rtBots.routineStatus(b.id)[0];
  assert.equal(again.due, false);
});

await test("once：到点跑一次，跑过就不再跑；prompt 跟着日程走", () => {
  const now = at(12).getTime();
  const once = normalizeRoutine({ kind: "once", onceAt: now + HOUR, name: "提醒", prompt: "提醒我打电话" });
  assert.equal(once.prompt, "提醒我打电话");
  assert.equal(routineDue(once, { now }).due, false);
  assert.equal(routineDue(once, { now: now + HOUR }).due, true);
  assert.equal(routineDue({ ...once, lastFiredAt: now + HOUR + 1 }, { now: now + HOUR + 2 }).due, false);
  assert.match(describeRoutine(once), /^一次 · /);
  assert.equal(nextRunAt({ ...once, lastFiredAt: now + HOUR + 1 }), null);
});

await test("日程到点把 prompt 交给模型，而不是只念名字", async () => {
  let seen = "";
  const st = { state: { bots: [], botTurns: [], routines: [], todos: [] }, persist() {} };
  const b = createBots({
    store: st,
    now: () => at(12).getTime(),
    memory: () => ({ inject: () => ({ items: [], markdown: "" }), usage: () => ({ ratio: 0, chars: 0, budget: 8000, entries: 0, notes: 0, dropped: 0 }) }),
    chat: async (messages) => { seen = messages.at(-1).content; return { text: "早报：两项待确认。" }; },
    key: () => "k",
  });
  const bot = makeBot(b);
  b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "早报", prompt: "汇总今天的待确认任务", createdAt: at(8).getTime() });
  await b.tick({ botId: bot.id });
  assert.match(seen, /这次要做的：汇总今天的待确认任务/);
});

function routineBots(extra = {}) {
  const st = { state: { bots: [], botTurns: [], routines: [], todos: [] }, persist() {}, ...extra };
  const b = createBots({
    store: st,
    now: () => at(12).getTime(),
    memory: () => ({ inject: () => ({ items: [], markdown: "" }), usage: () => ({ ratio: 0, chars: 0, budget: 2400, entries: 0, notes: 0, dropped: 0 }) }),
    chat: async () => ({ text: "到点了，汇报一下。", usage: { totalTokens: 5 } }),
    chatStream: async () => ({ text: "嗯", usage: {} }),
    key: () => "k",
  });
  const bot = makeBot(b);
  return { st, b, bot };
}

await test("alongside：到点就跑，不等上一轮", async () => {
  const { st, b, bot } = routineBots();
  // 刚说过话（10 秒前）
  st.state.botTurns.push({ id: "x", botId: bot.id, decision: "answered", reply: "刚说完", trigger: {}, createdAt: at(12).getTime() - 10_000 });
  b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "早报", mode: "alongside", createdAt: at(8).getTime() });
  const turns = await b.tick({ botId: bot.id });
  assert.equal(turns.at(-1).trigger.kind, "routine", "alongside 不该等");
});

await test("in-chat：忙的时候先等，等满 5 分钟就并进去", async () => {
  const { st, b, bot } = routineBots();
  st.state.botTurns.push({ id: "x", botId: bot.id, decision: "answered", reply: "刚说完", trigger: {}, createdAt: at(12).getTime() - 10_000 });
  const rt = b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "跟进", mode: "in-chat", createdAt: at(8).getTime() });
  const first = await b.tick({ botId: bot.id });
  assert.equal(first.length, 0, "忙的时候这一轮不该开口");
  assert.ok(st.state.routines.find((r) => r.id === rt.id).waitingSince > 0, "要记下开始等的时间");

  // 把"开始等"的时间往前拨到 5 分钟以前：应该让给它
  st.state.routines.find((r) => r.id === rt.id).waitingSince = at(12).getTime() - WAIT_LIMIT_MS - 1000;
  const second = await b.tick({ botId: bot.id });
  assert.equal(second.at(-1)?.trigger.kind, "routine", "等满 5 分钟就该并进去");
});

await test("in-chat：空着就立刻跑，不用等", async () => {
  const { b, bot } = routineBots();
  b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "跟进", mode: "in-chat", createdAt: at(8).getTime() });
  const turns = await b.tick({ botId: bot.id });
  assert.equal(turns.at(-1).trigger.kind, "routine");
});

await test("日程运行历史：开口记 fired（带 turnId），沉默记 quiet，可按日程查并限制条数", async () => {
  const { st, b, bot } = routineBots();
  const rt = b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "早报", createdAt: at(8).getTime() });
  const turn = (await b.tick({ botId: bot.id })).at(-1);
  const runs = b.routineRuns(bot.id, rt.id, 10);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].outcome, "fired");
  assert.equal(runs[0].turnId, turn.id);
  assert.ok(runs[0].at > 0);
  assert.equal(b.routineStatus(bot.id)[0].lastRun?.outcome, "fired", "列表直接带最近一次结果，UI 不用再查一次");

  // 第二次（每 N 分钟 / 重置 lastFiredAt 后再跑）排在新到旧的前面
  b.saveRoutine({ id: rt.id, botId: bot.id, lastFiredAt: 0 });
  await b.tick({ botId: bot.id });
  const two = b.routineRuns(bot.id, rt.id, 10);
  assert.equal(two.length, 2, "同一日程的两次运行都要留");
  assert.ok(two[0].at >= two[1].at, "新到旧");
  assert.equal(b.routineRuns(bot.id, rt.id, 1).length, 1, "limit 生效");
  assert.ok(st.state.routineRuns.length >= 2, "落在 state 上（会随 persist 落库）");

  // quiet：跑过了但判断不必说，也要留一条，且推进 lastFiredAt
  const st2 = { state: { bots: [], botTurns: [], routines: [], todos: [] }, persist() {} };
  const b2 = createBots({
    store: st2,
    now: () => at(12).getTime(),
    memory: () => ({ inject: () => ({ items: [], markdown: "" }), usage: () => ({ ratio: 0, chars: 0, budget: 2400, entries: 0, notes: 0, dropped: 0 }) }),
    chat: async () => ({ text: "**NO_REPLY**" }),
    key: () => "k",
  });
  const bot2 = makeBot(b2);
  const rt2 = b2.saveRoutine({ botId: bot2.id, kind: "daily", atHour: 9, name: "早报", createdAt: at(8).getTime() });
  const q = (await b2.tick({ botId: bot2.id })).at(-1);
  assert.equal(q.decision, "quiet");
  const qRun = b2.routineRuns(bot2.id, rt2.id, 5)[0];
  assert.equal(qRun.outcome, "quiet");
  assert.match(qRun.reason, /NO_REPLY/);
  assert.ok(routineStatusOf(b2, bot2.id, rt2.id).lastFiredAt > 0, "quiet 也算跑过，不能每分钟重问模型");
});

function routineStatusOf(b, botId, routineId) {
  return b.routineStatus(botId).find((r) => r.id === routineId);
}

await test("日程运行历史：闸门跳过 / 模型失败都有原因，且同一原因 30 分钟内不刷屏", async () => {
  const { b, bot } = routineBots();
  const rt = b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "早报", createdAt: at(8).getTime() });
  b.setStatus(bot.id, { mutedUntil: at(13).getTime() });
  await b.tick({ botId: bot.id });
  await b.tick({ botId: bot.id });
  const blocked = b.routineRuns(bot.id, rt.id, 10);
  assert.equal(blocked.length, 1, "静音中 tick 两次只记一条");
  assert.equal(blocked[0].outcome, "skipped");
  assert.match(blocked[0].reason, /静音/);
  assert.equal(routineStatusOf(b, bot.id, rt.id).lastFiredAt, 0, "被跳过不能推进窗口");

  // 模型调用失败：failed + 原因，窗口不推进（下一轮还能重试）
  const st = { state: { bots: [], botTurns: [], routines: [], todos: [] }, persist() {} };
  const b2 = createBots({
    store: st,
    now: () => at(12).getTime(),
    memory: () => ({ inject: () => ({ items: [], markdown: "" }), usage: () => ({ ratio: 0, chars: 0, budget: 2400, entries: 0, notes: 0, dropped: 0 }) }),
    chat: async () => { throw new Error("网关 500 boom"); },
    key: () => "k",
  });
  const bot2 = makeBot(b2);
  const rt2 = b2.saveRoutine({ botId: bot2.id, kind: "daily", atHour: 9, name: "早报", createdAt: at(8).getTime() });
  await b2.tick({ botId: bot2.id });
  const failed = b2.routineRuns(bot2.id, rt2.id, 5)[0];
  assert.equal(failed.outcome, "failed");
  assert.match(failed.reason, /网关 500 boom/);
  assert.equal(routineStatusOf(b2, bot2.id, rt2.id).lastFiredAt, 0);
});

await test("日程运行历史：删日程 / 删 bot 一起清掉，不留孤儿", async () => {
  const { st, b, bot } = routineBots();
  const rt = b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "早报", createdAt: at(8).getTime() });
  await b.tick({ botId: bot.id });
  assert.equal(b.routineRuns(bot.id, rt.id).length, 1);
  b.removeRoutine(rt.id);
  assert.equal(b.routineRuns(bot.id).length, 0, "删日程要连历史一起删");

  await b.tick({ botId: bot.id }); // 没有日程了，不产生历史
  const rt2 = b.saveRoutine({ botId: bot.id, kind: "daily", atHour: 9, name: "日报", createdAt: at(8).getTime() });
  await b.tick({ botId: bot.id });
  assert.equal(b.routineRuns(bot.id, rt2.id).length, 1);
  const data = collectBotData(st.state, new Set([bot.id]));
  assert.equal(data.routineRuns.length, 1, "collectBotData 要收上日程历史（删除可撤销）");
  dropBotData(st.state, new Set([bot.id]), data);
  assert.equal((st.state.routineRuns || []).length, 0, "dropBotData 要摘干净");
});
