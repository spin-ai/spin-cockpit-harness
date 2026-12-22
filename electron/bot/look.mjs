/**
 * 只读自查（look-around）：bot 定时扫自己的工作区，只在发现异常时开口。
 *
 * 借 ORCA `src/main/bots/bot-look-around-*` 的口径：
 *  - **只读**：不会改文件、不会跑命令，只读 git 状态 / 台账 / 最近的 run；
 *  - **按节奏跑**：`everyMinutes` 到了才跑，且受现有三道闸（静音时段 / 条数 / token）约束；
 *  - **发现才算**：没有异常就沉默（记一条 quiet 回合），不刷屏；
 *  - **有上限**：每天最多 `maxPerDay` 次，防"每 15 分钟扫一遍"把模型额度吃光。
 *
 * 这一层只放纯函数（可单测，不 import electron）。
 */
import { safeLink } from "../redact.mjs";

export const LOOK_DEFAULTS = {
  enabled: false,        // 默认关：定时自查会消耗额度，要人显式打开
  everyMinutes: 240,     // 4 小时一次
  maxPerDay: 4,
};
export const LOOK_FAIL_LIMIT = 3;
export const LOOK_SUGGESTION_MAX = 5;
export const LOOK_SUGGESTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const DAY = 86400000;
const HOUR = 3600000;

/** 归一化配置：坏值回落默认，间隔夹在 15 分钟 ~ 24 小时。 */
export function normalizeLook(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const every = Number(src.everyMinutes);
  const max = Number(src.maxPerDay);
  return {
    enabled: Boolean(src.enabled),
    everyMinutes: Number.isFinite(every) ? Math.min(1440, Math.max(15, Math.round(every))) : LOOK_DEFAULTS.everyMinutes,
    maxPerDay: Number.isFinite(max) ? Math.min(24, Math.max(1, Math.round(max))) : LOOK_DEFAULTS.maxPerDay,
    lastAt: Number(src.lastAt) || 0,
    dayKey: String(src.dayKey || ""),
    countToday: Number(src.countToday) || 0,
    lastSeen: src.lastSeen && typeof src.lastSeen === "object" ? src.lastSeen : null,
    failStreak: Math.max(0, Number(src.failStreak) || 0),
    disabledReason: String(src.disabledReason || ""),
    suggestions: normalizeSuggestions(src.suggestions),
  };
}

/** 建议卡：{ key, title, why, ask, link, createdAt, status } */
export function normalizeSuggestions(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const s = item && typeof item === "object" ? item : { title: String(item || "") };
    const title = String(s.title || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!title) continue;
    const key = String(s.key || suggestionKeyOf({ link: s.link || "", title }));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key, title,
      why: String(s.why || title).replace(/\s+/g, " ").trim().slice(0, 400),
      ask: String(s.ask || title).replace(/\s+/g, " ").trim().slice(0, 2000),
      link: String(s.link || "").slice(0, 500),
      createdAt: Number(s.createdAt) || 0,
      status: ["open", "started", "dismissed"].includes(s.status) ? s.status : "open",
    });
    if (out.length >= LOOK_SUGGESTION_MAX) break;
  }
  return out;
}

export function dayKeyOf(at = Date.now()) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 该跑吗：开着 + 间隔到了 + 今天没超上限 + 没有正在回的回合。
 * 闸门（静音时段 / 条数 / token）由 `gatesFor` 再管一层，这里只管"节奏"。
 */
export function lookDue(bot, { now = Date.now(), busy = false } = {}) {
  const look = normalizeLook(bot?.lookAround);
  if (!look.enabled) return { due: false, reason: look.disabledReason || "自查未开启" };
  if (busy) return { due: false, reason: "正在回上一条" };
  const today = dayKeyOf(now);
  const countToday = look.dayKey === today ? look.countToday : 0;
  if (countToday >= look.maxPerDay) return { due: false, reason: `今日自查 ${countToday}/${look.maxPerDay} 已用完` };
  if (look.lastAt && now - look.lastAt < look.everyMinutes * 60 * 1000) {
    const waitMin = Math.ceil((look.everyMinutes * 60 * 1000 - (now - look.lastAt)) / 60000);
    return { due: false, reason: `距上次自查还差 ${waitMin} 分钟` };
  }
  return { due: true, reason: "" };
}

