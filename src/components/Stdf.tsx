import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ElementContext } from "../types";
import { EmptyState } from "./EmptyState";
import { Segmented } from "./Tabs";
import { DataTable, type TableColumn, type TableRow } from "../analytics/chartkit/DataTable";
import { RecipeChart } from "../analytics/chartkit/RecipeChart";
import type { ChartRecipe, RecipeChartData, RecipeTable } from "../analytics/chartkit/recipe";
import { BIN_PASS } from "../analytics/chartkit/theme";
import "../analytics/analytics.css";
import "../stdf.css";

const PLUGIN_ID = "ai.cockpit.stdf";
const VIEW_ID = "stdf";
const MAX_BYTES = 32 * 1024 * 1024;

type DieVal = [number, number, number];
type Die = { x: number; y: number; hard: number; soft: number; pass: boolean; partId: string; site: number; vals?: DieVal[] };
type Wafer = { waferId: string; total: number; pass: number; fail: number; yieldPct: number | null; startT: number | null; finishT: number | null; partCnt: number | null; goodCnt: number | null; dies: Die[] };
type BinRow = { bin: string; binNum: number; name: string; pf: string; count: number; pct: number };
type Hist = { bins: number; min?: number | null; max?: number | null; edges: number[]; counts: number[] };
type TrendPoint = { i: number; v: number; fail: boolean; wafer: string; part: string; x: number; y: number; site: number };
type TestRow = {
  testNum: number; testTxt: string; units: string; loLimit: number | null; hiLimit: number | null;
  n: number; fails: number; min: number | null; max: number | null; mean: number | null; median: number | null;
  std: number; cpk: number | null; hist: Hist; points?: TrendPoint[];
};
type SiteRow = { site: number; total: number; pass: number; fail: number; yieldPct: number | null };
type DataText = { record: string; beforePrr: boolean; wafer: string; part: string; text: string };
type Analysis = {
  file: { name: string; bytes: number; records: number; endian: string; stdfVer: number; parsedAt: number };
  meta: { lotId: string; partTyp: string; familyId: string; nodeNam: string; tstrTyp: string; jobNam: string; operNam: string; setupT: number | null; startT: number | null; finishT: number | null };
  summary: { total: number; pass: number; fail: number; yieldPct: number | null; wafers: number; tests: number; measurements: number; superseded: number; unknownRecords: number; mapTruncated: boolean; mapStripped?: boolean };
  wafers: Wafer[];
  bins: { soft: BinRow[]; hard: BinRow[] };
  sites?: SiteRow[];
  tests: TestRow[];
  datatexts?: DataText[];
  warnings: string[];
};

type Tab = "info" | "trend" | "hist" | "bin" | "wafer" | "dut" | "gdr";
type CacheInfo = { sha256: string; cached: boolean; rowsComplete?: boolean; path?: string };

