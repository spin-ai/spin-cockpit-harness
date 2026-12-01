/**
 * 会议：跨项目的一屏（项目 / 目标 / 进展 / 风险与求助），可手改、可导入。
 *
 * 三条口径：
 *  1. **自动值照算，手写覆盖自动值**（`overrides` 非空就用它），能一键恢复自动；
 *  2. 手改是**这一次会的快照**，不永久盖住项目数据（下次会重新生成）；
 *  3. 导入格式 = 「复制成文字」的同一套（JSON 优先，Markdown 也认），导出就能导回。
 *
 * 纯函数，单测在 tests/meeting.test.mjs。
 */
/** 三格：风险与求助合成一格（开会时它们是一件事：这一行要不要人管） */
export const CELL_KEYS = ["goal", "progress", "risks"];
export const CELL_LABEL = { goal: "目标", progress: "进展", risks: "风险与求助", asks: "求助" };
export const MEETING_TITLE_MAX = 80;
export const SECTION_TITLE_MAX = 120;
export const CELL_MAX = 2000;

const clip = (v, n) => String(v ?? "").slice(0, n);

/** 一个 section：挂项目，或纯手写议题 */
export function normalizeSection(raw = {}, index = 0, now = Date.now()) {
  const overrides = {};
  for (const key of CELL_KEYS) {
    const value = String(raw?.overrides?.[key] ?? "").trim();
    if (value) overrides[key] = clip(value, CELL_MAX);
  }
  return {
    id: String(raw?.id || `ms${now.toString(36)}${index}`),
    projectId: raw?.projectId ? String(raw.projectId) : null,
    title: clip(raw?.title || "", SECTION_TITLE_MAX),
    overrides,
    note: clip(raw?.note || "", CELL_MAX),
    order: Number.isFinite(Number(raw?.order)) ? Number(raw.order) : index,
  };
}

/** 整份会议 */
export function normalizeMeeting(raw = {}, now = Date.now()) {
  const sections = (Array.isArray(raw?.sections) ? raw.sections : [])
    .map((s, i) => normalizeSection(s, i, now))
    .map((s, i) => ({ ...s, order: i }));
  return {
    id: String(raw?.id || ""),
    title: clip(String(raw?.title || "会议").trim() || "会议", MEETING_TITLE_MAX),
    date: String(raw?.date || new Date(now).toISOString().slice(0, 10)),
    sections,
    createdAt: Number(raw?.createdAt) || now,
    updatedAt: Number(raw?.updatedAt) || now,
  };
}

/** 新建一份会议：默认按「有求助优先」的项目集合铺出 section */
export function meetingFromProjects(projectIds = [], now = Date.now()) {
  return normalizeMeeting({
    title: "会议",
    date: new Date(now).toISOString().slice(0, 10),
    sections: projectIds.map((projectId, i) => ({ projectId, order: i })),
    createdAt: now,
    updatedAt: now,
  }, now);
}

/**
 * 四个格子的最终文本：手写优先，否则用自动值。
 * 自动值里「风险 / 求助」是列表，这里压成一行（展开明细另走结构化数据）。
 */
export function resolveCells(section, brief) {
  // brief 可能只带 name（导出时外部只给了名字）：逐项判空，不假设四个字段都在
  const p = brief?.progress || {};
  const auto = brief
    ? {
      goal: [brief.goal || "目标未填", brief.milestone ? `下一里程碑：${brief.milestone.name}${brief.milestone.overdue ? "（逾期）" : ""}` : ""].filter(Boolean).join(" · "),
      progress: p.doneThisWeek === undefined ? "" : `${p.doneThisWeek ?? 0} 本周验收 · ${p.inProgress ?? 0} 进行中 · ${brief.ratio ?? 0}% 完成`,
      // 合并一格：先列要人拍板的，再列客观风险（读的人先看到「要我做什么」）
      risks: [...(brief.asks || []).map((a) => `${a.label} ${a.count}`), ...(brief.risks || []).map((r) => r.label)].join("；"),
      asks: (brief.asks || []).map((a) => `${a.label} ${a.count}`).join("；"),
    }
    : { goal: "", progress: "", risks: "", asks: "" };
  const cell = (key) => section?.overrides?.[key] || auto[key] || "";
  return {
    goal: cell("goal"),
    progress: cell("progress"),
    risks: cell("risks"),
    asks: cell("asks"),
    auto,
    edited: CELL_KEYS.filter((k) => Boolean(section?.overrides?.[k])),
  };
}

/* --------------------------------------------------------------- 导入 */

/**
 * 解析导入文本：
 *  - JSON（对象带 sections，或直接是 sections 数组）
 *  - Markdown / 纯文本：`# 标题`、`## 项目名或议题`，段落里 `- 目标：…` / `目标：…`
 * 认不出来返回 { ok:false, error }，不猜。
 */
