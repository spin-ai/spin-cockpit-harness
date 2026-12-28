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
    if (spec.kind === "enum") {
      const vals = (Array.isArray(spec.values) ? spec.values : []).slice(0, 200).map((v) => qLit(v));
      const parts = [];
      if (vals.length) parts.push(`CAST(${qIdent(key)} AS VARCHAR) IN (${vals.join(",")})`);
      if (spec.includeEmpty) parts.push(`${qIdent(key)} IS NULL`, `CAST(${qIdent(key)} AS VARCHAR) = ''`);
      if (parts.length) clauses.push(`(${parts.join(" OR ")})`);
    } else if (spec.kind === "number" || spec.kind === "range" || spec.min != null || spec.max != null) {
      const min = num(spec.min);
      const max = num(spec.max);
      const cast = `TRY_CAST(${qIdent(key)} AS DOUBLE)`;
      const op = spec.kind === "number" ? String(spec.op || "between") : "between";
      if (op === "eq" && min != null) clauses.push(`${cast} = ${min}`);
      else if (op === "ne" && min != null) clauses.push(`${cast} <> ${min}`);
      else if (op === "lt" && min != null) clauses.push(`${cast} < ${min}`);
      else if (op === "lte" && min != null) clauses.push(`${cast} <= ${min}`);
      else if (op === "gt" && min != null) clauses.push(`${cast} > ${min}`);
      else if (op === "gte" && min != null) clauses.push(`${cast} >= ${min}`);
      else if (op === "outside") {
        const parts = [];
        if (min != null) parts.push(`${cast} < ${min}`);
        if (max != null) parts.push(`${cast} > ${max}`);
        if (parts.length) clauses.push(`(${parts.join(" OR ")})`);
      } else {
        if (min != null) clauses.push(`${cast} >= ${min}`);
        if (max != null) clauses.push(`${cast} <= ${max}`);
      }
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

/** 主图需要「代表样本」时用 reservoir（不再固定读 sample 表前 20k 行）；overview 仍读 sample 做缩略图。 */
function sampledSource(relation, overview, rows) {
  if (overview || relation === "sample") return "sample";
  return `(SELECT * FROM src USING SAMPLE reservoir(${Math.max(1, Math.floor(rows))} ROWS))`;
}

function hasActiveFilters(filters) {
  return Object.values(filters || {}).some((spec) => {
    if (Array.isArray(spec)) return spec.length > 0;
    if (!spec || typeof spec !== "object") return false;
    if (spec.kind === "enum") return Array.isArray(spec.values) && spec.values.length > 0 || Boolean(spec.includeEmpty);
    if (spec.kind === "number" || spec.kind === "range") return num(spec.min) != null || num(spec.max) != null;
    if (spec.kind === "text" || typeof spec.text === "string") return Boolean(String(spec.text || "").trim());
    return false;
  });
}

function clampTopN(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(200, Math.trunc(n))) : 20;
}
/** 把 chartkit 的声明式计算列表达式翻译成 DuckDB SQL（只支持白名单语法，不 eval）。 */
function exprToSql(src, resolveColumn) {
  const text = String(src || "").trim();
  if (!text) throw new Error("表达式为空");
  let i = 0;
  const peek = () => text.slice(i);
  const skip = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };
  const matchOp = (ops) => {
    skip();
    for (const op of ops) if (text.startsWith(op, i)) { i += op.length; return op; }
    return null;
  };
  const primary = () => {
    skip();
    if (i >= text.length) throw new Error("表达式不完整");
    const c = text[i];
    if (c === "(") {
      i += 1;
      const v = parseOr();
      if (!matchOp([")"])) throw new Error("缺少 )");
      return v;
    }
    if (c === "'" || c === '"') {
      const quote = c; i += 1;
      let out = "";
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\" && i + 1 < text.length) { out += text[i + 1]; i += 2; continue; }
        out += text[i]; i += 1;
      }
      if (i >= text.length) throw new Error("字符串未闭合");
      i += 1;
      return qLit(out);
    }
    if (c === "[") {
      const end = text.indexOf("]", i + 1);
      if (end < 0) throw new Error("列名缺少 ]");
      const name = text.slice(i + 1, end).trim();
      i = end + 1;
      return resolveColumn(name);
    }
    const num = /^\d*\.?\d+/.exec(peek());
    if (num) { i += num[0].length; return String(Number(num[0])); }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(peek());
    if (!id) throw new Error(`无法识别的字符「${c}」`);
    const name = id[0];
    i += name.length;
    if (name === "true") return "TRUE";
    if (name === "false") return "FALSE";
    if (name === "null") return "NULL";
    skip();
    if (text[i] === "(") {
      i += 1;
      const args = [];
      skip();
      if (text[i] !== ")") {
        for (;;) {
          args.push(parseOr());
          if (matchOp([")"])) break;
          if (!matchOp([","])) throw new Error("缺少 ,");
        }
      } else i += 1;
      switch (name) {
        case "abs": case "round": case "ceil": case "floor": case "coalesce": return `${name}(${args.join(", ")})`;
        case "min": return `least(${args.join(", ")})`;
        case "max": return `greatest(${args.join(", ")})`;
        case "if": return `CASE WHEN (${args[0]}) THEN (${args[1]}) ELSE (${args[2]}) END`;
        case "concat": return `concat(${args.join(", ")})`;
        case "lower": case "upper": return `${name}(${args.join(", ")})`;
        case "len": return `length(CAST(${args[0]} AS VARCHAR))`;
        default: throw new Error(`未知函数「${name}」`);
      }
    }
    return resolveColumn(name);
  };
  const unary = () => {
    const op = matchOp(["-", "!"]);
    if (op === "-") return `(-${unary()})`;
    if (op === "!") return `(NOT (${unary()}))`;
    return primary();
  };
  const mul = () => {
    let a = unary();
    for (;;) {
      const op = matchOp(["*", "/", "%"]);
      if (!op) return a;
      const b = unary();
      if (op === "/") a = `(CASE WHEN (${b}) = 0 THEN NULL ELSE (${a}) / (${b}) END)`;
      else a = `(${a} ${op} ${b})`;
    }
  };
  const add = () => {
    let a = mul();
    for (;;) {
      const op = matchOp(["+", "-"]);
      if (!op) return a;
      a = `(${a} ${op} ${mul()})`;
    }
  };
  const cmp = () => {
    let a = add();
    for (;;) {
      const op = matchOp([">=", "<=", ">", "<"]);
      if (!op) return a;
      a = `(${a} ${op} ${add()})`;
    }
  };
  const eq = () => {
    let a = cmp();
    for (;;) {
      const op = matchOp(["==", "!=", "="]);
      if (!op) return a;
      const b = cmp();
      a = op === "!=" ? `(${a} IS DISTINCT FROM ${b})` : `(${a} IS NOT DISTINCT FROM ${b})`;
    }
  };
  const parseAnd = () => {
    let a = eq();
    for (;;) {
      if (!matchOp(["&&"])) return a;
      a = `((${a}) AND (${eq()}))`;
    }
  };
  const parseOr = () => {
    let a = parseAnd();
    for (;;) {
      if (!matchOp(["||"])) return a;
      a = `((${a}) OR (${parseAnd()}))`;
    }
  };
  const out = parseOr();
  skip();
  if (i < text.length) throw new Error("表达式结尾有多余内容");
  return out;
}

