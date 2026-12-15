import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ElementContext } from "../types";
import { DataTable, type TableRow } from "../analytics/chartkit/DataTable";
import { RecipeChart } from "../analytics/chartkit/RecipeChart";
import { normalizeRecipeTable, suggestRecipe, type ChartRecipe, type RecipeChartType, type RecipeTable } from "../analytics/chartkit/recipe";
import { RECIPE_SCHEMAS, RECIPE_TYPES, channelOptions, makeRecipe, type OptionSpec } from "../analytics/chartkit/recipeSchema";
import { ContextMenuHost, openContextMenu } from "../analytics/ContextMenu";
import { parseTable } from "../analytics/csv";
import { sampleTable } from "../analytics/sample";
import { downloadCsv } from "../analytics/utils/csv";
import { svgToPngDataUrl } from "../analytics/chartImage";
import { parseYmfig, buildYmfig, ymfigToTable } from "../analytics/ymfig";
import { SpecialChart, SPECIAL_CARDS, type SpecialCardData, type SpecialKind } from "./AnalyticsSpecial";
import { EmptyState } from "./EmptyState";
import { Segmented } from "./Tabs";
import { ChevronDownIcon, EllipsisIcon, SheetIcon, XIcon } from "./Icons";
import "../analytics/analytics.css";

const PLUGIN_ID = "ai.cockpit.analytics";
const VIEW_ID = "analytics";

/** 一张表 + 它从哪儿来；存回插件 storage 时只留这三样 */
interface Dataset {
  name: string;
  source: "file" | "paste" | "sample";
  head: string[];
  /** .ymfig 里 head 是显示名、keys 才是字段 key（CSV 导入时没有 keys，由表头推导） */
  keys?: string[];
  rows: (string | number | null)[][];
}

/** 这些类型要么连 YieldMind 的晶圆接口、要么要专门的层级 / 坐标字段，平表里给不出意义 */
const HIDDEN_TYPES = new Set<RecipeChartType>(["yield_test_combo"]);
const GROUP_ORDER = ["基础图", "统计图", "领域图", "专用图"];
const TYPES = RECIPE_TYPES.filter((type) => !HIDDEN_TYPES.has(type.value));

const AGG_LABEL: Record<string, string> = { sum: "求和", avg: "平均", count: "计数", min: "最小", max: "最大" };

/**
 * 图表分析：挂在插件工作台右栏（Chat 在左、分析面板在右），跟对话联动。
 *
 * 不是独立页面也不是 iframe：同一棵 React 树，直接吃 design-system token。
 * 联动：点图上的类目 / 表格里的行 → 把「这张图 · 这一列 · 这个值」作为 plugin-element
 * 上下文塞进 Chat composer（发下一条消息时随 prompt 一起进模型，见 electron/ui-context.mjs）。
 */
