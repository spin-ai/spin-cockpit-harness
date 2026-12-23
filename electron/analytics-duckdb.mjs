/**
 * 图表分析插件的 DuckDB 后端（Electron 主进程）。
 *
 * 2 亿级数据不进渲染层：本地 CSV / Parquet / JSON 直接在 DuckDB 里扫描、分组、聚合，
 * 只把图表需要的结果（TopN 类目 / 矩阵 / 直方图桶 / 抽样点）经 IPC 返回。
 * 启动时额外建一张 `sample` 表（前 5 万行）供概览缩略图、筛选值枚举、表格预览使用，
 * 正式图表仍查完整源 `src`（聚合下推）。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

let duckModule = null;
async function loadDuck() {
  if (!duckModule) duckModule = await import("@duckdb/node-api");
  return duckModule;
}

const datasets = new Map();
const MAX_DATASETS = 3;
const SAMPLE_ROWS = 20000;
const COLORS = ["#014DB2", "#D97706", "#7C3AED", "#0891B2", "#DB2777", "#16A34A", "#CA8A04", "#64748B"];

const qIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const qLit = (value) => `'${String(value).replace(/'/g, "''")}'`;
const num = (v) => {
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.replace(/[%,\s]/g, "");
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};
const str = (v) => (v == null ? "" : typeof v === "bigint" ? v.toString() : String(v));
const paletteOf = (recipe) => (Array.isArray(recipe.palette) && recipe.palette.length ? recipe.palette : COLORS);

function plain(value) {
  if (typeof value === "bigint") return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = plain(v);
    return out;
  }
  return value;
}

function columnKind(type) {
  return /INT|LONG|SHORT|BYTE|FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC|HUGEINT|UBIGINT|UINTEGER|USMALLINT|UTINYINT/i.test(String(type || ""))
    ? "number"
    : "category";
}

function extOf(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (ext === ".parquet" || ext === ".pq") return "parquet";
  if (ext === ".json") return "json";
  if (ext === ".ndjson" || ext === ".jsonl") return "ndjson";
  if (ext === ".csv" || ext === ".tsv" || ext === ".txt") return "csv";
  return "";
}

async function query(ds, sql) {
  const run = async () => {
    const reader = await ds.connection.runAndReadAll(sql);
    return plain(reader.getRowObjects());
  };
  const next = ds.tail.then(run);
  ds.tail = next.catch(() => {});
  return next;
}

function filterClauses(ds, filters = {}) {
  const clauses = [];
  const byKey = new Map(ds.columns.map((c) => [c.key, c]));
  for (const [key, spec] of Object.entries(filters || {})) {
    const col = byKey.get(key);
    if (!col || spec == null) continue;
    if (Array.isArray(spec)) {
      if (!spec.length) continue;
      const vals = spec.slice(0, 200);
      // 类型化列直接用原生 IN（避免逐行 CAST，保留分区 / zonemap 下推机会）
      if (col.type === "number") {
        const nums = vals.map(num).filter((v) => v != null);
        if (nums.length === vals.length && nums.length) {
          clauses.push(`${qIdent(key)} IN (${nums.join(",")})`);
          continue;
        }
      }
      clauses.push(`${qIdent(key)} IN (${vals.map((v) => qLit(v)).join(",")})`);
      continue;
    }
    if (typeof spec !== "object") continue;
    if (spec.kind === "range" || spec.min != null || spec.max != null) {
      const min = num(spec.min);
      const max = num(spec.max);
      const cast = `TRY_CAST(${qIdent(key)} AS DOUBLE)`;
      if (min != null) clauses.push(`${cast} >= ${min}`);
      if (max != null) clauses.push(`${cast} <= ${max}`);
    } else if (spec.kind === "text" || typeof spec.text === "string") {
      const text = String(spec.text || "").trim();
      if (text) clauses.push(`contains(lower(CAST(${qIdent(key)} AS VARCHAR)), lower(${qLit(text)}))`);
    }
  }
  return clauses;
}

function queryClauses(ds, query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const cols = ds.columns.slice(0, 60);
  if (!cols.length) return [];
  return [`(${cols.map((c) => `contains(lower(CAST(${qIdent(c.key)} AS VARCHAR)), lower(${qLit(q)}))`).join(" OR ")})`];
}

function filtersSql(ds, filters = {}, extra = [], query = "") {
  const clauses = [...extra, ...filterClauses(ds, filters), ...queryClauses(ds, query)];
  return clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
}

function hasActiveFilters(filters) {
  return Object.values(filters || {}).some((spec) => {
    if (Array.isArray(spec)) return spec.length > 0;
    if (!spec || typeof spec !== "object") return false;
    if (spec.kind === "range") return num(spec.min) != null || num(spec.max) != null;
    if (spec.kind === "text" || typeof spec.text === "string") return Boolean(String(spec.text || "").trim());
    return false;
  });
}

function clampTopN(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(200, Math.trunc(n))) : 20;
}
function aggSql(recipe, field) {
  const f = `${qIdent(field)}`;
  const nf = `TRY_CAST(${f} AS DOUBLE)`;
  switch (recipe.agg || "avg") {
    case "count": return `COUNT(${f})`;
    case "sum": return `COALESCE(SUM(${nf}), 0)`;
    case "min": return `MIN(${nf})`;
    case "max": return `MAX(${nf})`;
    default: return `AVG(${nf})`;
  }
}
function recipeColor(recipe, i) {
  const pal = paletteOf(recipe);
  return pal[i % pal.length];
}

function statsFromRows(groups) {
  return groups.map((g) => ({
    label: str(g.label),
    count: Math.max(0, Math.round(num(g.count) ?? 0)),
    min: num(g.min) ?? 0,
    q1: num(g.q1) ?? 0,
    median: num(g.median) ?? 0,
    q3: num(g.q3) ?? 0,
    max: num(g.max) ?? 0,
    mean: num(g.mean) ?? 0,
    std: num(g.std) ?? 0,
  }));
}

function quantileTone(matrix, cols) {
  const colValues = cols.map((_, ci) => matrix.map((row) => row[ci]).filter((v) => v != null).sort((a, b) => a - b));
  return (v, ci) => {
    if (v == null) return "neutral";
    const vals = colValues[ci];
    if (vals.length < 2) return "neutral";
    const p25 = vals[Math.floor((vals.length - 1) * 0.25)];
    const p75 = vals[Math.floor((vals.length - 1) * 0.75)];
    return v >= p75 ? "good" : v <= p25 ? "bad" : "neutral";
  };
}

function normalInv(p) {
  if (p <= 0) return -6;
  if (p >= 1) return 6;
  // Acklam 近似（与 chartkit 的 probability 口径一致）
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290246509e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const plow = 0.02425;
  const phigh = 1 - plow;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > phigh) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export async function openDuckDataset({ path: file, name } = {}) {
  const target = path.resolve(String(file || ""));
  if (!file || !fs.existsSync(target)) throw new Error("找不到数据文件");
  const fmt = extOf(target);
  if (!fmt) throw new Error("DuckDB 只支持 CSV / TSV / Parquet / JSON / NDJSON");
  const { DuckDBInstance } = await loadDuck();
  // 关掉最旧的，避免长期占内存
  while (datasets.size >= MAX_DATASETS) {
    const oldest = datasets.keys().next().value;
    await closeDuckDataset(oldest);
  }
  const instance = await DuckDBInstance.create(":memory:", { threads: "4" });
  const connection = await instance.connect();
  const id = crypto.randomUUID();
  const ds = {
    id, instance, connection, path: target,
    name: String(name || path.basename(target)).slice(0, 200),
    format: fmt,
    bytes: fs.statSync(target).size,
    tail: Promise.resolve(),
    columns: [],
    rowCount: null,
    countPromise: null,
  };
  datasets.set(id, ds);
  try {
    let source;
    if (fmt === "parquet") source = `read_parquet(${qLit(target)})`;
    else if (fmt === "json") source = `read_json_auto(${qLit(target)})`;
    else if (fmt === "ndjson") source = `read_ndjson_auto(${qLit(target)})`;
    else source = `read_csv_auto(${qLit(target)}, header=true, sample_size=20480)`;
    await query(ds, `CREATE OR REPLACE VIEW src AS SELECT * FROM ${source}`);
    const desc = await query(ds, "DESCRIBE SELECT * FROM src");
    ds.columns = desc.map((row) => ({
      key: str(row.column_name),
      label: str(row.column_name),
      type: columnKind(row.column_type),
      duckType: str(row.column_type),
    }));
    if (!ds.columns.length) throw new Error("DuckDB 没有识别到任何列");
    await query(ds, `CREATE OR REPLACE TABLE sample AS SELECT * FROM src LIMIT ${SAMPLE_ROWS}`);
    // Parquet 的 COUNT 走元数据；小文件（≤20MB）直接算完；大 CSV/JSON 延后到后台单独连接，
    // 打开不再阻塞在整表全扫上（2 亿行 CSV 的 COUNT 可能要数十秒）。
    const fastCount = fmt === "parquet" || ds.bytes <= 20 * 1024 * 1024;
    if (fastCount) {
      const countRows = await query(ds, "SELECT COUNT(*)::BIGINT AS n FROM src");
      ds.rowCount = Number(countRows[0]?.n || 0);
    }
    const sampleCount = await query(ds, "SELECT COUNT(*)::BIGINT AS n FROM sample");
    return {
      id: ds.id,
      name: ds.name,
      path: ds.path,
      backend: "duckdb",
      format: fmt,
      bytes: ds.bytes,
      columns: ds.columns,
      rowCount: ds.rowCount,
      counting: ds.rowCount == null,
      sampleRows: Number(sampleCount[0]?.n || 0),
      duckdbVersion: (await loadDuck()).version ? String((await loadDuck()).version()) : "",
    };
  } catch (error) {
    datasets.delete(id);
    throw new Error(`DuckDB 打开失败：${error?.message || error}`);
  }
}

export async function closeDuckDataset(id) {
  const ds = datasets.get(String(id || ""));
  if (!ds) return { ok: true };
  datasets.delete(ds.id);
  for (const key of [...chartCache.keys()]) if (key.startsWith(`${ds.id}|`)) chartCache.delete(key);
  for (const key of [...distinctCache.keys()]) if (key.startsWith(`${ds.id}|`)) distinctCache.delete(key);
  for (const key of [...countCache.keys()]) if (key.startsWith(`${ds.id}|`)) countCache.delete(key);
  try { ds.connection.disconnectSync(); } catch { /* ignore */ }
  try { await ds.instance.close(); } catch { /* ignore */ }
  return { ok: true };
}

