/**
 * 外部事件（GitHub PR / CI）作为候选的不变量：
 *
 * 1. 只有「未读 + 未过期」才提；
 * 2. 提过就标 seen —— 否则 30 分钟去重窗口一过，同一条 PR 会在 12 小时里被反复提；
 * 3. 过期事件不再进候选（并会被 tick 顺手清掉）。
 */
import assert from "node:assert/strict";
import { test } from "./_harness.mjs";
import { collectCandidates } from "../../electron/bot/index.mjs";
import { GITHUB_EVENT_TTL, eventRowsFromGh, isFreshEvent } from "../../electron/bot/github.mjs";
import { eventRowsFromLinear, parseLinearJson } from "../../electron/bot/linear.mjs";

const now = Date.now();
const botEvents = (over = {}) => [{ id: "e1", botId: "b1", source: "github", key: "pr:1", title: "PR #1 等你 review", at: now, seen: false, ...over }];

await test("事件候选：未读未过期才提，seen=true 不再提", () => {
  const fresh = collectCandidates({ botEvents: botEvents() }, { now, botId: "b1" });
  assert.equal(fresh.filter((c) => c.kind === "github.pr").length, 1);

  const seen = collectCandidates({ botEvents: botEvents({ seen: true }) }, { now, botId: "b1" });
  assert.equal(seen.filter((c) => c.kind === "github.pr").length, 0);
});

await test("事件候选：过期（>12h）不提；未过期边界仍算新鲜", () => {
  const stale = collectCandidates(
    { botEvents: botEvents({ at: now - GITHUB_EVENT_TTL - 1000 }) },
    { now, botId: "b1" },
  );
  assert.equal(stale.filter((c) => c.kind === "github.pr").length, 0);

  assert.equal(isFreshEvent({ at: now - GITHUB_EVENT_TTL + 1000 }, now), true);
  assert.equal(isFreshEvent({ at: now - GITHUB_EVENT_TTL - 1000 }, now), false);
});

await test("事件候选：CI 与 PR 的分类不同，别的 bot 的事件不串", () => {
  const ci = collectCandidates({ botEvents: [{ ...botEvents()[0], key: "ci:9", id: "e2", title: "CI 失败：build" }] }, { now, botId: "b1" });
  assert.equal(ci.filter((c) => c.kind === "github.ci").length, 1);

  const other = collectCandidates({ botEvents: botEvents({ botId: "b2" }) }, { now, botId: "b1" });
  assert.equal(other.filter((c) => c.kind.startsWith("github")).length, 0);
});

await test("eventRowsFromGh：带凭据的 URL 被拒收，坏数据跳过", () => {
  const rows = eventRowsFromGh({
    botId: "b1",
    prs: [{ number: 3, title: "x", url: "https://user:token@github.com/a/b/pull/3" }, { title: "没有编号" }],
    runs: [{ databaseId: 7, workflowName: "build", displayTitle: "ci", url: "https://github.com/a/b/actions/runs/7" }],
    now,
  });
  assert.equal(rows.length, 2, "没编号的 PR 被跳过");
  assert.equal(rows.find((r) => r.key === "pr:3").url, "", "带凭据的链接拒收（safeLink 返回空串）");
  assert.match(rows.find((r) => r.key === "ci:7").title, /CI 失败/);
});

await test("Linear 事件：identifier 稳定去重、title 带状态、坏 JSON 与 errors 都当空", () => {
  const issues = parseLinearJson(JSON.stringify({
    data: { viewer: { assignedIssues: { nodes: [
      { identifier: "ABC-12", title: "登录页校验", url: "https://linear.app/x/issue/ABC-12", state: { name: "In Progress" } },
      { title: "没有 identifier 的跳过" },
    ] } } },
  }));
  assert.equal(issues.length, 2, "parse 只负责拆 JSON，脏数据在 eventRowsFromLinear 里过滤");

  const rows = eventRowsFromLinear({ botId: "b1", issues, now });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, "linear:ABC-12");
  assert.match(rows[0].title, /Linear ABC-12（In Progress）：登录页校验/);
  assert.equal(rows[0].source, "linear");

  assert.deepEqual(parseLinearJson("not json"), []);
  assert.deepEqual(parseLinearJson(JSON.stringify({ errors: [{ message: "bad key" }] })), []);
});

await test("Linear 事件进候选：kind=linear.issue，且提过标 seen 后不再提", () => {
  const rows = eventRowsFromLinear({
    botId: "b1",
    issues: [{ identifier: "ABC-7", title: "发版检查", state: { name: "Todo" } }],
    now,
  });
  const listed = collectCandidates({ botEvents: rows }, { now, botId: "b1" });
  assert.equal(listed.filter((c) => c.kind === "linear.issue").length, 1);
  assert.ok(listed[0].score >= 0.7, "Linear issue 的分数要够高，否则永远说不上");

  const seen = collectCandidates({ botEvents: rows.map((r) => ({ ...r, seen: true })) }, { now, botId: "b1" });
  assert.equal(seen.filter((c) => c.kind === "linear.issue").length, 0);
});

await test("run.finished：完成的 run 结论里有待确认项才进候选；提过（同 ref）不再提", async () => {
  const { runNeedsConfirmation } = await import("../../electron/bot/index.mjs");
  const base = { id: "r1", todoId: "t1", status: "completed", endedAt: now, result: "实现完成，有两条验收点待确认：A / B" };
  assert.equal(runNeedsConfirmation(base), true);
  assert.equal(runNeedsConfirmation({ ...base, status: "failed" }), false, "失败走 run.failed，不重复走 finished");
  assert.equal(runNeedsConfirmation({ ...base, result: "全都做完了，无风险" }), false);
  assert.equal(runNeedsConfirmation({ ...base, endedAt: 0 }), false);
  const st = { todos: [{ id: "t1", key: "T-1", title: "修登录" }], runs: [base] };
  const hit = collectCandidates(st, { now, botId: "b1" }).filter((c) => c.kind === "run.finished");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].ref, "run:r1");
  assert.match(hit[0].title, /T-1 修登录/);
  const seen = collectCandidates(st, { now, botId: "b1", recentTurns: [{ botId: "b1", createdAt: now - 1000, trigger: { ref: "run:r1" } }] })
    .filter((c) => c.kind === "run.finished");
  assert.equal(seen.length, 0, "同一 run 30 分钟内不重复提");
});

await test("memory.due：到期观察进候选并带 instruction，按 bot 过滤、同 ref 去重", () => {
  const due = [
    { id: "n1", botId: "b1", ref: "memory:note:n1", title: "观察快到期：周报周五发" },
    { id: "n2", botId: "b2", ref: "memory:note:n2", title: "别的 bot 的观察" },
  ];
  const out = collectCandidates({}, { now, botId: "b1", memoryDue: due });
  assert.equal(out.filter((c) => c.kind === "memory.due").length, 1);
  assert.equal(out[0].ref, "memory:note:n1");
  assert.match(out[0].instruction, /确认或丢弃/);
  assert.equal(out[0].score, 0.55);
  const seen = collectCandidates({}, { now, botId: "b1", memoryDue: due, recentTurns: [{ botId: "b1", createdAt: now - 1000, trigger: { ref: "memory:note:n1" } }] });
  assert.equal(seen.filter((c) => c.kind === "memory.due").length, 0);
});
