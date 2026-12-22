/**
 * 本轮「在办什么」摘要（P1-2，借 ORCA 的 `bot-active-work.ts`）。
 *
 * 为什么每次现算而不是落库：
 *  - item 关了、run 结束了，下一轮自动消失，不会留一份过期摘要继续骗模型；
 *  - 模型不用重复问「需要我做什么」，也不会把自己昨天派的活忘掉。
 *
 * 口径（照抄的部分）：
 *  - 等你决定的 item（needs_you，snooze 到点前不算）；
 *  - 还在跑的 worker；
 *  - 进行中 / 等外部的 item，**在办但没有任何东西在跑**的要点名让它说清在等什么；
 *  - 已完成但 PR 还没合的 item；
 *  - 硬上限 12 行 / 1500 字符；没有在办也要有一行（`[]` 键），避免每轮重复同一句。
 *
 * 纯函数，不 import electron / fs；tests/bot/active.test.mjs 直接测。
 */

export const ACTIVE_WORK_CHARS = 1500;
export const ACTIVE_WORK_LIMIT = 12;
export const ACTIVE_TITLE_MAX = 60;
export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting_input", "waiting_plan", "waiting_children"];

const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const itemKey = (item) => (item?.seq ? `#${item.seq}` : String(item?.id || ""));
const openStatuses = new Set(["planned", "working", "waiting", "needs_you"]);

/**
 * @param {object} input
 * @param {object} input.bot
 * @param {Array} [input.items]      state.botItems
 * @param {Array} [input.links]      state.botItemLinks
 * @param {Array} [input.runs]       state.runs
 * @param {Array} [input.todos]      state.todos
 * @param {Array} [input.workspaces] state.botWorkspaces（保留给未来按工作区点名的扩展）
 * @param {number} [input.now]
 * @returns {{ text: string, key: string, counts: object, lines: string[] }}
 */
