/**
 * 图表分析「更多组件」：chartkit 里不走配方（RecipeChart）的专用图，按当前表自动推导最小可用数据。
 * 每组都尽量做成「换了数据集就能看」：散点矩阵 / 平行坐标 / 透视表 / 仪表 / 构成条。
 */
import { useMemo } from "react";
import { PivotTable } from "../analytics/chartkit/PivotTable";
import { GaugeSkia, ParallelSkiaChart, SplomChart, StackedSkiaBar } from "../analytics/skia/SpecialSkia";
import { normalizeRecipeTable, type RecipeField, type RecipeTable } from "../analytics/chartkit/recipe";

export type SpecialKind = "splom" | "parallel" | "pivot" | "gauge" | "stacked";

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
];

const SEG_COLORS = ["#5b8dee", "#f59e0b", "#10b981", "#a78bfa", "#ef4444", "#0e7490", "#94a3b8", "#e0575c"];

export interface SpecialPrecomputed {
  kind: string;
  empty?: boolean;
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

export function SpecialChart({ kind, table, fields, compact = false, height, precomputed }: {
  kind: SpecialKind;
  table: RecipeTable | null;
  fields: RecipeField[];
  compact?: boolean;
  height?: number;
  precomputed?: SpecialPrecomputed | null;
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
  const nums = useMemo(() => fields.filter((f) => f.type === "number"), [fields]);
  const cats = useMemo(() => fields.filter((f) => f.type === "category"), [fields]);

  if (!fields.length) return <div className="an-card-empty">当前表格没有可用的行</div>;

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
    const rowDim = cats[0] ?? fields[0];
    const colDim = cats[1] ?? null;
    const measureField = nums[0] ?? null;
    const measures = measureField
      ? [{ key: measureField.key, label: `${measureField.label} 均值`, agg: "avg" as const, heat: true as const }]
      : [{ key: "__count", label: "行数", agg: "count" as const }];
    return (
      <div className={`an-special an-special-pivot${compact ? " is-compact" : ""}`}>
        <PivotTable
          rows={records}
          rowDims={[rowDim.key]}
          rowLabels={{ [rowDim.key]: rowDim.label }}
          colDim={colDim?.key ?? null}
          colLabel={colDim?.label}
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
