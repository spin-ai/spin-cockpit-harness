/**
 * 记忆整理计划：只归档，不删除。
 *
 * 为什么是「计划 + 人点一下」而不是每天自动删：
 *  - 记忆是长期资产，误删一次就再也找不回来；归档可在记忆页恢复，删除不行。
 *  - 真正该删的是「过期/矛盾」，那属于 Dream 的复核流程；这里只解决「装不下」。
 *
 * 输入是 `memory.inject()` 的 items（每条带 chars / score / pinned / updatedAt）与 usage，
 * 输出要归档的条目；纯函数，单测在 tests/bot/tidy.test.mjs。
 */

export const TIDY_TRIGGER_RATIO = 0.8;
export const TIDY_TARGET_RATIO = 0.6;
export const TIDY_MAX_ARCHIVE = 20;

export function planTidy({
  items = [],
  used = 0,
  budget = 8000,
  target = TIDY_TARGET_RATIO,
  trigger = TIDY_TRIGGER_RATIO,
  max = TIDY_MAX_ARCHIVE,
} = {}) {
  const safeBudget = Math.max(800, Number(budget) || 8000);
  const usedChars = Math.max(0, Number(used) || 0);
  const ratio = usedChars / safeBudget;
  const targetChars = Math.round(safeBudget * Math.max(0.3, Math.min(0.9, Number(target) || TIDY_TARGET_RATIO)));
  const need = Math.max(0, usedChars - targetChars);
  const triggerAt = Math.max(0.5, Math.min(0.95, Number(trigger) || TIDY_TRIGGER_RATIO));
  const ready = ratio >= triggerAt && need > 0;

  // 先动分数最低、最久没更新的；置顶、note 一律不碰（note 有自己的条数上限）
  const candidates = (Array.isArray(items) ? items : [])
    .filter((i) => i && i.included && i.layer !== "note" && !i.pinned && Number(i.chars) > 0)
    .sort((a, b) =>
      (Number(a.score) || 0) - (Number(b.score) || 0) ||
      (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0));

  const picks = [];
  let freed = 0;
  if (ready) {
    const cap = Math.max(1, Math.min(100, Number(max) || TIDY_MAX_ARCHIVE));
    for (const c of candidates) {
      if (freed >= need || picks.length >= cap) break;
      picks.push({
        id: c.id, layer: c.layer, title: c.title,
        chars: Number(c.chars) || 0, score: Number(c.score) || 0,
      });
      freed += Number(c.chars) || 0;
    }
  }

  return {
    ready: ready && picks.length > 0,
    ratio: Math.round(ratio * 100) / 100,
    used: usedChars,
    budget: safeBudget,
    target: targetChars,
    need,
    freed,
    short: ready && picks.length > 0 && freed < need,
    picks,
    reason: ready ? "" : (ratio < triggerAt
      ? `占用 ${Math.round(ratio * 100)}% < ${Math.round(triggerAt * 100)}%`
      : "已经在目标以内"),
  };
}

/* ── 模型草稿 → 校验 → 写入（P1-1，借 ORCA 的 bot-memory-tidy-up-ops） ─────────
 * 模型只回 ops JSON：merge / retire / demote；程序逐条校验，坏 op 跳过而不是整次失败。
 * 硬上限：一次最多新增 6 条（merge）；merge+retire 移出 ≤25% 且 ≤20 条；demote 最多 20 条；
 * 主人的规则 / 偏好 / 决定行（含 always / never / from now on / 中文“永远 / 绝不 / 必须 / 禁止 …”）
 * 与置顶条目一律不动。所有改动只归档（可恢复），不删除。
 */

export const TIDY_OPS_TARGET_FACTS = 60;
export const TIDY_OPS_MAX_NEW = 6;
export const TIDY_OPS_MAX_RETIRE = 20;
export const TIDY_OPS_MAX_FILED = 20;
export const TIDY_OPS_MAX_LOSS = 0.25;
export const TIDY_OP_KINDS = ["merge", "retire", "demote"];

/** 一眼能认出「主人定下的规则」：置顶，或显式禁止/永远/必须类措辞 */
const PROTECTED_RULE_TEXT = /(\balways\b|\bnever\b|from now on|going forward|for all future|do not|don['\u2019]?t|must\b|only\b|instead of|永远|绝不|始终|总是|以后都|不要再|别再|必须|禁止|只允许|规则|偏好|决定)/i;

export function isProtectedEntry(entry = {}) {
  if (entry.pinned) return true;
  const text = `${entry.title || ""}\n${entry.body || ""}`;
  return PROTECTED_RULE_TEXT.test(text);
}

/** 从模型回答里抽 ops 数组：容忍代码围栏 / 前后解释；读不懂返回 null */
export function parseTidyOpsDraft(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const stripped = raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const candidates = [stripped];
  const arrAt = stripped.indexOf("[");
  const objAt = stripped.indexOf("{");
  const at = arrAt < 0 ? objAt : objAt < 0 ? arrAt : Math.min(arrAt, objAt);
  if (at > 0) candidates.push(stripped.slice(at));
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (Array.isArray(parsed)) return parsed;
      if (Array.isArray(parsed?.ops)) return parsed.ops;
      return [];
    } catch { /* 试下一个 */ }
  }
  return null;
}

