import type { Run, State } from "./types";

/**
 * 组会一屏：多个项目的「项目 / 目标 / 进展 / 风险 / 求助」。
 *
 * 设计口径（都是现成数据，不要求人再填一遍）：
 *  - 目标：project.goal + 下一个未完成里程碑（逾期标出来）
 *  - 进展：本周验收通过的需求 / 进行中 / 总需求 + 最近一次运行
 *  - 风险：逾期里程碑 + 失败运行 + blocked 事项 + 缺口（未派活 / 未验收）
 *  - 求助：需要人拍板的东西（待确认需求 / 待批计划 / 审批 / 台账 needs_you）
 *
 * 纯函数：给 State + 时间，出表格行。单测见 tests/group-brief.test.mjs。
 */

/** 就地展开时列的一行：id + 标题（点它才跳出会议） */
export type BriefItem = { id: string; title: string; kind: string };
export type BriefRisk = { label: string; tone: "warn" | "bad"; items: BriefItem[] };
export type BriefAsk = { label: string; count: number; items: BriefItem[]; hint?: string };

export type BriefRow = {
  projectId: string;
  name: string;
  status: string;
  takers: string[];
  goal: string;
  milestone: { name: string; date: number; overdue: boolean; status: string } | null;
  progress: {
    doneThisWeek: number;
    inProgress: number;
    verifying: number;
    total: number;
    lastRun: { status: string; at: number } | null;
  };
  risks: BriefRisk[];
  asks: BriefAsk[];
  /** 0~100：需求完成率（用需求数算，不看任务，避免"任务多 = 进度好"的错觉） */
  ratio: number;
};

const WEEK = 7 * 86400000;
const DAY = 86400000;

const RUN_STATUS: Record<string, string> = {
  queued: "排队", running: "在跑", waiting_input: "等输入", completed: "完成", failed: "失败", cancelled: "取消", interrupted: "中断",
};

/** 一个项目的组会行 */
export function briefOf(state: State, projectId: string, now = Date.now()): BriefRow | null {
  const project = (state.projects || []).find((p) => p.id === projectId);
  if (!project) return null;

  const reqs = (state.requirements || []).filter((r) => r.projectId === projectId);
  const todos = (state.todos || []).filter((t) => t.projectId === projectId);
  const issues = (state.issues || []).filter((i) => i.projectId === projectId);
  const runs = (state.runs || []).filter((r) => (state.todos || []).some((t) => t.id === r.todoId && t.projectId === projectId));

  const done = reqs.filter((r) => r.status === "done");
  const doneThisWeek = done.filter((r) => (r.updatedAt || 0) >= now - WEEK).length;
  const inProgress = reqs.filter((r) => r.status === "in_progress").length;
  const verifying = reqs.filter((r) => r.status === "verifying").length;
  // 分母只算真正在推进的（草稿 / 已废弃 / 已拒绝不算，否则完成率永远很低）
  const total = reqs.filter((r) => !["draft", "obsolete", "rejected"].includes(r.status)).length;
  const ratio = total ? Math.round((done.length / total) * 100) : 0;

  const lastRunRaw = [...runs].sort((a: Run, b: Run) => (b.endedAt || b.startedAt || 0) - (a.endedAt || a.startedAt || 0))[0] || null;
  const lastRun = lastRunRaw ? { status: lastRunRaw.status, at: lastRunRaw.endedAt || lastRunRaw.startedAt || 0 } : null;

  const milestones = [...(project.milestones || [])].sort((a: { date: number }, b: { date: number }) => a.date - b.date) as Array<{ id?: string; name: string; date: number; status: string }>;
  const next = milestones.find((m) => m.status !== "done") || null;

  const reqItem = (r: { id: string; key?: string; title?: string; level?: string }): BriefItem => ({
    id: r.id, kind: r.level === "us" ? "需求" : "需求", title: `${r.key || ""} ${r.title || ""}`.trim(),
  });
  const risks: BriefRisk[] = [];
  if (next && next.date < now - DAY) {
    const days = Math.max(1, Math.round((now - next.date) / DAY));
    risks.push({ label: `里程碑「${next.name}」逾期 ${days} 天`, tone: "bad", items: [{ id: next.id || next.name, kind: "里程碑", title: next.name }] });
  }
  const failedRuns = runs.filter((r) => r.status === "failed");
  if (failedRuns.length) {
    risks.push({
      label: `${failedRuns.length} 次运行失败`, tone: "warn",
      items: failedRuns.slice(0, 6).map((r) => ({
        id: r.id, kind: "运行",
        title: `${(state.todos || []).find((t) => t.id === r.todoId)?.key || r.id} ${(state.todos || []).find((t) => t.id === r.todoId)?.title || ""}`.trim() || r.id,
      })),
    });
  }
  const blockedIssues = issues.filter((i) => i.status === "blocked");
  if (blockedIssues.length) {
    risks.push({ label: `${blockedIssues.length} 条事项 blocked`, tone: "warn", items: blockedIssues.slice(0, 6).map((i) => ({ id: i.id, kind: "事项", title: `${i.key} ${i.title}`.trim() })) });
  }
  // 缺口与需求页同一口径：交付层已批准但没派活
  const unplannedReqs = reqs.filter((r) => r.level === "us" && r.status === "approved" && !todos.some((t) => t.requirementId === r.id));
  if (unplannedReqs.length) {
    risks.push({ label: `${unplannedReqs.length} 条已批准未派活`, tone: "warn", items: unplannedReqs.slice(0, 6).map(reqItem) });
  }
  const verifyingReqs = reqs.filter((r) => r.status === "verifying");
  if (verifyingReqs.length) {
    risks.push({ label: `${verifyingReqs.length} 条等验收`, tone: "warn", items: verifyingReqs.slice(0, 6).map(reqItem) });
  }

  const asks: BriefAsk[] = [];
  const reviewingReqs = reqs.filter((r) => r.status === "reviewing");
  if (reviewingReqs.length) asks.push({ label: "待评审需求", count: reviewingReqs.length, items: reviewingReqs.slice(0, 6).map(reqItem), hint: "需求页 → 状态筛选「待评审」" });
  const draftPlanRows = (state.missionPlans || []).filter((p) => p.status === "draft" && (state.todos || []).some((t) => t.id === p.missionId && t.projectId === projectId));
  if (draftPlanRows.length) asks.push({
    label: "待批计划", count: draftPlanRows.length,
    items: draftPlanRows.slice(0, 6).map((p) => ({
      id: p.id, kind: "计划",
      title: `${(state.todos || []).find((t) => t.id === p.missionId)?.key || ""} ${(state.todos || []).find((t) => t.id === p.missionId)?.title || "Mission"}`.trim() || p.id,
    })),
    hint: "Mission 计划待确认",
  });
  const approvalRows = (state.approvals || []).filter((a) => (state.todos || []).some((t) => t.id === a.todoId && t.projectId === projectId));
  if (approvalRows.length) asks.push({
    label: "待批准操作", count: approvalRows.length,
    items: approvalRows.slice(0, 6).map((a) => ({ id: a.id, kind: "审批", title: String(a.title || a.description || "待批准").slice(0, 80) })),
    hint: "右下角审批队列",
  });
  // 台账明细要分页拉，State 里只有计数：按「这个项目的 bot」汇总 needsYou
  const botIds = (state.bots || []).filter((b) => b.projectId === projectId).map((b) => b.id);
  const needsYou = botIds.reduce((n, id) => n + (Number(state.itemCounts?.[id]?.needsYou) || 0), 0);
  if (needsYou) asks.push({ label: "机器人等你决定", count: needsYou, items: [], hint: "机器人 → 待办（明细在那边）" });

  return {
    projectId,
    name: project.name,
    status: project.status || "in_progress",
    takers: (state.bots || []).filter((b) => b.projectId === projectId).map((b) => b.name),
    goal: String(project.goal || "").trim(),
    milestone: next ? { name: next.name, date: next.date, overdue: next.date < now - DAY, status: next.status } : null,
    progress: { doneThisWeek, inProgress, verifying, total, lastRun },
    risks,
    asks,
    ratio,
  };
}

