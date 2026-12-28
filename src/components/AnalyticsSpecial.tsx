/**
 * 图表分析「更多组件」：chartkit 里不走配方（RecipeChart）的专用图，按当前表自动推导最小可用数据。
 * 每组都尽量做成「换了数据集就能看」：散点矩阵 / 平行坐标 / 透视表 / 仪表 / 构成条。
 */
import { useMemo } from "react";
import { PivotTable } from "../analytics/chartkit/PivotTable";
import { GaugeSkia, ParallelSkiaChart, SplomChart, StackedSkiaBar } from "../analytics/skia/SpecialSkia";
import { normalizeRecipeTable, type RecipeField, type RecipeTable } from "../analytics/chartkit/recipe";
import { GraphicalTable } from "../analytics/chartkit/GraphicalTable";

export type SpecialKind = "splom" | "parallel" | "pivot" | "gauge" | "stacked" | "graphical";

export interface SpecialCardData {
  kind: SpecialKind;
  label: string;
  group: string;
  hint: string;
}

export const SPECIAL_CARDS: SpecialCardData[] = [
  { kind: "splom", label: "散点矩阵", group: "更多组件", hint: "数值字段两两散点图，一眼看相关性与离群点" },
  { kind: "parallel", label: "平行坐标", group: "更多组件", hint: "多参数剖面：一条折线 = 一行样本" },
  { kind: "pivot", label: "透视表", group: "更多组件", hint: "行维度 × 列维度 × 度量聚合（均值 + 热力）" },
  { kind: "gauge", label: "仪表", group: "更多组件", hint: "第一个数值字段的均值" },
  { kind: "stacked", label: "构成条", group: "更多组件", hint: "第一个分类字段的占比构成" },
  { kind: "graphical", label: "Graphical Table", group: "更多组件", hint: "行实体 × 数值指标的小卡片矩阵（数值 + 相对条）" },
];

const SEG_COLORS = ["#5b8dee", "#f59e0b", "#10b981", "#a78bfa", "#ef4444", "#0e7490", "#94a3b8", "#e0575c"];

export interface SpecialConfig {
  /** 按顺序选中的字段 key（仪表/构成条/散点矩阵/平行坐标/GraphicalTable 用） */
  fields?: string[];
  /** 透视表行维度（1–2 个） */
  rowDims?: string[];
  /** 透视表列维度；null = 不设列维 */
  colDim?: string | null;
  /** 透视表度量字段；null = 行数 */
  measure?: string | null;
}

/** 打开「更多组件」时的默认字段配置（与后端自动推导保持一致） */
export function defaultSpecialConfig(kind: SpecialKind, fields: RecipeField[]): SpecialConfig {
  const cats = fields.filter((f) => f.type === "category");
  const nums = fields.filter((f) => f.type === "number");
  if (kind === "gauge") return { fields: nums[0] ? [nums[0].key] : [] };
  if (kind === "stacked") return { fields: cats[0] ? [cats[0].key] : [] };
  if (kind === "splom" || kind === "parallel") return { fields: nums.slice(0, 6).map((f) => f.key) };
  if (kind === "pivot") {
    if (cats.length >= 3) return { rowDims: [cats[0].key, cats[1].key], colDim: cats[2].key, measure: nums[0]?.key ?? null };
    if (cats.length === 2) return { rowDims: [cats[0].key], colDim: cats[1].key, measure: nums[0]?.key ?? null };
    return { rowDims: [cats[0]?.key ?? fields[0]?.key].filter(Boolean), colDim: null, measure: nums[0]?.key ?? null };
  }
  if (kind === "graphical") {
    const row = cats[0] ?? fields[0];
    const metrics = nums.filter((n) => n.key !== row?.key).slice(0, 4);
    return { fields: [row?.key, ...metrics.map((m) => m.key)].filter(Boolean) };
  }
  return {};
}

