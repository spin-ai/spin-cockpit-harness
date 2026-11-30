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

export const LOOK_DEFAULTS = {
  enabled: false,        // 默认关：定时自查会消耗额度，要人显式打开
  everyMinutes: 240,     // 4 小时一次
  maxPerDay: 4,
};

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
  };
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
  if (!look.enabled) return { due: false, reason: "自查未开启" };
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

/** 记一次自查：更新时间、跨天重置计数。返回新的 lookAround（调用方负责 persist）。 */
export function markLooked(bot, { now = Date.now(), found = false, seen = null } = {}) {
  const look = normalizeLook(bot?.lookAround);
  const today = dayKeyOf(now);
  return {
    ...look,
    lastAt: now,
    dayKey: today,
    countToday: (look.dayKey === today ? look.countToday : 0) + 1,
    lastSeen: seen || look.lastSeen || null,
    lastFound: Boolean(found),
  };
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
    `只读自查（${bot?.name || "bot"}）：下面这些是你手上的东西，只用只读工具看，不要改任何文件、不要跑命令。`,
    `工作区：\n${ws}`,
    `未结束的台账：\n${openItems}`,
    `最近失败的运行：\n${recentFail}`,
    "只有当出现**需要人知道**的异常（失败堆积、台账停滞、工作区有未提交的大改动、等外部太久）时才开口：一句话说清是哪一条、什么异常、建议谁来做。",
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