const fmtNum = (v: number | null | undefined, digits = 3) => {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  if (Math.abs(n) >= 100000 || (Math.abs(n) > 0 && Math.abs(n) < 0.001)) return n.toExponential(2);
  return n.toFixed(digits).replace(/\.?0+$/, "");
};
const fmtPct = (v: number | null | undefined) => (v == null || !Number.isFinite(Number(v)) ? "—" : `${Number(v).toFixed(2)}%`);
const fmtBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || "");
      const at = raw.indexOf(",");
      resolve(at >= 0 ? raw.slice(at + 1) : raw);
    };
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export function Stdf({ act, onContext, openRequest }: {
  act: (type: string, payload?: unknown) => Promise<any>;
  onContext: (ctx: ElementContext) => void;
  context?: ElementContext | null;
  /** 助手 / 插件发出的一次性打开请求（openFile.path） */
  openRequest?: { id?: string; payload?: unknown; n?: number } | null;
}) {
  const invoke = useCallback(
    (method: string, args: Record<string, unknown> = {}) => act("pluginInvoke", { pluginId: PLUGIN_ID, method, args }),
    [act],
  );
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("info");
  const [testQuery, setTestQuery] = useState("");
  const testListRef = useRef<HTMLDivElement | null>(null);
  const [testListScroll, setTestListScroll] = useState(0);
  const [testListHeight, setTestListHeight] = useState(300);
  const TEST_ROW_H = 26;
  const TEST_OVERSCAN = 6;
  const [waferId, setWaferId] = useState("");
  const [testNum, setTestNum] = useState<number | null>(null);
  const [onlyFail, setOnlyFail] = useState(false);
  const [binKind, setBinKind] = useState<"soft" | "hard">("soft");
  const [selectedSites, setSelectedSites] = useState<Set<number>>(new Set());
  const [selectedDut, setSelectedDut] = useState<{ waferId: string; partId: string } | null>(null);
  const [cache, setCache] = useState<CacheInfo | null>(null);
  const [dutPage, setDutPage] = useState(0);
  const [dutRemote, setDutRemote] = useState<{ total: number; rows: TableRow[] } | null>(null);
  const [dutLoading, setDutLoading] = useState(false);
  const [dieRemote, setDieRemote] = useState<{ testNum: number; testTxt: string; value: number | null; fail: boolean; units: string; loLimit: number | null; hiLimit: number | null }[] | null>(null);
  const [trendRemote, setTrendRemote] = useState<TrendPoint[] | null>(null);
  const [waferRemote, setWaferRemote] = useState<{ stacked?: boolean; dies?: Die[]; rows?: { x: number; y: number; fail: number }[] } | null>(null);

  useEffect(() => {
    setTestListScroll(0);
    if (testListRef.current) testListRef.current.scrollTop = 0;
  }, [testQuery, analysis?.file.name, analysis?.file.parsedAt]);

  const apply = useCallback((res: { ok?: boolean; analysis?: Analysis; cache?: CacheInfo } | Analysis | null) => {
    if (!res) return false;
    const raw = res as { analysis?: Analysis; cache?: CacheInfo };
    const a = raw.analysis || (res as Analysis);
    if (!a?.file || !Array.isArray(a.wafers)) return false;
    setAnalysis(a);
    setCache(raw.cache || null);
    setError("");
    setWaferId((prev) => (a.wafers.some((w) => w.waferId === prev) ? prev : a.wafers[0]?.waferId || ""));
    setTestNum((prev) => (a.tests.some((t) => t.testNum === prev) ? prev : a.tests[0]?.testNum ?? null));
    setSelectedSites(new Set((a.sites || []).map((s) => s.site)));
    setSelectedDut(null);
    setDutPage(0);
    setDutRemote(null);
    setDieRemote(null);
    setTrendRemote(null);
    setWaferRemote(null);
    return true;
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const last = await invoke("stdf.last");
        if (alive && last) apply(last);
      } catch { /* 没有上次结果就当空态 */ }
    })();
    return () => { alive = false; };
  }, [invoke, apply]);

  useEffect(() => {
    const el = testListRef.current;
    if (!el) return;
    const measure = () => setTestListHeight(Math.max(80, el.clientHeight || 300));
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => { ro?.disconnect(); };
  }, [analysis, tab]);

  const runAnalyze = async (task: () => Promise<any>) => {
    setLoading(true); setError("");
    try {
      const result = await task();
      if (!apply(result)) setError("解析失败：请确认是完整的 STDF V4 文件（≤32MB）");
    } catch (err) {
      setError(String((err as Error)?.message || err || "解析失败"));
    } finally {
      setLoading(false);
    }
  };

  const pickFile = () => fileRef.current?.click();
  const onFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_BYTES) { setError(`文件过大：${fmtBytes(file.size)} > 32MB（先用 YieldMind 后端切分）`); return; }
    void runAnalyze(async () => {
      // Electron 下优先走主进程：按 sha256 查 DuckDB 缓存（命中直接返回，不重新解析）
      const path = window.harness.getPathForFile?.(file) || "";
      if (path) {
        const res = await act("stdfOpen", { path, name: file.name });
        if (!res) throw new Error("解析失败：请确认 STDF 插件已启用，文件是完整 STDF V4");
        return res;
      }
      const base64 = await base64Of(file);
      return invoke("stdf.analyze", { name: file.name, base64 });
    });
  };
  const loadDemo = () => void runAnalyze(() => invoke("stdf.demo"));
  /** 助手工具 / 插件命令：把 .stdf 文件送进面板，或重新载入最近一次结果 */
  const openedRequestRef = useRef(0);
  useEffect(() => {
    const req = openRequest;
    const payload = req?.payload && typeof req.payload === "object"
      ? (req.payload as { openFile?: { path?: string; name?: string }; loadLast?: boolean })
      : null;
    if (!req?.n || openedRequestRef.current === req.n) return;
    if (payload?.loadLast) {
      openedRequestRef.current = req.n;
      void runAnalyze(async () => {
        const last = await invoke("stdf.last");
        if (!last) throw new Error("还没有 STDF 结果：先打开 .stdf 文件或加载示例");
        return last;
      });
      return;
    }
    const file = payload?.openFile;
    if (!file?.path) return;
    openedRequestRef.current = req.n;
    void runAnalyze(async () => {
      const res = await act("stdfOpen", { path: String(file.path), name: file.name });
      if (!res) throw new Error("解析失败：文件不是完整 STDF V4 或 >256MB");
      return res;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  const test = useMemo(() => analysis?.tests.find((t) => t.testNum === testNum) || analysis?.tests[0] || null, [analysis, testNum]);
  const wafer = useMemo(() => analysis?.wafers.find((w) => w.waferId === waferId) || analysis?.wafers[0] || null, [analysis, waferId]);
  const testsFiltered = useMemo(() => {
    const q = testQuery.trim().toLowerCase();
    const list = analysis?.tests || [];
    if (!q) return list;
    return list.filter((t) => `${t.testNum} ${t.testTxt}`.toLowerCase().includes(q));
  }, [analysis, testQuery]);
  const testListWindow = useMemo(() => {
    const list = testsFiltered;
    const total = list.length;
    const count = Math.ceil(testListHeight / TEST_ROW_H) + TEST_OVERSCAN * 2;
    const maxStart = Math.max(0, total - count);
    const start = Math.max(0, Math.min(maxStart, Math.floor(testListScroll / TEST_ROW_H) - TEST_OVERSCAN));
    const end = Math.min(total, start + count);
    return { list, total, start, end };
  }, [testsFiltered, testListScroll, testListHeight]);

  const siteOk = useCallback((site: number) => (!analysis?.sites?.length ? true : selectedSites.has(site)), [analysis, selectedSites]);

  const toggleSite = (site: number, checked: boolean) => {
    setSelectedSites((prev) => {
      const next = new Set(prev);
      if (checked) next.add(site); else next.delete(site);
      return next;
    });
  };
  const allSites = !analysis?.sites?.length || selectedSites.size === analysis.sites.length;
  const toggleAllSites = () => {
    if (!analysis?.sites) return;
    setSelectedSites(allSites ? new Set() : new Set(analysis.sites.map((s) => s.site)));
  };

  const noSites = Boolean(analysis?.sites?.length) && selectedSites.size === 0;
  const siteParam = useMemo(() => {
    if (noSites) return null;
    if (!analysis?.sites?.length || selectedSites.size === analysis.sites.length) return [];
    return [...selectedSites];
  }, [analysis, selectedSites, noSites]);

  useEffect(() => { setDutPage(0); }, [cache?.sha256, selectedSites]);

  useEffect(() => {
    if (tab !== "dut" || !cache?.sha256 || cache.rowsComplete === false) { setDutRemote(null); return; }
    if (siteParam == null) { setDutRemote({ total: 0, rows: [] }); setDutLoading(false); return; }
    let alive = true;
    setDutLoading(true);
    void act("stdfCacheDutRows", { sha256: cache.sha256, sites: siteParam, offset: dutPage * 500, limit: 500 })
      .then((res) => {
        if (!alive) return;
        if (res && Array.isArray(res.rows)) {
          setDutRemote({
            total: Number(res.total) || 0,
            rows: res.rows.map((r: { waferId: string; partId: string; x: number; y: number; site: number; hard: number; soft: number; pass: boolean }) => ({
              waferId: r.waferId, partId: r.partId, x: r.x, y: r.y, site: r.site, hard: r.hard, soft: r.soft, pass: r.pass,
            })),
          });
        } else setDutRemote(null);
      })
      .catch(() => { if (alive) setDutRemote(null); })
      .finally(() => { if (alive) setDutLoading(false); });
    return () => { alive = false; };
  }, [tab, cache?.sha256, cache?.rowsComplete, dutPage, siteParam, act]);

  useEffect(() => {
    setDieRemote(null);
    if (!selectedDut || !cache?.sha256 || cache.rowsComplete === false) return;
    let alive = true;
    void act("stdfCacheDieValues", { sha256: cache.sha256, waferId: selectedDut.waferId, partId: selectedDut.partId })
      .then((rows) => { if (alive) setDieRemote(Array.isArray(rows) ? rows : null); })
      .catch(() => { if (alive) setDieRemote(null); });
    return () => { alive = false; };
  }, [selectedDut, cache?.sha256, cache?.rowsComplete, act]);

  useEffect(() => {
    setWaferRemote(null);
    if (tab !== "wafer" || !cache?.sha256 || cache.rowsComplete === false) return;
    if (siteParam == null) { setWaferRemote({ stacked: waferId === "__stacked__", dies: [], rows: [] }); return; }
    let alive = true;
    void act("stdfCacheWaferMap", { sha256: cache.sha256, waferId, sites: siteParam })
      .then((res) => { if (alive && res) setWaferRemote(res); })
      .catch(() => { if (alive) setWaferRemote(null); });
    return () => { alive = false; };
  }, [tab, waferId, cache?.sha256, cache?.rowsComplete, siteParam, act]);

  useEffect(() => {
    setTrendRemote(null);
    if (tab !== "trend" || !test || !cache?.sha256 || cache.rowsComplete === false) return;
    if (siteParam == null) { setTrendRemote([]); return; }
    let alive = true;
    void act("stdfCacheTrend", { sha256: cache.sha256, testNum: test.testNum, sites: siteParam, limit: 4000 })
      .then((rows) => { if (alive) setTrendRemote(Array.isArray(rows) ? rows : null); })
      .catch(() => { if (alive) setTrendRemote(null); });
    return () => { alive = false; };
  }, [tab, test?.testNum, cache?.sha256, cache?.rowsComplete, siteParam, act]);

  const paretoTable = useMemo<RecipeTable | null>(() => {
    if (!analysis) return null;
    const rows = (binKind === "soft" ? analysis.bins.soft : analysis.bins.hard)
      .filter((b) => b.count > 0)
      .map((b) => [`Bin${b.bin}${b.name ? ` · ${b.name}` : ""}`, b.count]);
    return rows.length ? { head: ["bin", "count"], keys: ["bin", "count"], rows } : null;
  }, [analysis, binKind]);
  const paretoRecipe = useMemo<ChartRecipe>(() => ({ type: "pareto", x: "bin", y: "count", agg: "sum", topN: 12 }), []);

  const binTableRows = useMemo<TableRow[]>(() => {
    const list = (analysis?.bins[binKind] || []).filter((b) => b.count > 0);
    const total = list.reduce((sum, b) => sum + b.count, 0) || 1;
    let cum = 0;
    return list.map((b) => {
      cum += b.count;
      return {
        bin: b.bin, name: b.name || "—", pf: b.pf || (b.binNum === 1 ? "P" : ""),
        count: b.count, pct: (b.count / total) * 100, cum: (cum / total) * 100,
      };
    });
  }, [analysis, binKind]);

  const waferTable = useMemo<RecipeTable | null>(() => {
    const source = waferRemote?.dies?.length ? waferRemote.dies : wafer?.dies;
    if (!source?.length) return null;
    const dies = source.filter((d) => siteOk(d.site));
    if (!dies.length) return null;
    return {
      head: ["die_x", "die_y", "bin"],
      keys: ["die_x", "die_y", "bin"],
      rows: dies.map((d) => [d.x, d.y, d.soft]),
    };
  }, [wafer, siteOk, waferRemote]);
  const waferRecipe = useMemo<ChartRecipe>(() => ({
    type: "wafermap", x: "die_x", y: "die_y", value: "bin", colorMode: "bin",
    showGrid: true, notchDeg: 90, onlyFail,
  }), [onlyFail]);

  const stackedTable = useMemo<RecipeTable | null>(() => {
    if (!analysis || waferId !== "__stacked__") return null;
    let rows: { x: number; y: number; fail: number }[] = [];
    if (waferRemote?.rows?.length) {
      rows = waferRemote.rows;
    } else {
      const counts = new Map<string, { x: number; y: number; fail: number }>();
      for (const w of analysis.wafers) {
        for (const d of w.dies || []) {
          if (!siteOk(d.site)) continue;
          const k = `${d.x},${d.y}`;
          const row = counts.get(k) || { x: d.x, y: d.y, fail: 0 };
          if (!d.pass) row.fail += 1;
          counts.set(k, row);
        }
      }
      rows = [...counts.values()];
    }
    if (!rows.length) return null;
    return {
      head: ["die_x", "die_y", "fail_count"],
      keys: ["die_x", "die_y", "fail_count"],
      rows: rows.map((r) => [r.x, r.y, r.fail]),
    };
  }, [analysis, waferId, siteOk, waferRemote]);
  const stackedRecipe = useMemo<ChartRecipe>(() => ({
    type: "wafermap", x: "die_x", y: "die_y", value: "fail_count", colorMode: "param",
    showGrid: true, notchDeg: 90,
  }), []);

  const trendData = useMemo<RecipeChartData | null>(() => {
    const source = trendRemote || test?.points || [];
    if (!source.length) return null;
    const pts = source.filter((p) => siteOk(p.site));
    if (!pts.length) return null;
    return {
      kind: "line",
      labels: pts.map((p) => p.part || String(p.i + 1)),
      series: [{ key: "y", label: test?.testTxt || "", color: BIN_PASS, values: pts.map((p) => p.v) }],
    };
  }, [test, siteOk, trendRemote]);
  const trendRecipe = useMemo<ChartRecipe>(() => ({
    type: "line", x: "i", y: "value", value: "value", topN: 4000,
  }), []);

  const histData = useMemo<RecipeChartData | null>(() => {
    if (!test?.hist?.counts?.length) return null;
    return { kind: "histogram", counts: test.hist.counts, edges: test.hist.edges, mean: test.mean ?? 0, std: test.std ?? 0 };
  }, [test]);
  const histRecipe = useMemo<ChartRecipe>(() => ({
    type: "histogram", x: "value", y: "count", value: "value",
    lsl: test?.loLimit ?? null, usl: test?.hiLimit ?? null, bins: test?.hist?.bins ?? 16,
  }), [test]);

  const infoColumns = useMemo<TableColumn[]>(() => [
    { key: "testNum", label: "编号", align: "r", width: 58 },
    { key: "testTxt", label: "Test Name" },
    { key: "units", label: "Unit", width: 52 },
    { key: "loLimit", label: "Low Limit", align: "r", width: 76, render: (row) => fmtNum(Number(row.loLimit), 4) },
    { key: "hiLimit", label: "High Limit", align: "r", width: 76, render: (row) => fmtNum(Number(row.hiLimit), 4) },
    { key: "fails", label: "Fail Num", align: "r", width: 66 },
    { key: "cpk", label: "Cpk", align: "r", width: 62, render: (row) => {
      const v = row.cpk;
      if (v == null) return "—";
      return <span className={Number(v) < 1.33 ? "stdf-warn" : undefined}>{fmtNum(Number(v), 2)}</span>;
    } },
    { key: "mean", label: "Average", align: "r", width: 78, render: (row) => fmtNum(Number(row.mean), 4) },
    { key: "median", label: "Median", align: "r", width: 78, render: (row) => fmtNum(Number(row.median), 4) },
    { key: "std", label: "St. Dev.", align: "r", width: 74, render: (row) => fmtNum(Number(row.std), 4) },
    { key: "min", label: "Min", align: "r", width: 74, render: (row) => fmtNum(Number(row.min), 4) },
    { key: "max", label: "Max", align: "r", width: 74, render: (row) => fmtNum(Number(row.max), 4) },
  ], []);
  const infoRows = useMemo<TableRow[]>(() => (analysis?.tests || []).map((t) => ({
    testNum: t.testNum, testTxt: t.testTxt, units: t.units, loLimit: t.loLimit, hiLimit: t.hiLimit,
    fails: t.fails, cpk: t.cpk, mean: t.mean, median: t.median, std: t.std, min: t.min, max: t.max,
  })), [analysis]);

  const binColumns = useMemo<TableColumn[]>(() => [
    { key: "bin", label: "Bin", width: 54 },
    { key: "name", label: "Name" },
    { key: "pf", label: "P/F", width: 44 },
    { key: "count", label: "Count", align: "r", width: 72 },
    { key: "pct", label: "%", align: "r", width: 70, render: (row) => fmtPct(Number(row.pct)) },
    { key: "cum", label: "Cum %", align: "r", width: 70, render: (row) => fmtPct(Number(row.cum)) },
  ], []);

  const dutDies = useMemo(() => {
    const out: { waferId: string; die: Die }[] = [];
    for (const w of analysis?.wafers || []) {
      for (const d of w.dies || []) if (siteOk(d.site)) out.push({ waferId: w.waferId, die: d });
    }
    return out;
  }, [analysis, siteOk]);
  const dutColumns = useMemo<TableColumn[]>(() => [
    { key: "waferId", label: "Wafer", width: 70 },
    { key: "partId", label: "Part ID" },
    { key: "x", label: "X", align: "r", width: 48 },
    { key: "y", label: "Y", align: "r", width: 48 },
    { key: "site", label: "Site", align: "r", width: 48 },
    { key: "hard", label: "HBin", align: "r", width: 56 },
    { key: "soft", label: "SBin", align: "r", width: 56 },
    { key: "pass", label: "Result", width: 64, render: (row) => <span className={row.pass ? "stdf-ok" : "stdf-bad"}>{row.pass ? "PASS" : "FAIL"}</span> },
  ], []);
  const dutRows = useMemo<TableRow[]>(() => dutDies.slice(0, 5000).map(({ waferId, die }) => ({
    waferId, partId: die.partId, x: die.x, y: die.y, site: die.site, hard: die.hard, soft: die.soft, pass: die.pass,
  })), [dutDies]);
  const selectedDie = useMemo(() => {
    if (!selectedDut) return null;
    const w = analysis?.wafers.find((x) => x.waferId === selectedDut.waferId);
    return w?.dies.find((d) => d.partId === selectedDut.partId) || null;
  }, [analysis, selectedDut]);
  const dieDetailRows = useMemo<TableRow[]>(() => {
    if (Array.isArray(dieRemote)) {
      return dieRemote.map((r) => ({
        testNum: r.testNum, testTxt: r.testTxt, value: r.value,
        loLimit: r.loLimit, hiLimit: r.hiLimit, units: r.units, pass: !r.fail,
      }));
    }
    if (!selectedDie?.vals?.length || !analysis) return [];
    const meta = new Map(analysis.tests.map((t) => [t.testNum, t]));
    return selectedDie.vals.map(([num, value, fail]) => {
      const t = meta.get(num);
      return {
        testNum: num, testTxt: t?.testTxt || `#${num}`, value,
        loLimit: t?.loLimit ?? null, hiLimit: t?.hiLimit ?? null, units: t?.units || "",
        pass: !fail,
      };
    });
  }, [selectedDie, analysis, dieRemote]);
  const dieDetailColumns = useMemo<TableColumn[]>(() => [
    { key: "testNum", label: "编号", align: "r", width: 58 },
    { key: "testTxt", label: "Test Name" },
    { key: "value", label: "Value", align: "r", width: 84, render: (row) => fmtNum(Number(row.value), 5) },
    { key: "loLimit", label: "Low Limit", align: "r", width: 78, render: (row) => fmtNum(Number(row.loLimit), 4) },
    { key: "hiLimit", label: "High Limit", align: "r", width: 78, render: (row) => fmtNum(Number(row.hiLimit), 4) },
    { key: "units", label: "Unit", width: 52 },
    { key: "pass", label: "Result", width: 64, render: (row) => <span className={row.pass ? "stdf-ok" : "stdf-bad"}>{row.pass ? "PASS" : "FAIL"}</span> },
  ], []);

  const gdrRows = useMemo<TableRow[]>(() => (analysis?.datatexts || []).map((d, i) => ({
    i, record: d.record, placement: d.beforePrr ? "PIR 之后" : "PRR 之后", wafer: d.wafer || "—", part: d.part || "—", text: d.text,
  })), [analysis]);
  const gdrColumns = useMemo<TableColumn[]>(() => [
    { key: "record", label: "Record", width: 60 },
    { key: "placement", label: "位置", width: 86 },
    { key: "wafer", label: "Wafer", width: 68 },
    { key: "part", label: "Part ID", width: 110 },
    { key: "text", label: "内容" },
  ], []);

  const pushContext = (label: string, payload: Record<string, unknown>) => {
    if (!analysis) return;
    onContext({
      kind: "plugin-element",
      pluginId: PLUGIN_ID,
      viewId: VIEW_ID,
      label,
      payload: {
        file: analysis.file.name,
        lotId: analysis.meta.lotId,
        partTyp: analysis.meta.partTyp,
        summary: analysis.summary,
        ...payload,
      },
      url: "plugin://ai.cockpit.stdf/stdf",
      selector: `STDF 分析 · ${label}`,
      tag: "plugin",
      text: `${analysis.file.name} · Lot ${analysis.meta.lotId || "—"} · 良率 ${fmtPct(analysis.summary.yieldPct)} · ${label}`,
      outerHTML: "",
      component: "STDF 分析",
      source: { file: analysis.file.name },
    });
  };

  return (
    <div className="stdf">
      <input ref={fileRef} type="file" accept=".stdf,.std,application/octet-stream" style={{ display: "none" }} onChange={onFile} />
      <div className="stdf-bar">
        <button className="btn tiny" disabled={loading} onClick={pickFile}>打开 STDF</button>
        <button className="btn tiny" disabled={loading} onClick={loadDemo}>示例</button>
        {analysis && (
          <>
            <span className="stdf-file" title={analysis.file.name}>{analysis.file.name}</span>
            <span className="meta">{fmtBytes(analysis.file.bytes)} · Lot {analysis.meta.lotId || "—"} · {analysis.file.endian === "little" ? "LE" : "BE"}</span>
            {cache && <span className="meta" title={`DuckDB 缓存 · ${cache.sha256}`}>· {cache.cached ? "缓存命中" : "已写缓存"}{cache.rowsComplete === false ? "（明细截断）" : ""}</span>}
          </>
        )}
        <span className="spacer" />
        {analysis && (
          <button
            className="btn tiny primary"
            onClick={() => {
              if (selectedDie) pushContext(`DUT ${selectedDie.partId}`, { wafer: selectedDut?.waferId, part: selectedDie.partId, x: selectedDie.x, y: selectedDie.y, pass: selectedDie.pass });
              else if (tab === "wafer") pushContext(`晶圆 ${waferId === "__stacked__" ? "堆叠" : wafer?.waferId || ""}`, { wafer: waferId, yieldPct: wafer?.yieldPct ?? null });
              else if (test) pushContext(`测试项 ${test.testTxt} (#${test.testNum})`, { test: test.testTxt, testNum: test.testNum, n: test.n, fails: test.fails, mean: test.mean, std: test.std, cpk: test.cpk });
              else pushContext("汇总", { topBins: analysis.bins.soft.filter((b) => b.count > 0).slice(0, 5) });
            }}
            title="把当前 STDF 结果作为上下文发给对话"
          >带入对话</button>
        )}
      </div>

      {loading && <div className="stdf-note">正在解析 STDF（Rust WASM）…</div>}
      {error && <div className="stdf-note" role="status">{error}</div>}

      {!analysis ? (
        <div className="stdf-empty">
          <EmptyState
            compact
            mark="◈"
            title="打开一个 STDF V4 文件"
            desc="本地解析（Rust WASM，不上传）：File Info / DUT / 测试项统计 / 趋势 / 直方图 / Bin / 晶圆图 / GDR-DTR。"
            action={(
              <div className="stdf-empty-actions">
                <button className="btn tiny primary" disabled={loading} onClick={pickFile}>选择 .stdf</button>
                <button className="btn tiny" disabled={loading} onClick={loadDemo}>加载示例</button>
              </div>
            )}
          />
        </div>
      ) : (
        <div className="stdf-main">
          <aside className="stdf-side">
            <div className="stdf-side-head">
              <b>Test Selection</b>
              <span className="meta">{testsFiltered.length}/{analysis.tests.length}</span>
            </div>
            <input
              className="stdf-search"
              value={testQuery}
              placeholder="Search test…"
              aria-label="搜索测试项"
              onChange={(e) => setTestQuery(e.target.value)}
            />
            <div
              className="stdf-test-list"
              ref={testListRef}
              onScroll={(e) => setTestListScroll(e.currentTarget.scrollTop)}
            >
              {testListWindow.total ? (
                <div className="stdf-test-virtual" style={{ height: testListWindow.total * TEST_ROW_H }}>
                  <div style={{ transform: `translateY(${testListWindow.start * TEST_ROW_H}px)` }}>
                    {testListWindow.list.slice(testListWindow.start, testListWindow.end).map((t) => {
                      const warn = t.cpk != null && t.cpk < 1.33;
                      return (
                        <button
                          key={`${t.testNum}:${t.testTxt}`}
                          className={`stdf-test-row${test?.testNum === t.testNum ? " on" : ""}`}
                          style={{ height: TEST_ROW_H }}
                          onClick={() => setTestNum(t.testNum)}
                          title={`${t.testNum} · ${t.testTxt}${t.units ? ` (${t.units})` : ""} · n=${t.n} · fail=${t.fails} · Cpk=${fmtNum(t.cpk, 2)}`}
                        >
                          <span className="num">{t.testNum}</span>
                          <span className="name">{t.testTxt}</span>
                          {t.fails > 0 ? <span className="stdf-dot fail" title={`${t.fails} 个失效`} />
                            : warn ? <span className="stdf-dot warn" title={`Cpk ${fmtNum(t.cpk, 2)} < 1.33`} /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : <div className="stdf-note">没有匹配的测试项。</div>}
            </div>
            <div className="stdf-side-block">
              <b>Site Selection</b>
              <div className="stdf-site-list">
                <label className="stdf-site-row">
                  <input type="checkbox" checked={allSites} onChange={toggleAllSites} />
                  <span>All Sites</span>
                </label>
                {(analysis.sites || []).map((s) => (
                  <label className="stdf-site-row" key={s.site}>
                    <input type="checkbox" checked={selectedSites.has(s.site)} onChange={(e) => toggleSite(s.site, e.target.checked)} />
                    <span>Site {s.site} · {s.total} DUT · {fmtPct(s.yieldPct)}</span>
                  </label>
                ))}
              </div>
            </div>
          </aside>

          <div className="stdf-content">
            <Segmented
              ariaLabel="STDF 视图"
              value={tab}
              onChange={(id) => setTab(id as Tab)}
              items={[
                { id: "info", label: "详细信息" },
                { id: "trend", label: "趋势图" },
                { id: "hist", label: "直方图" },
                { id: "bin", label: "Bin 汇总" },
                { id: "wafer", label: "晶圆图" },
                { id: "dut", label: "DUT" },
                { id: "gdr", label: "GDR/DTR" },
              ]}
            />

            {tab === "info" && (
              <>
                <div className="stdf-section">
                  <div className="stdf-section-head"><b>File Info</b></div>
                  <dl className="stdf-info">
                    <dt>File Name</dt><dd>{analysis.file.name}</dd>
                    <dt>File Size</dt><dd>{fmtBytes(analysis.file.bytes)} · {analysis.file.records} records</dd>
                    <dt>Lot / Product</dt><dd>{analysis.meta.lotId || "—"} · {analysis.meta.partTyp || "—"}</dd>
                    <dt>Tester / Job</dt><dd>{analysis.meta.tstrTyp || "—"} · {analysis.meta.jobNam || "—"} · {analysis.meta.operNam || "—"}</dd>
                    <dt>Byte Order</dt><dd>{analysis.file.endian === "little" ? "Little endian" : "Big endian"} · STDF V{analysis.file.stdfVer || 4}</dd>
                    <dt>Yield</dt><dd>{fmtPct(analysis.summary.yieldPct)}</dd>
                    <dt>DUTs Tested</dt><dd>{analysis.summary.total.toLocaleString()}</dd>
                    <dt>DUTs Passed</dt><dd>{analysis.summary.pass.toLocaleString()}</dd>
                    <dt>DUTs Failed</dt><dd>{analysis.summary.fail.toLocaleString()}</dd>
                    <dt>DUTs Superseded</dt><dd>{analysis.summary.superseded.toLocaleString()}</dd>
                    <dt>Wafers / Tests</dt><dd>{analysis.summary.wafers} · {analysis.summary.tests} tests · {analysis.summary.measurements.toLocaleString()} measurements</dd>
                    {analysis.summary.unknownRecords > 0 ? <><dt>Unknown Records</dt><dd>{analysis.summary.unknownRecords}</dd></> : null}
                  </dl>
                </div>
                <div className="stdf-section">
                  <div className="stdf-section-head">
                    <b>Test Statistics</b>
                    <span className="meta">点一行在趋势 / 直方图中查看该测试项</span>
                  </div>
                  <div className="stdf-table-wrap">
                    <DataTable
                      columns={infoColumns}
                      rows={infoRows}
                      dense
                      virtual
                      rowHeight={28}
                      pageSize={0}
                      maxHeight={300}
                      rowKey={(row, i) => `${row.testNum}-${i}`}
                      onRowClick={(row) => setTestNum(Number(row.testNum))}
                    />
                  </div>
                </div>
              </>
            )}

            {tab === "trend" && (
              <>
                <div className="stdf-section-head">
                  <b>{test ? `${test.testTxt} (#${test.testNum})` : "趋势图"}</b>
                  {test && <span className="meta">N {test.n.toLocaleString()} · 均值 {fmtNum(test.mean, 4)} {test.units} · σ {fmtNum(test.std, 4)}</span>}
                </div>
                {trendData ? (
                  <div className="stdf-chart">
                    <RecipeChart table={null} recipe={trendRecipe} precomputedData={trendData} height={300} />
                  </div>
                ) : <div className="stdf-note">这个测试项没有逐 DUT 趋势数据（旧缓存或未记录测量值）。</div>}
              </>
            )}

            {tab === "hist" && (
              <>
                <div className="stdf-section-head">
                  <b>{test ? `${test.testTxt} (#${test.testNum})` : "直方图"}</b>
                  {test && <span className="meta">N {test.n.toLocaleString()} · 失效 {test.fails} · Cpk {fmtNum(test.cpk, 2)}</span>}
                </div>
                {test && (
                  <div className="stdf-kpis">
                    <div className="stdf-kpi"><b>{fmtNum(test.mean, 4)}</b><span>均值{test.units ? `（${test.units}）` : ""}</span></div>
                    <div className="stdf-kpi"><b>{fmtNum(test.std, 4)}</b><span>标准差 σ</span></div>
                    <div className={`stdf-kpi${test.cpk != null && test.cpk < 1.33 ? " warn" : ""}`}><b>{fmtNum(test.cpk, 2)}</b><span>Cpk</span></div>
                    <div className="stdf-kpi"><b>{fmtNum(test.min, 3)} – {fmtNum(test.max, 3)}</b><span>范围</span></div>
                  </div>
                )}
                {test && histData && (
                  <div className="stdf-chart">
                    <RecipeChart table={null} recipe={histRecipe} precomputedData={histData} height={260} />
                  </div>
                )}
              </>
            )}

            {tab === "bin" && (
              <>
                <div className="stdf-section-head">
                  <b>Bin 汇总</b>
                  <Segmented
                    ariaLabel="Bin 类型"
                    value={binKind}
                    onChange={(id) => setBinKind(id as "soft" | "hard")}
                    items={[
                      { id: "soft", label: "Soft Bin (SBR)" },
                      { id: "hard", label: "Hard Bin (HBR)" },
                    ]}
                  />
                  <span className="meta">空 Bin 自动隐藏</span>
                </div>
                {paretoTable ? (
                  <div className="stdf-chart">
                    <RecipeChart table={paretoTable} recipe={paretoRecipe} height={210} />
                  </div>
                ) : <div className="stdf-note">没有 Bin 记录。</div>}
                <div className="stdf-table-wrap">
                  <DataTable
                    columns={binColumns}
                    rows={binTableRows}
                    dense
                    virtual
                    rowHeight={28}
                    pageSize={0}
                    maxHeight={260}
                    rowKey={(row, i) => `${row.bin}-${i}`}
                  />
                </div>
              </>
            )}

            {tab === "wafer" && (
              <>
                <div className="stdf-section-head">
                  <b>晶圆图</b>
                  <select className="stdf-select" value={waferId} onChange={(e) => setWaferId(e.target.value)} aria-label="选择晶圆">
                    <option value="__stacked__">Stacked Wafer Map（全部晶圆）</option>
                    {analysis.wafers.map((w) => (
                      <option key={w.waferId} value={w.waferId}>{w.waferId} · {fmtPct(w.yieldPct)}（{w.total} die）</option>
                    ))}
                  </select>
                  {waferId !== "__stacked__" && (
                    <>
                      <button
                        className={`btn tiny${onlyFail ? " primary" : ""}`}
                        aria-pressed={onlyFail}
                        onClick={() => setOnlyFail((v) => !v)}
                      >只看失效</button>
                      <span className="meta">{wafer ? `${wafer.fail}/${wafer.total} fail` : ""}</span>
                    </>
                  )}
                </div>
                {analysis.summary.mapStripped ? (
                  <div className="stdf-note">这次结果来自缓存，逐 die 明细已裁剪；重新打开原文件可看晶圆图。</div>
                ) : waferId === "__stacked__" ? (
                  stackedTable ? (
                    <div className="stdf-chart">
                      <RecipeChart table={stackedTable} recipe={stackedRecipe} height={360} />
                    </div>
                  ) : <div className="stdf-note">没有可用于堆叠图的 die 记录。</div>
                ) : waferTable ? (
                  <div className="stdf-chart">
                    <RecipeChart table={waferTable} recipe={waferRecipe} height={360} />
                  </div>
                ) : <div className="stdf-note">这一片没有 die 记录。</div>}
              </>
            )}

            {tab === "dut" && (
              <>
                <div className="stdf-section-head">
                  <b>DUT Summary</b>
                  <span className="meta">
                    {(dutRemote ? dutRemote.total : dutDies.length).toLocaleString()} DUT
                    {dutLoading ? " · 读取中…" : ""}
                    {dutRemote ? ` · DuckDB 分页 ${dutPage + 1}/${Math.max(1, Math.ceil(dutRemote.total / 500))}` : "（最多显示前 5000）"}
                    · 点一行读取该 DUT 全部测试项
                  </span>
                  {dutRemote && dutRemote.total > 500 && (
                    <>
                      <button className="btn tiny" disabled={dutPage <= 0} onClick={() => setDutPage((p) => Math.max(0, p - 1))}>上一页</button>
                      <button className="btn tiny" disabled={(dutPage + 1) * 500 >= dutRemote.total} onClick={() => setDutPage((p) => p + 1)}>下一页</button>
                    </>
                  )}
                </div>
                <div className="stdf-table-wrap">
                  <DataTable
                    columns={dutColumns}
                    rows={dutRemote ? dutRemote.rows : dutRows}
                    dense
                    virtual
                    rowHeight={28}
                    pageSize={0}
                    maxHeight={260}
                    rowKey={(row, i) => `${row.waferId}-${row.partId}-${i}`}
                    onRowClick={(row) => setSelectedDut({ waferId: String(row.waferId || ""), partId: String(row.partId || "") })}
                  />
                </div>
                {(selectedDie || selectedDut) && (
                  <div className="stdf-section">
                    <div className="stdf-section-head">
                      <b>DUT 全部测试项 · {selectedDie?.partId || selectedDut?.partId || "(无 Part ID)"}</b>
                      <span className="meta">
                        {selectedDie
                          ? `Wafer ${selectedDut?.waferId} · (${selectedDie.x}, ${selectedDie.y}) · HBin ${selectedDie.hard} · SBin ${selectedDie.soft} · ${selectedDie.pass ? "PASS" : "FAIL"}`
                          : `Wafer ${selectedDut?.waferId || ""} · DuckDB 缓存明细`}
                      </span>
                    </div>
                    {dieDetailRows.length ? (
                      <div className="stdf-table-wrap">
                        <DataTable
                          columns={dieDetailColumns}
                          rows={dieDetailRows}
                          dense
                          virtual
                          rowHeight={28}
                          pageSize={0}
                          maxHeight={220}
                          rowKey={(row, i) => `${row.testNum}-${i}`}
                        />
                      </div>
                    ) : <div className="stdf-note">这个 DUT 没有记录测试项值。</div>}
                  </div>
                )}
              </>
            )}

            {tab === "gdr" && (
              <>
                <div className="stdf-section-head">
                  <b>GDR &amp; DTR 汇总</b>
                  <span className="meta">{(analysis.datatexts || []).length} 条记录</span>
                </div>
                {gdrRows.length ? (
                  <div className="stdf-table-wrap">
                    <DataTable
                      columns={gdrColumns}
                      rows={gdrRows}
                      dense
                      virtual
                      rowHeight={28}
                      pageSize={0}
                      maxHeight={360}
                      rowKey={(row, i) => String(row.i ?? i)}
                    />
                  </div>
                ) : <div className="stdf-note">文件里没有 GDR / DTR 记录。</div>}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
