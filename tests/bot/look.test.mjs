/**
 * 只读自查（look-around）的不变量：
 *
 * 1. 默认关：定时自查会消耗额度，要人显式打开；
 * 2. 间隔与每日上限夹在合法区间（15 分钟 ~ 24 小时 / 1 ~ 24 次）；
 * 3. 跨天计数重置，否则"昨天用完了今天也不跑"；
 * 4. 正在回上一条时不插队；
 * 5. 指令里必须写清"只读 + 没异常回 NO_REPLY"，否则会变成复述清单。
 */
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import {
  LOOK_DEFAULTS, dayKeyOf, lookDue, lookFound, lookPrompt, lookSummary, markLooked, normalizeLook,
} from "../../electron/bot/look.mjs";

const MIN = 60 * 1000;

await test("look 配置：坏值回落默认，间隔与上限夹紧", () => {
  const empty = normalizeLook(undefined);
  assert.equal(empty.enabled, false);
  assert.equal(empty.everyMinutes, LOOK_DEFAULTS.everyMinutes);
  assert.equal(empty.maxPerDay, LOOK_DEFAULTS.maxPerDay);

  assert.equal(normalizeLook({ everyMinutes: 1 }).everyMinutes, 15);
  assert.equal(normalizeLook({ everyMinutes: 99999 }).everyMinutes, 1440);
  assert.equal(normalizeLook({ maxPerDay: 0 }).maxPerDay, 1);
  assert.equal(normalizeLook({ maxPerDay: 999 }).maxPerDay, 24);

  // 运行状态要保留（记账用的 lastAt / countToday / lastSeen）
  const kept = normalizeLook({ enabled: true, lastAt: 123, countToday: 2, lastSeen: { a: 1 } });
  assert.equal(kept.lastAt, 123);
  assert.equal(kept.countToday, 2);
  assert.deepEqual(kept.lastSeen, { a: 1 });
});

await test("look 节奏：没开不跑 / 间隔没到不跑并说差几分钟 / 到了就跑", () => {
  const now = Date.now();
  assert.equal(lookDue({ lookAround: { enabled: false } }, { now }).due, false);

  const waiting = lookDue({ lookAround: { enabled: true, everyMinutes: 60, lastAt: now - 10 * MIN } }, { now });
  assert.equal(waiting.due, false);
  assert.match(waiting.reason, /还差 50 分钟/);

  assert.equal(lookDue({ lookAround: { enabled: true, everyMinutes: 60, lastAt: now - 61 * MIN } }, { now }).due, true);
});

await test("look 上限：今日用完不跑，跨天重置", () => {
  const now = Date.now();
  const spent = lookDue({ lookAround: { enabled: true, maxPerDay: 2, dayKey: dayKeyOf(now), countToday: 2, lastAt: 0 } }, { now });
  assert.equal(spent.due, false);
  assert.match(spent.reason, /2\/2/);

  const nextDay = lookDue({ lookAround: { enabled: true, maxPerDay: 2, dayKey: "1970-01-01", countToday: 2, lastAt: 0 } }, { now });
  assert.equal(nextDay.due, true);
});

await test("look 不插队：正在回上一条时不跑", () => {
  const now = Date.now();
  assert.equal(lookDue({ lookAround: { enabled: true, everyMinutes: 15, lastAt: 0 } }, { now, busy: true }).due, false);
});

await test("look 记账：次数 +1、时间更新、跨天归 1", () => {
  const now = Date.now();
  const first = markLooked({ lookAround: { enabled: true } }, { now, found: true });
  assert.equal(first.countToday, 1);
  assert.equal(first.lastAt, now);
  assert.equal(first.lastFound, true);

  const again = markLooked({ lookAround: first }, { now: now + 1000 });
  assert.equal(again.countToday, 2);

  const tomorrow = markLooked({ lookAround: again }, { now: now + 26 * 60 * MIN });
  assert.equal(tomorrow.countToday, 1);
});

await test("look 指令：带工作区 / 台账 / 失败运行，并要求只读与 NO_REPLY", () => {
  const text = lookPrompt({
    bot: { name: "小甲" },
    workspaces: [{ title: "harness", branch: "feat/x" }],
    items: [{ status: "waiting", title: "等 CI", waitingOn: "CI" }],
    runs: [{ key: "#1", title: "构建", status: "failed", error: "exit 1" }],
  });
  assert.match(text, /只读自查/);
  assert.match(text, /harness（分支 feat\/x）/);
  assert.match(text, /\[waiting\] 等 CI/);
  assert.match(text, /exit 1/);
  assert.match(text, /NO_REPLY/);
  assert.match(text, /不要改任何文件/);

  // 空集合也要能生成（不炸，且给的是"没有"而不是空表格）
  const bare = lookPrompt({ bot: { name: "x" } });
  assert.match(bare, /还没有交给你的工作区/);
  assert.match(bare, /台账里没有未结束的活/);
});

await test("look 判定：NO_REPLY / 一切正常 不算发现，摘要取第一句并截断", () => {
  assert.equal(lookFound("NO_REPLY"), false);
  assert.equal(lookFound("一切正常，无需打扰"), false);
  assert.equal(lookFound(""), false);
  assert.equal(lookFound("工作区 harness 有 50 个未提交改动"), true);

  assert.equal(lookSummary("第一句。\n第二句"), "第一句。");
  assert.equal(lookSummary("a".repeat(200)).length, 120);
});
