/**
 * 流式增量（P0-1 / P0-3，跟 `bot/patch.mjs` 同一套思路，只是覆盖 run/chat 主路径）。
 *
 * 问题：`handleUpdate` 每收到一个 ACP chunk 就 `broadcast()` 一次，而 `broadcast()` 推的是
 * `snapshot()` —— 整份 state 深拷贝过 IPC。实测 4000 条消息的会话：单次 ≈4MB / ≈55ms 主进程
 * CPU（structuredClone 计入），每条 token 一次就是 O(会话长度) × token 数。
 *
 * 做法：
 *  - 主进程把一次 update 拆成「这次真的变了的行」，40ms（≈25Hz）合并成一包推 `harness:patch`；
 *  - 一包只带五类行：`messages` / `runs` / `todos` / `artifacts` / `threads`，外加**本次新增**的 `events`；
 *  - 渲染层按 `id` 就地替换（位置不动，新行追加在尾部），别的切片原样保留；
 *  - 全量 `harness:state` 仍是首帧与兜底。**删除类改动必须走全量**（patch 只做 upsert，不做 delete）。
 *
 * 纯函数：`buildStatePatch` / `mergeStatePatch` / `applyStatePatch` 都能在 node 里直接测。
 */

/**
 * 合并窗口：40ms（≈25Hz）。
 *
 * 实测（fake ACP 一条 240 段 / 60 段每秒的回答，容器 Xvfb 软件渲染）：
 *  24ms → 每次 patch ≈9ms 脚本时间、6s 内 10 帧 >25ms、1 次 50ms 长任务；
 *  40ms → 脚本时间 −38%、>25ms 帧减半、0 长任务（25Hz 的文本推进仍然连贯）。
 * 再快只会把同一批字拆成更多次 React 提交，肉眼看不出差别。
 */
export const STATE_PATCH_FLUSH_MS = 40;
/** 能走增量的切片。故意不含 settings / summary / approvals / terminals：那些改动低频且常带结构变化 */
export const STATE_PATCH_KEYS = ["messages", "runs", "todos", "artifacts", "threads"];
/** events 是「新增的那几条」，不是整表：`addEvent` 只会 unshift，渲染层按 id 去重后前插就等价 */
export const STATE_PATCH_EVENTS_KEEP = 300;

const rowsById = (rows) => {
  const byId = new Map();
  for (const row of Array.isArray(rows) ? rows : []) if (row?.id) byId.set(row.id, row);
  return byId;
};

/**
 * 从「这次改了什么」拼一包增量。没有可推的行就返回 null——调用方据此跳过 IPC。
 * @param {{ messages?: unknown[], runs?: unknown[], todos?: unknown[], artifacts?: unknown[], threads?: unknown[], events?: unknown[] }} input
 */
export function buildStatePatch(input = {}) {
  const patch = {};
  let has = false;
  for (const key of STATE_PATCH_KEYS) {
    const byId = rowsById(input[key]);
    if (!byId.size) continue;
    patch[key] = [...byId.values()];
    has = true;
  }
  if (Array.isArray(input.events) && input.events.length) {
    // 同一包里重复同一条事件（比如两行日志撞 id）只留最后一份
    const seen = new Map();
    for (const e of input.events) if (e?.id) seen.set(e.id, e);
    if (seen.size) {
      patch.events = [...seen.values()].slice(-STATE_PATCH_EVENTS_KEEP);
      has = true;
    }
  }
  if (!has) return null;
  patch.at = Number(input.at) || Date.now();
  return patch;
}

/**
 * 同一个窗口里的两包合成一包：同类行按 id 覆盖（后来的赢），events 按发生顺序拼接（不重复）。
 * 注意这里不排序：渲染层按 id 就地替换，顺序由首次插入决定。
 */
export function mergeStatePatch(prev, next) {
  if (!prev) return next || null;
  if (!next) return prev;
  const merged = { ...prev };
  for (const key of STATE_PATCH_KEYS) {
    if (!Array.isArray(next[key])) continue;
    const byId = rowsById(prev[key]);
    for (const [id, row] of rowsById(next[key])) byId.set(id, row);
    merged[key] = [...byId.values()];
  }
  if (Array.isArray(next.events) && next.events.length) {
    // 按时间拼：上一包的在前（更早），新包的在后；apply 时整串倒序前插
    const byId = new Map((prev.events || []).map((e) => [e?.id, e]));
    for (const e of next.events) if (e?.id) byId.set(e.id, e);
    merged.events = [...byId.values()].slice(-STATE_PATCH_EVENTS_KEEP);
  } else if (Array.isArray(prev.events)) {
    merged.events = prev.events;
  }
  merged.at = Math.max(Number(prev.at) || 0, Number(next.at) || 0);
  return merged;
}

/**
 * 渲染层应用一包增量：只合并点了名的切片，返回新对象（不改原 state，方便 React 判断变化）。
 * 行按 id 就地替换——位置不变是刻意的：消息列表靠数组顺序渲染，就地替换才不会让流式文本跳行。
 */
export function applyStatePatch(state, patch) {
  if (!state || !patch) return state;
  let next = state;
  for (const key of STATE_PATCH_KEYS) {
    const rows = patch[key];
    if (!Array.isArray(rows) || !rows.length) continue;
    const list = Array.isArray(next[key]) ? next[key].slice() : [];
    const index = new Map(list.map((row, i) => [row?.id, i]));
    for (const row of rows) {
      if (!row?.id) continue;
      const at = index.get(row.id);
      if (at === undefined) {
        index.set(row.id, list.length);
        list.push(row);
      } else {
        list[at] = row;
      }
    }
    if (next === state) next = { ...state };
    next[key] = list;
  }
  if (Array.isArray(patch.events) && patch.events.length) {
    // addEvent 是 unshift：包里给的是按发生顺序的新事件，前插时倒过来才能和主进程一致
    if (next === state) next = { ...state };
    const fresh = [...patch.events].reverse();
    const ids = new Set(fresh.map((e) => e?.id));
    next.events = [...fresh, ...(next.events || []).filter((e) => !ids.has(e?.id))].slice(0, STATE_PATCH_EVENTS_KEEP);
  }
  return next;
}
