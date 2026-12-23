/**
 * STDF 插件的 DuckDB 持久缓存（Electron 主进程）。
 *
 * 为什么：STDF 文件重新解析成本高，且 DUT / 逐 DUT 测项 / 趋势在超大文件下不适合整包 JSON。
 * 做法：
 *  - 按文件 sha256 在 userData/stdf-cache/<sha256>.duckdb 落一份持久缓存；
 *  - 首次解析由 Rust WASM（插件主进程）产出汇总 + 明细，再写进 DuckDB（dies / measurements / tests / bins / sites / meta）；
 *  - 再次打开同一文件直接读缓存里的 analysis JSON，不重新解析；
 *  - DUT 分页、DUT 全部测试项、逐 DUT 趋势走 DuckDB 查询，不经渲染层全量数据。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { analyzeStdfLight, streamStdfRows } from "./stdf-wasm.mjs";

let duckModule = null;
async function loadDuck() {
  if (!duckModule) duckModule = await import("@duckdb/node-api");
  return duckModule;
}

const MAX_CACHE_BYTES = 1024 * 1024 * 1024;
const q = (name) => `"${String(name).replace(/"/g, '""')}"`;
const num = (v) => (typeof v === "bigint" ? Number(v) : typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v) => Boolean(v);
const plain = (v) => (typeof v === "bigint" ? Number(v) : v);

function sha256FileSync(file) {
  const fd = fs.openSync(file, "r");
  const hash = crypto.createHash("sha256");
  const buf = Buffer.allocUnsafe(8 * 1024 * 1024);
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
  return hash.digest("hex");
}

/** 只保留最近的若干份 DuckDB 缓存，避免 userData 无限膨胀 */
function pruneCache(cacheRoot, keep = 8) {
  try {
    const files = fs.readdirSync(cacheRoot)
      .filter((name) => name.endsWith(".duckdb"))
      .map((name) => {
        const full = path.join(cacheRoot, name);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch { /* ignore */ }
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of files.slice(Math.max(1, keep))) {
      try { fs.rmSync(old.full, { force: true }); fs.rmSync(`${old.full}.wal`, { force: true }); } catch { /* ignore */ }
    }
  } catch { /* 清理失败不影响本次 */ }
}

function cachePathOf(cacheRoot, sha256) {
  const sha = String(sha256 || "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("缓存 key 无效");
  return path.join(String(cacheRoot || ""), `${sha}-v4.duckdb`);
}

async function readCachedAnalysis(dbPath) {
  const { DuckDBInstance } = await loadDuck();
  const instance = await DuckDBInstance.create(dbPath);
  const conn = await instance.connect();
  try {
    const res = await conn.runAndReadAll("SELECT v FROM meta WHERE k = 'analysis'");
    const row = res.getRowObjects()[0];
    if (!row?.v) return null;
    return JSON.parse(String(row.v));
  } finally {
    try { conn.disconnectSync(); } catch { /* ignore */ }
    try { instance.closeSync(); } catch { /* ignore */ }
  }
}

async function withDb(cacheRoot, sha256, fn) {
  const dbPath = cachePathOf(cacheRoot, sha256);
  if (!fs.existsSync(dbPath)) throw new Error("STDF 缓存不存在，请重新打开文件");
  const { DuckDBInstance } = await loadDuck();
  const instance = await DuckDBInstance.create(dbPath);
  const conn = await instance.connect();
  try {
    return await fn(conn);
  } finally {
    try { conn.disconnectSync(); } catch { /* ignore */ }
    try { instance.closeSync(); } catch { /* ignore */ }
  }
}

async function writeCache(dbPath, analysis, { sha256, fileName, diesFile, measFile }) {
  const { DuckDBInstance } = await loadDuck();
  const tmp = `${dbPath}.tmp-${process.pid}-${Date.now()}`;
  const auxBase = `${dbPath}.aux-${process.pid}-${Date.now()}`;
  const testsFile = `${auxBase}.tests.tsv`;
  const binsFile = `${auxBase}.bins.tsv`;
  const sitesFile = `${auxBase}.sites.tsv`;
  const qCell = (v, str = false) => {
    if (v == null) return "";
    if (str) return `"${String(v).replace(/"/g, '""').replace(/[\t\r\n]+/g, " ")}"`;
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    return String(v);
  };
  const tsv = (rows) => (rows.length ? `${rows.map((r) => r.join("\t")).join("\n")}\n` : "");
  try {
    // 只写测试项元数据；统计值用 DuckDB 对全量 measurements 聚合重算（避免 Rust 采样造成 median 偏差）
    fs.writeFileSync(testsFile, tsv((analysis.tests || []).map((t) => [
      qCell(Number(t.testNum) || 0), qCell(t.testTxt || "", true), qCell(t.units || "", true), qCell(t.loLimit), qCell(t.hiLimit),
    ])));
    fs.writeFileSync(binsFile, tsv([
      ...(analysis.bins?.soft || []).map((b) => ["soft", qCell(Number(b.binNum) || 0), qCell(b.name || "", true), qCell(b.pf || "", true), qCell(Number(b.count) || 0), qCell(Number(b.pct) || 0)]),
      ...(analysis.bins?.hard || []).map((b) => ["hard", qCell(Number(b.binNum) || 0), qCell(b.name || "", true), qCell(b.pf || "", true), qCell(Number(b.count) || 0), qCell(Number(b.pct) || 0)]),
    ]));
    fs.writeFileSync(sitesFile, tsv((analysis.sites || []).map((s) => [
      qCell(Number(s.site) || 0), qCell(Number(s.total) || 0), qCell(Number(s.pass) || 0), qCell(Number(s.fail) || 0), qCell(s.yieldPct),
    ])));
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    const instance = await DuckDBInstance.create(tmp);
    const conn = await instance.connect();
    try {
      const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;
      const dieSchema = "seq BIGINT, wafer_id VARCHAR, part_id VARCHAR, x INTEGER, y INTEGER, hard_bin INTEGER, soft_bin INTEGER, site INTEGER, pass BOOLEAN";
      const measSchema = "die_seq BIGINT, seq BIGINT, test_num BIGINT, value DOUBLE, fail BOOLEAN";
      const testsMetaSchema = "test_num INTEGER, test_txt VARCHAR, units VARCHAR, lo_limit DOUBLE, hi_limit DOUBLE";
      const testsSchema = "test_num INTEGER, test_txt VARCHAR, units VARCHAR, n INTEGER, fails INTEGER, mean DOUBLE, median DOUBLE, std DOUBLE, cpk DOUBLE, min DOUBLE, max DOUBLE, lo_limit DOUBLE, hi_limit DOUBLE";
      const binsSchema = "kind VARCHAR, bin INTEGER, name VARCHAR, pf VARCHAR, count INTEGER, pct DOUBLE";
      const sitesSchema = "site INTEGER, total INTEGER, pass INTEGER, fail INTEGER, yield_pct DOUBLE";
      const nonEmpty = (f) => { try { return fs.statSync(f).size > 0; } catch { return false; } };
      const loadTable = (name, schema, file, columns) => nonEmpty(file)
        ? `CREATE TABLE ${name} AS SELECT * FROM read_csv(${lit(file)}, delim='\t', header=false, columns={${columns}}, nullstr='');`
        : `CREATE TABLE ${name}(${schema});`;
      await conn.run(`
        CREATE TABLE meta(k VARCHAR, v VARCHAR);
        ${loadTable("dies", dieSchema, diesFile, "'seq':'BIGINT','wafer_id':'VARCHAR','part_id':'VARCHAR','x':'INTEGER','y':'INTEGER','hard_bin':'INTEGER','soft_bin':'INTEGER','site':'INTEGER','pass':'BOOLEAN'")}
        ${loadTable("measurements", measSchema, measFile, "'die_seq':'BIGINT','seq':'BIGINT','test_num':'BIGINT','value':'DOUBLE','fail':'BOOLEAN'")}
        ${loadTable("test_meta", testsMetaSchema, testsFile, "'test_num':'INTEGER','test_txt':'VARCHAR','units':'VARCHAR','lo_limit':'DOUBLE','hi_limit':'DOUBLE'")}
        ${loadTable("bins", binsSchema, binsFile, "'kind':'VARCHAR','bin':'INTEGER','name':'VARCHAR','pf':'VARCHAR','count':'INTEGER','pct':'DOUBLE'")}
        ${loadTable("sites", sitesSchema, sitesFile, "'site':'INTEGER','total':'INTEGER','pass':'INTEGER','fail':'INTEGER','yield_pct':'DOUBLE'")}
      `);
      // 全量统计：mean/median/std/cpk/min/max 由 DuckDB 在全部 measurements 上算（不依赖 Rust 采样）
      await conn.run(`
        CREATE TABLE tests AS
        SELECT
          meta.test_num, meta.test_txt, meta.units,
          COUNT(m.seq)::INTEGER AS n,
          COALESCE(SUM(CASE WHEN m.fail THEN 1 ELSE 0 END), 0)::INTEGER AS fails,
          AVG(m.value) AS mean,
          MEDIAN(m.value) AS median,
          STDDEV_POP(m.value) AS std,
          CASE
            WHEN COUNT(m.value) > 1 AND STDDEV_POP(m.value) > 0 AND meta.lo_limit IS NOT NULL AND meta.hi_limit IS NOT NULL
            THEN LEAST(
              (meta.hi_limit - AVG(m.value)) / (3.0 * STDDEV_POP(m.value)),
              (AVG(m.value) - meta.lo_limit) / (3.0 * STDDEV_POP(m.value))
            )
            ELSE NULL
          END AS cpk,
          MIN(m.value) AS min, MAX(m.value) AS max,
          meta.lo_limit, meta.hi_limit
        FROM test_meta meta
        LEFT JOIN measurements m ON m.test_num = meta.test_num
        GROUP BY meta.test_num, meta.test_txt, meta.units, meta.lo_limit, meta.hi_limit;
      `);
      try {
        const statRows = await conn.runAndReadAll("SELECT * FROM tests ORDER BY test_num");
        const byNum = new Map((analysis.tests || []).map((t) => [Number(t.testNum), t]));
        for (const r of statRows.getRowObjects()) {
          const t = byNum.get(Number(r.test_num));
          if (!t) continue;
          t.n = Number(r.n) || 0;
          t.fails = Number(r.fails) || 0;
          t.mean = num(r.mean);
          t.median = num(r.median);
          t.std = num(r.std) ?? 0;
          t.cpk = num(r.cpk);
          t.min = num(r.min);
          t.max = num(r.max);
          t.loLimit = num(r.lo_limit);
          t.hiLimit = num(r.hi_limit);
        }
      } catch { /* 统计重算失败时保留 Rust 统计 */ }
      await conn.run("BEGIN");
      const insMeta = await conn.prepare("INSERT INTO meta VALUES (?, ?)");
      try {
        for (const [k, v] of [["analysis", JSON.stringify(analysis)], ["sha256", sha256], ["fileName", String(fileName || analysis.file?.name || "")]]) {
          insMeta.bind([k, v]); await insMeta.run();
        }
        await conn.run("COMMIT");
      } catch (err) {
        try { await conn.run("ROLLBACK"); } catch { /* ignore */ }
        throw err;
      } finally {
        try { insMeta.destroySync(); } catch { /* ignore */ }
      }
    } finally {
      try { conn.disconnectSync(); } catch { /* ignore */ }
      try { instance.closeSync(); } catch { /* ignore */ }
    }
    try { fs.rmSync(dbPath, { force: true }); fs.rmSync(`${dbPath}.wal`, { force: true }); } catch { /* ignore */ }
    fs.renameSync(tmp, dbPath);
  } finally {
    for (const f of [testsFile, binsFile, sitesFile, tmp, `${tmp}.wal`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
  }
}

/** 把 Rust 流式行分片写成两个 TSV 供 DuckDB bulk load */
async function streamRowsToTsv(bytes, { wasmPath, diesFile, measFile }) {
  const dfd = fs.openSync(diesFile, "w");
  const mfd = fs.openSync(measFile, "w");
  try {
    await streamStdfRows(bytes, {
      wasmPath, chunkRows: 50_000,
      onChunk(chunk) {
        let dBuf = "";
        let mBuf = "";
        for (const line of chunk.split("\n")) {
          if (!line) continue;
          if (line.startsWith("d\t")) dBuf += `${line.slice(2)}\n`;
          else if (line.startsWith("m\t")) mBuf += `${line.slice(2)}\n`;
        }
        if (dBuf) fs.writeSync(dfd, dBuf);
        if (mBuf) fs.writeSync(mfd, mBuf);
      },
    });
  } finally {
    try { fs.closeSync(dfd); } catch { /* ignore */ }
    try { fs.closeSync(mfd); } catch { /* ignore */ }
  }
}

/**
 * 打开一个 STDF：命中缓存直接返回上次 analysis；未命中调用 analyze()（Rust WASM）后写缓存。
 * @param {{ path: string, name?: string, cacheRoot: string, analyze: (input: { path: string, name: string }) => Promise<any> }} opts
 */
export async function openStdfCache({ path: file, name, cacheRoot, wasmPath } = {}) {
  const target = path.resolve(String(file || ""));
  if (!file || !fs.existsSync(target)) throw new Error("找不到 STDF 文件");
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error("不是文件");
  if (stat.size > MAX_CACHE_BYTES) throw new Error(`文件过大：${(stat.size / 1024 / 1024).toFixed(1)}MB > 1024MB`);
  fs.mkdirSync(cacheRoot, { recursive: true });
  const sha256 = sha256FileSync(target);
  const dbPath = cachePathOf(cacheRoot, sha256);
  if (fs.existsSync(dbPath)) {
    try {
      const analysis = await readCachedAnalysis(dbPath);
      if (analysis?.file && Array.isArray(analysis.wafers)) {
        analysis.file.name = String(name || analysis.file.name || path.basename(target));
        return { analysis, cache: { sha256, path: dbPath, cached: true, rowsComplete: true } };
      }
    } catch { /* 损坏的缓存 → 重解析覆盖 */ }
    try { fs.rmSync(dbPath, { force: true }); fs.rmSync(`${dbPath}.wal`, { force: true }); } catch { /* ignore */ }
  }
  const fileName = String(name || path.basename(target));
  // 只有缓存未命中才读整份文件（缓存命中只做流式 sha256，不占内存）
  const bytes = fs.readFileSync(target);
  // 汇总由 Rust WASM 轻量分析产出（不带逐 DUT 测项/趋势点，明细走下面的流式 TSV + DuckDB）
  const analysis = await analyzeStdfLight(bytes, { name: fileName, wasmPath });
  analysis.file.name = fileName;
  analysis.file.bytes = stat.size;
  analysis.file.cachedAt = Date.now();
  const tmpBase = `${dbPath}.rows-${process.pid}-${Date.now()}`;
  const diesFile = `${tmpBase}.dies.tsv`;
  const measFile = `${tmpBase}.meas.tsv`;
  try {
    // 流式归一化行（Rust WASM → TSV）：不经 JSON / IPC 整包，百万级 PTR 也能灌进 DuckDB
    await streamRowsToTsv(bytes, { wasmPath, diesFile, measFile });
    await writeCache(dbPath, analysis, { sha256, fileName, diesFile, measFile });
  } finally {
    for (const f of [diesFile, measFile]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
  }
  pruneCache(cacheRoot, 8);
  return { analysis, cache: { sha256, path: dbPath, cached: false, rowsComplete: true } };
}

export async function stdfCacheDutRows({ sha256, sites = [], offset = 0, limit = 500, cacheRoot } = {}) {
  const siteList = (Array.isArray(sites) ? sites : []).map(Number).filter(Number.isFinite);
  const where = siteList.length ? ` WHERE site IN (${siteList.join(",")})` : "";
  const lim = Math.max(1, Math.min(2000, Number(limit) || 500));
  const skip = Math.max(0, Math.floor(Number(offset) || 0));
  return withDb(cacheRoot, sha256, async (conn) => {
    const totalRes = await conn.runAndReadAll(`SELECT COUNT(*)::BIGINT AS n FROM dies${where}`);
    const total = Number(totalRes.getRowObjects()[0]?.n || 0);
    const res = await conn.runAndReadAll(
      `SELECT seq, wafer_id, part_id, x, y, hard_bin, soft_bin, site, pass FROM dies${where} ORDER BY seq LIMIT ${lim} OFFSET ${skip}`,
    );
    return {
      total, offset: skip, limit: lim,
      rows: res.getRowObjects().map((r) => ({
        waferId: String(r.wafer_id || ""), partId: String(r.part_id || ""),
        x: Number(r.x) || 0, y: Number(r.y) || 0, site: Number(r.site) || 0,
        hard: Number(r.hard_bin) || 0, soft: Number(r.soft_bin) || 0, pass: bool(r.pass),
      })),
    };
  });
}

export async function stdfCacheDieValues({ sha256, waferId, partId, cacheRoot } = {}) {
  return withDb(cacheRoot, sha256, async (conn) => {
    const rows = await conn.runAndReadAll(
      `SELECT m.test_num, COALESCE(t.test_txt, '#' || CAST(m.test_num AS VARCHAR)) AS test_txt,
              m.value, m.fail, COALESCE(t.units, '') AS units, t.lo_limit, t.hi_limit
       FROM measurements m
       JOIN dies d ON d.seq = m.die_seq
       LEFT JOIN tests t ON t.test_num = m.test_num
       WHERE d.wafer_id = ? AND d.part_id = ? ORDER BY m.test_num`,
      [String(waferId || ""), String(partId || "")],
    );
    return rows.getRowObjects().map((r) => ({
      testNum: Number(r.test_num) || 0, testTxt: String(r.test_txt || ""),
      value: num(r.value), fail: bool(r.fail), units: String(r.units || ""),
      loLimit: num(r.lo_limit), hiLimit: num(r.hi_limit),
    }));
  });
}

export async function stdfCacheTrend({ sha256, testNum, sites = [], limit = 4000, cacheRoot } = {}) {
  const siteList = (Array.isArray(sites) ? sites : []).map(Number).filter(Number.isFinite);
  const lim = Math.max(1, Math.min(10000, Number(limit) || 4000));
  const siteSql = siteList.length ? ` AND d.site IN (${siteList.join(",")})` : "";
  return withDb(cacheRoot, sha256, async (conn) => {
    const res = await conn.runAndReadAll(
      `SELECT d.wafer_id, d.part_id, d.x, d.y, d.site, m.value, m.fail
       FROM measurements m JOIN dies d ON d.seq = m.die_seq
       WHERE m.test_num = ?${siteSql} ORDER BY m.seq LIMIT ${lim}`,
      [Number(testNum) || 0],
    );
    return res.getRowObjects().map((r, i) => ({
      i, v: num(r.value) ?? 0, fail: bool(r.fail),
      wafer: String(r.wafer_id || ""), part: String(r.part_id || ""),
      x: Number(r.x) || 0, y: Number(r.y) || 0, site: Number(r.site) || 0,
    }));
  });
}

export async function stdfCacheWaferMap({ sha256, waferId = "", sites = [], cacheRoot } = {}) {
  const siteList = (Array.isArray(sites) ? sites : []).map(Number).filter(Number.isFinite);
  const siteSql = siteList.length ? ` AND site IN (${siteList.join(",")})` : "";
  return withDb(cacheRoot, sha256, async (conn) => {
    if (waferId === "__stacked__") {
      const res = await conn.runAndReadAll(
        `SELECT x, y, SUM(CASE WHEN pass THEN 0 ELSE 1 END)::BIGINT AS fail_count
         FROM dies WHERE 1=1${siteSql} GROUP BY x, y ORDER BY x, y`,
      );
      return {
        stacked: true,
        rows: res.getRowObjects().map((r) => ({ x: Number(r.x) || 0, y: Number(r.y) || 0, fail: Number(r.fail_count) || 0 })),
      };
    }
    const res = await conn.runAndReadAll(
      `SELECT x, y, soft_bin, site, part_id, pass FROM dies WHERE wafer_id = ?${siteSql} ORDER BY seq`,
      [String(waferId || "")],
    );
    return {
      stacked: false,
      dies: res.getRowObjects().map((r) => ({
        x: Number(r.x) || 0, y: Number(r.y) || 0, soft: Number(r.soft_bin) || 0,
        site: Number(r.site) || 0, partId: String(r.part_id || ""), pass: bool(r.pass),
      })),
    };
  });
}