/**
 * 记一次自查：更新时间、跨天重置计数。
 * 失败（模型 / 通道挂了）连续 3 次自动关闭并留一条原因，避免每轮都白烧额度。
 */
export function markLooked(bot, { now = Date.now(), found = false, seen = null, suggestions = null, failed = false, reason = "" } = {}) {
  const look = normalizeLook(bot?.lookAround);
  const today = dayKeyOf(now);
  const failStreak = failed ? look.failStreak + 1 : 0;
  const disabled = failStreak >= LOOK_FAIL_LIMIT;
  const next = {
    ...look,
    lastAt: now,
    dayKey: today,
    countToday: (look.dayKey === today ? look.countToday : 0) + 1,
    lastSeen: seen || look.lastSeen || null,
    lastFound: failed ? false : Boolean(found),
    failStreak,
    suggestions: suggestions ? mergeSuggestions(look.suggestions, suggestions, now) : look.suggestions,
  };
  if (disabled) {
    next.enabled = false;
    next.disabledReason = `连续 ${LOOK_FAIL_LIMIT} 次自查失败，已自动关闭${reason ? `（最后一次：${String(reason).slice(0, 120)}）` : ""}`;
  } else if (!failed && look.disabledReason && look.enabled) {
    next.disabledReason = "";
  }
  return next;
}

function suggestionKeyOf({ link = "", title = "" } = {}) {
  if (link) {
    const safe = safeLink(link);
    if (safe) return `u:${normalizeUrl(safe)}`;
  }
  const t = String(title || "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 160);
  return t ? `t:${t}` : "";
}

/** 新建议合进旧列表：保留未处理的，最多 5 条；旧的 dismissed/started 不复活 */
export function mergeSuggestions(oldList = [], fresh = [], now = Date.now()) {
  const out = [];
  const seen = new Set();
  for (const s of normalizeSuggestions(fresh)) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    out.push({ ...s, createdAt: now, status: "open" });
  }
  for (const s of normalizeSuggestions(oldList)) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    out.push(s);
  }
  return out.slice(0, LOOK_SUGGESTION_MAX);
}

/**
 * 从自查回答里抽建议：支持 pipe 分隔 `标题 | 建议动作 | 原因 | 链接`，也兜底整行当标题。
 *  - 最多 5 条；链接带凭据形状整行拒收；
 *  - 按规范化链接 / 文本去重，7 天内说过的不再出现；
 *  - 返回 `{ suggestions: [{key,title,why,ask,link,text}], seen }`。
 */
