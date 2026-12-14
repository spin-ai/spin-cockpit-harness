/**
 * `.ymfig`（YieldMind figure）读写 —— 参考 spin-yieldmind-ide/extensions/yieldmind-compute/src/figure.js：
 *   { version:1, kind:"figure", recipe:{...}, dataRef:{kind:"inline", head, keys, rows}, view:{}, meta:{...} }
 *
 * 这是跨语言契约：Python 侧写 JSON（scripts/ymfig.py），任何渲染 chartkit 的地方都能复现；
 * 这里只支持 inline dataRef（Cockpit 面板没有工作区 dataRef 解析），导出时也总是 inline。
 */
import type { RecipeTable } from "./chartkit/recipe";

export interface YmfigDoc {
  version: number;
  kind: "figure";
  recipe: Record<string, unknown>;
  dataRef: { kind: "inline"; head?: string[]; keys?: string[]; rows: unknown[] } | { kind: "dataset"; path?: string } | { kind: "workspace" };
  view?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export interface ParsedYmfig {
  name: string;
  head: string[];
  keys?: string[];
  rows: (string | number | null)[][];
  recipe: Record<string, unknown>;
  meta: Record<string, unknown>;
}

const cell = (v: unknown): string | number | null => {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return String(v);
};

/** 解析 .ymfig JSON 文本 → 表 + 原始 recipe + meta；不支持/不合法时抛人话错误 */
export function parseYmfig(text: string, fallbackName = "figure.ymfig"): ParsedYmfig {
  let doc: Partial<YmfigDoc>;
  try { doc = JSON.parse(String(text || "").replace(/^\uFEFF/, "")); } catch (err) {
    throw new Error(`.ymfig 不是合法 JSON：${String((err as Error)?.message || err)}`);
  }
  if (!doc || typeof doc !== "object" || (!doc.recipe && doc.kind !== "figure")) throw new Error(".ymfig 缺少 recipe");
  const meta = (doc.meta && typeof doc.meta === "object" ? doc.meta : {}) as Record<string, unknown>;
  const name = String(meta.title || fallbackName.replace(/\.ymfig$/i, "")) || "图表";
  const ref = doc.dataRef || { kind: "workspace" };
  if (ref.kind !== "inline") {
    throw new Error(`这个 .ymfig 的数据来自 ${ref.kind === "dataset" ? `dataset(${(ref as { path?: string }).path || "?"})` : "工作区"}，Cockpit 面板只读 inline 数据；请用 scripts/ymfig.py 导出 inline，或把 CSV 导入面板`);
  }
  const rawRows = Array.isArray(ref.rows) ? ref.rows : [];
  if (!rawRows.length) throw new Error(".ymfig 的 dataRef.rows 是空的");
  const objectRows = rawRows.every((r) => r && typeof r === "object" && !Array.isArray(r));
  const labels: string[] = Array.isArray(ref.head) && ref.head.length
    ? ref.head.map((h) => String(h))
    : objectRows
      ? Object.keys(rawRows[0] as Record<string, unknown>)
      : [];
  if (!labels.length) throw new Error(".ymfig 的 dataRef 缺 head（列名）");
  const keys = Array.isArray(ref.keys) && ref.keys.length === labels.length ? ref.keys.map((k) => String(k)) : undefined;
  const rows = rawRows.map((r) => (
    Array.isArray(r)
      ? labels.map((_, i) => cell(r[i]))
      : labels.map((h) => cell((r as Record<string, unknown>)[h]))
  ));
  return { name, head: labels, keys, rows, recipe: (doc.recipe || {}) as Record<string, unknown>, meta };
}

/** 当前图表 → .ymfig 文档（inline dataRef；recipe 就是 chartkit 的扁平配方） */
export function buildYmfig(input: {
  title: string;
  recipe: Record<string, unknown>;
  head: string[];
  keys?: string[];
  rows: (string | number | null)[][];
  view?: Record<string, unknown>;
}): YmfigDoc {
  return {
    version: 1,
    kind: "figure",
    recipe: input.recipe,
    dataRef: {
      kind: "inline",
      head: input.head,
      ...(input.keys ? { keys: input.keys } : {}),
      rows: input.rows,
    },
    view: input.view || {},
    meta: { title: input.title, generator: "cockpit-analytics", exportedAt: new Date().toISOString() },
  };
}

export function ymfigToTable(parsed: Pick<ParsedYmfig, "head" | "keys" | "rows">): RecipeTable {
  return { head: parsed.head, keys: parsed.keys, rows: parsed.rows };
}