export async function closeAllDuckDatasets() {
  for (const id of [...datasets.keys()]) await closeDuckDataset(id);
}

export async function duckRows({ id, filters, limit = 500, offset = 0, preview = false, sorts = [], query: search = "" } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  const max = Math.max(1, Math.min(5000, Number(limit) || 500));
  const skip = Math.max(0, Math.floor(Number(offset) || 0));
  const rel = preview ? "sample" : "src";
  const where = filtersSql(ds, filters, [], search);
  const byKey = new Set(ds.columns.map((c) => c.key));
  const order = (Array.isArray(sorts) ? sorts : [])
    .filter((item) => item && byKey.has(item.key))
    .slice(0, 4)
    .map((item) => `${qIdent(item.key)} ${item.dir === "desc" ? "DESC" : "ASC"} NULLS LAST`);
  const orderSql = order.length ? ` ORDER BY ${order.join(", ")}` : "";
  const rows = await query(ds, `SELECT * FROM ${rel}${where}${orderSql} LIMIT ${max} OFFSET ${skip}`);
  return {
    head: ds.columns.map((c) => c.label),
    keys: ds.columns.map((c) => c.key),
    rows: rows.map((row) => ds.columns.map((c) => plain(row[c.key] ?? null))),
    offset: skip,
    limit: max,
  };
}