export function Analytics({ act, onContext, context }: {
  act: (type: string, payload?: unknown) => Promise<any>;
  /** 把选中的图表元素 / 表格行交给 Chat（composer 上的上下文 chip） */
  onContext?: (ctx: ElementContext) => void;
  /** 当前 composer 上的上下文；清掉时面板里的选中态也一起清 */
  context?: ElementContext | null;
}) {
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [recipe, setRecipe] = useState<ChartRecipe | null>(null);
  const [view, setView] = useState<"overview" | "chart" | "table">("overview");
  /** 「更多组件」里选中的专用图（不走 ChartRecipe） */
  const [special, setSpecial] = useState<SpecialKind | null>(null);
  /** 概览里按类别看（全部 / 基础图 / 统计图 / 领域图 / 专用图 / 更多组件） */
  const [category, setCategory] = useState("全部");
  const [sheet, setSheet] = useState<"fields" | "options" | "filters" | null>(null);
  /** 数据筛选：字段 key → 选中的值（空 = 不过滤）；概览 / 图表 / 表格一起生效 */
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(false);
  const [chartHeight, setChartHeight] = useState(300);
  const [picked, setPicked] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);

  const invoke = useCallback(
    (method: string, args: Record<string, unknown> = {}) => act("pluginInvoke", { pluginId: PLUGIN_ID, method, args }),
    [act],
  );

  const rawTable = useMemo<RecipeTable | null>(() => (dataset ? { head: dataset.head, keys: dataset.keys, rows: dataset.rows } : null), [dataset]);
  const normalizedAll = useMemo(() => normalizeRecipeTable(rawTable), [rawTable]);
  const fields = normalizedAll.fields;
  const filterKey = JSON.stringify(filters);
  /* 筛选后的行：字段表仍来自原始表（字段不因筛选消失） */
  const normalized = useMemo(() => {
    const entries = Object.entries(filters).filter(([, vals]) => Array.isArray(vals) && vals.length);
    if (!entries.length) return normalizedAll;
    const colIndex = new Map(fields.map((f, i) => [f.key, i]));
    const preds = entries
      .map(([key, vals]) => ({ i: colIndex.get(key) ?? -1, set: new Set(vals.map(String)) }))
      .filter((p) => p.i >= 0);
    if (!preds.length) return normalizedAll;
    const rows = normalizedAll.rows.filter((row) => preds.every((p) => p.set.has(String(row[p.i] ?? "（空）"))));
    return { fields: normalizedAll.fields, labels: normalizedAll.labels, rows };
  }, [normalizedAll, filterKey]);
  const table = useMemo<RecipeTable | null>(() => (
    dataset ? { head: fields.map((f) => f.label), keys: fields.map((f) => f.key), rows: normalized.rows } : null
  ), [dataset, fields, normalized]);
  const labelOfField = useCallback((key: string) => fields.find((f) => f.key === key)?.label || key, [fields]);
  const activeFilters = useMemo(
    () => Object.entries(filters)
      .filter(([, vals]) => vals.length > 0)
      .map(([key, values]) => ({ key, label: labelOfField(key), values })),
    [filters, labelOfField],
  );
  const filterCount = activeFilters.length;
  const filterChoices = useMemo(() => (
    normalizedAll.fields.map((field, idx) => {
      const counts = new Map<string, number>();
      for (const row of normalizedAll.rows) {
        const v = String(row[idx] ?? "（空）");
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      const values = [...counts.keys()].sort((a, b) => {
        const na = Number(a), nb = Number(b);
        return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.localeCompare(b, "zh-CN");
      });
      return { field, values };
    }).filter((item) => item.values.length > 1 && item.values.length <= 30)
  ), [normalizedAll]);
  const toggleFilter = useCallback((key: string, value: string) => {
    setFilters((prev) => {
      const cur = prev[key] || [];
      const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
      const out = { ...prev };
      if (next.length) out[key] = next; else delete out[key];
      return out;
    });
    setPicked(null);
  }, []);
  const clearFilters = useCallback(() => { setFilters({}); setPicked(null); }, []);
  const clearFieldFilter = useCallback((key: string) => {
    setFilters((prev) => { const out = { ...prev }; delete out[key]; return out; });
    setPicked(null);
  }, []);

  /* 恢复上次的数据集与配方：面板关掉再打开接着看，不用再导入一次 */
  useEffect(() => {
    void (async () => {
      try {
        const saved = await invoke("analytics.state.load");
        if (saved?.dataset?.head?.length && saved.dataset.rows?.length) {
          setDataset({ ...saved.dataset, source: saved.dataset.source || "file" });
          setRecipe(saved.recipe ?? suggestRecipe(saved.dataset));
        } else if (saved?.recipe) {
          setRecipe(saved.recipe);
        }
      } catch { /* 插件被禁用时照常能导入用 */ }
      setRestored(true);
    })();
  }, [invoke]);

  /* 自动保存（防抖）：数据本身只在内存，落盘的是快照 */
  useEffect(() => {
    if (!restored) return;
    const timer = window.setTimeout(() => {
      void invoke("analytics.state.save", { dataset, recipe }).catch(() => undefined);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [dataset, recipe, restored, invoke]);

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
    setDataset(next);
    setRecipe((prev) => (prev ? makeRecipe(prev.type, normalizeRecipeTable(parse).fields) ?? suggestRecipe(parse) : suggestRecipe(parse)));
    setError("");
    setView("overview");
    setPicked(null);
    setSpecial(null);
    setFilters({});
  };

  const loadText = (text: string, name: string, source: Dataset["source"]) => {
    const parsed = parseTable(text, name);
    if (!parsed.head.length || !parsed.rows.length) {
      setError("没认出表格：需要一行表头 + 至少一行数据（支持 CSV / TSV / 分号 / JSON 数组）。");
      return;
    }
    applyDataset({ name, source, head: parsed.head, rows: parsed.rows });
    setPasteOpen(false);
    setPasteText("");
  };

  /** .ymfig（YieldMind figure 规格）：recipe + inline dataRef → 表 + 当前配方 */
  const loadYmfig = (text: string, fileName: string) => {
    try {
      const parsed = parseYmfig(text, fileName);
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
      setPicked(null);
      setSpecial(null);
      setSheet(null);
      setView("chart");
    } catch (err) {
      setError(String((err as Error)?.message || err));
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 40 * 1024 * 1024) {
      setError("文件超过 40MB：先在别处裁剪，或只粘贴需要的列。");
      return;
    }
    const text = await file.text();
    if (/\.ymfig$/i.test(file.name)) { loadYmfig(text, file.name); return; }
    loadText(text, file.name, "file");
  };

  /** 导出 .ymfig：当前配方 + inline 数据，YieldMind IDE（chartkit 同一套渲染器）也能直接打开 */
  const exportYmfig = () => {
    if (!dataset || !recipe) return;
    const doc = buildYmfig({
      title: dataset.name,
      recipe: recipe as unknown as Record<string, unknown>,
      head: dataset.head,
      keys: dataset.keys,
      rows: dataset.rows,
    });
    const blob = new Blob([JSON.stringify(doc, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${dataset.name.replace(/\.[a-z0-9]+$/i, "")}.ymfig`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    if (!dataset) return;
    downloadCsv(`${dataset.name.replace(/\.[a-z0-9]+$/i, "")}.csv`, dataset.head, dataset.rows.map((row) => row.map((cell) => cell ?? "")));
  };

  const clear = () => {
    setDataset(null);
    setRecipe(null);
    setPicked(null);
    setSpecial(null);
    setFilters({});
    void invoke("analytics.state.clear").catch(() => undefined);
  };

  const setChannel = (key: string, value: unknown) => {
    setRecipe((prev) => (prev ? { ...prev, [key]: value } : prev));
    setPicked(null);
  };

  const changeType = (type: RecipeChartType) => {
    setRecipe(makeRecipe(type, fields));
    setPicked(null);
  };

  /** 点图上的类目 / 点：把这一点的口径 + 字段 + 值做成 plugin-element 上下文交给 Chat */
  const pickChartValue = (value: string) => {
    setPicked(value);
    if (!dataset || !recipe || !onContext) return;
    const labelOf = (key?: string | null) => fields.find((f) => f.key === key)?.label || key || "—";
    const spec = RECIPE_SCHEMAS[recipe.type];
    const xLabel = labelOf(recipe.x);
    const yLabel = recipe.type === "heatmap" || recipe.type === "scorecard" ? labelOf(recipe.value) : labelOf(recipe.y);
    const agg = AGG_LABEL[String(recipe.agg || "avg")] || String(recipe.agg || "avg");
    const payload = {
      dataset: dataset.name,
      rows: normalized.rows.length,
      filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.values])) : undefined,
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
    setPicked(`第 ${index + 1} 行`);
    onContext({
      kind: "plugin-element",
      pluginId: PLUGIN_ID,
      viewId: VIEW_ID,
      label: `第 ${index + 1} 行`,
      payload: { dataset: dataset.name, row: index + 1, values, filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.values])) : undefined },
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
    // 概览只是缩略图：超过 2000 行先取前 2000 行，别为了 26 张预览卡把整张大表算一遍
    const rows = normalized.rows.length > 2000 ? normalized.rows.slice(0, 2000) : normalized.rows;
    return { head: fields.map((f) => f.label), keys: fields.map((f) => f.key), rows };
  }, [dataset, normalized, fields]);
  const overviewCards = useMemo<OverviewCardData[]>(() => (
    TYPES
      .map((t): OverviewCardData => ({ type: t.value, label: t.label, group: t.group, recipe: makeRecipe(t.value, fields) }))
      .filter((card) => Boolean(card.recipe))
  ), [fields]);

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
    setSheet(null);
    setPicked(null);
    setView("chart");
  };

  /** 「更多组件」带入对话：PNG（有 svg 的） + 组件口径，同样走 plugin-element 上下文 */
  const askSpecial = async (card: SpecialCardData, svg: SVGSVGElement | null) => {
    if (!dataset) return;
    setPicked(card.label);
    if (!onContext) return;
    let imagePath: string | null = null;
    const dataUrl = await svgToPngDataUrl(svg);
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
        rows: normalized.rows.length,
        filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.values])) : undefined,
        component: card.kind,
        chartLabel: card.label,
        fields: fields.map((f) => f.label),
        image: imagePath,
      },
      url: "",
      selector: `图表分析 · ${card.label}（更多组件）`,
      tag: "plugin",
      text: `${card.label}（${dataset.name}，${normalized.rows.length} 行）：${card.hint}`,
      outerHTML: "",
      component: "图表分析",
      source: { file: dataset.name },
      screenshot: imagePath,
    });
  };

  const askChartCard = async (card: OverviewCardData, svg: SVGSVGElement | null) => {
    if (!dataset || !card.recipe) return;
    const chartLabel = RECIPE_SCHEMAS[card.recipe.type]?.label || card.label;
    setPicked(chartLabel);
    if (!onContext) return;
    let imagePath: string | null = null;
    const dataUrl = await svgToPngDataUrl(svg);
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
        rows: normalized.rows.length,
        filters: filterCount ? Object.fromEntries(activeFilters.map((f) => [f.label, f.values])) : undefined,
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
      text: `概览图：${chartLabel} · ${dataset.name}（${normalized.rows.length} 行）· X ${xLabel} · Y ${yLabel}（${agg}）`,
      outerHTML: "",
      component: "图表分析",
      source: { file: dataset.name },
      screenshot: imagePath,
    });
  };
  const tableRows = useMemo(
    () => normalized.rows.map((row) => Object.fromEntries(fields.map((field, index) => [field.key, row[index] as string | number | null]))),
    [normalized, fields],
  );

  return (
    <div className="analytics">
      <input
        ref={fileRef}
        type="file"
        accept=".csv,.tsv,.txt,.json,.ymfig,text/csv,text/plain,application/json"
        style={{ display: "none" }}
        onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }}
      />

      {dataset && (
        <div className="analytics-bar">
          {view === "chart" && (special ? (
            <>
              <span className="an-special-name">{SPECIAL_CARDS.find((c) => c.kind === special)?.label || special}</span>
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
              { id: "import", label: "导入文件…", hint: "CSV / TSV / JSON", onClick: () => fileRef.current?.click() },
              { id: "paste", label: "粘贴表格", onClick: () => setPasteOpen(true) },
              { id: "sample", label: "换成示例数据", onClick: () => applyDataset({ ...sampleTable(), source: "sample" }) },
              { id: "export", label: "导出数据（CSV）", onClick: exportCsv },
              ...(recipe ? [{ id: "ymfig", label: "导出 .ymfig（图表规格）", onClick: exportYmfig }] : []),
              { id: "sep", separator: true },
              { id: "clear", label: "清空数据", danger: true, onClick: clear },
            ], dataset.name, `${dataset.rows.length} 行 × ${dataset.head.length} 列`)}
          ><EllipsisIcon size={13} /></button>
        </div>
      )}

      {sheet === "filters" && dataset && (
        <div className="analytics-panel analytics-filter-panel" role="group" aria-label="数据筛选">
          <div className="analytics-filter-head">
            <b>筛选</b>
            <span className="meta">勾选字段值，概览 / 图表 / 表格一起生效</span>
            <span className="spacer" />
            <button className="btn tiny" onClick={clearFilters} disabled={!filterCount}>清除</button>
          </div>
          {filterChoices.length ? filterChoices.map(({ field, values }) => (
            <div className="analytics-field" key={field.key}>
              <label>{field.label}</label>
              <div className="analytics-filters">
                {values.map((value) => (
                  <label key={value}>
                    <input
                      type="checkbox"
                      checked={(filters[field.key] || []).includes(value)}
                      onChange={() => toggleFilter(field.key, value)}
                    />
                    <span className="ellipsis" title={value}>{value}</span>
                  </label>
                ))}
              </div>
            </div>
          )) : <div className="an-card-empty">没有适合筛选的字段（需要 2–30 个取值）</div>}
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

      {error && (
        <div className="analytics-bar">
          <span className="dot red" />
          <span className="meta" style={{ color: "var(--red)" }}>{error}</span>
          <button className="btn tiny ghost" onClick={() => setError("")} title="关闭提示" aria-label="关闭提示"><XIcon size={12} /></button>
        </div>
      )}

      {!dataset ? (
        <div className="analytics-empty">
          <EmptyState
            title="把一张表变成图"
            desc="导入 CSV / 粘贴表格，点图上的类目就把这一个点作为上下文问对话。"
            action={
              <>
                <button className="btn tiny" onClick={() => fileRef.current?.click()}><SheetIcon size={13} />导入文件</button>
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
                          onUse={() => useCard(card)}
                          onConfig={() => configCard(card)}
                          onAsk={(svg) => void askChartCard(card, svg)}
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
                        table={overviewTable}
                        fields={fields}
                        active={picked === card.label}
                        onUse={() => openSpecial(card)}
                        onAsk={(svg) => void askSpecial(card, svg)}
                      />
                    ))}
                  </div>
                </section>
              )}
              {!overviewCards.length && <div className="an-empty">当前字段生成不了图表：检查一下有没有数值列。</div>}
            </div>
          ) : view === "chart" ? (
            <div className="analytics-chart" style={{ height: chartHeight }}>
              {special ? (
                <SpecialChart kind={special} table={table} fields={fields} height={chartHeight} />
              ) : recipe ? (
                <RecipeChart table={table} recipe={recipe} height={chartHeight} selectedValue={picked} onPickValue={pickChartValue} />
              ) : <div className="an-empty">选一个图表类型开始。</div>}
            </div>
          ) : (
            <div className="analytics-table">
              <DataTable
                columns={fields.map((field) => ({
                  key: field.key,
                  label: field.label,
                  align: field.type === "number" ? "r" as const : undefined,
                  summary: field.type === "number" ? "sum" as const : undefined,
                }))}
                rows={tableRows}
                onRowClick={(row, index) => pickRow(row, index)}
                rowKey={(_row, index) => index}
                searchable
                columnPicker
                resizable
                stickyHeader
                copyable
                exportName={dataset.name}
                stateKey="cockpit.analytics.table"
                maxHeight="100%"
              />
            </div>
          )}
          <div className="analytics-foot">
            <span className="ellipsis" title={dataset.name}>{dataset.name}</span>
            <span className="sep" aria-hidden>·</span>
            <span title={filterCount ? `原始 ${dataset.rows.length.toLocaleString()} 行` : undefined}>
              {filterCount ? `${normalized.rows.length.toLocaleString()} / ${dataset.rows.length.toLocaleString()}` : dataset.rows.length.toLocaleString()} 行 × {dataset.head.length} 列
            </span>
            {activeFilters.map((f) => (
              <button key={f.key} className="an-fchip" onClick={() => clearFieldFilter(f.key)} title={`清除筛选：${f.label}`} aria-label={`清除筛选 ${f.label}`}>
                <span className="ellipsis">{f.label}: {f.values.length > 2 ? `${f.values.slice(0, 2).join("/")} +${f.values.length - 2}` : f.values.join("/")}</span>
                <XIcon size={10} />
              </button>
            ))}
            <span className="spacer" />
            {picked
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

function OverviewCard({ card, table, active, onUse, onConfig, onAsk }: {
  card: OverviewCardData;
  table: RecipeTable | null;
  active: boolean;
  onUse: () => void;
  onConfig: () => void;
  onAsk: (svg: SVGSVGElement | null) => void;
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
          {card.recipe
            ? <RecipeChart table={table} recipe={card.recipe} height={168} />
            : <div className="an-card-empty">当前字段生成不了这张图</div>}
        </div>
      </div>
      <div className="an-card-foot">
        <button type="button" className="btn tiny" onClick={onUse}>看大图</button>
        <button type="button" className="btn tiny" disabled={!card.recipe} onClick={onConfig} title="打开字段绑定（Color By / Size By / 分面）和选项">配置</button>
        <button type="button" className="btn tiny" disabled={!card.recipe} onClick={() => onAsk(boxRef.current?.querySelector("svg") ?? null)} title="把这张图的 PNG + 口径作为上下文发给对话">带入对话</button>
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
  onAsk: (svg: SVGSVGElement | null) => void;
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
        <button type="button" className="btn tiny" onClick={() => onAsk(boxRef.current?.querySelector("svg") ?? null)} title="把这张图的 PNG + 口径作为上下文发给对话">带入对话</button>
      </div>
    </div>
  );
}
