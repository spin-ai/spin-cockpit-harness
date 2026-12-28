import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ElementContext } from "../types";
import { SheetTable, type TableColumn, type TableRow } from "../analytics/chartkit/SheetTable";
import type { ColFilter, SortSpec } from "../analytics/chartkit/tableModel";
import type { SkiaBrushInfo } from "../analytics/skia/SkiaChart";
import type { SheetChange, SheetEditValue } from "../analytics/chartkit/sheetOverlay";
import { RecipeChart } from "../analytics/chartkit/RecipeChart";
import { normalizeRecipeTable, suggestRecipe, type ChartRecipe, type RecipeChartData, type RecipeChartType, type RecipeField, type RecipeTable } from "../analytics/chartkit/recipe";
import { RECIPE_SCHEMAS, RECIPE_TYPES, channelOptions, makeRecipe, type OptionSpec } from "../analytics/chartkit/recipeSchema";
import { ContextMenuHost, openContextMenu } from "../analytics/ContextMenu";
import { parseTable } from "../analytics/csv";
import { sampleTable } from "../analytics/sample";
import { downloadCsv } from "../analytics/utils/csv";
import { copyText } from "../analytics/utils/clipboard";
import { chartImageToDataUrl } from "../analytics/chartImage";
import { parseYmfig, buildYmfig, ymfigToTable } from "../analytics/ymfig";
import { SpecialChart, SPECIAL_CARDS, defaultSpecialConfig, type SpecialCardData, type SpecialKind, type SpecialPrecomputed, type SpecialConfig } from "./AnalyticsSpecial";
import { EmptyState } from "./EmptyState";
import { Segmented } from "./Tabs";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ChevronUpIcon, EllipsisIcon, SheetIcon, XIcon } from "./Icons";
import "../analytics/analytics.css";

const PLUGIN_ID = "ai.cockpit.analytics";
const VIEW_ID = "analytics";

/** 一张表 + 它从哪儿来；存回插件 storage 时只留这三样（DuckDB 大表只留元数据 + 本地路径） */
interface Dataset {
  name: string;
  source: "file" | "paste" | "sample";
  head: string[];
  /** .ymfig 里 head 是显示名、keys 才是字段 key（CSV 导入时没有 keys，由表头推导） */
  keys?: string[];
  rows: (string | number | null)[][];
  /** DuckDB 后端：大文件行数据留在主进程 DuckDB，渲染层只拿统计结果 */
  backend?: "duckdb";
  duckId?: string;
  path?: string;
  format?: string;
  bytes?: number;
  columns?: RecipeField[];
  rowCount?: number | null;
}

/** 这些类型要么连 YieldMind 的晶圆接口、要么要专门的层级 / 坐标字段，平表里给不出意义 */
const HIDDEN_TYPES = new Set<RecipeChartType>(["yield_test_combo"]);
const GROUP_ORDER = ["基础图", "统计图", "领域图", "专用图"];
const TYPES = RECIPE_TYPES.filter((type) => !HIDDEN_TYPES.has(type.value));

const AGG_LABEL: Record<string, string> = { sum: "求和", avg: "平均", count: "计数", min: "最小", max: "最大" };

/** 字段筛选：分类多选值 / 数值区间 / 文本包含（后端 DuckDB 与前端内存同一套语义） */
type FilterSpec =
  | string[]
  | { kind: "range"; min?: number; max?: number }
  | { kind: "number"; op?: string; min?: number; max?: number }
  | { kind: "enum"; values: string[]; includeEmpty?: boolean }
  | { kind: "text"; text: string };

interface FilterChoice {
  field: RecipeField;
  values: string[];
  total: number;
  truncated: boolean;
}

interface MarkState {
  clauses: Record<string, string[]>;
  keys: string[];
  label: string;
}

const TABLE_PAGE_SIZE = 200;

function filterSpecActive(spec: FilterSpec | undefined): boolean {
  if (!spec) return false;
  if (Array.isArray(spec)) return spec.length > 0;
  if (spec.kind === "enum") return spec.values.length > 0 || Boolean(spec.includeEmpty);
  if (spec.kind === "range" || spec.kind === "number") return spec.min != null || spec.max != null;
  return Boolean(spec.text.trim());
}

function filterSpecSummary(spec: FilterSpec): string {
  if (Array.isArray(spec)) {
    return spec.length <= 2 ? spec.join(" / ") : `${spec.slice(0, 2).join(" / ")} +${spec.length - 2}`;
  }
  if (spec.kind === "enum") {
    const vals = spec.values;
    return `${vals.length <= 2 ? vals.join(" / ") : `${vals.slice(0, 2).join(" / ")} +${vals.length - 2}`}${spec.includeEmpty ? " + 空" : ""}`;
  }
  if (spec.kind === "range" || spec.kind === "number") {
    const lo = spec.min != null ? String(spec.min) : "-∞";
    const hi = spec.max != null ? String(spec.max) : "∞";
    const op = spec.kind === "number" ? spec.op || "between" : "between";
    if (op === "eq") return `= ${lo}`;
    if (op === "ne") return `≠ ${lo}`;
    if (op === "lt") return `< ${lo}`;
    if (op === "lte") return `≤ ${lo}`;
    if (op === "gt") return `> ${lo}`;
    if (op === "gte") return `≥ ${lo}`;
    if (op === "outside") return `区间外 ${lo} ~ ${hi}`;
    return `${lo} ~ ${hi}`;
  }
  return `包含 “${spec.text.trim()}”`;
}

function rowMatchesSpec(value: string | number | null | undefined, spec: FilterSpec): boolean {
  if (Array.isArray(spec)) return spec.includes(String(value ?? "（空）"));
  if (spec.kind === "enum") {
    const t = String(value ?? "");
    return spec.values.includes(t) || (Boolean(spec.includeEmpty) && t === "");
  }
  if (spec.kind === "range" || spec.kind === "number") {
    const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/[%,\s]/g, ""));
    if (!Number.isFinite(n)) return false;
    const op = spec.kind === "number" ? spec.op || "between" : "between";
    if (op === "eq") return spec.min != null && n === spec.min;
    if (op === "ne") return spec.min != null && n !== spec.min;
    if (op === "lt") return spec.min != null && n < spec.min;
    if (op === "lte") return spec.min != null && n <= spec.min;
    if (op === "gt") return spec.min != null && n > spec.min;
    if (op === "gte") return spec.min != null && n >= spec.min;
    if (op === "outside") return (spec.min != null && n < spec.min) || (spec.max != null && n > spec.max);
    if (spec.min != null && n < spec.min) return false;
    if (spec.max != null && n > spec.max) return false;
    return true;
  }
  return String(value ?? "").toLowerCase().includes(spec.text.trim().toLowerCase());
}

/** DataTable 列级筛选（ColFilter）→ DuckDB 下推 FilterSpec */
function colFilterToSpec(cf: ColFilter | undefined): FilterSpec | null {
  if (!cf) return null;
  if ((cf.text ?? "").trim()) return { kind: "text", text: String(cf.text).trim() };
  if ((cf.values?.length ?? 0) > 0 || cf.includeEmpty) {
    return { kind: "enum", values: cf.values ?? [], includeEmpty: Boolean(cf.includeEmpty) };
  }
  const hasMin = (cf.min ?? "").trim() !== "";
  const hasMax = (cf.max ?? "").trim() !== "";
  if (!hasMin && !hasMax) return null;
  return {
    kind: "number",
    op: cf.op || "between",
    ...(hasMin ? { min: Number(cf.min) } : {}),
    ...(hasMax ? { max: Number(cf.max) } : {}),
  };
}

interface SavedView {
  id: string;
  name: string;
  at: number;
  datasetKey: string;
  datasetName: string;
  duckPath?: string | null;
  recipe: ChartRecipe | null;
  filters: Record<string, FilterSpec>;
  view: "overview" | "chart" | "table";
  special: SpecialKind | null;
  specialCfg: SpecialConfig;
  hidden: string[];
  mark: MarkState | null;
}