export async function duckDistinct({ id, field, limit = 31, filters = {} } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  const col = ds.columns.find((c) => c.key === field);
  if (!col) return [];
  const max = Math.max(1, Math.min(200, Number(limit) || 31));
  const filterKeyJson = JSON.stringify(filters || {});
  const key = `${ds.id}|${field}|${max}|${filterKeyJson}`;
  if (distinctCache.has(key)) return distinctCache.get(key);
  const where = filtersSql(ds, filters);
  const orderBy = col.type === "number"
    ? `TRY_CAST(${qIdent(field)} AS DOUBLE)`
    : "n DESC";
  const rows = await query(
    ds,
    `SELECT CAST(${qIdent(field)} AS VARCHAR) AS v, COUNT(*)::BIGINT AS n FROM src${where} GROUP BY 1 ORDER BY ${orderBy} LIMIT ${max + 1}`,
  );
  const out = rows.map((r) => ({ value: str(r.v), count: Number(r.n || 0) }));
  distinctCache.set(key, out);
  return out;
}

function waferGrid(cells) {
  // 与 chartkit/reply 的 waferCellsFromPoints 同一网格口径
  let xlo = Infinity, xhi = -Infinity, ylo = Infinity, yhi = -Infinity;
  for (const p of cells) {
    if (p.x < xlo) xlo = p.x;
    if (p.x > xhi) xhi = p.x;
    if (p.y < ylo) ylo = p.y;
    if (p.y > yhi) yhi = p.y;
  }
  const integer = cells.length > 0 && cells.every((p) => Math.abs(p.x - Math.round(p.x)) < 1e-6 && Math.abs(p.y - Math.round(p.y)) < 1e-6) && (xhi - xlo) <= 60 && (yhi - ylo) <= 60;
  const spanX = xhi - xlo, spanY = yhi - ylo;
  const span = Math.max(spanX, spanY, 1);
  if (integer) {
    return {
      n: Math.round(span) + 3,
      toCell: (p) => ({
        cx: Math.round(p.x - xlo) + 1 + Math.floor((span - spanX) / 2),
        cy: Math.round(p.y - ylo) + 1 + Math.floor((span - spanY) / 2),
      }),
    };
  }
  const half = 13;
  const sc = (half - 1) / (span / 2);
  const cx0 = (xhi + xlo) / 2, cy0 = (yhi + ylo) / 2;
  return { n: 27, toCell: (p) => ({ cx: Math.round(half + (p.x - cx0) * sc), cy: Math.round(half + (p.y - cy0) * sc) }) };
}

function buildWaferData(cells, colorMode) {
  const grid = waferGrid(cells);
  const map = new Map();
  for (const p of cells) {
    const c = grid.toCell(p);
    const key = `${c.cx},${c.cy}`;
    const prev = map.get(key);
    if (!prev) map.set(key, { cx: c.cx, cy: c.cy, bin: Math.round(p.bin) === 1 ? 1 : Math.round(p.bin), sum: p.value ?? 0, n: p.value == null ? 0 : 1 });
    else {
      if (prev.bin === 1 && p.bin !== 1) prev.bin = Math.round(p.bin);
      if (p.value != null) { prev.sum += p.value; prev.n += 1; }
    }
  }
  return {
    cells: [...map.values()].map((c) => ({ cx: c.cx, cy: c.cy, bin: colorMode === "bin" ? c.bin : 1, value: colorMode === "param" ? (c.n ? c.sum / c.n : null) : undefined })),
    n: grid.n,
    colorMode,
  };
}

/**
 * 把一份 recipe 下推成 DuckDB SQL 并产出与 chartkit buildRecipeChart 一致的 data 形状。
 * `overview` 为 true 时读 `sample` 表（只做缩略图/预览），否则读完整 `src`。
 */
const chartCache = new Map();
const distinctCache = new Map();
const countCache = new Map();
const CHART_CACHE_MAX = 240;

export async function duckChart(args = {}) {
  const key = `${args.id}|${args.overview ? 1 : 0}|${JSON.stringify(args.filters || {})}|${JSON.stringify(args.recipe || {})}|${JSON.stringify(args.extraWhere || [])}`;
  if (chartCache.has(key)) {
    const hit = chartCache.get(key);
    chartCache.delete(key);
    chartCache.set(key, hit);
    return hit;
  }
  const result = await runDuckChart(args);
  chartCache.set(key, result);
  while (chartCache.size > CHART_CACHE_MAX) chartCache.delete(chartCache.keys().next().value);
  return result;
}

