/**
 * 本轮「在办什么」摘要（P1-2）：每次现算，不落库。
 *
 * 1. 等你决定 / 在跑 worker / 在办 / 已完成但 PR 没合 都要出现；
 * 2. 「在办但没有任何东西在跑」的 item 要点名（不能假装在等）；
 * 3. 没有在办也要有一行（`[]` 键），且总长 ≤1500 字符；
 * 4. snooze 到点的 needs_you 不算催；
 * 5. 进 compileContext 的 system，并记账 sectionChars.active / activeKey。
 */
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { ACTIVE_WORK_CHARS, activeSummaryLine, activeWorkFor } from "../../electron/bot/active.mjs";
import { compileContext } from "../../electron/bot/index.mjs";

const NOW = new Date(2026, 11, 20, 12).getTime();
const bot = { id: "b1", name: "PM" };

await test("active：没有在办也给一行，key 为 []", () => {
  const res = activeWorkFor({ bot, now: NOW });
  assert.match(res.text, /没有在办（\[\]）/);
  assert.equal(res.key, "[]");
  assert.equal(res.counts.open, 0);
  assert.equal(activeSummaryLine(res.counts), "");
});

await test("active：四类都出现；snooze 的 needs_you 不算", () => {
  const items = [
    { id: "i1", botId: "b1", seq: 1, title: "要合并吗", status: "needs_you", updatedAt: NOW - 1000, snoozeUntil: 0 },
    { id: "i2", botId: "b1", seq: 2, title: "晚点再看", status: "needs_you", updatedAt: NOW - 1000, snoozeUntil: NOW + 3600_000 },
    { id: "i3", botId: "b1", seq: 3, title: "查 CI 为什么红", status: "working", updatedAt: NOW - 2000 },
    { id: "i4", botId: "b1", seq: 4, title: "等 review", status: "waiting", waitingOn: "review", updatedAt: NOW - 2000 },
    { id: "i5", botId: "b1", seq: 5, title: "修登录", status: "done", updatedAt: NOW - 3000 },
    { id: "i6", botId: "b1", seq: 6, title: "补测试", status: "working", updatedAt: NOW - 2000 },
  ];
  const links = [
    { id: "l1", itemId: "i5", kind: "pr", ref: "https://github.com/a/b/pull/1" },
    { id: "l2", itemId: "i6", kind: "dispatch", ref: "t-not-running" },
  ];
  const runs = [{ id: "r1", botId: "b1", todoId: "t1", title: "任务 A", status: "running" }];
  const todos = [{ id: "t1", key: "T-1", title: "任务 A", botId: "b1" }];
  const res = activeWorkFor({ bot, items, links, runs, todos, now: NOW });
  assert.match(res.text, /等你决定（1）：#1 要合并吗/);
  assert.doesNotMatch(res.text, /晚点再看/, "snooze 未到点不该催");
  assert.match(res.text, /在跑的 worker（1）：T-1 任务 A（running）/);
  assert.match(res.text, /#6 补测试 · working · 在办但没有东西在跑/);
  assert.match(res.text, /#4 等 review · waiting · 等 review/);
  assert.match(res.text, /已完成但 PR 还没合（1）：#5 修登录/);
  assert.deepEqual(res.counts, { needsYou: 1, running: 1, open: 3, working: 2, waiting: 1, idle: 1, donePr: 1 });
  assert.match(activeSummaryLine(res.counts), /在办 3 · 在跑 1 · 待你决定 1/);
});

await test("active：有东西在跑的 working item 不点名；总长封顶 1500", () => {
  const items = Array.from({ length: 30 }, (_v, i) => ({
    id: `i${i}`, botId: "b1", seq: i + 1, title: `很长的在办事项 ${"x".repeat(80)} ${i}`, status: "working", updatedAt: NOW,
  }));
  const links = items.map((it, i) => ({ id: `l${i}`, itemId: it.id, kind: "dispatch", ref: `t${i}` }));
  links[0].ref = "t0";
  const todos = items.map((_it, i) => ({ id: `t${i}`, key: `T-${i}`, title: `任务 ${i}`, botId: "b1" }));
  const runs = [{ id: "r0", todoId: "t0", status: "running" }];
  const res = activeWorkFor({ bot, items, links, runs, todos, now: NOW });
  assert.ok(res.text.length <= ACTIVE_WORK_CHARS, `长度 ${res.text.length} 应 ≤ ${ACTIVE_WORK_CHARS}`);
  // 只有 dispatch 指向 t0 的第 1 条在跑；其余 29 条都没东西在跑
  assert.equal(res.counts.idle, 29);
});

await test("active 进上下文：system 带在办段，记 sectionChars.active / activeKey", () => {
  const active = activeWorkFor({
    bot, now: NOW,
    items: [{ id: "i1", botId: "b1", seq: 1, title: "要合并吗", status: "needs_you", updatedAt: NOW }],
  });
  const out = compileContext(bot, "", { proactive: false, active });
  assert.match(out.system, /你手上的活/);
  assert.match(out.system, /等你决定（1）：#1 要合并吗/);
  assert.ok(out.sectionChars.active > 0);
  assert.ok(out.activeKey.length > 0);
});