export interface SpecialPrecomputed {
  kind: string;
  empty?: boolean;
  rowLabel?: string;
  columns?: { key: string; label: string }[];
  value?: number;
  max?: number;
  label?: string;
  dim?: { key: string; label: string };
  total?: number;
  segments?: { name: string; value: number }[];
  records?: Record<string, string | number | null>[];
  pivot?: {
    row_dims: string[];
    col_dim: string;
    measures: { key: string; label: string; agg: string }[];
    col_values: string[];
    rows: { dims: string[]; cells: Record<string, (number | null)[]> }[];
    total?: number;
  };
}

export function SpecialChart({ kind, table, fields, compact = false, height, precomputed, config }: {
  kind: SpecialKind;
  table: RecipeTable | null;
  fields: RecipeField[];
  compact?: boolean;
  height?: number;
  precomputed?: SpecialPrecomputed | null;
  config?: SpecialConfig;
}) {
  const normalized = useMemo(() => normalizeRecipeTable(table), [table]);
  const records = useMemo<Record<string, string | number | null>[]>(() => {
    if (precomputed?.records?.length) return precomputed.records;
    const limit = compact ? 400 : 2000;
    return normalized.rows.slice(0, limit).map((row) => {
      const rec: Record<string, string | number | null> = {};
      fields.forEach((field, i) => { rec[field.key] = row[i] ?? null; });
      return rec;
    });
  }, [normalized, fields, compact, precomputed]);
  const activeFields = useMemo(() => {
    const keys = config?.fields ?? [];
    if (!keys.length) return fields;
    const ordered = keys.map((k) => fields.find((f) => f.key === k)).filter((f): f is RecipeField => Boolean(f));
    return ordered.length ? ordered : fields;
  }, [fields, config]);
  const nums = useMemo(() => activeFields.filter((f) => f.type === "number"), [activeFields]);
  const cats = useMemo(() => activeFields.filter((f) => f.type === "category"), [activeFields]);

  if (!fields.length) return <div className="an-card-empty">当前表格没有可用的行</div>;

  if (kind === "graphical") {
    if (precomputed && precomputed.kind === "graphical") {
      const cols = precomputed.columns ?? [];
      const rows = (precomputed.records ?? []) as Record<string, string | number | null>[];
      if (!rows.length || !cols.length) return <div className="an-card-empty">没有可用的指标数据</div>;
      return (
        <div className="an-special an-special-graphical">
          <GraphicalTable rows={rows} columns={cols.map((c) => ({ key: c.key, label: c.label }))} rowKey="__row" rowLabel={precomputed.rowLabel || "行"} maxRows={compact ? 8 : 24} />
        </div>
      );
    }
    const rowField = activeFields[0] ?? cats[0] ?? fields[0];
    const metricFields = activeFields.slice(1).filter((f) => f.type === "number");
    const metrics = metricFields.length ? metricFields : nums.filter((f) => f.key !== rowField.key).slice(0, 4);
    if (!rowField || !metrics.length) return <div className="an-card-empty">Graphical Table 需要 1 个行字段 + 至少 1 个数值字段</div>;
    const groups = new Map<string, { sum: Record<string, number>; n: Record<string, number> }>();
    for (const rec of records) {
      const key = String(rec[rowField.key] ?? "（空）");
      const g = groups.get(key) ?? { sum: {}, n: {} };
      for (const m of metrics) {
        const v = rec[m.key];
        if (typeof v === "number" && Number.isFinite(v)) {
          g.sum[m.key] = (g.sum[m.key] ?? 0) + v;
          g.n[m.key] = (g.n[m.key] ?? 0) + 1;
        }
      }
      groups.set(key, g);
    }
    const rows = [...groups.entries()].slice(0, compact ? 8 : 24).map(([name, g]) => {
      const rec: Record<string, string | number | null> = { __row: name };
      for (const m of metrics) rec[m.key] = g.n[m.key] ? g.sum[m.key] / g.n[m.key] : null;
      return rec;
    });
    return (
      <div className="an-special an-special-graphical">
        <GraphicalTable rows={rows} columns={metrics.map((m) => ({ key: m.key, label: `${m.label} 均值` }))} rowKey="__row" rowLabel={rowField.label} maxRows={compact ? 8 : 24} />
      </div>
    );
  }

  if (kind === "gauge" && precomputed && precomputed.kind === "gauge") {
    if (precomputed.empty || precomputed.value == null) return <div className="an-card-empty">没有可用的数值</div>;
    return (
      <div className="an-chart an-special an-special-gauge">
        <GaugeSkia value={precomputed.value} max={precomputed.max ?? 100} label={precomputed.label || "均值"} size={compact ? 140 : Math.min(240, Math.max(150, (height ?? 300) - 90))} valueFormat={(v) => v.toFixed(2)} />
      </div>
    );
  }

  if (kind === "stacked" && precomputed && precomputed.kind === "stacked") {
    if (precomputed.empty || !precomputed.segments?.length) return <div className="an-card-empty">没有可用的分类字段</div>;
    const segments = precomputed.segments.slice(0, 8).map((s, i) => ({ ...s, color: SEG_COLORS[i % SEG_COLORS.length] }));
    return (
      <div className="an-chart an-special an-special-stacked">
        <div className="an-special-stacked-head">{precomputed.dim?.label || "构成"} 构成 · {(precomputed.total ?? records.length).toLocaleString()} 行</div>
        <StackedSkiaBar segments={segments} height={compact ? 26 : 34} showValues={!compact} valueFormat={(v) => `${v}`} />
        <div className="an-special-legend">
          {segments.map((s) => (
            <span key={s.name}><i style={{ background: s.color }} />{s.name} <em>{s.value.toLocaleString()}</em></span>
          ))}
        </div>
      </div>
    );
  }

  if (kind === "pivot" && precomputed?.pivot) {
    const p = precomputed.pivot;
    if (!p.col_values.length || !p.rows.length) return <div className="an-card-empty">没有可用的透视数据</div>;
    return (
      <div className={`an-special an-special-pivot${compact ? " is-compact" : ""}`}>
        <PivotTable
          rows={[]}
          rowDims={p.row_dims}
          rowLabels={Object.fromEntries(p.row_dims.map((k) => [k, fields.find((f) => f.key === k)?.label || k]))}
          colDim={p.col_dim || null}
          colLabel={fields.find((f) => f.key === p.col_dim)?.label}
          measures={p.measures.map((m) => ({ key: m.key, label: m.label, agg: m.agg as "avg" | "sum" | "min" | "max" | "count", heat: true }))}
          mode="server"
          serverData={p}
          dense={compact}
          maxHeight={compact ? 158 : Math.max(220, height ?? 420)}
        />
      </div>
    );
  }

  if (!records.length) return <div className="an-card-empty">当前表格没有可用的行</div>;

  if (kind === "splom") {
    const picked = nums.slice(0, 6);
    if (picked.length < 2) return <div className="an-card-empty">散点矩阵需要至少 2 个数值字段</div>;
    const series: Record<string, number[]> = {};
    for (const f of picked) {
      series[f.key] = records
        .slice(0, compact ? 260 : 800)
        .map((r) => Number(r[f.key]))
        .filter((v) => Number.isFinite(v));
    }
    return (
      <div className="an-special an-special-splom">
        <SplomChart names={picked.map((f) => f.key)} labels={picked.map((f) => f.label)} series={series} maxParams={6} />
      </div>
    );
  }

  if (kind === "parallel") {
    const picked = nums.slice(0, 6);
    if (picked.length < 2) return <div className="an-card-empty">平行坐标需要至少 2 个数值字段</div>;
    const rows = records
      .slice(0, compact ? 220 : 400)
      .map((rec, i) => {
        const values: Record<string, number | null> = {};
        for (const f of picked) {
          const v = rec[f.key];
          values[f.key] = typeof v === "number" && Number.isFinite(v) ? v : null;
        }
        return { id: String(i), values };
      });
    return (
      <div className="an-special an-special-parallel">
        <ParallelSkiaChart
          axes={picked.map((f) => ({ key: f.key, label: f.label }))}
          rows={rows}
          height={compact ? 168 : Math.max(220, height ?? 340)}
        />
      </div>
    );
  }

  if (kind === "pivot") {
    const rowDimKeys = config?.rowDims?.length ? config.rowDims.filter((k) => fields.some((f) => f.key === k)) : [cats[0]?.key ?? fields[0]?.key].filter(Boolean);
    const rowField0 = fields.find((f) => f.key === rowDimKeys[0]);
    if (!rowField0) return <div className="an-card-empty">透视表需要至少 1 个行维度</div>;
    const rowDims = rowDimKeys.length ? rowDimKeys : [rowField0.key];
    const colKey = config?.colDim !== undefined ? config.colDim : (cats[1]?.key ?? null);
    const colField = colKey ? fields.find((f) => f.key === colKey) ?? null : null;
    const measureKey = config?.measure !== undefined ? config.measure : (nums[0]?.key ?? null);
    const measureField = measureKey ? fields.find((f) => f.key === measureKey && f.type === "number") ?? null : null;
    const measures = measureField
      ? [{ key: measureField.key, label: `${measureField.label} 均值`, agg: "avg" as const, heat: true as const }]
      : [{ key: "__count", label: "行数", agg: "count" as const }];
    const rowLabels = Object.fromEntries(rowDims.map((k) => [k, fields.find((f) => f.key === k)?.label || k]));
    return (
      <div className={`an-special an-special-pivot${compact ? " is-compact" : ""}`}>
        <PivotTable
          rows={records}
          rowDims={rowDims}
          rowLabels={rowLabels}
          colDim={colField?.key ?? null}
          colLabel={colField?.label}
          measures={measures}
          searchable={!compact}
          dense={compact}
          maxHeight={compact ? 158 : Math.max(220, height ?? 420)}
          subtotals={!compact}
          exportName={compact ? undefined : "透视表"}
        />
      </div>
    );
  }

  if (kind === "gauge") {
    const f = nums[0];
    if (!f) return <div className="an-card-empty">仪表需要至少 1 个数值字段</div>;
    const vals = records.map((r) => Number(r[f.key])).filter((v) => Number.isFinite(v));
    if (!vals.length) return <div className="an-card-empty">「{f.label}」没有可用的数值</div>;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const max = Math.max(...vals, 1) > 100 ? Math.max(...vals) : 100;
    return (
      <div className="an-chart an-special an-special-gauge">
        <GaugeSkia value={mean} max={max} label={`${f.label} 均值`} size={compact ? 140 : Math.min(240, Math.max(150, (height ?? 300) - 90))} valueFormat={(v) => v.toFixed(2)} />
      </div>
    );
  }

  // stacked：第一个分类字段（或 bin）的占比构成
  const dim = cats[0] ?? fields.find((f) => /bin/i.test(f.key)) ?? fields[0];
  const counts = new Map<string, number>();
  for (const rec of records) {
    const key = String(rec[dim.key] ?? "（空）");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const segments = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, value], i) => ({ name, value, color: SEG_COLORS[i % SEG_COLORS.length] }));
  return (
    <div className="an-chart an-special an-special-stacked">
      <div className="an-special-stacked-head">{dim.label} 构成 · {records.length} 行</div>
      <StackedSkiaBar segments={segments} height={compact ? 26 : 34} showValues={!compact} valueFormat={(v) => `${v}`} />
      <div className="an-special-legend">
        {segments.map((s) => (
          <span key={s.name}><i style={{ background: s.color }} />{s.name} <em>{s.value}</em></span>
        ))}
      </div>
    </div>
  );
}