/** 稳定行键（DuckDB 分页/排序/筛选后仍能对上同一行；按单元格内容做 64 位双哈希） */
function stableRowKey(row: (string | number | null)[]): string {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  for (let i = 0; i < row.length; i += 1) {
    const s = row[i] == null ? "∅" : `${typeof row[i]}:${String(row[i])}`;
    for (let j = 0; j < s.length; j += 1) {
      const c = s.charCodeAt(j);
      h1 = Math.imul(h1 ^ c, 16777619);
      h2 = Math.imul(h2 ^ c, 2246822519);
    }
    h1 = Math.imul(h1 ^ 0x1f, 16777619);
    h2 = Math.imul(h2 ^ 0x1f, 3266489917);
  }
  return `k${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/**
 * 图表分析：挂在插件工作台右栏（Chat 在左、分析面板在右），跟对话联动。
 *
 * 不是独立页面也不是 iframe：同一棵 React 树，直接吃 design-system token。
 * 联动：点图上的类目 / 表格里的行 → 把「这张图 · 这一列 · 这个值」作为 plugin-element
 * 上下文塞进 Chat composer（发下一条消息时随 prompt 一起进模型，见 electron/ui-context.mjs）。
 */
export function Analytics({ act, onContext, context, openRequest }: {
  act: (type: string, payload?: unknown) => Promise<any>;
  /** 把选中的图表元素 / 表格行交给 Chat（composer 上的上下文 chip） */
  onContext?: (ctx: ElementContext) => void;
  /** 当前 composer 上的上下文；清掉时面板里的选中态也一起清 */
  context?: ElementContext | null;
  /** 助手工具 / 插件调用的一次性打开请求 */
  openRequest?: { id?: string; payload?: unknown; n?: number } | null;
}) {
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [recipe, setRecipe] = useState<ChartRecipe | null>(null);
  const [view, setView] = useState<"overview" | "chart" | "table">("overview");
  /** 「更多组件」里选中的专用图（不走 ChartRecipe） */
  const [special, setSpecial] = useState<SpecialKind | null>(null);
  const [specialCfg, setSpecialCfg] = useState<SpecialConfig>({});
  /** 概览里按类别看（全部 / 基础图 / 统计图 / 领域图 / 专用图 / 更多组件） */
  const [category, setCategory] = useState("全部");
  const [sheet, setSheet] = useState<"fields" | "options" | "filters" | "views" | null>(null);
  /** 数据筛选：字段 key → 多选值 / 数值区间 / 文本包含；概览 / 图表 / 表格一起生效 */
  const [filters, setFilters] = useState<Record<string, FilterSpec>>({});
  const [filterQuery, setFilterQuery] = useState<Record<string, string>>({});
  /** 标记（Spotfire marking）：图表点击 / 表格行点击 / 勾选共用；可仅看已标记 */
  const [mark, setMark] = useState<MarkState | null>(null);
  const [markOnly, setMarkOnly] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [savedViews, setSavedViews] = useState<SavedView[]>(() => {
    try {
      const raw = window.localStorage.getItem("cockpit.analytics.views");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, 30) : [];
    } catch { return []; }
  });
  const [viewName, setViewName] = useState("");
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(false);
  const [chartHeight, setChartHeight] = useState(300);
  const [picked, setPicked] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  /** 框选缩放前的坐标范围；非 null = 当前处于缩放态，显示平移/复位控件 */
  const [zoomBackup, setZoomBackup] = useState<{
    xMin?: number | null; xMax?: number | null; yMin?: number | null; yMax?: number | null;
  } | null>(null);
  /** DuckDB 数据集：样本表（概览 / 特殊图 / 表格预览）、聚合图数据、筛选取值 */
  const [duckSample, setDuckSample] = useState<RecipeTable | null>(null);
  const [duckChart, setDuckChart] = useState<{ data: RecipeChartData | null; facets: { label: string; data: RecipeChartData }[] } | null>(null);
  const [duckOverview, setDuckOverview] = useState<Record<string, RecipeChartData | null>>({});
  const [duckSpecialData, setDuckSpecialData] = useState<SpecialPrecomputed | null>(null);
  /** SheetTable 的编辑会话提升到面板层：切到图表/概览再切回表格仍保留修改与撤销栈 */
  const [sheetSession, setSheetSession] = useState<{
    overrides: Map<string, SheetEditValue>;
    undoStack: SheetChange[][];
    redoStack: SheetChange[][];
  }>(() => ({ overrides: new Map(), undoStack: [], redoStack: [] }));
  /** DuckDB 待导出修改的原始行值：rowKey → 该行原始 fields 顺序值（只存被改过的行） */
  const [duckEditBases, setDuckEditBases] = useState<Map<string, (string | number | boolean | null)[]>>(() => new Map());
  const [duckFilterChoices, setDuckFilterChoices] = useState<FilterChoice[]>([]);
  const [duckFilteredTotal, setDuckFilteredTotal] = useState<number | null>(null);
  const [duckTableData, setDuckTableData] = useState<RecipeTable | null>(null);
  const [duckTableTotal, setDuckTableTotal] = useState<number | null>(null);
  const [duckTableBusy, setDuckTableBusy] = useState(false);
  const [tableQueryState, setTableQueryState] = useState<{ sorts: SortSpec[]; query: string; page: number; pageSize: number }>({
    sorts: [], query: "", page: 0, pageSize: TABLE_PAGE_SIZE,
  });
  const [tableColFilters, setTableColFilters] = useState<Record<string, FilterSpec>>({});
  const [duckBusy, setDuckBusy] = useState(false);
  const [duckError, setDuckError] = useState("");
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<HTMLDivElement>(null);

  const notify = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 2600);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) window.clearTimeout(noticeTimer.current); }, []);

  const invoke = useCallback(
    (method: string, args: Record<string, unknown> = {}) => act("pluginInvoke", { pluginId: PLUGIN_ID, method, args }),
    [act],
  );

  const isDuck = dataset?.backend === "duckdb";
  const rawTable = useMemo<RecipeTable | null>(() => {
    if (!dataset) return null;
    if (isDuck) return null;
    return { head: dataset.head, keys: dataset.keys, rows: dataset.rows };
  }, [dataset, isDuck]);
  const normalizedAll = useMemo(() => normalizeRecipeTable(rawTable), [rawTable]);
  const fields: RecipeField[] = isDuck && dataset?.columns?.length ? dataset.columns : normalizedAll.fields;
  const filterKey = JSON.stringify(filters);
  const filterParam = useMemo(() => {
    const out: Record<string, FilterSpec> = {};
    for (const [key, spec] of Object.entries(filters)) {
      if (Array.isArray(spec)) {
        if (spec.length) out[key] = spec;
      } else if (spec?.kind === "range") {
        if (spec.min != null || spec.max != null) out[key] = { kind: "range", min: spec.min, max: spec.max };
      } else if (spec?.kind === "text") {
        const text = spec.text.trim();
        if (text) out[key] = { kind: "text", text };
      }
    }
    return out;
  }, [filterKey]);

  const overviewCards = useMemo<OverviewCardData[]>(() => (
    TYPES
      .map((t): OverviewCardData => ({ type: t.value, label: t.label, group: t.group, recipe: makeRecipe(t.value, fields) }))
      .filter((card) => Boolean(card.recipe))
  ), [fields]);
  /* 筛选后的行：字段表仍来自原始表（字段不因筛选消失）；markOnly 只在前端内存表按行号筛 */
  const normalized = useMemo(() => {
    const entries = Object.entries(filters).filter(([, spec]) => filterSpecActive(spec));
    const markKeys = markOnly && !isDuck && mark?.keys?.length ? new Set(mark.keys.map(String)) : null;
    if (!entries.length && !markKeys) {
      return { ...normalizedAll, rowIds: normalizedAll.rows.map((_, idx) => idx) };
    }
    const colIndex = new Map(fields.map((f, i) => [f.key, i]));
    const preds = entries
      .map(([key, spec]) => ({ i: colIndex.get(key) ?? -1, spec }))
      .filter((p) => p.i >= 0);
    if (!preds.length && !markKeys) return { ...normalizedAll, rowIds: normalizedAll.rows.map((_, idx) => idx) };
    const rowIds: number[] = [];
    const rows = normalizedAll.rows.filter((row, idx) => {
      if (markKeys && !markKeys.has(String(idx))) return false;
      if (!preds.every((p) => rowMatchesSpec(row[p.i], p.spec))) return false;
      rowIds.push(idx);
      return true;
    });
    return { fields: normalizedAll.fields, labels: normalizedAll.labels, rows, rowIds };
  }, [normalizedAll, filterKey, markOnly, isDuck, mark]);
  const table = useMemo<RecipeTable | null>(() => {
    if (!dataset) return null;
    const rows = isDuck ? (duckSample?.rows ?? []) : normalized.rows;
    return { head: fields.map((f) => f.label), keys: fields.map((f) => f.key), rows };
  }, [dataset, fields, normalized, isDuck, duckSample]);
  const countPending = isDuck && (dataset?.rowCount == null || (Object.keys(filterParam).length > 0 && duckFilteredTotal == null));
  const rowCount = isDuck
    ? (Object.keys(filterParam).length > 0 ? Number(duckFilteredTotal ?? 0) : Number(dataset?.rowCount ?? 0))
    : normalized.rows.length;
  const labelOfField = useCallback((key: string) => fields.find((f) => f.key === key)?.label || key, [fields]);
  const activeFilters = useMemo(
    () => Object.entries(filters)
      .filter(([, spec]) => filterSpecActive(spec))
      .map(([key, spec]) => ({ key, label: labelOfField(key), summary: filterSpecSummary(spec) })),
    [filters, labelOfField],
  );
  const filterCount = activeFilters.length;
  const memoryFilterChoices = useMemo(() => (
    normalizedAll.fields.map((field, idx) => {
      if (field.type !== "category") return null;
      const counts = new Map<string, number>();
      for (const row of normalizedAll.rows) {
        const v = String(row[idx] ?? "（空）");
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      const all = [...counts.keys()].sort((a, b) => {
        const na = Number(a), nb = Number(b);
        return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.localeCompare(b, "zh-CN");
      });
      const values = all.slice(0, 200);
      return { field, values, total: all.length, truncated: all.length > values.length };
    }).filter((item) => item !== null) as FilterChoice[]
  ), [normalizedAll]);
  const filterChoices = isDuck ? duckFilterChoices : memoryFilterChoices;
  const setFieldFilter = useCallback((key: string, spec: FilterSpec | null) => {
    setFilters((prev) => {
      const out = { ...prev };
      if (!spec || !filterSpecActive(spec)) delete out[key];
      else out[key] = spec;
      return out;
    });
    setPicked(null);
  }, []);
  const toggleFilter = useCallback((key: string, value: string) => {
    setFilters((prev) => {
      const cur = Array.isArray(prev[key]) ? (prev[key] as string[]) : [];
      const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
      const out = { ...prev };
      if (next.length) out[key] = next; else delete out[key];
      return out;
    });
    setPicked(null);
  }, []);
  const clearFilters = useCallback(() => { setFilters({}); setFilterQuery({}); setMarkOnly(false); setPicked(null); }, []);
  const clearFieldFilter = useCallback((key: string) => {
    setFilters((prev) => { const out = { ...prev }; delete out[key]; return out; });
    setFilterQuery((prev) => { const out = { ...prev }; delete out[key]; return out; });
    setPicked(null);
  }, []);

  const sheetDataKey = dataset
    ? (isDuck ? (dataset.duckId || dataset.path || dataset.name) : `${dataset.name}:${dataset.source}:${(dataset.head || []).join("|")}`)
    : "";
  useEffect(() => {
    setSheetSession({ overrides: new Map(), undoStack: [], redoStack: [] });
    setDuckEditBases(new Map());
  }, [sheetDataKey]);

  /* 恢复上次的数据集、配方与筛选：面板关掉再打开接着看，不用再导入一次 */
  useEffect(() => {
    void (async () => {
      let saved: any = null;
      try {
        saved = await invoke("analytics.state.load");
        if (saved?.dataset?.backend === "duckdb" && saved.dataset.path) {
          try {
            const meta = await act("analyticsDuckOpen", { path: saved.dataset.path, name: saved.dataset.name });
            setDataset({
              name: meta.name,
              source: "file",
              backend: "duckdb",
              duckId: meta.id,
              path: meta.path,
              head: meta.columns.map((c: RecipeField) => c.label),
              keys: meta.columns.map((c: RecipeField) => c.key),
              columns: meta.columns,
              rowCount: meta.rowCount,
              format: meta.format,
              bytes: meta.bytes,
              rows: [],
            });
            setRecipe(saved.recipe || null);
          } catch (err) {
            setError(`上次的 DuckDB 文件打不开：${String((err as Error)?.message || err)}`);
          }
        } else if (saved?.dataset?.head?.length && saved.dataset.rows?.length) {
          setDataset({ ...saved.dataset, source: saved.dataset.source || "file" });
          setRecipe(saved.recipe ?? suggestRecipe(saved.dataset));
        } else if (saved?.recipe) {
          setRecipe(saved.recipe);
        }
      } catch { /* 插件被禁用时照常能导入用 */ }
      if (saved?.filters && typeof saved.filters === "object" && !Array.isArray(saved.filters)) setFilters(saved.filters);
      setRestored(true);
    })();
  }, [invoke, act]);

  /* 关闭面板 / 切换数据集时释放 DuckDB 实例（2 亿级数据不残留内存） */
  const duckIdRef = useRef<string | null>(null);
  useEffect(() => {
    const id = dataset?.duckId || null;
    const prev = duckIdRef.current;
    if (prev && prev !== id) void act("analyticsDuckClose", { id: prev }).catch(() => undefined);
    duckIdRef.current = id;
  }, [dataset?.duckId, act]);
  useEffect(() => () => {
    const id = duckIdRef.current;
    duckIdRef.current = null;
    if (id) void act("analyticsDuckClose", { id }).catch(() => undefined);
  }, [act]);

  /* 大文件（CSV/JSON）后台精确统计行数：不阻塞打开与图表查询 */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId || dataset.rowCount != null) return;
    let cancelled = false;
    act("analyticsDuckCount", { id: dataset.duckId })
      .then((n: number) => {
        if (cancelled) return;
        setDataset((prev) => (prev && prev.duckId === dataset.duckId ? { ...prev, rowCount: Number(n) || 0 } : prev));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [isDuck, dataset?.duckId, dataset?.rowCount, act]);

  /* DuckDB 样本预览（过滤后；概览特殊图 / 表格前 1000 行）。
     表格视图改走 server 分页（duckTableData），不再只拉 1000 行。 */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId) { setDuckSample(null); return; }
    if (view === "table") return;
    if (view === "chart" && !special) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      act("analyticsDuckRows", { id: dataset.duckId, filters: filterParam, limit: 1000, preview: true })
        .then((res: { head: string[]; keys: string[]; rows: (string | number | null)[][] }) => {
          if (!cancelled) setDuckSample({ head: res.head, keys: res.keys, rows: res.rows });
        })
        .catch(() => { if (!cancelled) setDuckSample(null); });
    }, 60);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isDuck, dataset?.duckId, filterKey, view, special, act]);

  /* DuckDB 筛选取值：打开筛选面板时才从全量 src 枚举（过滤掉当前字段自身的筛选，做到级联） */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId || !dataset.columns?.length) { setDuckFilterChoices([]); return; }
    if (sheet !== "filters") return;
    let cancelled = false;
    const candidates = dataset.columns.filter((c) => c.type === "category").slice(0, 12);
    Promise.all(candidates.map((field) => {
      const others = Object.fromEntries(Object.entries(filterParam).filter(([k]) => k !== field.key));
      return act("analyticsDuckDistinct", { id: dataset.duckId, field: field.key, limit: 100, filters: others })
        .then((rows: { value: string; count: number }[]) => {
          const all = (rows || []).filter((r) => r.value !== "").map((r) => r.value);
          const values = all.slice(0, 100);
          return { field, values, total: all.length, truncated: all.length > 100 };
        })
        .catch(() => null);
    })).then((list) => {
      if (cancelled) return;
      setDuckFilterChoices(list.filter((item) => item !== null && item.values.length > 1) as FilterChoice[]);
    });
    return () => { cancelled = true; };
  }, [isDuck, dataset?.duckId, filterKey, sheet, act]);

  /* DuckDB 筛选后的精确行数（给 footer / 上下文用；与表格计数共用主进程缓存） */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId) { setDuckFilteredTotal(null); return; }
    if (!Object.keys(filterParam).length) { setDuckFilteredTotal(null); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      act("analyticsDuckCount", { id: dataset.duckId, filters: filterParam })
        .then((n: number) => { if (!cancelled) setDuckFilteredTotal(Number(n) || 0); })
        .catch(() => undefined);
    }, 100);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isDuck, dataset?.duckId, filterKey, act]);

  const handleTableQuery = useCallback((q: { sorts: SortSpec[]; filters?: Record<string, ColFilter>; query: string; page: number; pageSize: number }) => {
    setTableQueryState({
      sorts: Array.isArray(q.sorts) ? q.sorts : [],
      query: String(q.query || ""),
      page: Math.max(0, Number(q.page) || 0),
      pageSize: Math.max(1, Number(q.pageSize) || TABLE_PAGE_SIZE),
    });
    const nextFilters: Record<string, FilterSpec> = {};
    for (const [key, cf] of Object.entries(q.filters || {})) {
      const spec = colFilterToSpec(cf);
      if (spec && filterSpecActive(spec)) nextFilters[key] = spec;
    }
    setTableColFilters(nextFilters);
  }, []);

  const tableFilterKey = JSON.stringify(tableColFilters);
  /** 表格查询 = 全局字段筛选 + 表格列级筛选（列筛选只影响表格视图） */
  const tableMergedFilters = useMemo(() => ({ ...filterParam, ...tableColFilters }), [filterKey, tableFilterKey]);

  /* DuckDB 表格 server 分页：排序 / 搜索 / 翻页都下推；大表不再只显示前 1000 行 */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId || view !== "table") return;
    let cancelled = false;
    setDuckTableBusy(true);
    const limit = tableQueryState.pageSize || TABLE_PAGE_SIZE;
    const offset = (tableQueryState.page || 0) * limit;
    const timer = window.setTimeout(() => {
      Promise.all([
        act("analyticsDuckRows", {
          id: dataset.duckId, filters: tableMergedFilters, limit, offset, preview: false,
          sorts: tableQueryState.sorts, query: tableQueryState.query,
        }),
        act("analyticsDuckCount", { id: dataset.duckId, filters: tableMergedFilters, query: tableQueryState.query }).catch(() => null),
      ]).then(([res, total]: [{ head: string[]; keys: string[]; rows: (string | number | null)[][] }, number | null]) => {
        if (cancelled) return;
        setDuckTableData({ head: res.head, keys: res.keys, rows: res.rows });
        setDuckTableTotal(total == null ? null : Number(total) || 0);
        setDuckTableBusy(false);
      }).catch((err: Error) => {
        if (cancelled) return;
        setDuckError(`DuckDB 表格查询失败：${String(err?.message || err)}`);
        setDuckTableBusy(false);
      });
    }, 80);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isDuck, dataset?.duckId, view, filterKey, tableFilterKey, tableQueryState, act]);

  const recipeKey = useMemo(() => (recipe ? JSON.stringify(recipe) : ""), [recipe]);

  useEffect(() => { setZoomBackup(null); }, [dataset?.duckId, dataset?.name, recipe?.type, special]);

  /* DuckDB 主图：把 recipe 下推到 DuckDB，返回聚合后的 RecipeChartData。
     60ms 防抖合并连续改选项（输入框 / 下拉快速切换），主进程还有结果缓存。 */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId || !recipe || view !== "chart" || special) {
      if (!isDuck) return;
      setDuckChart(null);
      return;
    }
    let cancelled = false;
    setDuckBusy(true);
    setDuckError("");
    const timer = window.setTimeout(() => {
      act("analyticsDuckChart", { id: dataset.duckId, recipe, filters: filterParam, overview: false })
        .then((res: { data: RecipeChartData | null; facets: { label: string; data: RecipeChartData }[] }) => {
          if (cancelled) return;
          setDuckChart(res || null);
          setDuckBusy(false);
        })
        .catch((err: Error) => {
          if (cancelled) return;
          setDuckError(`DuckDB 查询失败：${String(err?.message || err)}`);
          setDuckChart(null);
          setDuckBusy(false);
        });
    }, 60);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isDuck, dataset?.duckId, recipeKey, filterKey, view, special, act]);

  /* DuckDB 概览：每张卡都查 sample 表（只做缩略图，不扫 2 亿行） */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId || view !== "overview" || !overviewCards.length) {
      if (!isDuck) return;
      setDuckOverview({});
      setDuckSpecialData(null);
      return;
    }
    let cancelled = false;
    setDuckBusy(true);
    const recipes = overviewCards.filter((card) => card.recipe).map((card) => ({ type: card.type, recipe: card.recipe }));
    const timer = window.setTimeout(() => {
      act("analyticsDuckOverview", { id: dataset.duckId, recipes, filters: filterParam })
        .then((res: Record<string, RecipeChartData | null>) => {
          if (cancelled) return;
          setDuckOverview(res || {});
          setDuckBusy(false);
        })
        .catch((err: Error) => {
          if (cancelled) return;
          setDuckError(`DuckDB 概览失败：${String(err?.message || err)}`);
          setDuckBusy(false);
        });
    }, 70);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isDuck, dataset?.duckId, view, filterKey, fields, act]);

  const specialCfgKey = useMemo(() => JSON.stringify(specialCfg), [specialCfg]);
  const specialQueryFields = useMemo(() => {
    if (!special) return fields;
    if (special === "pivot") return fields;
    const keys = specialCfg.fields?.length ? specialCfg.fields : (defaultSpecialConfig(special, fields).fields ?? []);
    const ordered = keys.map((k) => fields.find((f) => f.key === k)).filter((f): f is RecipeField => Boolean(f));
    return ordered.length ? ordered : fields;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [special, specialCfgKey, fields]);

  /* DuckDB「更多组件」：仪表 / 构成 / 透视走完整 src 聚合；散点矩阵 / 平行坐标用 reservoir 抽样。 */
  useEffect(() => {
    if (!isDuck || !dataset?.duckId || view !== "chart" || !special) { setDuckSpecialData(null); return; }
    let cancelled = false;
    setDuckSpecialData(null);
    const timer = window.setTimeout(() => {
      act("analyticsDuckSpecial", {
        id: dataset.duckId, kind: special,
        fields: specialQueryFields.map((f) => ({ key: f.key, label: f.label, type: f.type })),
        filters: filterParam,
        config: specialCfg,
      }).then((res: SpecialPrecomputed | null) => {
        if (cancelled) return;
        setDuckSpecialData(res || null);
      }).catch((err: Error) => {
        if (cancelled) return;
        setDuckError(`DuckDB 更多组件查询失败：${String(err?.message || err)}`);
        setDuckSpecialData(null);
      });
    }, 80);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [isDuck, dataset?.duckId, view, special, specialQueryFields, specialCfgKey, filterKey, act]);

  useEffect(() => {
    try { window.localStorage.setItem("cockpit.analytics.views", JSON.stringify(savedViews.slice(0, 30))); } catch { /* 存储不可用 */ }
  }, [savedViews]);

  /* 自动保存（防抖）：数据本身只在内存，落盘的是快照 */
  useEffect(() => {
    if (!restored) return;
    const timer = window.setTimeout(() => {
      void invoke("analytics.state.save", { dataset, recipe, filters }).catch(() => undefined);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [dataset, recipe, filterKey, restored, invoke]);

  /* 图跟着面板高度走：量主区（flex:1 的确定高度），减掉底部那行数据源 / 联动提示 */
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      if (box.height > 0) setChartHeight(Math.max(200, Math.min(640, Math.round(box.height - 30))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [dataset, view]);

  /* composer 的上下文被清掉（发送 / 点 ×）时，图上的选中态也一起清 */
  useEffect(() => {
    if (!context) setPicked(null);
    else if (context.pluginId === PLUGIN_ID && context.label && context.label !== picked) setPicked(context.label);
  }, [context, picked]);

  const applyDataset = (next: Dataset) => {
    const parse = { head: next.head, rows: next.rows };
    if (dataset?.duckId) void act("analyticsDuckClose", { id: dataset.duckId }).catch(() => undefined);
    setDuckSample(null);
    setDuckChart(null);
    setDuckOverview({});
      setDuckSpecialData(null);
    setDuckFilterChoices([]);
    setDuckFilteredTotal(null);
    setDuckTableData(null);
    setDuckTableTotal(null);
    setDuckTableBusy(false);
    setTableQueryState({ sorts: [], query: "", page: 0, pageSize: TABLE_PAGE_SIZE });
      setTableColFilters({});
    setDuckError("");
    setDataset(next);
    setRecipe((prev) => (prev ? makeRecipe(prev.type, normalizeRecipeTable(parse).fields) ?? suggestRecipe(parse) : suggestRecipe(parse)));
    setError("");
    setView("overview");
    setPicked(null);
    setSpecial(null);
    setHidden(new Set());
    setFilters({});
    setFilterQuery({});
    setMark(null);
    setMarkOnly(false);
  };

  const loadText = (text: string, name: string, source: Dataset["source"]) => {
    if (text.length > 64 * 1024 * 1024) {
      setError("文本数据超过 64MB：请保存为本地 CSV / Parquet 后用「打开大文件（DuckDB）」打开，避免把千万行读进渲染层。");
      return;
    }
    const parsed = parseTable(text, name);
    if (!parsed.head.length || !parsed.rows.length) {
      setError("没认出表格：需要一行表头 + 至少一行数据（支持 CSV / TSV / 分号 / JSON 数组）。");
      return;
    }
    if (parsed.rows.length > 2_000_000) {
      setError(`行数过多（${parsed.rows.length.toLocaleString()} 行）：请保存为本地 CSV / Parquet，用「打开大文件（DuckDB）」打开（DataTable 会分页/下推查询）。`);
      return;
    }
    applyDataset({ name, source, head: parsed.head, rows: parsed.rows });
    setPasteOpen(false);
    setPasteText("");
  };

  /** DuckDB 大文件：主进程 DuckDB 扫描，渲染层只拿元数据 / 聚合结果 */
  const openDuckPath = async (filePath: string, name?: string) => {
    try {
      setDuckBusy(true);
      if (dataset?.duckId) void act("analyticsDuckClose", { id: dataset.duckId }).catch(() => undefined);
      const meta = await act("analyticsDuckOpen", { path: filePath, name });
      const columns = (meta.columns || []) as RecipeField[];
      const head = columns.map((c) => c.label);
      const keys = columns.map((c) => c.key);
      const cats = columns.filter((c) => c.type === "category");
      const nums = columns.filter((c) => c.type === "number");
      const cat = cats[0];
      const num = nums[0];
      let suggested: ChartRecipe | null = null;
      if (cat && num) {
        const seq = /wafer|lot|date|time|day|month|year|week|step|stage|seq|index|序|日|月|年|周|批|片/i.test(`${cat.key} ${cat.label}`);
        suggested = seq
          ? { type: "line", x: cat.key, y: num.key, agg: "avg", topN: 20 }
          : { type: "bar", x: cat.key, y: num.key, agg: "avg", topN: 20, vertical: true };
      } else if (nums.length >= 2) {
        suggested = { type: "scatter", x: nums[0].key, y: nums[1].key, agg: "avg", topN: 20 };
      } else if (num) {
        suggested = { type: "histogram", x: num.key, y: num.key, value: num.key, agg: "avg", topN: 20 };
      }
      setDataset({
        name: meta.name,
        source: "file",
        backend: "duckdb",
        duckId: meta.id,
        path: meta.path,
        format: meta.format,
        bytes: meta.bytes,
        head,
        keys,
        columns,
        rowCount: meta.rowCount,
        rows: [],
      });
      setRecipe(suggested);
      setError("");
      setDuckError("");
      setDuckSample(null);
      setDuckChart(null);
      setDuckOverview({});
      setDuckSpecialData(null);
      setDuckFilterChoices([]);
      setDuckFilteredTotal(null);
      setDuckTableData(null);
      setDuckTableTotal(null);
      setDuckTableBusy(false);
      setTableQueryState({ sorts: [], query: "", page: 0, pageSize: TABLE_PAGE_SIZE });
      setTableColFilters({});
      setFilters({});
      setFilterQuery({});
      setMark(null);
      setMarkOnly(false);
      setHidden(new Set());
      setPicked(null);
      setSpecial(null);
      setView("overview");
      setSheet(null);
      if (meta.counting) notify("正在后台统计行数…");
      if (meta.format === "csv" && Number(meta.bytes || 0) > 20 * 1024 * 1024) {
        notify("CSV 查询需全表扫描：可在 ⋯ 里「转为 Parquet」提速");
      } else if (meta.format === "parquet") {
        notify("已用 Parquet 列式打开");
      }
    } catch (err) {
      setError(`DuckDB 打开失败：${String((err as Error)?.message || err)}`);
    } finally {
      setDuckBusy(false);
    }
  };

  const openDuckFile = async () => {
    try {
      const picked = await act("analyticsDuckPick");
      if (!picked?.path) return;
      await openDuckPath(picked.path, picked.name);
    } catch (err) {
      setError(`DuckDB 打开失败：${String((err as Error)?.message || err)}`);
    }
  };

  /** .ymfig（YieldMind figure 规格）：recipe + inline dataRef → 表 + 当前配方 */  /** .ymfig（YieldMind figure 规格）：recipe + inline dataRef → 表 + 当前配方 */
  const loadYmfig = (text: string, fileName: string) => {
    try {
      if (text.length > 64 * 1024 * 1024) throw new Error("文件超过 64MB：请先把数据存为 CSV / Parquet，用 DuckDB 打开");
      const parsed = parseYmfig(text, fileName);
      if (parsed.rows.length > 2_000_000) throw new Error(`行数过多（${parsed.rows.length.toLocaleString()} 行）：请保存为 CSV / Parquet 用 DuckDB 打开`);
      const raw = parsed.recipe || {};
      const type = String(raw.type || "");
      if (!type || !(type in RECIPE_SCHEMAS) || HIDDEN_TYPES.has(type as RecipeChartType)) {
        throw new Error(`不支持的图表类型：${type || "（空）"}（支持 chartkit 配方图；custom / yield_test_combo 不在面板里）`);
      }
      const importedFields = normalizeRecipeTable(ymfigToTable(parsed)).fields;
      const base = makeRecipe(type as RecipeChartType, importedFields) || ({ type } as ChartRecipe);
      const merged: Record<string, unknown> = { ...(base as unknown as Record<string, unknown>) };
      for (const [k, v] of Object.entries(raw)) {
        if (k === "kind") continue;
        if (k === "options" && v && typeof v === "object") {
          for (const [ok, ov] of Object.entries(v as Record<string, unknown>)) merged[ok] = ov;
          continue;
        }
        merged[k] = v;
      }
      merged.type = type;
      setDataset({ name: parsed.name, source: "file", head: parsed.head, keys: parsed.keys, rows: parsed.rows });
      setRecipe(merged as unknown as ChartRecipe);
      setError("");
      setFilters({});
      setFilterQuery({});
      setMark(null);
      setMarkOnly(false);
      setDuckTableData(null);
      setDuckTableTotal(null);
      setHidden(new Set());
      setPicked(null);
      setSpecial(null);
      setSheet(null);
      setView("chart");
    } catch (err) {
      setError(String((err as Error)?.message || err));
    }
  };

  /** 助手工具 analytics_open 直接把文件打开到面板（.ymfig / CSV / DuckDB 大文件） */
  const openedRequestRef = useRef(0);
  useEffect(() => {
    const req = openRequest;
    const file = req?.payload && typeof req.payload === "object"
      ? (req.payload as { openFile?: { path?: string; name?: string } }).openFile
      : null;
    if (!file?.path || !req?.n || openedRequestRef.current === req.n) return;
    openedRequestRef.current = req.n;
    void (async () => {
      try {
        const meta = await invoke("analytics.localFile", { path: file.path, name: file.name });
        const name = String(meta?.name || file.name || "file");
        if (meta?.duck || /\.(parquet|pq|ndjson|jsonl)$/i.test(name) || Number(meta?.size || 0) > 8 * 1024 * 1024) {
          await openDuckPath(String(meta?.path || file.path), name);
        } else if (/\.ymfig$/i.test(name)) {
          loadYmfig(String(meta?.text || ""), name);
        } else {
          loadText(String(meta?.text || ""), name, "file");
        }
        notify(`已打开 ${name}`);
      } catch (err) {
        setError(`打开文件失败：${String((err as Error)?.message || err)}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest, invoke, notify]);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    // .ymfig 走本地解析（规格 + inline 数据）；列式格式 / 大文件自动走 DuckDB
    if (/\.ymfig$/i.test(file.name)) {
      const text = await file.text();
      loadYmfig(text, file.name);
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const columnar = ["parquet", "pq", "ndjson", "jsonl"].includes(ext);
    const big = file.size > 8 * 1024 * 1024;
    if (columnar || big) {
      const filePath = window.harness?.getPathForFile?.(file) || "";
      if (filePath) {
        await openDuckPath(filePath, file.name);
        notify(big ? "大文件已自动切换到 DuckDB" : "列式文件已用 DuckDB 打开");
        return;
      }
      setError(big || columnar ? "大文件 / Parquet 请用「打开大文件（DuckDB）」选择本地文件。" : "读取文件失败");
      return;
    }
    const text = await file.text();
    loadText(text, file.name, "file");
  };

  const baseName = () => (dataset?.name || "chart").replace(/\.[a-z0-9]+$/i, "");

  /** 把当前会话的跨页修改整理成 DuckDB 导出补丁（只含真正改过的单元格） */
  const duckExportEdits = useMemo(() => {
    if (!isDuck || !sheetSession.overrides.size || !duckEditBases.size) return [];
    const byRow = new Map<string, Record<string, SheetEditValue>>();
    for (const [k, v] of sheetSession.overrides) {
      const at = k.indexOf("\u0001");
      if (at < 0) continue;
      const rk = k.slice(0, at), ck = k.slice(at + 1);
      const rec = byRow.get(rk) ?? {};
      rec[ck] = v;
      byRow.set(rk, rec);
    }
    const out: { base: (string | number | boolean | null)[]; changes: Record<string, SheetEditValue> }[] = [];
    for (const [rk, changes] of byRow) {
      const base = duckEditBases.get(rk);
      if (!base) continue;
      const real: Record<string, SheetEditValue> = {};
      for (const [col, val] of Object.entries(changes)) {
        const idx = fields.findIndex((f) => f.key === col);
        if (idx < 0) continue;
        const orig = base[idx];
        if ((orig == null ? null : String(orig)) === (val == null ? null : String(val))) continue;
        real[col] = val;
      }
      if (Object.keys(real).length) out.push({ base, changes: real });
    }
    return out;
  }, [isDuck, sheetSession.overrides, duckEditBases, fields]);

  /** 导出 .ymfig：当前配方 + inline 数据；DuckDB 大数据集导出抽样预览（最多 1000 行） */
  const exportYmfig = () => {
    if (!dataset || !recipe) return;
    const rows = isDuck ? (duckSample?.rows ?? []) : dataset.rows;
    if (isDuck && !rows.length) { setError("DuckDB 抽样尚未加载完成，稍后再导出 .ymfig"); return; }
    const doc = buildYmfig({
      title: isDuck ? `${dataset.name}（抽样 ${rows.length} 行）` : dataset.name,
      recipe: recipe as unknown as Record<string, unknown>,
      head: isDuck ? fields.map((f) => f.label) : dataset.head,
      keys: isDuck ? fields.map((f) => f.key) : dataset.keys,
      rows: isDuck ? (rows as (string | number | null)[][]) : dataset.rows,
    });
    const blob = new Blob([JSON.stringify(doc, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${baseName()}${isDuck ? "-sample" : ""}.ymfig`;
    a.click();
    URL.revokeObjectURL(url);
    notify(isDuck ? `已导出 .ymfig（抽样 ${rows.length} 行）` : "已导出 .ymfig");
  };

  /** 导出数据 CSV：内存表导出当前筛选后的行；DuckDB 在主进程用 COPY 全量导出筛选结果 */
  const exportCsv = async () => {
    if (!dataset) return;
    if (isDuck) {
      try {
        const res = await act("analyticsDuckExportCsv", { id: dataset.duckId, filters: filterParam, name: baseName(), edits: duckExportEdits });
        if (res?.path) notify(duckExportEdits.length ? `已导出 CSV（含 ${duckExportEdits.length} 行修改）` : "已导出 CSV");
      } catch (err) {
        setError(`导出 CSV 失败：${String((err as Error)?.message || err)}`);
      }
      return;
    }
    const rows = normalized.rows.map((row) => row.map((cell) => cell ?? ""));
    downloadCsv(`${baseName()}${filterCount ? "-filtered" : ""}.csv`, fields.map((f) => f.label), rows);
    notify("已导出 CSV");
  };

  /** 导出当前图表 PNG（Skia 离屏固定 1600×900，不按屏幕大小截图） */
  const exportChartPng = async () => {
    if (!dataset) return;
    const url = await chartImageToDataUrl(chartRef.current);
    if (!url) { setError("当前视图没有可导出的 Skia 图表（透视表请用表格导出）"); return; }
    const a = document.createElement("a");
    a.href = url;
    a.download = `${baseName()}-${recipe?.type || special || "chart"}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    notify("已导出 PNG（1600×900）");
  };

  /** 复制当前图表 PNG 到剪贴板（走主进程 ClipboardItem，微信/飞书/文档可直接粘贴） */
  const copyChartPng = async () => {
    if (!dataset) return;
    const url = await chartImageToDataUrl(chartRef.current);
    if (!url) { setError("当前视图没有可复制的 Skia 图表（透视表请用表格导出）"); return; }
    try {
      const res = await window.harness?.clipboardWriteImage?.(url);
      if (res && res.ok === false) throw new Error(res.error || "剪贴板不可用");
      notify("已复制图表 PNG 到剪贴板（1600×900）");
    } catch (err) {
      setError(`复制图表失败：${String((err as Error)?.message || err)}`);
    }
  };

  /** 导出当前图表 PDF（把 1600×900 PNG 嵌入 A4 HTML，走主进程 printToPDF） */
  const exportChartPdf = async () => {
    if (!dataset) return;
    const url = await chartImageToDataUrl(chartRef.current);
    if (!url) { setError("当前视图没有可导出的 Skia 图表（透视表请用表格导出）"); return; }
    const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
    const title = `${dataset.name} · ${recipe ? (RECIPE_SCHEMAS[recipe.type]?.label || recipe.type) : (special ? (SPECIAL_CARDS.find((c) => c.kind === special)?.label || special) : "分析图")}`;
    const meta = `${rowCount.toLocaleString()} 行 × ${fields.length} 列${isDuck ? " · DuckDB" : ""}${filterCount ? ` · ${activeFilters.map((f) => `${f.label} ${f.summary}`).join(" · ")}` : ""}`;
    const html = `<!doctype html><meta charset="utf-8"><style>body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;padding:20px;color:#111}.t{font-size:16px;font-weight:700;margin:0 0 4px}p{font-size:11px;color:#666;margin:0 0 14px}img{width:100%;height:auto;border:1px solid #ddd;border-radius:4px}</style><div class="t">${esc(title)}</div><p>${esc(meta)}</p><img src="${url}" alt="${esc(title)}">`;
    try {
      const saved = await window.harness?.exportPdf?.(html, title.replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 50) || baseName());
      if (saved) notify(`已导出 PDF：${saved}`);
    } catch (err) {
      setError(`导出 PDF 失败：${String((err as Error)?.message || err)}`);
    }
  };

  const saveCurrentView = () => {
    if (!dataset) return;
    const name = viewName.trim() || `${dataset.name} · ${new Date().toLocaleString("zh-CN", { hour12: false })}`;
    const item: SavedView = {
      id: (crypto as unknown as { randomUUID?: () => string }).randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name, at: Date.now(), datasetKey: sheetDataKey, datasetName: dataset.name,
      duckPath: isDuck ? (dataset.path || null) : null,
      recipe, filters, view, special, specialCfg, hidden: [...hidden], mark,
    };
    setSavedViews((prev) => [item, ...prev].slice(0, 30));
    setViewName("");
    notify(`已保存视图「${name}」`);
  };

  const applySavedView = (item: SavedView) => {
    setRecipe(item.recipe ?? null);
    setFilters(item.filters ?? {});
    setFilterQuery({});
    setView(item.view || "chart");
    setSpecial(item.special ?? null);
    setSpecialCfg(item.specialCfg ?? {});
    setHidden(new Set(item.hidden ?? []));
    setMark(item.mark ?? null);
    setMarkOnly(false);
    setPicked(null);
    setSheet(null);
  };

  const openSavedView = async (item: SavedView) => {
    if (item.datasetKey === sheetDataKey) {
      applySavedView(item);
      notify(`已打开视图「${item.name}」`);
      return;
    }
    if (item.duckPath) {
      await openDuckPath(item.duckPath, item.datasetName);
      applySavedView(item);
      notify(`已重新打开 ${item.datasetName} 并应用视图「${item.name}」`);
      return;
    }
    setError("这个视图绑定的是内存数据集：请重新导入原文件后再打开，或保存为 DuckDB 大文件 / .ymfig");
  };

  const copyCurrentViewJson = async () => {
    if (!dataset) return;
    const text = JSON.stringify({
      dataset: dataset.name, duckPath: isDuck ? dataset.path : undefined,
      recipe, filters, view, special, specialCfg, hidden: [...hidden], mark,
    }, null, 2);
    try {
      if (window.harness?.clipboardWrite) await window.harness.clipboardWrite(text);
      else await copyText(text);
      notify("已复制当前视图 JSON");
    } catch (err) {
      setError(`复制失败：${String((err as Error)?.message || err)}`);
    }
  };

  /** 复制当前数据（TSV）：DuckDB 复制当前预览（最多 1000 行），小表复制当前筛选后的行 */
  const copyDataTsv = async () => {
    if (!dataset) return;
    const rows = isDuck ? (duckSample?.rows ?? []) : normalized.rows;
    if (!rows.length) { setError("当前没有可复制的数据"); return; }
    const clean = (v: unknown) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
    const head = fields.map((f) => clean(f.label)).join("\t");
    const body = (rows as (string | number | null)[][]).map((row) => fields.map((_, i) => clean(row[i])).join("\t"));
    const text = [head, ...body].join("\n");
    try {
      if (window.harness?.clipboardWrite) await window.harness.clipboardWrite(text);
      else await copyText(text);
      notify(isDuck ? `已复制 TSV（预览 ${rows.length} 行）` : `已复制 TSV（${rows.length} 行）`);
    } catch (err) {
      setError(`复制失败：${String((err as Error)?.message || err)}`);
    }
  };

  /** DuckDB 源表另存为 Parquet（后续打开 / 查询走列式裁剪） */
  const convertToParquet = async () => {
    if (!dataset?.duckId) return;
    try {
      const res = await act("analyticsDuckExportParquet", { id: dataset.duckId, name: baseName() });
      if (res?.path) notify("已导出 Parquet，可用 DuckDB 打开");
    } catch (err) {
      setError(`转为 Parquet 失败：${String((err as Error)?.message || err)}`);
    }
  };

  const resetChart = () => {
    if (!recipe) return;
    setRecipe(makeRecipe(recipe.type, fields));
    setPicked(null);
    setHidden(new Set());
    notify("已恢复默认字段与选项");
  };

  const clear = () => {
    if (dataset?.duckId) void act("analyticsDuckClose", { id: dataset.duckId }).catch(() => undefined);
    setDataset(null);
    setRecipe(null);
    setPicked(null);
    setSpecial(null);
    setSpecialCfg({});
    setFilters({});
    setFilterQuery({});
    setMark(null);
    setMarkOnly(false);
    setHidden(new Set());
    setDuckSample(null);
    setDuckChart(null);
    setDuckOverview({});
      setDuckSpecialData(null);
    setDuckFilterChoices([]);
    setDuckFilteredTotal(null);
    setDuckTableData(null);
    setDuckTableTotal(null);
    setDuckTableBusy(false);
    setDuckError("");
    void invoke("analytics.state.clear").catch(() => undefined);
  };

  const setChannel = (key: string, value: unknown) => {
    setRecipe((prev) => (prev ? { ...prev, [key]: value } : prev));
    setPicked(null);
  };

  const changeType = (type: RecipeChartType) => {
    setRecipe(makeRecipe(type, fields));
    setPicked(null);
    setHidden(new Set());
  };

  /** 点图上的类目 / 点：把这一点的口径 + 字段 + 值做成 plugin-element 上下文交给 Chat */
  const pickChartValue = (value: string) => {
    setPicked(value);
    if (recipe) {
      const fieldKey = recipe.type === "heatmap" || recipe.type === "scorecard"
        ? (recipe.value || recipe.x)
        : (recipe.x || recipe.y);
      markValue(fieldKey, value);
    }
    if (!dataset || !recipe || !onContext) return;
    const labelOf = (key?: string | null) => fields.find((f) => f.key === key)?.label || key || "—";
    const spec = RECIPE_SCHEMAS[recipe.type];
    const xLabel = labelOf(recipe.x);
    const yLabel = recipe.type === "heatmap" || recipe.type === "scorecard" ? labelOf(recipe.value) : labelOf(recipe.y);
    const agg = AGG_LABEL[String(recipe.agg || "avg")] || String(recipe.agg || "avg");
    const payload = {
      dataset: dataset.name,
      rows: rowCount,
      filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.summary])) : undefined,
      chart: recipe.type,
      chartLabel: spec?.label || recipe.type,
      x: { field: xLabel, value },
      y: { field: yLabel, agg },
      colorBy: recipe.colorBy ? labelOf(recipe.colorBy) : null,
      recipe,
    };
    onContext({
      kind: "plugin-element",
      pluginId: PLUGIN_ID,
      viewId: VIEW_ID,
      label: value,
      payload,
      url: "",
      selector: `图表分析 · ${spec?.label || recipe.type} · ${xLabel} = ${value}`,
      tag: "plugin",
      text: `${spec?.label || recipe.type}：${xLabel} = ${value}；纵轴 ${yLabel}（${agg}）`,
      outerHTML: "",
      component: "图表分析",
      source: { file: dataset.name },
    });
  };

  /** 图表拖拽框选：散点 → 按框内点坐标缩放；类目图 / 表格 → 多值联动标记 */
  const applyChartBrush = useCallback((info: SkiaBrushInfo) => {
    if (!recipe) return;
    if (recipe.type === "wafermap" || recipe.type === "trellis" || recipe.type === "radar" || recipe.type === "corrmatrix" || recipe.type === "genealogy") {
      notify("这张图请点击单个元素带入对话；框选联动支持柱 / 线 / 散点 / 热图等图");
      return;
    }
    const points = (info.points || []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    const xField = fields.find((f) => f.key === recipe.x);
    const yField = fields.find((f) => f.key === recipe.y);
    if (points.length && recipe.type === "scatter" && xField?.type === "number" && yField?.type === "number") {
      const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
      let xlo = Math.min(...xs), xhi = Math.max(...xs), ylo = Math.min(...ys), yhi = Math.max(...ys);
      if (xlo === xhi) { xlo -= 1; xhi += 1; }
      if (ylo === yhi) { ylo -= 1; yhi += 1; }
      const padX = (xhi - xlo) * 0.05, padY = (yhi - ylo) * 0.05;
      let nxMin = xlo - padX, nxMax = xhi + padX, nyMin = ylo - padY, nyMax = yhi + padY;
      if (recipe.xScale === "log") { nxMin = Math.max(1e-9, xlo) / 1.1; nxMax = xhi * 1.1; }
      if (recipe.yScale === "log") { nyMin = Math.max(1e-9, ylo) / 1.1; nyMax = yhi * 1.1; }
      setZoomBackup((prev) => prev ?? { xMin: recipe.xMin, xMax: recipe.xMax, yMin: recipe.yMin, yMax: recipe.yMax });
      setRecipe((prev) => (prev ? { ...prev, xMin: nxMin, xMax: nxMax, yMin: nyMin, yMax: nyMax } : prev));
      setPicked(null);
      notify(`已框选 ${points.length} 个点 · 缩放至该范围（可平移 / 复位）`);
      return;
    }
    const values = [...new Set((info.values || []).filter((v) => v !== ""))];
    if (!values.length) { notify("框选范围内没有可标记的数据点"); return; }
    let fieldKey = recipe.x || recipe.value || recipe.y;
    if (recipe.type === "histogram" || recipe.type === "distribution_alt" || recipe.type === "capability" || recipe.type === "imr") {
      fieldKey = recipe.value || recipe.x;
    }
    const clauses: Record<string, string[]> = {};
    if (recipe.type === "heatmap" || recipe.type === "scorecard") {
      const rowsSet = new Set<string>(), colsSet = new Set<string>();
      for (const v of values) {
        const at = v.indexOf(" · ");
        if (at > 0) { rowsSet.add(v.slice(0, at)); colsSet.add(v.slice(at + 3)); }
      }
      if (recipe.y && rowsSet.size) clauses[recipe.y] = [...rowsSet];
      if (recipe.x && colsSet.size) clauses[recipe.x] = [...colsSet];
    } else if (fieldKey) {
      clauses[fieldKey] = values;
    }
    if (!Object.keys(clauses).length) { notify("框选范围内没有可标记的数据点"); return; }
    const labelKey = Object.keys(clauses)[0];
    setMark({
      clauses,
      keys: [],
      label: `${labelOfField(labelKey)} = ${values.length <= 2 ? values.join(" / ") : `${values.slice(0, 2).join(" / ")} +${values.length - 2}`}（框选 ${values.length} 项）`,
    });
    setPicked(values.length === 1 ? values[0] : null);
    notify(`已框选 ${values.length} 项 · 表格与其他视图已联动标记`);
  }, [recipe, fields, labelOfField, notify]);

  const panChart = useCallback((dx: number, dy: number) => {
    setRecipe((prev) => {
      if (!prev) return prev;
      const next = { ...prev };
      const shift = (lo?: number | null, hi?: number | null): [number | undefined, number | undefined] => {
        if (lo == null || hi == null || !Number.isFinite(Number(lo)) || !Number.isFinite(Number(hi))) return [undefined, undefined];
        const a = Number(lo), b = Number(hi), span = (b - a) * 0.15;
        return [a + span * dx, b + span * dx];
      };
      const shiftY = (lo?: number | null, hi?: number | null): [number | undefined, number | undefined] => {
        if (lo == null || hi == null || !Number.isFinite(Number(lo)) || !Number.isFinite(Number(hi))) return [undefined, undefined];
        const a = Number(lo), b = Number(hi), span = (b - a) * 0.15;
        return [a - span * dy, b - span * dy];
      };
      if (dx) {
        const [lo, hi] = shift(prev.xMin, prev.xMax);
        if (lo != null && hi != null) { next.xMin = lo; next.xMax = hi; }
      }
      if (dy) {
        const [lo, hi] = shiftY(prev.yMin, prev.yMax);
        if (lo != null && hi != null) { next.yMin = lo; next.yMax = hi; }
      }
      return next;
    });
  }, []);

  const resetChartZoom = useCallback(() => {
    if (!zoomBackup) return;
    setRecipe((prev) => {
      if (!prev) return prev;
      const next = { ...prev };
      const keys = ["xMin", "xMax", "yMin", "yMax"] as const;
      for (const k of keys) {
        const v = zoomBackup[k];
        if (v == null) delete (next as unknown as Record<string, unknown>)[k];
        else (next as unknown as Record<string, unknown>)[k] = v;
      }
      return next;
    });
    setZoomBackup(null);
    notify("已复位缩放");
  }, [zoomBackup, notify]);

  /** 表格视图点一行：把这一行的字段值作为上下文交给 Chat */
  const pickRow = (row: TableRow, index: number) => {
    if (!dataset || !onContext) return;
    const values: Record<string, string | number | null> = {};
    for (const field of fields) {
      const cell = row[field.key];
      if (cell == null || typeof cell === "object") continue;
      values[field.label] = cell as string | number;
    }
    const summary = Object.entries(values).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(" · ");
    markRows([String(row.__src ?? "")]);
    const xKey = recipe?.x;
    const xVal = xKey ? row[xKey] : null;
    setPicked(xVal != null && String(xVal) !== "" ? String(xVal) : `第 ${index + 1} 行`);
    onContext({
      kind: "plugin-element",
      pluginId: PLUGIN_ID,
      viewId: VIEW_ID,
      label: `第 ${index + 1} 行`,
      payload: { dataset: dataset.name, row: index + 1, values, filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.summary])) : undefined },
      url: "",
      selector: `图表分析 · 表格 · 第 ${index + 1} 行`,
      tag: "plugin",
      text: `表格第 ${index + 1} 行：${summary}`,
      outerHTML: "",
      component: "图表分析",
      source: { file: dataset.name },
    });
  };

  const spec = recipe ? RECIPE_SCHEMAS[recipe.type] : null;

  /* ---- 概览：各图表类型都出一张缩略图，点哪张看哪张大图 / 带入对话（PNG + 口径） ---- */
  const overviewTable = useMemo<RecipeTable | null>(() => {
    if (!dataset) return null;
    if (isDuck) return duckSample;
    // 概览只是缩略图：超过 2000 行先取前 2000 行，别为了 26 张预览卡把整张大表算一遍
    const rows = normalized.rows.length > 2000 ? normalized.rows.slice(0, 2000) : normalized.rows;
    return { head: fields.map((f) => f.label), keys: fields.map((f) => f.key), rows };
  }, [dataset, normalized, fields, isDuck, duckSample]);
  const useCard = (card: OverviewCardData) => {
    if (!card.recipe) return;
    setRecipe(card.recipe);
    setSheet(null);
    setPicked(null);
    setSpecial(null);
    setView("chart");
  };

  /** 卡片上的「配置」：直接进图表视图并展开字段绑定（Color By / Size By / 分面…） */
  const configCard = (card: OverviewCardData) => {
    if (!card.recipe) return;
    setRecipe(card.recipe);
    setPicked(null);
    setSpecial(null);
    setView("chart");
    setSheet("fields");
  };

  const openSpecial = (card: SpecialCardData) => {
    setSpecial(card.kind);
    setSpecialCfg(defaultSpecialConfig(card.kind, fields));
    setSheet(null);
    setPicked(null);
    setView("chart");
  };

  /** 「更多组件」带入对话：PNG（Skia 离屏固定尺寸导出） + 组件口径，同样走 plugin-element 上下文 */
  const askSpecial = async (card: SpecialCardData, el: HTMLElement | null) => {
    if (!dataset) return;
    setPicked(card.label);
    if (!onContext) return;
    let imagePath: string | null = null;
    const dataUrl = await chartImageToDataUrl(el);
    if (dataUrl) {
      try {
        const saved = await invoke("analytics.chartImage.save", { dataUrl, name: `${card.kind}-special` });
        imagePath = saved?.path || null;
      } catch { /* 存图失败也照发文字口径 */ }
    }
    onContext({
      kind: "plugin-element",
      pluginId: PLUGIN_ID,
      viewId: VIEW_ID,
      label: card.label,
      payload: {
        dataset: dataset.name,
        rows: rowCount,
        filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.summary])) : undefined,
        component: card.kind,
        chartLabel: card.label,
        fields: fields.map((f) => f.label),
        image: imagePath,
      },
      url: "",
      selector: `图表分析 · ${card.label}（更多组件）`,
      tag: "plugin",
      text: `${card.label}（${dataset.name}，${rowCount.toLocaleString()} 行${isDuck ? " · DuckDB" : ""}）：${card.hint}`,
      outerHTML: "",
      component: "图表分析",
      source: { file: dataset.name },
      screenshot: imagePath,
    });
  };

  const askChartCard = async (card: OverviewCardData, el: HTMLElement | null) => {
    if (!dataset || !card.recipe) return;
    const chartLabel = RECIPE_SCHEMAS[card.recipe.type]?.label || card.label;
    setPicked(chartLabel);
    if (!onContext) return;
    let imagePath: string | null = null;
    const dataUrl = await chartImageToDataUrl(el);
    if (dataUrl) {
      try {
        const saved = await invoke("analytics.chartImage.save", { dataUrl, name: `${card.recipe.type}-overview` });
        imagePath = saved?.path || null;
      } catch { /* 存图失败也照发文字口径 */ }
    }
    const labelOf = (key?: string | null) => fields.find((f) => f.key === key)?.label || key || "—";
    const xLabel = labelOf(card.recipe.x);
    const yKey = card.recipe.type === "heatmap" || card.recipe.type === "scorecard" ? card.recipe.value : card.recipe.y;
    const yLabel = labelOf(yKey);
    const agg = AGG_LABEL[String(card.recipe.agg || "avg")] || String(card.recipe.agg || "avg");
    onContext({
      kind: "plugin-element",
      pluginId: PLUGIN_ID,
      viewId: VIEW_ID,
      label: chartLabel,
      payload: {
        dataset: dataset.name,
        rows: rowCount,
        filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.summary])) : undefined,
        chart: card.recipe.type,
        chartLabel,
        x: { field: xLabel },
        y: { field: yLabel, agg },
        recipe: card.recipe,
        fields: fields.map((f) => f.label),
        image: imagePath,
      },
      url: "",
      selector: `图表分析 · ${chartLabel}（概览）`,
      tag: "plugin",
      text: `概览图：${chartLabel} · ${dataset.name}（${rowCount.toLocaleString()} 行${isDuck ? " · DuckDB" : ""}）· X ${xLabel} · Y ${yLabel}（${agg}）`,
      outerHTML: "",
      component: "图表分析",
      source: { file: dataset.name },
      screenshot: imagePath,
    });
  };
  const tableOffset = (tableQueryState.page || 0) * (tableQueryState.pageSize || TABLE_PAGE_SIZE);
  const tableRows = useMemo(() => {
    const source = isDuck
      ? (view === "table" ? (duckTableData?.rows ?? []) : (duckSample?.rows ?? []))
      : normalized.rows;
    return (source as (string | number | null)[][]).map((row, idx): TableRow => {
      const src = isDuck ? (view === "table" ? tableOffset + idx : idx) : (normalized.rowIds?.[idx] ?? idx);
      // DuckDB 分页/排序/筛选后行号会变：表格视图用内容哈希做稳定行键，跨页编辑/选中仍能对上同一行
      const key = isDuck && view === "table" ? stableRowKey(row) : String(src);
      return {
        ...Object.fromEntries(fields.map((field, index) => [field.key, row[index] as string | number | null])),
        __src: src,
        __key: key,
      };
    });
  }, [normalized, fields, isDuck, duckSample, duckTableData, view, tableOffset]);

  const tableColumns = useMemo<TableColumn[]>(
    () => fields.map((field) => ({
      key: field.key,
      label: field.label,
      align: field.type === "number" ? "r" as const : undefined,
      summary: field.type === "number" ? "sum" as const : undefined,
      filter: field.type === "number" ? "number" as const : "text" as const,
      editable: true,
    })),
    [fields],
  );
  const tableRowKey = useCallback((row: TableRow) => String(row.__key ?? row.__src ?? ""), []);

  const editCell = useCallback((row: TableRow, column: TableColumn, value: string | number | null) => {
    const src = Number(row.__src);
    const fieldIndex = fields.findIndex((f) => f.key === column.key);
    if (!Number.isFinite(src) || fieldIndex < 0) return;
    const replace = (rows: (string | number | null)[][], target: number) => rows.map((r, i) => (
      i === target ? r.map((cell, j) => (j === fieldIndex ? value : cell)) : r
    ));
    if (isDuck) {
      if (view === "table") {
        // 服务端表格的修改由 SheetTable 跨页覆盖层承载（按稳定行键保存）；不改本地样本，翻页后仍能命中
        const key = String(row.__key ?? "");
        if (key) {
          setDuckEditBases((prev) => {
            if (prev.has(key)) return prev;
            const next = new Map(prev);
            next.set(key, fields.map((f) => {
              const v = row[f.key];
              return typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v : null;
            }));
            return next;
          });
        }
      } else {
        setDuckSample((prev) => (prev ? { ...prev, rows: replace(prev.rows as (string | number | null)[][], src) } : prev));
      }
    } else {
      setDataset((prev) => (prev ? { ...prev, rows: replace(prev.rows, src) } : prev));
    }
  }, [fields, isDuck, view, tableOffset]);

  const markValue = useCallback((fieldKey: string, value: string) => {
    if (!fieldKey) return;
    const strVal = String(value);
    setMark({
      clauses: { [fieldKey]: [strVal] },
      keys: tableRows
        .filter((r) => String(r[fieldKey] ?? "") === strVal)
        .map((r) => String(r.__key ?? r.__src)),
      label: `${labelOfField(fieldKey)} = ${strVal}`,
    });
  }, [tableRows, labelOfField]);
  const markRows = useCallback((keys: string[]) => {
    setMark(keys.length ? { clauses: {}, keys, label: `已标记 ${keys.length} 行` } : null);
    if (!keys.length) setMarkOnly(false);
  }, []);
  const clearMark = useCallback(() => { setMark(null); setMarkOnly(false); setPicked(null); }, []);
  const filterToMarked = useCallback(() => {
    if (!mark) return;
    if (!isDuck && mark.keys.length) {
      setMarkOnly(true);
      setPicked(null);
      return;
    }
    if (Object.keys(mark.clauses).length) {
      setMarkOnly(false);
      setFilters((prev) => ({ ...prev, ...mark.clauses }));
      setPicked(null);
      return;
    }
    notify(isDuck ? "DuckDB 大表请按类目 / 字段值标记后再仅看" : "当前标记没有可按字段筛选的值");
  }, [mark, isDuck, notify]);

  const markedRowKeys = useMemo(() => {
    const keys = new Set(mark?.keys ?? []);
    if (mark && Object.keys(mark.clauses).length) {
      for (const row of tableRows) {
        if (Object.entries(mark.clauses).every(([field, vals]) => vals.includes(String(row[field] ?? "")))) {
          keys.add(String(row.__key ?? row.__src));
        }
      }
    }
    return [...keys];
  }, [mark, tableRows]);
  const markActive = markedRowKeys.length > 0 || (!!mark && Object.keys(mark.clauses).length > 0);
  const duckSampledView = isDuck && view !== "table"
    && (view === "overview" || (Boolean(special) && ["splom", "parallel"].includes(special!)) || (recipe != null && ["scatter", "distribution_alt", "genealogy"].includes(recipe.type)));

  return (
    <div className="analytics">
      <input
        ref={fileRef}
        type="file"
        accept=".csv,.tsv,.txt,.json,.ndjson,.jsonl,.parquet,.pq,.ymfig,text/csv,text/plain,application/json"
        style={{ display: "none" }}
        onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }}
      />

      {dataset && (
        <div className="analytics-bar">
          {view === "chart" && (special ? (
            <>
              <span className="an-special-name">{SPECIAL_CARDS.find((c) => c.kind === special)?.label || special}</span>
              <button
                className={`btn tiny${sheet === "fields" ? " on" : ""}`}
                aria-expanded={sheet === "fields"}
                onClick={() => setSheet((cur) => (cur === "fields" ? null : "fields"))}
                title="选择这个组件的字段 / 度量 / 行列维度"
              >字段 <ChevronDownIcon size={11} className={sheet === "fields" ? "rot-180" : ""} /></button>
              <button className="btn tiny" onClick={() => { setSpecial(null); setPicked(null); }} title="回到配方图表">返回图表</button>
            </>
          ) : (
            <>
              <select
                id="an-type"
                className="an-type"
                title="图表类型"
                aria-label="图表类型"
                value={recipe?.type || ""}
                onChange={(e) => changeType(e.target.value as RecipeChartType)}
              >
                {GROUP_ORDER.map((group) => {
                  const opts = TYPES.filter((type) => type.group === group);
                  return opts.length ? (
                    <optgroup key={group} label={group}>
                      {opts.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                    </optgroup>
                  ) : null;
                })}
              </select>
              <button
                className={`btn tiny${sheet === "fields" ? " on" : ""}`}
                aria-expanded={sheet === "fields"}
                onClick={() => setSheet((cur) => (cur === "fields" ? null : "fields"))}
                title="字段绑定：X / Y / 颜色 / 分面"
              >字段 <ChevronDownIcon size={11} className={sheet === "fields" ? "rot-180" : ""} /></button>
              <button
                className={`btn tiny${sheet === "options" ? " on" : ""}`}
                aria-expanded={sheet === "options"}
                onClick={() => setSheet((cur) => (cur === "options" ? null : "options"))}
                title="聚合 / 排序 / 刻度 / 参考线等选项"
              >选项 <ChevronDownIcon size={11} className={sheet === "options" ? "rot-180" : ""} /></button>
            </>
          ))}
          <button
            className={`btn tiny${sheet === "filters" ? " on" : ""}`}
            aria-expanded={sheet === "filters"}
            onClick={() => setSheet((cur) => (cur === "filters" ? null : "filters"))}
            title="按字段值筛选，概览 / 图表 / 表格一起生效"
          >筛选</button>
          <span className="spacer" />
          <Segmented
            ariaLabel="概览 / 图表 / 表格"
            value={view}
            onChange={(next) => setView(next as "overview" | "chart" | "table")}
            items={[{ id: "overview", label: "概览" }, { id: "chart", label: "图表" }, { id: "table", label: "表格" }]}
          />
          <button
            className="btn tiny icon"
            title="更多"
            aria-label="更多"
            onClick={(e) => openContextMenu(e, [
              { id: "import", label: "导入文件…", hint: "CSV / TSV / JSON / .ymfig（>8MB 自动走 DuckDB）", onClick: () => fileRef.current?.click() },
              { id: "import-duck", label: "打开大文件（DuckDB）…", hint: "优先 Parquet · CSV / JSON 亿级行下推", onClick: () => void openDuckFile() },
              ...(isDuck && dataset.format !== "parquet" ? [{
                id: "to-parquet",
                label: "转为 Parquet…",
                hint: "ZSTD 列式压缩，后续查询提速",
                onClick: () => void convertToParquet(),
              }] : []),
              { id: "paste", label: "粘贴表格", hint: "Excel / Sheets / CSV 文本", onClick: () => setPasteOpen(true) },
              { id: "sample", label: "换成示例数据", hint: "17×17 晶圆示例", onClick: () => applyDataset({ ...sampleTable(), source: "sample" }) },
              { id: "sep", separator: true },
              {
                id: "export-png",
                label: "导出当前图表 PNG",
                hint: view !== "chart" ? "先切到图表视图" : special === "pivot" ? "透视表请用表格导出" : "1600×900 · Skia",
                disabled: view !== "chart" || !(recipe || special) || special === "pivot",
                onClick: () => void exportChartPng(),
              },
              {
                id: "copy-png",
                label: "复制图表 PNG",
                hint: view !== "chart" ? "先切到图表视图" : special === "pivot" ? "透视表请用表格导出" : "1600×900 · 剪贴板",
                disabled: view !== "chart" || !(recipe || special) || special === "pivot",
                onClick: () => void copyChartPng(),
              },
              {
                id: "export-pdf",
                label: "导出当前图表 PDF",
                hint: view !== "chart" ? "先切到图表视图" : special === "pivot" ? "透视表请用表格导出" : "1600×900 图嵌入 A4",
                disabled: view !== "chart" || !(recipe || special) || special === "pivot",
                onClick: () => void exportChartPdf(),
              },
              {
                id: "copy-data",
                label: "复制数据（TSV）",
                hint: isDuck ? "当前预览（≤1000 行）" : `当前筛选 ${rowCount.toLocaleString()} 行`,
                disabled: rowCount === 0,
                onClick: () => void copyDataTsv(),
              },
              {
                id: "export-csv",
                label: "导出数据（CSV）",
                hint: isDuck ? "DuckDB 全量导出当前筛选" : filterCount ? "当前筛选后的全部行" : "全部行",
                onClick: () => void exportCsv(),
              },
              ...(recipe ?[{
                id: "ymfig",
                label: "导出 .ymfig（图表规格）",
                hint: isDuck ? "抽样 1000 行 inline" : "inline 数据 + 配方",
                disabled: isDuck && !duckSample?.rows?.length,
                onClick: exportYmfig,
              }] : []),
              ...(filterCount ? [{
                id: "clear-filters",
                label: "清除筛选",
                hint: `${filterCount} 个字段`,
                onClick: clearFilters,
              }] : []),
              ...(recipe ? [{
                id: "reset-chart",
                label: "重置图表配置",
                hint: "恢复默认字段与选项",
                onClick: resetChart,
              }] : []),
              {
                id: "saved-views",
                label: "保存的视图 / 书签…",
                hint: savedViews.length ? `已保存 ${savedViews.length} 个 · 打开或保存当前视图` : "保存当前配方 / 筛选 / 图表配置",
                onClick: () => setSheet((cur) => (cur === "views" ? null : "views")),
              },
              { id: "sep", separator: true },
              { id: "clear", label: "清空数据", danger: true, hint: "不删除源文件", onClick: clear },
            ], dataset.name, `${isDuck ? (countPending ? "行数统计中…" : `${rowCount.toLocaleString()} 行`) : `${dataset.rows.length.toLocaleString()} 行`} × ${fields.length} 列${isDuck ? ` · DuckDB${dataset.format ? ` · ${dataset.format.toUpperCase()}` : ""}` : ""}`)}
          ><EllipsisIcon size={13} /></button>
        </div>
      )}

      {sheet === "filters" && dataset && (
        <div className="analytics-panel analytics-filter-panel" role="group" aria-label="数据筛选">
          <div className="analytics-filter-head">
            <b>筛选</b>
            <span className="meta">多选 / 区间 / 包含；概览 · 图表 · 表格一起生效</span>
            <span className="spacer" />
            <button className="btn tiny" onClick={clearFilters} disabled={!filterCount}>清除</button>
          </div>
          {fields.map((field) => {
            const spec = filters[field.key];
            if (field.type === "number") {
              const range = spec && !Array.isArray(spec) && spec.kind === "range" ? spec : { kind: "range" as const };
              const updateRange = (patch: { min?: number; max?: number }) => {
                const min = "min" in patch ? patch.min : range.min;
                const max = "max" in patch ? patch.max : range.max;
                const next = { kind: "range" as const, min, max };
                setFieldFilter(field.key, next.min == null && next.max == null ? null : next);
              };
              return (
                <div className="analytics-field" key={field.key}>
                  <label>{field.label} <span className="meta">数值区间</span></label>
                  <div className="analytics-filter-range">
                    <input
                      type="number"
                      placeholder="最小"
                      value={range.min ?? ""}
                      aria-label={`${field.label} 最小值`}
                      onChange={(e) => updateRange({ min: e.target.value === "" ? undefined : Number(e.target.value) })}
                    />
                    <span>–</span>
                    <input
                      type="number"
                      placeholder="最大"
                      value={range.max ?? ""}
                      aria-label={`${field.label} 最大值`}
                      onChange={(e) => updateRange({ max: e.target.value === "" ? undefined : Number(e.target.value) })}
                    />
                  </div>
                </div>
              );
            }
            const choice = filterChoices.find((item) => item.field.key === field.key);
            const values = choice?.values ?? [];
            const pickedValues = Array.isArray(spec) ? spec : [];
            const q = (filterQuery[field.key] ?? "").toLowerCase();
            const shownValues = q ? values.filter((v) => v.toLowerCase().includes(q)) : values;
            const textSpec = spec && !Array.isArray(spec) && spec.kind === "text" ? spec.text : "";
            return (
              <div className="analytics-field" key={field.key}>
                <label>
                  {field.label}
                  {choice?.truncated ? <span className="meta"> 前 {choice.values.length}/{choice.total}+ 值</span> : null}
                </label>
                {values.length > 6 ? (
                  <input
                    className="analytics-filter-search"
                    type="search"
                    placeholder="找值…"
                    value={filterQuery[field.key] ?? ""}
                    aria-label={`查找 ${field.label} 的值`}
                    onChange={(e) => setFilterQuery((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  />
                ) : null}
                {values.length ? (
                  <div className="analytics-filters">
                    {shownValues.length ? shownValues.map((value) => (
                      <label key={value}>
                        <input
                          type="checkbox"
                          checked={pickedValues.includes(value)}
                          onChange={() => toggleFilter(field.key, value)}
                        />
                        <span className="ellipsis" title={value}>{value}</span>
                      </label>
                    )) : <span className="meta">没有匹配值</span>}
                  </div>
                ) : null}
                <input
                  className="analytics-filter-search"
                  type="search"
                  placeholder="按内容包含筛选…"
                  value={textSpec}
                  aria-label={`${field.label} 包含筛选`}
                  onChange={(e) => {
                    const text = e.target.value;
                    setFieldFilter(field.key, text.trim() ? { kind: "text", text } : null);
                  }}
                />
              </div>
            );
          })}
          {!fields.length ? <div className="an-card-empty">当前表没有可筛选字段</div> : null}
        </div>
      )}
      {view === "chart" && !special && (sheet === "fields" || sheet === "options") && dataset && recipe && spec && (
        <div className="analytics-panel" role="group" aria-label={sheet === "fields" ? "字段绑定" : "图表选项"}>
          {sheet === "fields"
            ? spec.channels.map((channel) => {
              if (channel.key === "axes") {
                const pickedAxes = recipe.axes || [];
                return (
                  <div className="analytics-field" key={channel.key}>
                    <label>{channel.label}</label>
                    <div className="analytics-fields">
                      {channelOptions(fields, channel.kind).map((field) => (
                        <label key={field.key}>
                          <input
                            type="checkbox"
                            checked={pickedAxes.includes(field.key)}
                            onChange={(e) => setChannel("axes", e.target.checked ? [...pickedAxes, field.key] : pickedAxes.filter((key) => key !== field.key))}
                          />
                          <span>{field.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              }
              const value = (recipe as unknown as Record<string, unknown>)[channel.key];
              return (
                <div className="analytics-field" key={channel.key}>
                  <label htmlFor={`an-ch-${channel.key}`}>{channel.label}</label>
                  <select id={`an-ch-${channel.key}`} value={typeof value === "string" ? value : ""} onChange={(e) => setChannel(channel.key, e.target.value || null)}>
                    <option value="">{channel.required ? "— 必填 —" : "（不用）"}</option>
                    {channelOptions(fields, channel.kind).map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}
                  </select>
                </div>
              );
            })
            : spec.options.map((option) => (
              <OptionField key={option.key} option={option} recipe={recipe} onChange={(value) => setChannel(option.key, value)} />
            ))}
        </div>
      )}

      {sheet === "views" && dataset && (
        <div className="analytics-panel" role="group" aria-label="保存的视图" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
          <div className="analytics-filter-head">
            <b>保存的视图 / 书签</b>
            <span className="meta">保存当前数据集下的配方、筛选、图表配置；最多 30 个</span>
            <span className="spacer" />
            <button className="btn tiny" onClick={() => void copyCurrentViewJson()}>复制当前视图 JSON</button>
          </div>
          <div className="analytics-field">
            <label htmlFor="an-view-name">视图名称</label>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                id="an-view-name"
                className="analytics-filter-search"
                value={viewName}
                placeholder="例如：LOT-A 良率异常"
                onChange={(e) => setViewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveCurrentView(); } }}
              />
              <button className="btn tiny primary" onClick={saveCurrentView}>保存当前视图</button>
            </div>
          </div>
          {savedViews.length ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {savedViews.map((item) => (
                <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderTop: "1px solid var(--border)" }}>
                  <span className="ellipsis" style={{ flex: 1, minWidth: 0 }} title={item.name}>
                    <b>{item.name}</b>
                    <span className="meta"> · {item.datasetName} · {new Date(item.at).toLocaleString("zh-CN", { hour12: false })}</span>
                  </span>
                  <button className="btn tiny" onClick={() => void openSavedView(item)}>打开</button>
                  <button
                    className="btn tiny ghost"
                    title="删除这个视图"
                    aria-label={`删除视图 ${item.name}`}
                    onClick={() => setSavedViews((prev) => prev.filter((x) => x.id !== item.id))}
                  ><XIcon size={11} /></button>
                </div>
              ))}
            </div>
          ) : <div className="inline-empty">还没有保存的视图；配置好图表后在这里命名保存。</div>}
        </div>
      )}

      {view === "chart" && special && sheet === "fields" && dataset && (() => {
        const scfg = { ...defaultSpecialConfig(special, fields), ...specialCfg };
        const nums = fields.filter((f) => f.type === "number");
        const cats = fields.filter((f) => f.type === "category");
        const selectedKeys = scfg.fields?.length ? scfg.fields : [];
        const setKeys = (keys: string[]) => setSpecialCfg({ ...specialCfg, fields: keys });
        if (special === "gauge") {
          return (
            <div className="analytics-panel" role="group" aria-label="组件字段">
              <div className="analytics-field">
                <label htmlFor="an-sp-field">数值字段</label>
                <select id="an-sp-field" value={selectedKeys[0] || ""} onChange={(e) => setKeys(e.target.value ? [e.target.value] : [])}>
                  {nums.length ? nums.map((f) => <option key={f.key} value={f.key}>{f.label}</option>) : <option value="">（没有数值字段）</option>}
                </select>
              </div>
            </div>
          );
        }
        if (special === "stacked") {
          return (
            <div className="analytics-panel" role="group" aria-label="组件字段">
              <div className="analytics-field">
                <label htmlFor="an-sp-field">分类字段</label>
                <select id="an-sp-field" value={selectedKeys[0] || ""} onChange={(e) => setKeys(e.target.value ? [e.target.value] : [])}>
                  {cats.length ? cats.map((f) => <option key={f.key} value={f.key}>{f.label}</option>) : <option value="">（没有分类字段）</option>}
                </select>
              </div>
            </div>
          );
        }
        if (special === "splom" || special === "parallel") {
          return (
            <div className="analytics-panel" role="group" aria-label="组件字段">
              <div className="analytics-field">
                <label>数值字段（最多 6 个，按勾选顺序参与）</label>
                <div className="analytics-fields">
                  {nums.map((f) => {
                    const on = selectedKeys.includes(f.key);
                    return (
                      <label key={f.key}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={(e) => {
                            const next = e.target.checked ? [...selectedKeys, f.key].slice(0, 6) : selectedKeys.filter((k) => k !== f.key);
                            setKeys(next);
                          }}
                        />
                        <span>{f.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        }
        if (special === "pivot") {
          const rowDims = scfg.rowDims?.length ? scfg.rowDims : [cats[0]?.key ?? fields[0]?.key].filter(Boolean);
          const row1 = rowDims[0] ?? "";
          const row2 = rowDims[1] ?? "";
          const col = scfg.colDim ?? "";
          const measure = scfg.measure ?? "";
          const setPivot = (patch: Partial<SpecialConfig>) => setSpecialCfg({ ...specialCfg, ...patch });
          const setRow = (index: 0 | 1, key: string) => {
            const next = [index === 0 ? key : row1, index === 1 ? key : row2].filter(Boolean);
            setPivot({ rowDims: next });
          };
          return (
            <div className="analytics-panel" role="group" aria-label="透视表字段">
              <div className="analytics-field">
                <label htmlFor="an-pv-r1">行维度 1</label>
                <select id="an-pv-r1" value={row1} onChange={(e) => setRow(0, e.target.value)}>
                  {fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
              </div>
              <div className="analytics-field">
                <label htmlFor="an-pv-r2">行维度 2（可选）</label>
                <select id="an-pv-r2" value={row2} onChange={(e) => setRow(1, e.target.value)}>
                  <option value="">（无）</option>
                  {fields.filter((f) => f.key !== row1).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
              </div>
              <div className="analytics-field">
                <label htmlFor="an-pv-col">列维度（可选）</label>
                <select id="an-pv-col" value={col} onChange={(e) => setPivot({ colDim: e.target.value || null })}>
                  <option value="">（无）</option>
                  {cats.filter((f) => f.key !== row1 && f.key !== row2).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
              </div>
              <div className="analytics-field">
                <label htmlFor="an-pv-m">度量（均值；不选 = 行数）</label>
                <select id="an-pv-m" value={measure} onChange={(e) => setPivot({ measure: e.target.value || null })}>
                  <option value="">行数</option>
                  {nums.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
              </div>
            </div>
          );
        }
        if (special === "graphical") {
          const rowKey = selectedKeys[0] ?? cats[0]?.key ?? fields[0]?.key ?? "";
          const metricKeys = selectedKeys.slice(1).filter((k) => nums.some((f) => f.key === k));
          const toggleMetric = (key: string, on: boolean) => {
            const next = on ? [...metricKeys, key].slice(0, 5) : metricKeys.filter((k) => k !== key);
            setKeys([rowKey, ...next].filter(Boolean));
          };
          return (
            <div className="analytics-panel" role="group" aria-label="Graphical Table 字段">
              <div className="analytics-field">
                <label htmlFor="an-gt-row">行字段</label>
                <select id="an-gt-row" value={rowKey} onChange={(e) => setKeys([e.target.value, ...metricKeys])}>
                  {fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
              </div>
              <div className="analytics-field">
                <label>数值指标（最多 5 个；按行取均值）</label>
                <div className="analytics-fields">
                  {nums.filter((f) => f.key !== rowKey).map((f) => (
                    <label key={f.key}>
                      <input type="checkbox" checked={metricKeys.includes(f.key)} onChange={(e) => toggleMetric(f.key, e.target.checked)} />
                      <span>{f.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          );
        }
        return null;
      })()}

      {(error || duckError) && (
        <div className="analytics-bar">
          <span className="dot red" />
          <span className="meta" style={{ color: "var(--red)" }}>{error || duckError}</span>
          <button className="btn tiny ghost" onClick={() => { setError(""); setDuckError(""); }} title="关闭提示" aria-label="关闭提示"><XIcon size={12} /></button>
        </div>
      )}

      {!dataset ? (
        <div className="analytics-empty">
          <EmptyState
            title="把一张表变成图"
            desc="小表导入 CSV / 粘贴表格，亿级数据用 DuckDB 打开本地 CSV / Parquet；点图上的类目就把这一个点作为上下文问对话。"
            action={
              <>
                <button className="btn tiny" onClick={() => fileRef.current?.click()}><SheetIcon size={13} />导入文件</button>
                <button className="btn tiny" onClick={() => void openDuckFile()} disabled={duckBusy}>打开大文件（DuckDB）</button>
                <button className="btn tiny" onClick={() => setPasteOpen(true)}>粘贴表格</button>
                <button className="btn tiny ghost" onClick={() => applyDataset({ ...sampleTable(), source: "sample" })}>用示例数据</button>
              </>
            }
          />
        </div>
      ) : (
        <div className="analytics-main" ref={mainRef}>
          {view === "overview" ? (
            <div className="analytics-overview">
              <div className="an-cats">
                <Segmented
                  ariaLabel="图表类别"
                  value={category}
                  onChange={setCategory}
                  items={["全部", ...GROUP_ORDER, "更多组件"].map((name) => ({ id: name, label: name }))}
                />
              </div>
              {GROUP_ORDER.map((group) => {
                if (category !== "全部" && category !== group) return null;
                const cards = overviewCards.filter((card) => card.group === group);
                if (!cards.length) return null;
                return (
                  <section className="an-section" key={group}>
                    <div className="an-section-title">{group}</div>
                    <div className="an-grid">
                      {cards.map((card) => (
                        <OverviewCard
                          key={card.type}
                          card={card}
                          table={overviewTable}
                          active={picked === card.label || (recipe?.type === card.type && picked === (RECIPE_SCHEMAS[recipe.type]?.label || card.label))}
                          precomputed={isDuck ? (duckOverview[card.type] ?? null) : undefined}
                          loading={isDuck && duckBusy && !(card.type in duckOverview)}
                          onUse={() => useCard(card)}
                          onConfig={() => configCard(card)}
                          onAsk={(el) => void askChartCard(card, el)}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
              {(category === "全部" || category === "更多组件") && (
                <section className="an-section">
                  <div className="an-section-title">更多组件</div>
                  <div className="an-grid">
                    {SPECIAL_CARDS.map((card) => (
                      <SpecialCardView
                        key={card.kind}
                        card={card}
                        table={isDuck ? duckSample : overviewTable}
                        fields={fields}
                        active={picked === card.label}
                        onUse={() => openSpecial(card)}
                        onAsk={(el) => void askSpecial(card, el)}
                      />
                    ))}
                  </div>
                </section>
              )}
              {!overviewCards.length && <div className="an-empty">当前字段生成不了图表：检查一下有没有数值列。</div>}
            </div>
          ) : view === "chart" ? (
            <div className="analytics-chart" style={{ height: chartHeight }} ref={chartRef}>
              {zoomBackup && recipe && !special ? (
                <div className="an-zoom-bar" role="group" aria-label="图表缩放与平移">
                  <button type="button" className="btn tiny" title="向左平移" aria-label="向左平移" onClick={() => panChart(-1, 0)}><ChevronLeftIcon size={12} /></button>
                  <button type="button" className="btn tiny" title="向右平移" aria-label="向右平移" onClick={() => panChart(1, 0)}><ChevronRightIcon size={12} /></button>
                  <button type="button" className="btn tiny" title="向上平移" aria-label="向上平移" onClick={() => panChart(0, 1)}><ChevronUpIcon size={12} /></button>
                  <button type="button" className="btn tiny" title="向下平移" aria-label="向下平移" onClick={() => panChart(0, -1)}><ChevronDownIcon size={12} /></button>
                  <button type="button" className="btn tiny" title="复位缩放" onClick={resetChartZoom}>复位</button>
                </div>
              ) : null}
              {special ? (
                <SpecialChart kind={special} table={table} fields={fields} height={Math.max(140, chartHeight - 12)} precomputed={isDuck ? duckSpecialData : undefined} config={specialCfg} />
              ) : recipe ? (
                <RecipeChart
                  table={table}
                  recipe={recipe}
                  height={Math.max(140, chartHeight - 46)}
                  selectedValue={picked}
                  onPickValue={pickChartValue}
                  onBrush={applyChartBrush}
                  zoomable
                  hidden={hidden}
                  onToggleLegend={(key) => setHidden((prev) => {
                    const next = new Set(prev);
                    if (next.has(key)) next.delete(key); else next.add(key);
                    return next;
                  })}
                  precomputedData={isDuck ? (duckChart?.data ?? null) : undefined}
                  precomputedFacets={isDuck ? (duckChart?.facets ?? []) : undefined}
                  loading={isDuck && (duckBusy || !duckChart)}
                />
              ) : <div className="an-empty">选一个图表类型开始。</div>}
            </div>
          ) : (
            <div className="analytics-table">
              <SheetTable
                columns={tableColumns}
                rows={tableRows}
                onRowClick={(row, index) => pickRow(row, index)}
                onCellEdit={(row, column, value) => editCell(row, column, value)}
                onCellEditKey={(rowKey, columnKey, value) => {
                  const fieldIndex = fields.findIndex((f) => f.key === columnKey);
                  const src = Number(rowKey);
                  if (!Number.isFinite(src) || fieldIndex < 0) return;
                  if (!isDuck) {
                    setDataset((prev) => prev ? {
                      ...prev,
                      rows: prev.rows.map((r, i) => (i === src ? r.map((cell, j) => (j === fieldIndex ? value : cell)) : r)),
                    } : prev);
                  }
                }}
                dataKey={sheetDataKey}
                initialOverrides={sheetSession.overrides}
                initialUndoStack={sheetSession.undoStack}
                initialRedoStack={sheetSession.redoStack}
                onOverridesChange={(overrides) => setSheetSession((prev) => (prev.overrides === overrides ? prev : { ...prev, overrides }))}
                onHistoryChange={(undoStack, redoStack) => setSheetSession((prev) => (
                  prev.undoStack === undoStack && prev.redoStack === redoStack ? prev : { ...prev, undoStack, redoStack }
                ))}
                rowKey={tableRowKey}
                mode={isDuck ? "server" : "client"}
                pageSize={isDuck ? (tableQueryState.pageSize || TABLE_PAGE_SIZE) : 0}
                totalRows={isDuck ? Number(duckTableTotal ?? (filterCount ? 0 : dataset.rowCount ?? 0)) : undefined}
                onQueryChange={isDuck ? handleTableQuery : undefined}
                loading={isDuck && duckTableBusy && !duckTableData}
                busy={isDuck && duckTableBusy && !!duckTableData}
                pageSizeOptions={isDuck ? [200, 500, 1000, 2000] : undefined}
                onPageSizeChange={isDuck ? (n) => setTableQueryState((prev) => ({ ...prev, page: 0, pageSize: Math.max(1, n) })) : undefined}
                searchable
                virtual={!isDuck}
                columnPicker
                resizable
                stickyHeader
                copyable
                selectable
                selected={markedRowKeys}
                onSelectionChange={(keys) => markRows(keys)}
                marks={markedRowKeys}
                markKey="__key"
                exportName={dataset.name}
                stateKey="cockpit.analytics.table"
                maxHeight="100%"
              />
            </div>
          )}
          <div className="analytics-foot">
            <span className="ellipsis" title={dataset.name}>{dataset.name}</span>
            <span className="sep" aria-hidden>·</span>
            {isDuck ? (
              <span title={dataset.path || dataset.name}>
                {countPending ? "行数统计中…" : `${rowCount.toLocaleString()} 行`} × {fields.length} 列 · DuckDB{dataset.format ? ` · ${dataset.format.toUpperCase()}` : ""}{filterCount ? "（筛选下推）" : ""}{isDuck && view === "table" ? " · 分页" : ""}
              </span>
            ) : (
              <span title={filterCount || markOnly ? `原始 ${dataset.rows.length.toLocaleString()} 行` : undefined}>
                {filterCount || markOnly ? `${normalized.rows.length.toLocaleString()} / ${dataset.rows.length.toLocaleString()}` : dataset.rows.length.toLocaleString()} 行 × {dataset.head.length} 列
              </span>
            )}
            {isDuck && (duckBusy || duckTableBusy) ? (
              <button
                type="button"
                className="btn tiny"
                title="中断当前 DuckDB 查询"
                onClick={() => void act("analyticsDuckCancel", { id: dataset?.duckId }).catch(() => undefined)}
              >取消查询</button>
            ) : null}
            {duckSampledView ? (
              <span className="an-sample-note" title="DuckDB 下该视图读取 sample 抽样表（≤20,000 行）做形状预览；柱状 / 折线 / 热图等聚合图仍扫全量 src">
                抽样预览{duckSample?.rows?.length != null ? ` ${duckSample.rows.length.toLocaleString()} 行` : ""}
              </span>
            ) : null}
            {activeFilters.map((f) => (
              <button key={f.key} className="an-fchip" onClick={() => clearFieldFilter(f.key)} title={`清除筛选：${f.label}`} aria-label={`清除筛选 ${f.label}`}>
                <span className="ellipsis">{f.label}: {f.summary}</span>
                <XIcon size={10} />
              </button>
            ))}
            {markActive ? (
              <>
                <span className="an-fchip an-mark-chip" title="Spotfire 式标记：图表点击 / 表格行点击 / 勾选共用">
                  <span className="ellipsis">标记：{mark?.label}{markOnly ? "（仅看）" : ""}</span>
                </span>
                <button type="button" className="btn tiny" onClick={filterToMarked} title="把当前标记变成筛选（仅看已标记）">仅看已标记</button>
                <button type="button" className="btn tiny ghost" onClick={clearMark} title="清除标记">清除标记</button>
              </>
            ) : null}
            <span className="spacer" />
            {notice ? <span className="analytics-notice">{notice}</span> : picked
              ? <span className="analytics-picked" title="下一条消息会带上这个上下文">已选 {picked} · 随下一条消息带给对话</span>
              : <span className="analytics-hint">{view === "overview" ? "点缩略图看大图 ·「带入对话」把这张图（PNG + 口径）发给对话" : view === "chart" ? (special ? "「带入对话」把这张图（PNG + 口径）发给对话" : "点图上的类目 → 作为上下文问对话") : "点一行 → 作为上下文问对话"}</span>}
          </div>
        </div>
      )}

      {pasteOpen && (
        <div className="analytics-paste">
          <div className="analytics-bar">
            <b>粘贴表格</b>
            <span className="meta">Excel / Sheets 复制的单元格直接粘，或 CSV 文本</span>
            <span className="spacer" />
            <button className="btn tiny" onClick={() => loadText(pasteText, "粘贴的表格", "paste")} disabled={!pasteText.trim()}>确定</button>
            <button className="btn tiny ghost" onClick={() => { setPasteOpen(false); setPasteText(""); }}>取消</button>
          </div>
          <textarea
            autoFocus
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={"lot\twafer\t温度\t良率%\nL2401\tW01\t191.2\t97.4"}
            spellCheck={false}
          />
        </div>
      )}

      <ContextMenuHost />
    </div>
  );
}

/** 选项控件：schema 里声明的 kind 决定用下拉 / 勾选 / 数字 / 文本 / 色板 */
function OptionField({ option, recipe, onChange }: { option: OptionSpec; recipe: ChartRecipe; onChange: (value: unknown) => void }) {
  const raw = (recipe as unknown as Record<string, unknown>)[option.key];
  const id = `an-opt-${option.key}`;
  if (option.kind === "boolean") {
    return (
      <label className="analytics-field" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <input type="checkbox" checked={Boolean(raw)} onChange={(e) => onChange(e.target.checked)} />
        <span style={{ fontSize: 11, color: "var(--fg-2)" }}>{option.label}</span>
      </label>
    );
  }
  if (option.kind === "select") {
    // notchDeg 存数字或 null（不显示 = none）
    const notch = option.key === "notchDeg";
    const current = notch
      ? (raw === undefined ? "90" : raw == null || String(raw) === "none" ? "none" : String(raw))
      : String(raw ?? "");
    return (
      <div className="analytics-field">
        <label htmlFor={id}>{option.label}</label>
        <select
          id={id}
          value={current}
          onChange={(e) => {
            const v = e.target.value;
            if (notch) onChange(v === "none" ? null : Number(v));
            else onChange(v || null);
          }}
        >
          {!notch && <option value="">默认</option>}
          {(option.choices || []).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
      </div>
    );
  }
  if (option.kind === "number") {
    return (
      <div className="analytics-field">
        <label htmlFor={id}>{option.label}</label>
        <input
          id={id}
          type="number"
          value={raw == null ? "" : String(raw)}
          min={option.min}
          max={option.max}
          step={option.step ?? 1}
          onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
        />
      </div>
    );
  }
  if (option.kind === "color" || option.kind === "text") {
    return (
      <div className="analytics-field">
        <label htmlFor={id}>{option.label}</label>
        <input id={id} type="text" value={String(raw ?? "")} placeholder={option.kind === "color" ? "#416ee6" : ""} onChange={(e) => onChange(e.target.value || null)} />
      </div>
    );
  }
  // numbers / colors：逗号分隔
  const list = Array.isArray(raw) ? (raw as (string | number)[]).join(", ") : "";
  return (
    <div className="analytics-field">
      <label htmlFor={id}>{option.label}</label>
      <input
        id={id}
        type="text"
        value={list}
        placeholder={option.kind === "colors" ? "#416ee6, #e0575c" : "90, 95"}
        onChange={(e) => {
          const parts = e.target.value.split(/[,，]/).map((part) => part.trim()).filter(Boolean);
          if (!parts.length) { onChange(null); return; }
          onChange(option.kind === "numbers" ? parts.map(Number).filter((n) => Number.isFinite(n)) : parts);
        }}
      />
    </div>
  );
}


/** 概览卡片：一张图一缩略图；点缩略图看大图，「带入对话」把这张图（PNG + 口径）塞进 composer 上下文 */
type OverviewCardData = { type: RecipeChartType; label: string; group: string; recipe: ChartRecipe | null };

function OverviewCard({ card, table, active, onUse, onConfig, onAsk, precomputed, loading }: {
  card: OverviewCardData;
  table: RecipeTable | null;
  active: boolean;
  onUse: () => void;
  onConfig: () => void;
  onAsk: (el: HTMLElement | null) => void;
  precomputed?: RecipeChartData | null;
  loading?: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  return (
    <div className={`an-card${active ? " on" : ""}`}>
      <div
        className="an-card-thumb"
        role="button"
        tabIndex={0}
        title={`打开「${card.label}」大图`}
        onClick={onUse}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onUse(); } }}
      >
        <div className="an-card-head">
          <span className="an-card-title">{card.label}</span>
          <span className="an-card-group">{card.group}</span>
        </div>
        <div className="an-card-chart" ref={boxRef}>
          {loading
            ? <div className="an-card-empty">DuckDB 查询中…</div>
            : card.recipe
              ? <RecipeChart table={table} recipe={card.recipe} height={168} precomputedData={precomputed} loading={loading} />
              : <div className="an-card-empty">当前字段生成不了这张图</div>}
        </div>
      </div>
      <div className="an-card-foot">
        <button type="button" className="btn tiny" onClick={onUse}>看大图</button>
        <button type="button" className="btn tiny" disabled={!card.recipe} onClick={onConfig} title="打开字段绑定（Color By / Size By / 分面）和选项">配置</button>
        <button type="button" className="btn tiny" disabled={!card.recipe} onClick={() => onAsk(boxRef.current)} title="把这张图的 PNG + 口径作为上下文发给对话">带入对话</button>
      </div>
    </div>
  );
}


/** 「更多组件」卡片：专用图（不走配方）缩略图；点缩略图看大图，「带入对话」发图 + 口径 */
function SpecialCardView({ card, table, fields, active, onUse, onAsk }: {
  card: SpecialCardData;
  table: RecipeTable | null;
  fields: { key: string; label: string; type: "number" | "category" }[];
  active: boolean;
  onUse: () => void;
  onAsk: (el: HTMLElement | null) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  return (
    <div className={`an-card${active ? " on" : ""}`} title={card.hint}>
      <div
        className="an-card-thumb"
        role="button"
        tabIndex={0}
        title={`打开「${card.label}」大图`}
        onClick={onUse}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onUse(); } }}
      >
        <div className="an-card-head">
          <span className="an-card-title">{card.label}</span>
          <span className="an-card-group">{card.group}</span>
        </div>
        <div className="an-card-chart" ref={boxRef}>
          <SpecialChart kind={card.kind} table={table} fields={fields} compact />
        </div>
      </div>
      <div className="an-card-foot">
        <button type="button" className="btn tiny" onClick={onUse}>看大图</button>
        <button type="button" className="btn tiny" onClick={() => onAsk(boxRef.current)} title="把这张图的 PNG + 口径作为上下文发给对话">带入对话</button>
      </div>
    </div>
  );
}