async function runDuckChart({ id, recipe, filters, overview = false, extraWhere = [] } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  if (!recipe || !recipe.type) return { data: null, facets: [] };
  const colKeys = new Set(ds.columns.map((c) => c.key));
  const relation = overview ? "sample" : "src";
  const previewRelation = "sample";
  const where = filtersSql(ds, filters, extraWhere);
  const type = String(recipe.type);
  const topN = clampTopN(recipe.topN);
  const palette = paletteOf(recipe);
  const xKey = recipe.x;
  const yKey = recipe.y;
  const hasCol = (k) => typeof k === "string" && colKeys.has(k);
  const need = (...keys) => {
    for (const k of keys) if (!hasCol(k)) throw new Error(`字段不存在：${k}`);
  };
  const colType = new Map(ds.columns.map((c) => [c.key, c.type]));
  const labelSql = (k) => (colType.get(k) === "number" ? `CAST(${qIdent(k)} AS VARCHAR)` : qIdent(k));
  const numSql = (k) => (colType.get(k) === "number" ? qIdent(k) : `TRY_CAST(${qIdent(k)} AS DOUBLE)`);

  // facetBy：用 sample 表枚举分面（最多 12 个），分别查一次
  if (recipe.facetBy && type !== "trellis" && hasCol(recipe.facetBy) && !overview) {
    const facetsRows = await query(ds, `SELECT DISTINCT ${labelSql(recipe.facetBy)} AS f FROM sample WHERE ${qIdent(recipe.facetBy)} IS NOT NULL LIMIT 12`);
    const facets = [];
    for (const row of facetsRows) {
      const fval = str(row.f);
      const sub = await duckChart({ id, recipe: { ...recipe, facetBy: undefined, topN }, filters, overview, extraWhere: [...extraWhere, `${qIdent(recipe.facetBy)} = ${qLit(fval)}`] });
      if (sub.data) facets.push({ label: fval, data: sub.data });
    }
    return { data: null, facets };
  }

  // ---- 逐类配方 ----
  if (type === "radar") {
    const axes = Array.isArray(recipe.axes) ? recipe.axes.filter(hasCol) : [];
    if (!axes.length) return { data: null };
    const seriesKey = hasCol(recipe.seriesBy) ? recipe.seriesBy : null;
    const aggs = axes.map((a, i) => `AVG(${numSql(a)}) AS a${i}`).join(",");
    const sql = seriesKey
      ? `SELECT ${labelSql(seriesKey)} AS series, ${aggs} FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(seriesKey)} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 8`
      : `SELECT '当前' AS series, ${aggs} FROM ${relation}${where}`;
    const rows = await query(ds, sql);
    return {
      data: {
        kind: "radar",
        axes: axes.map((a) => ({ key: a, label: ds.columns.find((c) => c.key === a)?.label || a })),
        series: rows.map((r, i) => ({
          key: str(r.series),
          label: str(r.series),
          color: recipeColor(recipe, i),
          values: axes.map((_, ai) => num(r[`a${ai}`]) ?? 0),
        })),
      },
    };
  }

  if (type === "corrmatrix") {
    const axes = Array.isArray(recipe.axes) ? recipe.axes.filter(hasCol).slice(0, 8) : [];
    if (axes.length < 2) return { data: null };
    const exprs = [];
    for (let i = 0; i < axes.length; i += 1) for (let j = 0; j < axes.length; j += 1) {
      exprs.push(i === j ? `CAST(1.0 AS DOUBLE) AS c_${i}_${j}` : `CORR(${numSql(axes[i])}, ${numSql(axes[j])}) AS c_${i}_${j}`);
    }
    const rows = await query(ds, `SELECT ${exprs.join(",")} FROM ${relation}${where}`);
    const r = rows[0] || {};
    return {
      data: {
        kind: "corrmatrix",
        names: axes.map((a) => ds.columns.find((c) => c.key === a)?.label || a),
        matrix: axes.map((_, i) => axes.map((__, j) => num(r[`c_${i}_${j}`]) ?? 0)),
      },
    };
  }

  if (type === "capability") {
    need(recipe.value);
    const rows = await query(ds, `SELECT AVG(${numSql(recipe.value)}) AS mean, COALESCE(STDDEV_SAMP(${numSql(recipe.value)}), 0) AS std FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(recipe.value)} IS NOT NULL`);
    const r = rows[0] || {};
    return { data: { kind: "capability", mean: num(r.mean) ?? 0, std: num(r.std) ?? 0, lsl: recipe.lsl ?? null, usl: recipe.usl ?? null } };
  }

  if (type === "corrmatrix" || type === "correlation") return { data: null };

  if (type === "scatter") {
    need(xKey, yKey);
    const rel = overview ? relation : previewRelation;
    const limit = Math.max(10, Math.min(5000, Number(recipe.limit) || 4000));
    const colorKey = hasCol(recipe.colorBy) ? recipe.colorBy : null;
    const cols = [`${numSql(xKey)} AS x`, `${numSql(yKey)} AS y`, colorKey ? `${labelSql(colorKey)} AS c` : `'样本' AS c`];
    const rows = await query(ds, `SELECT ${cols.join(",")} FROM ${rel}${where}${where ? " AND" : " WHERE"} ${numSql(xKey)} IS NOT NULL AND ${numSql(yKey)} IS NOT NULL LIMIT ${limit}`);
    const catOrder = [];
    const catColor = new Map();
    for (const r of rows) {
      const c = str(r.c) || "（空）";
      if (!catColor.has(c)) { catColor.set(c, palette[catOrder.length % palette.length]); catOrder.push(c); }
    }
    const legend = catOrder.length > 1 ? catOrder.map((c) => ({ label: c, color: catColor.get(c) })) : undefined;
    return {
      data: {
        kind: "scatter",
        points: rows.map((r) => ({ x: num(r.x) ?? 0, y: num(r.y) ?? 0, color: catColor.get(str(r.c) || "（空）"), label: str(r.c) || undefined })),
        xLabel: ds.columns.find((c) => c.key === xKey)?.label || xKey,
        yLabel: ds.columns.find((c) => c.key === yKey)?.label || yKey,
        legend,
      },
    };
  }

  if (type === "distribution_alt") {
    need(recipe.value);
    const rel = overview ? relation : previewRelation;
    const rows = await query(ds, `SELECT ${numSql(recipe.value)} AS v FROM ${rel}${where}${where ? " AND" : " WHERE"} ${numSql(recipe.value)} IS NOT NULL LIMIT 5000`);
    const samples = rows.map((r) => num(r.v)).filter((v) => v != null);
    if (!samples.length) return { data: null };
    const sorted = [...samples].sort((a, b) => a - b);
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    const std = samples.length > 1 ? Math.sqrt(samples.reduce((a, b) => a + (b - mean) ** 2, 0) / (samples.length - 1)) : 0;
    const view = recipe.view || "ecdf";
    const mr = sorted.slice(1).map((v, i) => Math.abs(v - sorted[i]));
    const mrbar = mr.length ? mr.reduce((a, b) => a + b, 0) / mr.length : 0;
    return {
      data: {
        kind: "distribution_alt",
        view,
        samples,
        probabilityPlot: view === "probability" ? {
          values: sorted,
          z: sorted.map((_, i) => normalInv((i + 0.5) / sorted.length)),
          fit: std > 0 ? { mean, std } : null,
        } : null,
        runChart: view === "run" ? { points: samples, median: sorted[Math.floor(sorted.length / 2)] ?? null, runs: 0 } : null,
        movingRange: view === "mr" ? { mr, mrbar, ucl: mrbar * 3.267 } : null,
      },
    };
  }

  if (type === "genealogy") {
    const unit = recipe.unit, die = recipe.die;
    if (!hasCol(unit) || !hasCol(die)) return { data: null };
    const lot = hasCol(recipe.lot) ? recipe.lot : null;
    const wafer = hasCol(recipe.wafer) ? recipe.wafer : null;
    const rows = await query(ds, `SELECT DISTINCT ${labelSql(unit)} AS u, ${labelSql(die)} AS d${lot ? `, ${labelSql(lot)} AS l` : ""}${wafer ? `, ${labelSql(wafer)} AS w` : ""} FROM sample LIMIT 200`);
    const unitMap = new Map();
    for (const r of rows) {
      const u = str(r.u), d = str(r.d);
      if (!u || !d) continue;
      if (!unitMap.has(u)) unitMap.set(u, []);
      unitMap.get(u).push(`${d}${wafer && r.w ? ` · W${str(r.w)}` : ""}${lot && r.l ? ` · ${str(r.l)}` : ""}`);
    }
    const trunk = [...unitMap.keys()].slice(0, 12).map((u, i) => ({ id: `u${i}`, title: u, kind: "unit" }));
    const lanes = [...unitMap.entries()].slice(0, 12).map(([u, dies], i) => ({
      id: `l${i}`, label: u,
      nodes: dies.slice(0, 12).map((d, j) => ({ id: `d${i}_${j}`, title: d, kind: "die" })),
    }));
    return { data: { kind: "genealogy", trunk, lanes } };
  }

  if (type === "wafermap") {
    need(xKey, yKey, recipe.value);
    const colorMode = recipe.colorMode === "param" ? "param" : "bin";
    const valKey = recipe.value;
    if (colorMode === "bin") {
      // Fail-first：有非 Pass Bin 时取出现最多的 Fail Bin（mode / 退化为 max）
      const rows = await query(
        ds,
        `SELECT ${numSql(xKey)} AS x, ${numSql(yKey)} AS y, ` +
        `CASE WHEN COUNT(*) FILTER (WHERE TRY_CAST(${qIdent(valKey)} AS INTEGER) <> 1) > 0 ` +
        `THEN MODE() WITHIN GROUP (ORDER BY TRY_CAST(${qIdent(valKey)} AS INTEGER)) FILTER (WHERE TRY_CAST(${qIdent(valKey)} AS INTEGER) <> 1) ` +
        `ELSE 1 END AS bin FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(xKey)} IS NOT NULL AND ${numSql(yKey)} IS NOT NULL GROUP BY 1,2`,
      );
      const cells = rows.map((r) => ({ x: num(r.x) ?? 0, y: num(r.y) ?? 0, bin: Math.round(num(r.bin) ?? 1) }));
      if (!cells.length) return { data: null };
      return { data: { kind: "wafermap", ...buildWaferData(cells, "bin") } };
    }
    const rows = await query(
      ds,
      `SELECT ${numSql(xKey)} AS x, ${numSql(yKey)} AS y, AVG(${numSql(valKey)}) AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(xKey)} IS NOT NULL AND ${numSql(yKey)} IS NOT NULL GROUP BY 1,2`,
    );
    const cells = rows.map((r) => ({ x: num(r.x) ?? 0, y: num(r.y) ?? 0, bin: 1, value: num(r.value) }));
    if (!cells.length) return { data: null };
    return { data: { kind: "wafermap", ...buildWaferData(cells, "param") } };
  }

  if (type === "trellis") {
    need(recipe.facetBy, xKey, yKey, recipe.value);
    const colorMode = recipe.colorMode === "param" ? "param" : "bin";
    const valKey = recipe.value;
    const facet = recipe.facetBy;
    const agg = colorMode === "bin"
      ? `CASE WHEN COUNT(*) FILTER (WHERE TRY_CAST(${qIdent(valKey)} AS INTEGER) <> 1) > 0 THEN MODE() WITHIN GROUP (ORDER BY TRY_CAST(${qIdent(valKey)} AS INTEGER)) FILTER (WHERE TRY_CAST(${qIdent(valKey)} AS INTEGER) <> 1) ELSE 1 END AS bin`
      : `AVG(${numSql(valKey)}) AS value`;
    const rows = await query(
      ds,
      `SELECT ${labelSql(facet)} AS facet, ${numSql(xKey)} AS x, ${numSql(yKey)} AS y, ${agg} FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(facet)} IS NOT NULL GROUP BY 1,2,3 LIMIT 60000`,
    );
    const groups = new Map();
    for (const r of rows) {
      const f = str(r.facet);
      if (!groups.has(f)) groups.set(f, []);
      groups.get(f).push({ x: num(r.x) ?? 0, y: num(r.y) ?? 0, bin: Math.round(num(r.bin) ?? 1), value: num(r.value) });
    }
    const items = [...groups.entries()].slice(0, 24).map(([label, raw]) => {
      const built = buildWaferData(raw, colorMode);
      return { label, cells: built.cells, n: built.n, notch_deg: recipe.notchDeg === undefined ? 90 : recipe.notchDeg };
    });
    if (!items.length) return { data: null };
    return { data: { kind: "trellis", items, colorMode, sortBy: recipe.sortBy || "label" } };
  }

  if (type === "histogram") {
    need(recipe.value);
    const bins = Math.max(4, Math.min(80, Number(recipe.bins) || 30));
    const v = `${numSql(recipe.value)}`;
    const baseWhere = `${where ? `${where} AND` : " WHERE"} ${v} IS NOT NULL`;
    const rows = await query(
      ds,
      `WITH v AS (SELECT ${v} AS x FROM ${relation}${baseWhere}), ` +
      `s AS (SELECT MIN(x) lo, MAX(x) hi, AVG(x) mu, COALESCE(STDDEV_SAMP(x), 0) sd, COUNT(x) n FROM v) ` +
      `SELECT s.lo, s.hi, s.mu, s.sd, s.n, CAST(LEAST(${bins - 1}, GREATEST(0, FLOOR((v.x - s.lo) * ${bins} / NULLIF(s.hi - s.lo, 0)))) AS INTEGER) AS idx, COUNT(*)::BIGINT AS c ` +
      `FROM v, s GROUP BY 1,2,3,4,5,6 ORDER BY idx`,
    );
    if (!rows.length) return { data: null };
    const first = rows[0];
    const lo = num(first.lo) ?? 0, hi = num(first.hi) ?? 1;
    const counts = new Array(bins).fill(0);
    for (const r of rows) {
      const idx = Math.max(0, Math.min(bins - 1, Number(r.idx) || 0));
      counts[idx] = Number(r.c || 0);
    }
    const edges = Array.from({ length: bins + 1 }, (_, i) => lo + ((hi - lo) * i) / bins);
    return { data: { kind: "histogram", counts, edges, mean: num(first.mu) ?? 0, std: num(first.sd) ?? 0 } };
  }

  if (type === "box" || type === "box_stats") {
    need(xKey, yKey);
    const y = numSql(yKey);
    const colorKey = hasCol(recipe.colorBy) ? recipe.colorBy : null;
    const labelExpr = colorKey ? `CAST(${qIdent(xKey)} AS VARCHAR) || ' · ' || CAST(${qIdent(colorKey)} AS VARCHAR)` : labelSql(xKey);
    const rows = await query(
      ds,
      `SELECT ${labelExpr} AS label, COUNT(${y})::BIGINT AS count, MIN(${y}) AS min, APPROX_QUANTILE(${y}, 0.25) AS q1, APPROX_QUANTILE(${y}, 0.5) AS median, ` +
      `APPROX_QUANTILE(${y}, 0.75) AS q3, MAX(${y}) AS max, AVG(${y}) AS mean, COALESCE(STDDEV_SAMP(${y}), 0) AS std ` +
      `FROM ${relation}${where}${where ? " AND" : " WHERE"} ${y} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT ${topN}`,
    );
    if (!rows.length) return { data: null };
    return { data: { kind: type, groups: statsFromRows(rows) } };
  }

  if (type === "stat" || type === "xbar_r" || type === "imr" || type === "control") {
    // control / imr / xbar_r
    const isControl = type === "control";
    const isImr = type === "imr";
    const isXbar = type === "xbar_r";
    if (isImr) {
      need(recipe.value ?? recipe.y);
      const vk = recipe.value ?? recipe.y;
      const rows = await query(ds, `SELECT ${numSql(vk)} AS v FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(vk)} IS NOT NULL LIMIT 2000`);
      const points = rows.map((r) => num(r.v)).filter((v) => v != null);
      if (!points.length) return { data: null };
      const mean = points.reduce((a, b) => a + b, 0) / points.length;
      const std = points.length > 1 ? Math.sqrt(points.reduce((a, b) => a + (b - mean) ** 2, 0) / (points.length - 1)) : 0;
      const mr = points.slice(1).map((v, i) => Math.abs(v - points[i]));
      const mrbar = mr.length ? mr.reduce((a, b) => a + b, 0) / mr.length : 0;
      return {
        data: {
          kind: "imr", points, mr, xbar: mean, mrbar, labels: points.map((_, i) => `#${i + 1}`),
          ucl: mean + 3 * std, lcl: mean - 3 * std, uclMr: mrbar * 3.267,
        },
      };
    }
    if (isXbar) {
      need(xKey, yKey);
      const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, AVG(${numSql(yKey)}) AS v, (MAX(${numSql(yKey)}) - MIN(${numSql(yKey)})) AS r FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(yKey)} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 2000`);
      const points = rows.map((r) => num(r.v) ?? 0);
      const ranges = rows.map((r) => num(r.r) ?? 0);
      if (!points.length) return { data: null };
      const xbar = points.reduce((a, b) => a + b, 0) / points.length;
      const rbar = ranges.reduce((a, b) => a + b, 0) / ranges.length;
      const n = Math.max(2, Number(recipe.subgroupSize) || 5);
      const A2 = n <= 5 ? 0.577 : n <= 7 ? 0.419 : 0.373;
      const D4 = n <= 5 ? 2.114 : n <= 7 ? 1.924 : 1.864;
      return { data: { kind: "xbar_r", points, ranges, xbar, rbar, ucl: xbar + A2 * rbar, lcl: xbar - A2 * rbar, uclR: D4 * rbar, lclR: 0, subgroupSize: n, rules: [] } };
    }
    need(xKey, yKey);
    const centerKey = hasCol(recipe.center) ? recipe.center : null;
    const uclKey = hasCol(recipe.ucl) ? recipe.ucl : null;
    const lclKey = hasCol(recipe.lcl) ? recipe.lcl : null;
    const extras = [
      centerKey ? `AVG(${numSql(centerKey)}) AS c` : "",
      uclKey ? `AVG(${numSql(uclKey)}) AS u` : "",
      lclKey ? `AVG(${numSql(lclKey)}) AS l` : "",
    ].filter(Boolean).join(",");
    const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, AVG(${numSql(yKey)}) AS v${extras ? `, ${extras}` : ""} FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(yKey)} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 1000`);
    const series = rows.map((r) => num(r.v) ?? 0);
    if (!series.length) return { data: null };
    const labelOf = ds.columns.find((c) => c.key === xKey)?.label || xKey;
    void labelOf;
    const mean = series.reduce((a, b) => a + b, 0) / series.length;
    const std = series.length > 1 ? Math.sqrt(series.reduce((a, b) => a + (b - mean) ** 2, 0) / (series.length - 1)) : 0;
    const center = num(rows[0].c) ?? mean;
    const ucl = num(rows[0].u) ?? center + 3 * std;
    const lcl = num(rows[0].l) ?? center - 3 * std;
    const rules = series.map((v, i) => ((ucl != null && v > ucl) || (lcl != null && v < lcl) ? { at: i, label: "越界" } : null)).filter(Boolean);
    return { data: { kind: "control", series, labels: rows.map((r) => str(r.label)), center: isControl ? center : center, ucl, lcl, rules } };
  }

  if (type === "line" || type === "bar" || type === "pareto" || type === "rank" || type === "combination" || type === "heatmap" || type === "scorecard") {
    if (type === "combination") {
      need(xKey, recipe.barField, recipe.line);
      const rows = await query(
        ds,
        `SELECT ${labelSql(xKey)} AS label, SUM(${numSql(recipe.barField)}) AS bar, AVG(${numSql(recipe.line)}) AS line FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT ${topN}`,
      );
      if (!rows.length) return { data: null };
      return {
        data: {
          kind: "combination",
          data: rows.map((r) => ({ label: str(r.label), bar: num(r.bar) ?? 0, line: num(r.line) })),
          barLabel: ds.columns.find((c) => c.key === recipe.barField)?.label || recipe.barField,
          lineLabel: ds.columns.find((c) => c.key === recipe.line)?.label || recipe.line,
        },
      };
    }
    if (type === "heatmap" || type === "scorecard") {
      need(xKey, yKey, recipe.value);
      const rows = await query(
        ds,
        `SELECT ${labelSql(yKey)} AS row, ${labelSql(xKey)} AS col, ${aggSql(recipe, recipe.value)} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL AND ${qIdent(yKey)} IS NOT NULL GROUP BY 1,2 ORDER BY 3 DESC LIMIT ${topN * topN}`,
      );
      if (!rows.length) return { data: null };
      const rowNames = [], colNames = [];
      const rmap = new Map(), cmap = new Map();
      for (const r of rows) {
        const rn = str(r.row), cn = str(r.col);
        if (!rmap.has(rn)) { rmap.set(rn, rowNames.length); rowNames.push(rn); }
        if (!cmap.has(cn)) { cmap.set(cn, colNames.length); colNames.push(cn); }
      }
      const rr = rowNames.slice(0, topN), cc = colNames.slice(0, topN);
      const cellMap = new Map();
      for (const r of rows) cellMap.set(`${rmap.get(str(r.row))}|${cmap.get(str(r.col))}`, num(r.value));
      const matrix = rr.map((_, ri) => cc.map((__, ci) => {
        const v = cellMap.get(`${ri}|${ci}`);
        return v == null ? null : v;
      }));
      if (type === "heatmap") {
        return { data: { kind: "heatmap", rows: rr, cols: cc, values: matrix, valueLabel: ds.columns.find((c) => c.key === recipe.value)?.label || recipe.value } };
      }
      const tone = quantileTone(matrix, cc);
      return {
        data: {
          kind: "scorecard", cols: cc,
          rows: rr.map((name, ri) => ({ name, tone: cc.map((_, ci) => tone(matrix[ri][ci], ci)), cells: matrix[ri].map((v) => (v == null ? "—" : Number(v.toPrecision(5)))) })),
        },
      };
    }
    if (type === "pareto") {
      need(xKey, yKey);
      const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, ${aggSql(recipe, yKey)} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT ${topN}`);
      if (!rows.length) return { data: null };
      const total = rows.reduce((a, b) => a + Math.max(0, num(b.value) ?? 0), 0) || 1;
      let cum = 0;
      return {
        data: {
          kind: "pareto",
          rows: rows.map((r) => {
            const count = num(r.value) ?? 0;
            const pct = (count / total) * 100;
            cum += pct;
            return { name: str(r.label), count, pct, cum: Math.min(100, cum) };
          }),
        },
      };
    }
    if (type === "rank") {
      need(xKey, yKey);
      const order = recipe.sort === "asc" ? "ASC" : recipe.sort === "none" ? "1" : "DESC";
      const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, ${aggSql(recipe, yKey)} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL GROUP BY 1 ORDER BY 2 ${order} LIMIT ${topN}`);
      return { data: { kind: "rank", rows: rows.map((r) => ({ name: str(r.label), value: num(r.value) ?? 0 })) } };
    }
    if (type === "line") {
      need(xKey, yKey);
      const colorKey = hasCol(recipe.colorBy) ? recipe.colorBy : null;
      const metric = aggSql(recipe, yKey);
      if (colorKey) {
        const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, ${labelSql(colorKey)} AS series, ${metric} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL GROUP BY 1,2 ORDER BY 1 LIMIT 3000`);
        const labels = [...new Set(rows.map((r) => str(r.label)))];
        const seriesNames = [...new Set(rows.map((r) => str(r.series) || "（空）"))];
        const values = new Map(rows.map((r) => [`${str(r.label)}|${str(r.series) || "（空）"}`, num(r.value) ?? NaN]));
        return {
          data: {
            kind: "line", labels,
            series: seriesNames.map((s, i) => ({ key: s, label: s, color: recipeColor(recipe, i), values: labels.map((l) => values.get(`${l}|${s}`) ?? NaN) })),
          },
        };
      }
      const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, ${metric} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT 3000`);
      if (!rows.length) return { data: null };
      const vals = rows.map((r) => num(r.value) ?? NaN);
      return {
        data: {
          kind: "line", labels: rows.map((r) => str(r.label)),
          series: [{ key: "value", label: ds.columns.find((c) => c.key === yKey)?.label || yKey, color: recipe.yColor || recipeColor(recipe, 0), values: vals }],
        },
      };
    }
    // bar
    need(xKey, yKey);
    const colorKey = hasCol(recipe.colorBy) ? recipe.colorBy : null;
    const metric = aggSql(recipe, yKey);
    if (colorKey) {
      const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, ${labelSql(colorKey)} AS part, ${metric} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL GROUP BY 1,2 ORDER BY 1 LIMIT 5000`);
      const order = (recipe.sort === "desc" || recipe.sort === "asc") ? recipe.sort : "none";
      const grouped = new Map();
      for (const r of rows) {
        const l = str(r.label);
        if (!grouped.has(l)) grouped.set(l, []);
        grouped.get(l).push({ label: str(r.part) || "（空）", value: num(r.value) ?? 0 });
      }
      let list = [...grouped.entries()].map(([label, parts], idx) => {
        const p = parts.map((pt, pi) => ({ ...pt, color: palette[pi % palette.length] }));
        return { label, value: p.reduce((a, b) => a + b.value, 0), parts: p, idx };
      });
      if (order !== "none") list = list.sort((a, b) => order === "desc" ? b.value - a.value : a.value - b.value);
      list = list.slice(0, topN);
      return { data: { kind: "bar", rows: list.map(({ label, value, parts }) => ({ label, value, parts })) } };
    }
    const order = recipe.sort === "desc" ? "DESC" : recipe.sort === "asc" ? "ASC" : "1";
    const rows = await query(ds, `SELECT ${labelSql(xKey)} AS label, ${metric} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(xKey)} IS NOT NULL GROUP BY 1 ORDER BY ${order === "1" ? "1" : "2 " + order} LIMIT ${topN}`);
    return { data: { kind: "bar", rows: rows.map((r) => ({ label: str(r.label), value: num(r.value) ?? 0 })) } };
  }

  return { data: null, facets: [] };
}

/** DuckDB 把当前筛选结果导出为 CSV（主进程写盘，不经过渲染层内存）。 */
export async function duckExportCsv({ id, filters, path: out } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  const target = path.resolve(String(out || ""));
  if (!out || target === ds.path) throw new Error("导出路径无效");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const where = filtersSql(ds, filters);
  const sql = `COPY (SELECT * FROM src${where}) TO ${qLit(target)} (HEADER, DELIMITER ',')`;
  const task = ds.tail.then(() => ds.connection.run(sql));
  ds.tail = task.catch(() => {});
  await task;
  return { path: target, bytes: fs.existsSync(target) ? fs.statSync(target).size : 0 };
}

/** 大文件后台精确统计行数（独立 connection，不堵主查询队列）；带筛选 / 搜索时走缓存。 */
export async function duckCount({ id, filters = {}, query: search = "" } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  const filtered = hasActiveFilters(filters) || Boolean(String(search || "").trim());
  if (filtered) {
    const key = `${ds.id}|count|${JSON.stringify(filters || {})}|${String(search || "")}`;
    if (countCache.has(key)) return countCache.get(key);
    const where = filtersSql(ds, filters, [], search);
    const rows = await query(ds, `SELECT COUNT(*)::BIGINT AS n FROM src${where}`);
    const n = Number(rows[0]?.n || 0);
    countCache.set(key, n);
    while (countCache.size > 80) countCache.delete(countCache.keys().next().value);
    return n;
  }
  if (ds.rowCount != null) return ds.rowCount;
  if (!ds.countPromise) {
    ds.countPromise = (async () => {
      const conn = await ds.instance.connect();
      try {
        const rows = await conn.runAndReadAll("SELECT COUNT(*)::BIGINT AS n FROM src");
        const data = plain(rows.getRowObjects());
        ds.rowCount = Number(data[0]?.n || 0);
        return ds.rowCount;
      } finally {
        try { conn.disconnectSync(); } catch { /* ignore */ }
      }
    })().catch((error) => {
      ds.countPromise = null;
      throw error;
    });
  }
  return ds.countPromise;
}

/** DuckDB 把源表另存为 Parquet（列式压缩，后续查询快一个量级）。 */
export async function duckExportParquet({ id, path: out } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  const target = path.resolve(String(out || ""));
  if (!out || target === ds.path) throw new Error("导出路径无效");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const sql = `COPY (SELECT * FROM src) TO ${qLit(target)} (FORMAT PARQUET, COMPRESSION ZSTD)`;
  const task = ds.tail.then(() => ds.connection.run(sql));
  ds.tail = task.catch(() => {});
  await task;
  return { path: target, bytes: fs.existsSync(target) ? fs.statSync(target).size : 0 };
}

export function activeDuckIds() {
  return [...datasets.keys()];
}