/** 组会默认带哪些项目：上次选过的（settings.groupProjects），否则全部有活动的 */
export function briefProjectIds(state: State, saved?: string[] | null): string[] {
  const all = (state.projects || []).map((p: { id: string }) => p.id);
  const kept = (Array.isArray(saved) ? saved : []).filter((id: string) => all.includes(id));
  if (kept.length) return kept;
  // 默认：有需求 / 任务 / 里程碑的项目（空项目不该占组会的位置）
  const active = all.filter((id: string) => {
    const hasReq = (state.requirements || []).some((r: { projectId?: string }) => r.projectId === id);
    const hasTodo = (state.todos || []).some((t: { projectId?: string }) => t.projectId === id);
    const hasMs = (state.projects || []).find((p: { id: string; milestones?: unknown[] }) => p.id === id)?.milestones?.length;
    return hasReq || hasTodo || hasMs;
  });
  return active.length ? active : all;
}

/** 组会行排序：有求助的在前，其次有风险的，再按逾期天数；同档按名称稳定排 */
export function sortBriefs(rows: BriefRow[]): BriefRow[] {
  const weight = (r: BriefRow) => (r.asks.length ? 0 : r.risks.length ? 1 : 2);
  return [...rows].sort((a, b) =>
    weight(a) - weight(b) ||
    b.asks.reduce((n, a2) => n + a2.count, 0) - a.asks.reduce((n, a2) => n + a2.count, 0) ||
    a.name.localeCompare(b.name, "zh"));
}

/** 一句话进度：给投屏 / 导出用（每行压成一行） */
export function briefLine(r: BriefRow): string {
  const parts = [
    r.goal ? "" : "目标未填",
    `需求 ${r.progress.doneThisWeek} 验收 / ${r.progress.inProgress} 进行中 / ${r.progress.total} 总`,
    r.milestone ? `下一里程碑「${r.milestone.name}」${r.milestone.overdue ? "已逾期" : ""}` : "",
    (r.asks.length || r.risks.length)
      ? `风险与求助 ${r.asks.reduce((n, a) => n + a.count, 0) + r.risks.length}`
      : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

export const runStatusLabel = (status: string) => RUN_STATUS[status] || status;

/** 自动值文本（给会议 placeholder 与「恢复自动」用） */
export function autoCellsOf(state: State, projectId: string, now = Date.now()) {
  const brief = briefOf(state, projectId, now);
  if (!brief) return null;
  return {
    goal: [brief.goal || "目标未填", brief.milestone ? `下一里程碑：${brief.milestone.name}${brief.milestone.overdue ? "（逾期）" : ""}` : ""].filter(Boolean).join(" · "),
    progress: `${brief.progress.doneThisWeek} 本周验收 · ${brief.progress.inProgress} 进行中 · ${brief.ratio}% 完成`,
    risks: brief.risks.map((r) => r.label).join("；"),
    asks: brief.asks.map((a) => `${a.label} ${a.count}`).join("；"),
  };
}