export function activeWorkFor({ bot, items = [], links = [], runs = [], todos = [], workspaces = [], now = Date.now() } = {}) {
  const botId = String(bot?.id || "");
  const mineItems = (Array.isArray(items) ? items : []).filter((i) => i && i.botId === botId);
  const linksOf = (itemId) => (Array.isArray(links) ? links : []).filter((l) => l && l.itemId === itemId);
  const todoById = new Map((Array.isArray(todos) ? todos : []).filter(Boolean).map((t) => [t.id, t]));

  const activeRuns = (Array.isArray(runs) ? runs : []).filter((r) => {
    if (!r || !ACTIVE_RUN_STATUSES.includes(r.status)) return false;
    if (r.botId === botId) return true;
    const todo = r.todoId ? todoById.get(r.todoId) : null;
    return Boolean(todo && todo.botId === botId);
  });
  const activeRunIds = new Set(activeRuns.map((r) => r.id));
  const activeTodoIds = new Set(activeRuns.map((r) => r.todoId).filter(Boolean));

  const liveIds = new Set();
  for (const r of activeRuns) {
    const todo = r.todoId ? todoById.get(r.todoId) : null;
    if (todo) {
      liveIds.add(todo.id);
      if (todo.key) liveIds.add(todo.key);
    }
  }

  const open = mineItems.filter((i) => openStatuses.has(i.status));
  const notSnoozed = (i) => !(Number(i.snoozeUntil) > 0 && Number(i.snoozeUntil) > now);
  const needsYou = open.filter((i) => i.status === "needs_you" && notSnoozed(i));
  const waiting = open.filter((i) => i.status === "waiting" && notSnoozed(i));
  const working = open.filter((i) => i.status === "working");
  const planned = open.filter((i) => i.status === "planned");
  const doneWithPr = mineItems.filter((i) => {
    if (i.status !== "done") return false;
    const ls = linksOf(i.id);
    return ls.some((l) => l.kind === "pr");
  });

  /** 这条 item 现在有没有东西在跑：dispatch 链接指到活跃 todo / run，或（没有链接时）这个 bot 至少有一个活跃 run */
  const hasLiveWork = (item) => {
    const ls = linksOf(item.id);
    const dispatchRefs = ls.filter((l) => l.kind === "dispatch").map((l) => String(l.ref || ""));
    if (dispatchRefs.length) {
      return dispatchRefs.some((ref) => activeTodoIds.has(ref) || activeRunIds.has(ref) || liveIds.has(ref));
    }
    return activeRuns.length > 0;
  };
  const idleWorking = working.filter((i) => !hasLiveWork(i));

  const openWork = [...working, ...waiting, ...planned];
  const counts = {
    needsYou: needsYou.length,
    running: activeRuns.length,
    open: openWork.length,
    working: working.length,
    waiting: waiting.length,
    idle: idleWorking.length,
    donePr: doneWithPr.length,
  };

  const rows = [];
  const pushRow = (text) => { if (rows.length < ACTIVE_WORK_LIMIT && text) rows.push(text); };

  if (counts.needsYou) {
    const parts = needsYou.slice(0, 6).map((i) => `${itemKey(i)} ${clip(i.title, ACTIVE_TITLE_MAX)}${i.ask?.questions?.length ? "（等你答）" : ""}`);
    pushRow(`- 等你决定（${counts.needsYou}）：${parts.join(" · ")}${counts.needsYou > 6 ? " …" : ""}`);
  }
  if (counts.running) {
    const parts = activeRuns.slice(0, 6).map((r) => {
      const todo = r.todoId ? todoById.get(r.todoId) : null;
      const name = todo ? `${todo.key || ""} ${clip(todo.title, ACTIVE_TITLE_MAX)}`.trim() : clip(r.title || r.id, ACTIVE_TITLE_MAX);
      return `${name}（${r.status}）`;
    });
    pushRow(`- 在跑的 worker（${counts.running}）：${parts.join(" · ")}${counts.running > 6 ? " …" : ""}`);
  }
  if (openWork.length) {
    const items = openWork.slice(0, 8);
    const parts = items.map((i) => {
      const bits = [`${itemKey(i)} ${clip(i.title, ACTIVE_TITLE_MAX)}`, i.status];
      if (i.status === "waiting" && i.waitingOn) bits.push(`等 ${clip(i.waitingOn, 30)}`);
      if (i.status === "working" && idleWorking.some((x) => x.id === i.id)) bits.push("在办但没有东西在跑：说清在等什么");
      return partsOf(bits);
    });
    if (parts.length) pushRow(`- 在办（${openWork.length}）：${parts.join(" · ")}${openWork.length > items.length ? " …" : ""}`);
  }
  if (counts.donePr) {
    const parts = doneWithPr.slice(0, 4).map((i) => `${itemKey(i)} ${clip(i.title, ACTIVE_TITLE_MAX)}`);
    pushRow(`- 已完成但 PR 还没合（${counts.donePr}）：${parts.join(" · ")}${counts.donePr > 4 ? " …" : ""}`);
  }

  // 稳定指纹：同一份在办不重复刷上下文；也方便 UI 判断「本轮有没有变」
  const key = [
    needsYou.map((i) => `${i.id}:${i.updatedAt || 0}`).join(","),
    activeRuns.map((r) => `${r.id}:${r.status}`).join(","),
    openWork.map((i) => `${i.id}:${i.status}:${i.updatedAt || 0}`).join(","),
    doneWithPr.map((i) => i.id).join(","),
  ].join("|");

  if (!rows.length) {
    return {
      text: "你手上的活：现在没有在办（[]）。不要假装记得有活；需要时用 item_list / todo_list 重新确认。",
      key: "[]",
      counts,
      lines: [],
    };
  }
  const header = `你手上的活（现算；关闭 / 合完之后这里会自动消失）：`;
  const text = clip([header, ...rows].join("\n"), ACTIVE_WORK_CHARS);
  return { text, key, counts, lines: rows };
}

function partsOf(bits) {
  return bits.filter(Boolean).join(" · ");
}

/** 给 UI 的一行小字：`在办 3 · 待你决定 1`（都为 0 时返回空串，不占位） */
export function activeSummaryLine(counts = {}) {
  const open = Number(counts.open) || 0;
  const needs = Number(counts.needsYou) || 0;
  const running = Number(counts.running) || 0;
  if (!open && !needs && !running) return "";
  const bits = [];
  if (open) bits.push(`在办 ${open}`);
  if (running) bits.push(`在跑 ${running}`);
  if (needs) bits.push(`待你决定 ${needs}`);
  return bits.join(" · ");
}