export function parseImport(text) {
  const raw = String(text || "").trim();
  if (!raw) return { ok: false, error: "内容为空" };

  if (raw.startsWith("{") || raw.startsWith("[")) {
    let value;
    try { value = JSON.parse(raw); } catch (err) { return { ok: false, error: `JSON 解析失败：${String(err?.message || err).slice(0, 80)}` }; }
    const sections = Array.isArray(value) ? value : value?.sections;
    if (!Array.isArray(sections)) return { ok: false, error: "JSON 里没有 sections 数组" };
    return {
      ok: true,
      meeting: {
        title: Array.isArray(value) ? undefined : value?.title,
        date: Array.isArray(value) ? undefined : value?.date,
        sections: sections.map((s, i) => normalizeSection({
          title: s?.title,
          projectId: s?.projectId || s?.project || null,
          overrides: s?.overrides || { goal: s?.goal, progress: s?.progress, risks: s?.risks, asks: s?.asks },
          note: s?.note,
          order: i,
        }, i)),
      },
    };
  }

  // Markdown：`## 小标题` 分节，节内的 `- 目标：x` 收进 overrides
  const lines = raw.split(/\r?\n/);
  const out = [];
  let title;
  let current = null;
  const flush = () => { if (current) out.push(current); current = null; };
  for (const line of lines) {
    const h1 = /^#\s+(.+)$/.exec(line);
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h1 && !title) { title = h1[1].trim(); continue; }
    if (h2) {
      flush();
      current = { title: h2[1].trim(), overrides: {} };
      continue;
    }
    const kv = /^\s*[-*]?\s*(目标|进展|风险|求助)\s*[：:]\s*(.+)$/.exec(line);
    if (kv) {
      if (!current) current = { title: "", overrides: {} };
      const key = { 目标: "goal", 进展: "progress", 风险: "risks", 求助: "asks" }[kv[1]];
      current.overrides[key] = kv[2].trim();
      continue;
    }
    // 没有小标题时，整段算「临时议题」的正文（挂到上一个 section 的 note）
    const body = line.trim();
    if (body && current) current.note = current.note ? `${current.note}\n${body}` : body;
  }
  flush();
  if (!out.length) return { ok: false, error: "没认出来：需要 `## 标题` 分节，或 `目标：…` 这样的行" };
  return { ok: true, meeting: { title, sections: out.map((s, i) => normalizeSection(s, i)) } };
}

/**
 * 把导入结果并进当前会议。
 *  - mode="replace"：整份替换（粘贴导入默认）
 *  - mode="merge"  ：按项目 id / 标题合并，同 key 的 overrides 覆盖，新的追加
 *  - mode="new"    ：不并，直接当新会议
 */
export function mergeMeeting(current, incoming, { mode = "replace", now = Date.now() } = {}) {
  const next = normalizeMeeting(incoming, now);
  if (mode === "new" || !current) return { ...next, id: "", createdAt: now, updatedAt: now };
  if (mode === "replace") return { ...next, id: current.id, createdAt: current.createdAt, updatedAt: now };

  const keyOf = (s) => (s.projectId ? `p:${s.projectId}` : `t:${s.title}`);
  const merged = [...current.sections].map((s) => ({ ...s }));
  for (const s of next.sections) {
    const hit = merged.find((m) => keyOf(m) === keyOf(s));
    if (!hit) { merged.push(s); continue; }
    hit.overrides = { ...hit.overrides, ...s.overrides };
    if (s.note) hit.note = s.note;
    if (s.title) hit.title = s.title;
  }
  return normalizeMeeting({
    ...current,
    title: next.title || current.title,
    date: next.date || current.date,
    sections: merged.map((s, i) => ({ ...s, order: i })),
    updatedAt: now,
  }, now);
}

/** 导出成粘贴得回去的 JSON（和导入同一个格式） */
export function meetingToJson(meeting) {
  return JSON.stringify({
    title: meeting.title,
    date: meeting.date,
    sections: meeting.sections.map((s) => ({
      ...(s.projectId ? { projectId: s.projectId } : {}),
      ...(s.title ? { title: s.title } : {}),
      ...Object.keys(s.overrides).length ? { overrides: s.overrides } : {},
      ...(s.note ? { note: s.note } : {}),
    })),
  }, null, 2);
}

/** 导出成人读的 Markdown（复制成文字 / 贴进群） */
export function meetingToMarkdown(meeting, briefs = {}) {
  const lines = [`# ${meeting.title}`, `日期：${meeting.date}`, ""];
  for (const s of meeting.sections) {
    const name = s.projectId ? (briefs[s.projectId]?.name || s.projectId) : (s.title || "议题");
    lines.push(`## ${name}`);
    const cells = resolveCells(s, briefs[s.projectId] || null);
    for (const key of CELL_KEYS) {
      if (cells[key]) lines.push(`- ${CELL_LABEL[key]}：${cells[key]}`);
    }
    if (s.note) lines.push("", s.note);
    lines.push("");
  }
  return lines.join("\n").trim();
}

/** 一行占位：新加的议题 */
export function blankSection(index = 0, now = Date.now()) {
  return normalizeSection({ title: "", order: index }, index, now);
}