export function suggestionsFromText(text, { seen = null, now = Date.now(), max = LOOK_SUGGESTION_MAX } = {}) {
  const prev = seen && typeof seen === "object" ? seen : {};
  const next = {};
  for (const [key, at] of Object.entries(prev)) {
    if (Number(at) && now - Number(at) <= LOOK_SUGGESTION_TTL_MS) next[key] = Number(at);
  }
  const lines = String(text || "").split(/\n+/).map((l) => l.trim().replace(/^[-*•\d.、)\s]+/, "")).filter(Boolean);
  const out = [];
  for (const line of lines) {
    if (out.length >= Math.max(1, Number(max) || LOOK_SUGGESTION_MAX)) break;
    const urls = line.match(/https?:\/\/[^\s)）>"]+/gi) || [];
    let rejected = false;
    const normUrls = [];
    let link = "";
    for (const raw of urls) {
      const url = raw.replace(/[.,;，。；]+$/, "");
      const safe = safeLink(url);
      if (!safe) { rejected = true; break; }
      if (!link) link = safe;
      normUrls.push(normalizeUrl(safe));
    }
    if (rejected) continue;
    const parts = line.split(/\s*[|｜]\s*/).map((x) => x.trim()).filter(Boolean);
    const cleanLine = line.replace(/https?:\/\/[^\s)）>"]+/gi, "").trim();
    const title = (parts[0] || cleanLine).slice(0, 80).trim();
    if (!title) continue;
    const ask = (parts[1] || title).slice(0, 2000);
    const why = (parts[2] || cleanLine || title).slice(0, 400);
    const key = normUrls.length
      ? `u:${[...normUrls].sort()[0]}`
      : `t:${title.replace(/\s+/g, " ").toLowerCase().slice(0, 160)}`;
    if (!key || next[key]) continue;
    next[key] = now;
    out.push({ key, title, why, ask, link: link || (urls[0] || "").replace(/[.,;，。；]+$/, ""), text: line.slice(0, 400) });
  }
  return { suggestions: out, seen: next };
}

function normalizeUrl(raw) {
  try {
    const u = new URL(String(raw));
    u.hash = "";
    const keys = [...u.searchParams.keys()].sort();
    for (const k of keys) u.searchParams.delete(k);
    u.search = keys.length ? u.search : "";
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return String(raw || "").toLowerCase().replace(/[?#].*$/, "");
  }
}

/**
 * 自查指令：给模型的一段短 prompt。
 * 强调"只读 + 只在异常时开口 + 说清是哪条工作区/台账"，不列具体命令（工具在它手上）。
 */
export function lookPrompt({ bot, workspaces = [], items = [], runs = [] } = {}) {
  const ws = workspaces.slice(0, 6).map((w) => `- ${w.title || w.path || w.id}${w.branch ? `（分支 ${w.branch}）` : ""}`).join("\n") || "- （还没有交给你的工作区）";
  const openItems = items.filter((i) => !["done", "canceled"].includes(i.status)).slice(0, 8)
    .map((i) => `- [${i.status}] ${i.title}${i.waitingOn ? `（等：${i.waitingOn}）` : ""}`).join("\n") || "- （台账里没有未结束的活）";
  const recentFail = runs.filter((r) => r.status === "failed").slice(0, 4)
    .map((r) => `- ${r.key || r.id} ${r.title || ""}${r.error ? `：${String(r.error).slice(0, 60)}` : ""}`).join("\n") || "- （最近没有失败的运行）";
  return [
    `只读自查（${bot?.name || "bot"}）：下面这些是你手上的东西。你可以调用只读工具（workspace_list / workspace_read / workspace_grep / git_status / git_log / git_diff / run_log / todo_list / todo_get / work_list / run_status）先确认事实；不要改任何文件、不要建任务、不要跑命令。`,
    `工作区：\n${ws}`,
    `未结束的台账：\n${openItems}`,
    `最近失败的运行：\n${recentFail}`,
    "只有当出现**需要人知道**的异常（失败堆积、台账停滞、工作区有未提交的大改动、等外部太久）时才开口：一行一条，最多 5 条，格式「标题 | 建议动作（点 Start 填进输入框的话） | 原因 | 链接（可空，不带 token）」。",
    "没有异常就回 NO_REPLY。不要复述正常状态，不要罗列清单。",
  ].join("\n\n");
}

/** 从模型回答里判断"有没有发现"（配合 speak 的 quiet 语义）。 */
export function lookFound(text) {
  const body = String(text || "").trim();
  if (!body) return false;
  if (/^NO_REPLY\b/i.test(body)) return false;
  if (/^(正常|一切正常|没有异常)/.test(body)) return false;
  return true;
}

/** 异常摘要：取回答的第一句，压到 120 字内（进台账 / 通知）。 */
export function lookSummary(text, limit = 120) {
  const first = String(text || "").split(/\n+/).map((s) => s.trim()).filter(Boolean)[0] || "";
  return first.slice(0, limit);
}

/** 今日窗口：用于把 lastSeen 指纹按天清空（避免跨天"已经说过"一直压着）。 */
export function staleLookWindow(at = Date.now()) {
  return at - DAY;
}

export function hourWindow(at = Date.now()) {
  return at - HOUR;
}