function buildComputedRelation(ds, base, computed) {
  let relation = base;
  const known = new Set(ds.columns.map((c) => c.key));
  const extra = [];
  for (const c of (Array.isArray(computed) ? computed : []).slice(0, 8)) {
    const key = String(c?.key || "").trim();
    const label = String(c?.label || key).trim();
    const expr = String(c?.expr || "").trim();
    if (!key || !expr || known.has(key)) continue;
    try {
      const sql = exprToSql(expr, (name) => {
        if (known.has(name)) return qIdent(name);
        throw new Error(`未知列 ${name}`);
      });
      relation = `(SELECT *, (${sql}) AS ${qIdent(key)} FROM ${relation})`;
      known.add(key);
      extra.push({ key, label, type: "category", duckType: "VARCHAR" });
    } catch { /* 与前端一致：坏表达式跳过该计算列 */ }
  }
  return { relation, extra };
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

function invertMatrixLocal(m) {
  const n = m.length;
  const a = m.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-10) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const div = a[col][col];
    for (let j = 0; j < 2 * n; j += 1) a[col][j] /= div;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = a[r][col];
      if (!f) continue;
      for (let j = 0; j < 2 * n; j += 1) a[r][j] -= f * a[col][j];
    }
  }
  return a.map((row) => row.slice(n));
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
  const { relation, extra: computedCols } = buildComputedRelation(ds, overview ? "sample" : "src", recipe.computed);
  const colsMeta = computedCols.length ? [...ds.columns, ...computedCols] : ds.columns;
  const filterDs = computedCols.length ? { ...ds, columns: colsMeta } : ds;
  const colKeys = new Set(colsMeta.map((c) => c.key));
  const where = filtersSql(filterDs, filters, extraWhere);
  const type = String(recipe.type);
  const topN = clampTopN(recipe.topN);
  const palette = paletteOf(recipe);
  const xKey = recipe.x;
  const yKey = recipe.y;
  const hasCol = (k) => typeof k === "string" && colKeys.has(k);
  const need = (...keys) => {
    for (const k of keys) if (!hasCol(k)) throw new Error(`字段不存在：${k}`);
  };
  const colType = new Map(colsMeta.map((c) => [c.key, c.type]));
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
        axes: axes.map((a) => ({ key: a, label: colsMeta.find((c) => c.key === a)?.label || a })),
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
    const rawWhere = where ? where.replace(/^ WHERE /, "") : "";
    const complete = [rawWhere, ...axes.map((a) => `${numSql(a)} IS NOT NULL`)].filter(Boolean).join(" AND ");
    const vals = axes.map((a, i) => `${numSql(a)} AS v${i}`).join(", ");
    const baseCte = `WITH base AS (SELECT ${vals} FROM ${relation}${complete ? ` WHERE ${complete}` : ""})`;
    const spearman = recipe.method === "spearman";
    let cte = baseCte;
    let prefix = "v";
    if (spearman) {
      const ranked = axes.map((_, i) => `(RANK() OVER (ORDER BY v${i}) + (COUNT(*) OVER (PARTITION BY v${i}) - 1) / 2.0) AS r${i}`).join(", ");
      cte = `${baseCte}, ranked AS (SELECT ${ranked} FROM base)`;
      prefix = "r";
    }
    const exprs = [];
    for (let i = 0; i < axes.length; i += 1) for (let j = 0; j < axes.length; j += 1) {
      exprs.push(i === j ? `CAST(1.0 AS DOUBLE) AS c_${i}_${j}` : `CORR(${prefix}${i}, ${prefix}${j}) AS c_${i}_${j}`);
    }
    const rows = await query(ds, `${cte} SELECT ${exprs.join(",")} FROM ${spearman ? "ranked" : "base"}`);
    const r = rows[0] || {};
    const base = axes.map((_, i) => axes.map((__, j) => i === j ? 1 : Number((num(r[`c_${i}_${j}`]) ?? 0).toFixed(6))));
    let matrix = base;
    if (recipe.mode === "partial") {
      const inv = invertMatrixLocal(base);
      if (inv) {
        matrix = base.map((row, i) => row.map((__, j) => {
          if (i === j) return 1;
          const den = Math.sqrt(Math.max(1e-12, inv[i][i] * inv[j][j]));
          return Number((-inv[i][j] / den).toFixed(6));
        }));
      }
    }
    return {
      data: {
        kind: "corrmatrix",
        names: axes.map((a) => colsMeta.find((c) => c.key === a)?.label || a),
        matrix,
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
    const limit = Math.max(10, Math.min(5000, Number(recipe.limit) || 4000));
    const source = sampledSource(relation, overview, limit);
    const colorKey = hasCol(recipe.colorBy) ? recipe.colorBy : null;
    const errKey = hasCol(recipe.errorField) ? recipe.errorField : null;
    const cols = [
      `${numSql(xKey)} AS x`, `${numSql(yKey)} AS y`,
      colorKey ? `${labelSql(colorKey)} AS c` : `'样本' AS c`,
      errKey ? `${numSql(errKey)} AS e` : "NULL AS e",
    ];
    const rows = await query(ds, `SELECT ${cols.join(",")} FROM ${source}${where}${where ? " AND" : " WHERE"} ${numSql(xKey)} IS NOT NULL AND ${numSql(yKey)} IS NOT NULL LIMIT ${limit}`);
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
        points: rows.map((r) => {
          const ev = num(r.e);
          return {
            x: num(r.x) ?? 0, y: num(r.y) ?? 0,
            color: catColor.get(str(r.c) || "（空）"), label: str(r.c) || undefined,
            ...(ev != null ? { error: { y: Math.abs(ev) } } : {}),
          };
        }),
        xLabel: colsMeta.find((c) => c.key === xKey)?.label || xKey,
        yLabel: colsMeta.find((c) => c.key === yKey)?.label || yKey,
        legend,
      },
    };
  }

  if (type === "distribution_alt") {
    need(recipe.value);
    const source = sampledSource(relation, overview, 5000);
    const rows = await query(ds, `SELECT ${numSql(recipe.value)} AS v FROM ${source}${where}${where ? " AND" : " WHERE"} ${numSql(recipe.value)} IS NOT NULL LIMIT 5000`);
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
    const source = overview ? "sample" : "src";
    const rows = await query(
      ds,
      `SELECT DISTINCT ${labelSql(unit)} AS u, ${labelSql(die)} AS d${lot ? `, ${labelSql(lot)} AS l` : ""}${wafer ? `, ${labelSql(wafer)} AS w` : ""} FROM ${source}${where} LIMIT 200`,
    );
    const units = new Set();
    const lanes = [];
    const seenLane = new Set();
    for (const r of rows) {
      const u = str(r.u), d = str(r.d);
      if (!u || !d) continue;
      units.add(u);
      const laneId = `lane:${u}:${d}`;
      if (seenLane.has(laneId)) continue;
      seenLane.add(laneId);
      const nodes = [{ id: `die:${u}:${d}`, title: d, sub: "Die / ECID", kind: "die" }];
      if (lot && r.l) nodes.push({ id: `lot:${u}:${str(r.l)}`, title: str(r.l), sub: "Lot", kind: "lot" });
      if (wafer && r.w) nodes.push({ id: `wafer:${u}:${str(r.w)}`, title: str(r.w), sub: "Wafer", kind: "wafer" });
      lanes.push({ id: laneId, label: d, nodes });
      if (lanes.length >= topN) break;
    }
    if (!lanes.length) return { data: null };
    const unitList = [...units];
    const trunk = unitList.length === 1
      ? [{ id: `unit:${unitList[0]}`, title: unitList[0], sub: "Unit", kind: "package" }]
      : [{ id: "root", title: `${unitList.length} 个 Unit`, sub: "谱系", kind: "package" }];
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
      `SELECT ${labelExpr} AS label, COUNT(${y})::BIGINT AS count, MIN(${y}) AS min, QUANTILE_CONT(${y}, 0.25) AS q1, QUANTILE_CONT(${y}, 0.5) AS median, ` +
      `QUANTILE_CONT(${y}, 0.75) AS q3, MAX(${y}) AS max, AVG(${y}) AS mean, COALESCE(STDDEV_SAMP(${y}), 0) AS std ` +
      `FROM ${relation}${where}${where ? " AND" : " WHERE"} ${y} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT ${topN}`,
    );
    if (!rows.length) return { data: null };
    const groups = statsFromRows(rows);
    if (recipe.showPoints && relation === "src") {
      const sampleRows = await query(
        ds,
        `SELECT ${labelExpr} AS label, ${y} AS v FROM ${sampledSource("src", false, 4000)}${where}${where ? " AND" : " WHERE"} ${y} IS NOT NULL LIMIT 4000`,
      );
      const byLabel = new Map();
      for (const sr of sampleRows) {
        const k = str(sr.label);
        const arr = byLabel.get(k) ?? [];
        if (arr.length < 240) arr.push(num(sr.v));
        byLabel.set(k, arr);
      }
      for (const g of groups) g.points = (byLabel.get(g.label) ?? []).filter((v) => v != null);
    }
    return { data: { kind: type, groups } };
  }

  if (type === "stat" || type === "xbar_r" || type === "imr" || type === "control") {
    const isControl = type === "control";
    const isImr = type === "imr";
    const isXbar = type === "xbar_r";
    if (isImr) {
      need(recipe.value ?? recipe.y);
      const vk = recipe.value ?? recipe.y;
      const rows = await query(ds, `SELECT ${numSql(vk)} AS v FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(vk)} IS NOT NULL LIMIT 5000`);
      const points = rows.map((r) => num(r.v)).filter((v) => v != null);
      if (!points.length) return { data: null };
      const mean = points.reduce((a, b) => a + b, 0) / points.length;
      const mr = points.slice(1).map((v, i) => Math.abs(v - points[i]));
      const mrbar = mr.length ? mr.reduce((a, b) => a + b, 0) / mr.length : 0;
      return {
        data: {
          kind: "imr", points, mr, xbar: mean, mrbar, labels: points.map((_, i) => `#${i + 1}`),
          ucl: mrbar > 0 ? mean + 2.66 * mrbar : null,
          lcl: mrbar > 0 ? mean - 2.66 * mrbar : null,
          uclMr: mrbar > 0 ? 3.267 * mrbar : null,
        },
      };
    }
    if (isXbar) {
      need(xKey, yKey);
      const rows = await query(
        ds,
        `SELECT ${numSql(xKey)} AS p, ${numSql(yKey)} AS r FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(xKey)} IS NOT NULL AND ${numSql(yKey)} IS NOT NULL LIMIT 5000`,
      );
      const points = rows.map((r) => num(r.p)).filter((v) => v != null);
      const ranges = rows.map((r) => num(r.r)).filter((v) => v != null);
      if (!points.length || !ranges.length) return { data: null };
      const xbar = points.reduce((a, b) => a + b, 0) / points.length;
      const rbar = ranges.reduce((a, b) => a + b, 0) / ranges.length;
      const n = Math.max(2, Math.min(10, Number(recipe.subgroupSize) || 5));
      const A2 = [0, 0, 1.88, 1.023, 0.729, 0.577, 0.483, 0.419, 0.373, 0.337, 0.308][n] ?? 0.577;
      const D4 = [0, 0, 3.267, 2.574, 2.282, 2.114, 2.004, 1.924, 1.864, 1.816, 1.777][n] ?? 2.114;
      const D3 = [0, 0, 0, 0, 0, 0, 0, 0.076, 0.136, 0.184, 0.223][n] ?? 0;
      const ucl = rbar > 0 ? xbar + A2 * rbar : null;
      const lcl = rbar > 0 ? xbar - A2 * rbar : null;
      const uclR = rbar > 0 ? D4 * rbar : null;
      const lclR = rbar > 0 ? D3 * rbar : null;
      const rules = points
        .map((v, i) => ((ucl != null && v > ucl) || (lcl != null && v < lcl)) ? { at: i, label: "X̄ 越界" } : null)
        .filter(Boolean);
      return { data: { kind: "xbar_r", points, ranges, xbar, rbar, ucl, lcl, uclR, lclR, subgroupSize: n, rules } };
    }
    need(xKey, yKey);
    const centerKey = hasCol(recipe.center) ? recipe.center : null;
    const uclKey = hasCol(recipe.ucl) ? recipe.ucl : null;
    const lclKey = hasCol(recipe.lcl) ? recipe.lcl : null;
    const extras = [
      centerKey ? `${numSql(centerKey)} AS c` : "",
      uclKey ? `${numSql(uclKey)} AS u` : "",
      lclKey ? `${numSql(lclKey)} AS l` : "",
    ].filter(Boolean).join(",");
    const rows = await query(
      ds,
      `SELECT ${labelSql(xKey)} AS label, ${numSql(yKey)} AS v${extras ? `, ${extras}` : ""} FROM ${relation}${where}${where ? " AND" : " WHERE"} ${numSql(yKey)} IS NOT NULL LIMIT 5000`,
    );
    const labels = [], series = [], centerVals = [], uclVals = [], lclVals = [];
    for (const r of rows) {
      const v = num(r.v);
      if (v == null) continue;
      labels.push(str(r.label) || `#${labels.length + 1}`);
      series.push(v);
      if (centerKey) { const c = num(r.c); if (c != null) centerVals.push(c); }
      if (uclKey) { const u = num(r.u); if (u != null) uclVals.push(u); }
      if (lclKey) { const l = num(r.l); if (l != null) lclVals.push(l); }
    }
    if (!series.length) return { data: null };
    const meanOf = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
    const center = meanOf(centerVals) ?? meanOf(series) ?? 0;
    const sigma = series.length > 1 ? Math.sqrt(series.reduce((a, b) => a + (b - center) ** 2, 0) / (series.length - 1)) : 0;
    const ucl = meanOf(uclVals) ?? (sigma ? center + 3 * sigma : null);
    const lcl = meanOf(lclVals) ?? (sigma ? center - 3 * sigma : null);
    const rules = recipe.showRules === false ? [] : series
      .map((v, i) => ((ucl != null && v > ucl) || (lcl != null && v < lcl)) ? { at: i, label: "越界" } : null)
      .filter(Boolean);
    void isControl;
    return { data: { kind: "control", series, labels, center, ucl, lcl, rules } };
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
          barLabel: colsMeta.find((c) => c.key === recipe.barField)?.label || recipe.barField,
          lineLabel: colsMeta.find((c) => c.key === recipe.line)?.label || recipe.line,
        },
      };
    }
    if (type === "heatmap" || type === "scorecard") {
      need(xKey, yKey, recipe.value);
      // heatmap：X=列、Y=行；scorecard：X=行、Y=列（与 recipeSchema 通道定义一致）
      const rowKey = type === "scorecard" ? xKey : yKey;
      const colKey = type === "scorecard" ? yKey : xKey;
      const rows = await query(
        ds,
        `SELECT ${labelSql(rowKey)} AS row, ${labelSql(colKey)} AS col, ${aggSql(recipe, recipe.value)} AS value FROM ${relation}${where}${where ? " AND" : " WHERE"} ${qIdent(rowKey)} IS NOT NULL AND ${qIdent(colKey)} IS NOT NULL GROUP BY 1,2 ORDER BY 3 DESC LIMIT ${topN * topN}`,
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
        return { data: { kind: "heatmap", rows: rr, cols: cc, values: matrix, valueLabel: colsMeta.find((c) => c.key === recipe.value)?.label || recipe.value } };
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
            return { name: str(r.label), count, pct: Number(pct.toFixed(2)), cum: Number(Math.min(100, cum).toFixed(2)) };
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
          series: [{ key: "value", label: colsMeta.find((c) => c.key === yKey)?.label || yKey, color: recipe.yColor || recipeColor(recipe, 0), values: vals }],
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

/**
 * 「更多组件」的 DuckDB 下推：
 * - gauge / stacked / pivot：在完整 src 上聚合（不再读 sample 前 1000 行）
 * - splom / parallel：用 reservoir 抽样返回代表行（只用于形状预览）
 */
export async function duckSpecial({ id, kind, fields = [], filters = {}, compact = false, config = {} } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  const where = filtersSql(ds, filters);
  const relation = "src";
  const colKeys = new Set(ds.columns.map((c) => c.key));
  const input = (Array.isArray(fields) ? fields : [])
    .filter((f) => f && colKeys.has(String(f.key)))
    .map((f) => {
      const dc = ds.columns.find((c) => c.key === String(f.key));
      return {
        key: String(f.key),
        label: String(f.label || dc?.label || f.key),
        type: dc?.type === "number" ? "number" : (f.type === "number" ? "number" : "category"),
      };
    });
  const cols = input.length ? input : ds.columns.map((c) => ({ key: c.key, label: c.label, type: c.type }));
  const cats = cols.filter((f) => f.type === "category");
  const nums = cols.filter((f) => f.type === "number");
  const castStr = (key) => `COALESCE(NULLIF(CAST(${qIdent(key)} AS VARCHAR), ''), '—')`;
  const castNum = (key) => `TRY_CAST(${qIdent(key)} AS DOUBLE)`;
  const whereAnd = (extra) => {
    const clauses = [];
    if (where) clauses.push(where.replace(/^ WHERE /, ""));
    if (extra) clauses.push(extra);
    return clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  };

  if (kind === "gauge") {
    const f = nums[0];
    if (!f) return { kind, empty: true };
    const rows = await query(ds, `SELECT AVG(${castNum(f.key)}) AS mean, MIN(${castNum(f.key)}) AS lo, MAX(${castNum(f.key)}) AS hi FROM ${relation}${whereAnd(`${castNum(f.key)} IS NOT NULL`)}`);
    const mean = num(rows[0]?.mean);
    if (mean == null) return { kind, empty: true, label: `${f.label} 均值` };
    const hi = num(rows[0]?.hi) ?? mean;
    return { kind, field: f, value: mean, max: hi > 100 ? hi : 100, label: `${f.label} 均值` };
  }

  if (kind === "stacked") {
    const dim = cats[0] ?? cols[0];
    if (!dim) return { kind, empty: true };
    const rows = await query(
      ds,
      `SELECT ${castStr(dim.key)} AS name, COUNT(*)::BIGINT AS n FROM ${relation}${where} GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 8`,
    );
    const totalRows = await query(ds, `SELECT COUNT(*)::BIGINT AS n FROM ${relation}${where}`);
    return {
      kind,
      dim: { key: dim.key, label: dim.label },
      total: Number(totalRows[0]?.n || 0),
      segments: rows.map((r) => ({ name: str(r.name), value: Number(r.n || 0) })),
    };
  }

  if (kind === "pivot") {
    const pick = (key) => (key ? cols.find((c) => c.key === String(key)) : null);
    const cfgRows = Array.isArray(config?.rowDims) ? config.rowDims.map(pick).filter(Boolean) : [];
    const rowDims = cfgRows.length
      ? cfgRows.slice(0, 2)
      : (cats.length >= 3 ? cats.slice(0, 2) : [cats[0] ?? cols[0]].filter(Boolean));
    const colDim = config?.colDim !== undefined
      ? (config.colDim ? pick(config.colDim) : null)
      : (cats.length >= 3 ? cats[2] : (cats[1] ?? null));
    const rd0 = rowDims[0];
    const rd1 = rowDims[1] ?? null;
    if (!rd0) return { kind, empty: true };
    const measure = config?.measure !== undefined
      ? (config.measure ? pick(config.measure) : null)
      : (nums[0] ?? null);
    const aggKey = measure ? "avg" : "count";
    const label = measure ? `${measure.label} 均值` : "行数";
    const measureSql = measure ? `AVG(${castNum(measure.key)})` : "COUNT(*)";
    const mf = { key: measure?.key ?? "__count", label, agg: aggKey };
    const rowWhere = [`${qIdent(rd0.key)} IS NOT NULL`, ...(rd1 ? [`${qIdent(rd1.key)} IS NOT NULL`] : [])].join(" AND ");

    if (!colDim) {
      const rows = await query(
        ds,
        `SELECT ${castStr(rd0.key)} AS r0, ${measureSql} AS v FROM ${relation}${whereAnd(rowWhere)} GROUP BY 1 ORDER BY 1 LIMIT 500`,
      );
      return {
        kind,
        pivot: {
          row_dims: [rd0.key], col_dim: "", measures: [mf], col_values: [""],
          rows: rows.map((r) => ({ dims: [str(r.r0)], cells: { "": [num(r.v)] }, total: [num(r.v)], kind: "leaf", level: 0, key: `l:${str(r.r0)}` })),
          total: rows.length,
        },
      };
    }

    const colExpr = castStr(colDim.key);
    const colRows = await query(
      ds,
      `SELECT ${colExpr} AS c, COUNT(*)::BIGINT AS n FROM ${relation}${whereAnd(`${rowWhere} AND ${qIdent(colDim.key)} IS NOT NULL`)} GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 36`,
    );
    const colValues = colRows.map((r) => str(r.c));
    if (!colValues.length) {
      return { kind, pivot: { row_dims: rowDims.map((d) => d.key), col_dim: colDim.key, measures: [mf], col_values: [], rows: [], total: 0 } };
    }
    const inCols = colValues.map((c) => qLit(c)).join(",");
    const leafWhere = `${rowWhere} AND ${qIdent(colDim.key)} IS NOT NULL AND ${colExpr} IN (${inCols})`;
    const rowSelect = `${castStr(rd0.key)} AS r0${rd1 ? `, ${castStr(rd1.key)} AS r1` : ""}`;
    const leafRows = await query(
      ds,
      `SELECT ${rowSelect}, ${colExpr} AS c, ${measureSql} AS v FROM ${relation}${whereAnd(leafWhere)} ` +
      `GROUP BY 1${rd1 ? ", 2, 3" : ", 2"} ORDER BY 1${rd1 ? ", 2, 3" : ", 2"} LIMIT 30000`,
    );
    const leafTotals = await query(
      ds,
      `SELECT ${rowSelect}, ${measureSql} AS v FROM ${relation}${whereAnd(rowWhere)} GROUP BY 1${rd1 ? ", 2" : ""} ORDER BY 1${rd1 ? ", 2" : ""} LIMIT 2000`,
    );

    const cellsByKey = new Map();
    for (const r of leafRows) {
      const k = rd1 ? `${str(r.r0)}\u0001${str(r.r1)}` : str(r.r0);
      const rec = cellsByKey.get(k) ?? {};
      rec[str(r.c)] = [num(r.v)];
      cellsByKey.set(k, rec);
    }
    const rows = [];
    const totalByLeaf = new Map(leafTotals.map((r) => [rd1 ? `${str(r.r0)}\u0001${str(r.r1)}` : str(r.r0), num(r.v)]));

    if (rd1) {
      const groupCells = await query(
        ds,
        `SELECT ${castStr(rd0.key)} AS r0, ${colExpr} AS c, ${measureSql} AS v FROM ${relation}${whereAnd(leafWhere)} GROUP BY 1,2 ORDER BY 1,2 LIMIT 5000`,
      );
      const groupCellsMap = new Map();
      for (const r of groupCells) {
        const rec = groupCellsMap.get(str(r.r0)) ?? {};
        rec[str(r.c)] = [num(r.v)];
        groupCellsMap.set(str(r.r0), rec);
      }
      const groupTotals = await query(
        ds,
        `SELECT ${castStr(rd0.key)} AS r0, ${measureSql} AS v FROM ${relation}${whereAnd(rowWhere)} GROUP BY 1 ORDER BY 1 LIMIT 500`,
      );
      const children = new Map();
      for (const r of leafTotals) {
        const r0 = str(r.r0), r1 = str(r.r1);
        if (!children.has(r0)) children.set(r0, []);
        children.get(r0).push({ r1, v: num(r.v) });
      }
      for (const g of groupTotals) {
        const r0 = str(g.r0);
        const gk = `g:${r0}`;
        rows.push({
          dims: [r0, ""], cells: groupCellsMap.get(r0) ?? {}, total: [num(g.v)],
          kind: "group", level: 0, key: gk, parentKey: null,
        });
        for (const child of children.get(r0) || []) {
          const lk = `${r0}\u0001${child.r1}`;
          rows.push({
            dims: [r0, child.r1], cells: cellsByKey.get(lk) ?? {}, total: [child.v],
            kind: "leaf", level: 1, key: `l:${lk}`, parentKey: gk,
          });
        }
      }
    } else {
      for (const r of leafTotals) {
        const r0 = str(r.r0);
        rows.push({
          dims: [r0], cells: cellsByKey.get(r0) ?? {}, total: [totalByLeaf.get(r0) ?? null],
          kind: "leaf", level: 0, key: `l:${r0}`, parentKey: null,
        });
      }
    }
    return {
      kind,
      pivot: {
        row_dims: rowDims.map((d) => d.key), col_dim: colDim.key, measures: [mf],
        col_values: colValues, rows, total: rows.length,
      },
    };
  }

  if (kind === "graphical") {
    const rowField = cols[0] ?? cats[0] ?? cols[0];
    if (!rowField) return { kind, empty: true, records: [] };
    const metricFields = (cols.slice(1).filter((f) => f.type === "number").length
      ? cols.slice(1).filter((f) => f.type === "number")
      : nums.filter((f) => f.key !== rowField.key)).slice(0, 5);
    if (!metricFields.length) return { kind, empty: true, columns: [], records: [] };
    const selects = metricFields.map((f, i) => `AVG(${castNum(f.key)}) AS m${i}`).join(", ");
    const rows = await query(
      ds,
      `SELECT ${castStr(rowField.key)} AS __row, ${selects} FROM ${relation}${whereAnd(`${qIdent(rowField.key)} IS NOT NULL`)} GROUP BY 1 ORDER BY 1 LIMIT 24`,
    );
    return {
      kind,
      rowLabel: rowField.label,
      columns: metricFields.map((f, i) => ({ key: `m${i}`, label: f.label })),
      records: rows.map((r) => {
        const rec = { __row: str(r.__row) };
        metricFields.forEach((_, i) => { rec[`m${i}`] = num(r[`m${i}`]); });
        return rec;
      }),
    };
  }

  if (kind === "splom" || kind === "parallel") {
    const picked = cols.slice(0, 8);
    if (!picked.length) return { kind, empty: true, records: [] };
    const limit = kind === "splom" ? (compact ? 260 : 800) : (compact ? 220 : 400);
    const select = picked.map((f) => `${f.key === picked[0].key ? "" : ""}${qIdent(f.key)} AS ${qIdent(f.key)}`).join(",");
    const rows = await query(
      ds,
      `SELECT ${select} FROM ${sampledSource("src", false, limit)}${where} LIMIT ${limit}`,
    );
    return {
      kind,
      records: rows.map((r) => {
        const rec = {};
        for (const f of picked) rec[f.key] = plain(r[f.key] ?? null);
        return rec;
      }),
    };
  }

  return { kind, empty: true };
}

/** DuckDB 把当前筛选结果导出为 CSV（主进程写盘，不经过渲染层内存）。
 *  带 edits（当前会话的跨页修改）时：用临时表按原始行值 LEFT JOIN，命中行替换单元格后再 COPY。 */
export async function duckExportCsv({ id, filters, path: out, edits = [] } = {}) {
  const ds = datasets.get(String(id || ""));
  if (!ds) throw new Error("DuckDB 数据集已关闭，请重新打开文件");
  const target = path.resolve(String(out || ""));
  if (!out || target === ds.path) throw new Error("导出路径无效");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const where = filtersSql(ds, filters);
  const list = (Array.isArray(edits) ? edits : []).slice(0, 5000).filter((e) => e && Array.isArray(e.base) && e.changes && typeof e.changes === "object");
  let sql = `COPY (SELECT * FROM src${where}) TO ${qLit(target)} (HEADER, DELIMITER ',')`;
  let editSql = null;
  if (list.length) {
    const cols = ds.columns;
    const typeOf = (c) => {
      const t = String(c.duckType || "VARCHAR");
      return /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC|VARCHAR|BOOLEAN|DATE|TIMESTAMP|TIME|UUID)/i.test(t) ? t : "VARCHAR";
    };
    const litFor = (value, type) => (value == null ? `CAST(NULL AS ${type})` : `TRY_CAST(${qLit(String(value))} AS ${type})`);
    const colNames = [qIdent("__i"), ...cols.map((c) => qIdent(`o_${c.key}`)), ...cols.map((c) => qIdent(`r_${c.key}`))];
    const tuples = list.map((e, idx) => {
      const base = e.base || [];
      const changes = e.changes || {};
      const orig = cols.map((c, ci) => litFor(base[ci], typeOf(c)));
      const repl = cols.map((c, ci) => {
        const has = Object.prototype.hasOwnProperty.call(changes, c.key);
        const raw = has ? changes[c.key] : base[ci];
        return litFor(raw, typeOf(c));
      });
      return `(${idx}, ${[...orig, ...repl].join(", ")})`;
    });
    editSql = `CREATE OR REPLACE TEMP TABLE __cockpit_edits AS SELECT * FROM (VALUES ${tuples.join(", ")}) t(${colNames.join(", ")})`;
    const match = cols.map((c) => `s.${qIdent(c.key)} IS NOT DISTINCT FROM e.${qIdent(`o_${c.key}`)}`).join(" AND ");
    const selectCols = cols.map((c) => `CASE WHEN e.${qIdent("__i")} IS NOT NULL THEN e.${qIdent(`r_${c.key}`)} ELSE s.${qIdent(c.key)} END AS ${qIdent(c.key)}`).join(", ");
    sql = `COPY (SELECT ${selectCols} FROM src s LEFT JOIN __cockpit_edits e ON ${match}${where}) TO ${qLit(target)} (HEADER, DELIMITER ',')`;
  }
  const task = ds.tail.then(async () => {
    if (editSql) await ds.connection.run(editSql);
    try {
      await ds.connection.run(sql);
    } finally {
      if (editSql) { try { await ds.connection.run("DROP TABLE IF EXISTS __cockpit_edits"); } catch { /* ignore */ } }
    }
  });
  ds.tail = task.catch(() => {});
  await task;
  return { path: target, bytes: fs.existsSync(target) ? fs.statSync(target).size : 0, edits: list.length };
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
      ds.countConn = conn;
      try {
        const rows = await conn.runAndReadAll("SELECT COUNT(*)::BIGINT AS n FROM src");
        const data = plain(rows.getRowObjects());
        ds.rowCount = Number(data[0]?.n || 0);
        return ds.rowCount;
      } finally {
        if (ds.countConn === conn) ds.countConn = null;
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

/** 取消当前 DuckDB 数据集上正在跑的查询（主进程 interrupt，不关连接）。 */
export function cancelDuck(id) {
  const ds = datasets.get(String(id || ""));
  if (!ds) return { ok: false, error: "数据集已关闭" };
  try { ds.connection.interrupt(); } catch { /* ignore */ }
  try { if (ds.countConn) ds.countConn.interrupt(); } catch { /* ignore */ }
  return { ok: true };
}

export function activeDuckIds() {
  return [...datasets.keys()];
}
