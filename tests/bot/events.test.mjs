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