const tinyClip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const idList = (v) => [...new Set([].concat(v ?? []).map((x) => String(x || "").trim()).filter(Boolean))];
const topicOf = (raw) => String(raw || "").trim().toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5-]+/).filter(Boolean).join("-").slice(0, 40) || "misc";
const charLen = (e) => String(e.title || "").length + String(e.body || "").length;

/**
 * 校验模型给的 ops 列表。不修改输入。
 * @returns {{ ok: boolean, accepted: object[], rejected: {op:any, reason:string}[], summary: object }}
 */
export function validateTidyOps(ops = [], entries = [], {
  maxNew = TIDY_OPS_MAX_NEW,
  maxRetire = TIDY_OPS_MAX_RETIRE,
  maxFiled = TIDY_OPS_MAX_FILED,
  maxLoss = TIDY_OPS_MAX_LOSS,
} = {}) {
  const live = (Array.isArray(entries) ? entries : []).filter((e) => e && e.id && e.status !== "archived" && !e.invalidAt);
  const byId = new Map(live.map((e) => [String(e.id), e]));
  const total = live.length;
  const maxRemoved = Math.min(Math.max(0, Number(maxRetire) || 0), Math.floor(total * Math.max(0, Math.min(1, Number(maxLoss) || 0))));
  const accepted = [];
  const rejected = [];
  const claimed = new Set();
  const removed = new Set();
  const filed = new Set();
  let merges = 0;

  const reject = (op, reason) => rejected.push({ op, reason });

  for (const raw of Array.isArray(ops) ? ops : []) {
    if (!raw || typeof raw !== "object") { reject(raw, "不是对象"); continue; }
    const kind = String(raw.op || raw.kind || "").trim().toLowerCase();
    if (!TIDY_OP_KINDS.includes(kind)) { reject(raw, "op 只能是 merge / retire / demote"); continue; }
    const ids = idList(raw.ids ?? raw.id ?? raw.line ?? raw.lines);
    if (!ids.length) { reject(raw, `${kind} 缺 ids`); continue; }
    if (kind === "merge" && ids.length < 2) { reject(raw, "merge 至少两条"); continue; }

    const badId = ids.find((id) => !byId.has(id));
    if (badId) { reject(raw, `找不到条目 ${badId}`); continue; }
    const protectedId = ids.find((id) => isProtectedEntry(byId.get(id)));
    if (protectedId) { reject(raw, `受保护条目不能动：${protectedId}`); continue; }
    const dupId = ids.find((id) => claimed.has(id));
    if (dupId) { reject(raw, `同一条被多个 op 使用：${dupId}`); continue; }

    if (kind === "merge") {
      if (merges >= maxNew) { reject(raw, `一次最多新增 ${maxNew} 条`); continue; }
      if (removed.size + ids.length > maxRemoved) { reject(raw, `一次最多移出 ${maxRemoved} 条（≤${Math.round(maxLoss * 100)}% 且 ≤${maxRetire}）`); continue; }
      const title = tinyClip(raw.title || raw.keepTitle || "", 120);
      if (!title) { reject(raw, "merge 需要 title"); continue; }
      const body = String(raw.body || "").slice(0, 8000);
      const layers = ids.map((id) => byId.get(id).layer || "L4");
      const layer = ["L4", "L3", "L2"].includes(raw.layer)
        ? raw.layer
        : (["L4", "L3", "L2"].find((l) => layers.includes(l)) || "L4");
      accepted.push({ op: "merge", ids, title, body, layer });
      ids.forEach((id) => claimed.add(id));
      ids.forEach((id) => removed.add(id));
      merges += 1;
    } else if (kind === "retire") {
      if (removed.size + ids.length > maxRemoved) { reject(raw, `一次最多移出 ${maxRemoved} 条（≤${Math.round(maxLoss * 100)}% 且 ≤${maxRetire}）`); continue; }
      accepted.push({ op: "retire", ids, reason: tinyClip(raw.reason || "", 60) });
      ids.forEach((id) => { claimed.add(id); removed.add(id); });
    } else {
      if (filed.size + ids.length > maxFiled) { reject(raw, `一次最多移出 ${maxFiled} 条`); continue; }
      const topic = topicOf(raw.topic);
      accepted.push({ op: "demote", ids, topic });
      ids.forEach((id) => { claimed.add(id); filed.add(id); });
    }
  }

  const kept = total - removed.size;
  return {
    ok: accepted.length > 0,
    accepted,
    rejected,
    summary: {
      total, maxRemoved, maxNew, maxFiled,
      removed: removed.size, demoted: filed.size, added: merges,
      kept, target: TIDY_OPS_TARGET_FACTS,
    },
  };
}

/** 给模型看的条目目录：一行一条，id 可引用；只读，不含越界内容 */
export function tidyOpsPromptEntries(entries = [], { limit = 160 } = {}) {
  return (Array.isArray(entries) ? entries : [])
    .filter((e) => e && e.status !== "archived" && !e.invalidAt)
    .slice(0, limit)
    .map((e) => `- ${e.id} [${e.layer || "L4"}${isProtectedEntry(e) ? " protected" : ""}] ${tinyClip(e.title, 80)}${e.body ? `：${tinyClip(e.body, 200)}` : ""}`)
    .join("\n");
}
