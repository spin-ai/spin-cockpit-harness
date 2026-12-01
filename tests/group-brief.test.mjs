/**
 * 组会一屏的不变量：
 *
 * 1. 五列都从现成数据算：目标 / 进展 / 风险 / 求助，不要求人再填一遍；
 * 2. 完成率的分母不含草稿 / 已废弃 / 已拒绝（否则永远很低）；
 * 3. 逾期里程碑进风险且标 bad；失败运行 / blocked 事项 / 未派活 / 等验收进风险；
 * 4. 求助只算「真要人拍板」的（待评审 / 待批计划 / 审批 / 台账 needs_you）；
 * 5. 排序：有求助 → 有风险 → 其他，同档按名称稳定。
 */
import assert from "node:assert/strict";

import { briefLine, briefOf, briefProjectIds, runStatusLabel, sortBriefs } from "../src/groupBrief.ts";

const check = (name, fn) => { fn(); console.log(`✓ ${name}`); };
const DAY = 86400000;
const now = Date.UTC(2026, 10, 29, 10, 0, 0);

const makeState = (over = {}) => ({
  projects: [
    { id: "p1", name: "甲项目", status: "in_progress", goal: "三月上线", milestones: [{ id: "m1", name: "封版", date: now - 3 * DAY, status: "doing" }] },
    { id: "p2", name: "乙项目", status: "in_progress", goal: "", milestones: [] },
    { id: "p3", name: "丙项目", status: "planned", goal: "下季度调研", milestones: [] },
  ],
  requirements: [
    { id: "r1", projectId: "p1", level: "us", status: "done", updatedAt: now - 2 * DAY },
    { id: "r2", projectId: "p1", level: "us", status: "in_progress", updatedAt: now - 9 * DAY },
    { id: "r3", projectId: "p1", level: "us", status: "approved" },
    { id: "r4", projectId: "p1", level: "us", status: "verifying" },
    { id: "r5", projectId: "p1", level: "rr", status: "draft" },
  ],
  todos: [{ id: "t1", projectId: "p1" }],
  runs: [{ id: "run1", todoId: "t1", status: "failed", startedAt: now - DAY, endedAt: now - DAY }],
  issues: [{ id: "i1", projectId: "p1", status: "blocked" }],
  approvals: [{ id: "a1", todoId: "t1" }],
  missionPlans: [],
  bots: [{ id: "b1", name: "PM", projectId: "p1" }],
  itemCounts: { b1: { needsYou: 2 } },
  ...over,
});

const state = makeState();
const p1 = briefOf(state, "p1", now);
assert.ok(p1);

check("组会行：目标 / 进展 / 完成率口径", () => {
  assert.equal(p1.goal, "三月上线");
  assert.equal(p1.progress.doneThisWeek, 1, "本周验收通过 1 条");
  assert.equal(p1.progress.inProgress, 1);
  assert.equal(p1.progress.verifying, 1);
  assert.equal(p1.progress.total, 4, "草稿不计入分母");
  assert.equal(p1.ratio, 25, "1/4 已完成");
  assert.equal(p1.progress.lastRun?.status, "failed");
});

check("组会行：风险与求助都要能数出来", () => {
  const labels = p1.risks.map((r) => r.label).join(" | ");
  assert.match(labels, /逾期 3 天/);
  assert.match(labels, /1 次运行失败/);
  assert.match(labels, /1 条事项 blocked/);
  assert.match(labels, /1 条已批准未派活/);
  assert.match(labels, /1 条等验收/);
  assert.ok(p1.risks.find((r) => /逾期/.test(r.label))?.tone === "bad", "逾期是 bad 档");

  const asks = p1.asks.map((a) => `${a.label}:${a.count}`).join(",");
  assert.match(asks, /待批准操作:1/);
  assert.match(asks, /机器人等你决定:2/);
});

check("组会行：没有需求的项目 ratio=0，不炸", () => {
  const p2 = briefOf(state, "p2", now);
  assert.equal(p2.ratio, 0);
  assert.deepEqual(p2.risks, []);
  assert.deepEqual(p2.asks, []);
  assert.equal(briefOf(state, "不存在"), null);
});

check("默认项目集合：有需求 / 任务 / 里程碑的才进；保存过的优先", () => {
  assert.deepEqual(briefProjectIds(state), ["p1"], "只有 p1 有需求/任务/里程碑；p2 p3 不该占组会的位置");
  assert.deepEqual(briefProjectIds(state, ["p3", "p1"]), ["p3", "p1"], "指定过的原样保留（且按项目存在过滤）");
  assert.deepEqual(briefProjectIds(state, ["不存在"]).length >= 1, true, "全都无效时回落默认");
});

check("排序：求助 → 风险 → 其他；一行摘要带关键数字", () => {
  const rows = ["p1", "p2", "p3"].map((id) => briefOf(state, id, now));
  const sorted = sortBriefs(rows);
  assert.equal(sorted[0].projectId, "p1", "有求助的排第一");
  assert.match(briefLine(rows[0]), /需求 1 验收 \/ 1 进行中 \/ 4 总/);
  assert.match(briefLine(rows[0]), /风险与求助 8/, "5 个风险 + 3 个求助（待批准 1 + 台账 2）");
  assert.equal(runStatusLabel("failed"), "失败");
  assert.equal(runStatusLabel("unknown-x"), "unknown-x");
});
