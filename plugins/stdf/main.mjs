/**
 * STDF 分析插件主进程（utilityProcess）。
 *
 * 真正的解析/汇总在 Rust WASM 内核（rust/src/lib.rs → stdf.wasm）；
 * 这里只负责收文件字节、调用 WASM、把最近一次结果存进插件私有 storage。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { analyzeStdf } from "./stdf-wasm.mjs";

const KEY_LAST = "stdf.last";
const MAX_BYTES = 256 * 1024 * 1024;
let ctxRef = null;

function sizeOf(value) {
  try { return Buffer.byteLength(JSON.stringify(value ?? null), "utf8"); } catch { return 0; }
}

/** 存进 storage 的结果不能无限大：超阈值去掉 wafer 的逐 die 明细（汇总/统计照常保留） */
function shrinkForStorage(analysis, cache = null) {
  const payload = { analysis, cache };
  if (sizeOf(payload) <= 1_500_000) return payload;
  return {
    cache,
    analysis: {
      ...analysis,
      wafers: (analysis?.wafers || []).map((w) => ({ ...w, dies: [] })),
      summary: { ...(analysis?.summary || {}), mapTruncated: true, mapStripped: true },
    },
  };
}

async function saveLast(analysis, cache = null) {
  try { await ctxRef?.storage.set(KEY_LAST, shrinkForStorage(analysis, cache)); } catch { /* storage 失败不影响本次结果 */ }
}

function fmtPct(v) {
  return v == null || !Number.isFinite(Number(v)) ? "—" : `${Number(v).toFixed(2)}%`;
}

function topBinLines(analysis, limit = 4) {
  const bins = (analysis?.bins?.soft || []).filter((b) => Number(b.count) > 0).slice(0, limit);
  if (!bins.length) return "（没有 Bin 记录）";
  return bins.map((b) => `Bin${b.bin}${b.name ? ` ${b.name}` : ""} · ${b.count}`).join(" / ");
}

function topTestLines(analysis, limit = 5) {
  const tests = (analysis?.tests || []).slice(0, limit);
  if (!tests.length) return "（没有测试项）";
  return tests.map((t) => `${t.testNum} ${t.testTxt}${t.units ? ` (${t.units})` : ""}`).join(" / ");
}

/** 对话里的 STDF 结果卡预览数据：只带卡片交互需要的轻量字段（首个/全部 wafer 的 die 坐标封顶） */
function buildPreview(analysis) {
  const s = analysis?.summary || {};
  const meta = analysis?.meta || {};
  return {
    kind: "stdf",
    file: analysis?.file?.name || "",
    lotId: meta.lotId || "",
    partTyp: meta.partTyp || "",
    summary: {
      total: s.total || 0, pass: s.pass || 0, fail: s.fail || 0, yieldPct: s.yieldPct ?? null,
      wafers: s.wafers || 0, tests: s.tests || 0, measurements: s.measurements || 0,
    },
    wafers: (analysis?.wafers || []).slice(0, 12).map((w) => ({
      waferId: w.waferId || "",
      total: w.total || 0, pass: w.pass || 0, fail: w.fail || 0, yieldPct: w.yieldPct ?? null,
      dies: (w.dies || []).slice(0, 600).map((d) => [d.x, d.y, d.soft, d.pass ? 1 : 0]),
    })),
    bins: (analysis?.bins?.soft || []).filter((b) => Number(b.count) > 0).slice(0, 10).map((b) => ({
      bin: b.bin, name: b.name || "", count: b.count, pct: b.pct ?? null,
    })),
    tests: (analysis?.tests || []).slice(0, 10).map((t) => ({
      testNum: t.testNum, testTxt: t.testTxt || "", units: t.units || "",
      mean: t.mean ?? null, cpk: t.cpk ?? null, fails: t.fails || 0, n: t.n || 0,
      loLimit: t.loLimit ?? null, hiLimit: t.hiLimit ?? null,
    })),
  };
}

/** 对话里的 STDF 结果卡：正文用 Markdown 表格，按钮走 command / openView 白名单。 */
function buildCard(analysis, { title = "STDF 分析", cache = null, guide = false, openViewPayload = null } = {}) {
  const s = analysis?.summary || {};
  const meta = analysis?.meta || {};
  const file = analysis?.file || {};
  const summary = `Lot ${meta.lotId || "—"} · 良率 ${fmtPct(s.yieldPct)} · ${Number(s.total || 0).toLocaleString()} DUT（PASS ${Number(s.pass || 0).toLocaleString()} / FAIL ${Number(s.fail || 0).toLocaleString()}）`;
  const cacheLine = cache?.cached ? "DuckDB 缓存命中" : cache?.sha256 ? "已写入 DuckDB 缓存" : "示例 / 临时解析";
  const body = guide
    ? ""
    : [
      `Product ${meta.partTyp || "—"} · ${s.wafers || 0} 片 · ${s.tests || 0} 个测试项 · ${Number(s.measurements || 0).toLocaleString()} 次测量 · ${cacheLine}`,
    ].join("\n");
  const actions = guide
    ? [
        {
          id: "pick", label: "选择文件…", kind: "primary",
          pickFile: { accept: ".stdf,.std", pluginId: "ai.cockpit.stdf", commandId: "stdf.open", field: "path" },
        },
        {
          id: "paste", label: "粘贴路径",
          paste: { kind: "path", pluginId: "ai.cockpit.stdf", commandId: "stdf.open" },
        },
        { id: "demo", label: "加载示例", command: { commandId: "stdf.demo" } },
      ]
    : [
        { id: "open", label: "在 STDF 面板中使用", kind: "primary", openView: { viewId: "stdf", ...(openViewPayload ? { payload: openViewPayload } : {}) } },
        { id: "context", label: "带入对话", command: { commandId: "stdf.context" } },
      ];
  return {
    title: guide ? "STDF 分析" : title,
    summary: guide ? "选择 .stdf / .std 文件开始分析，或先用内置示例 LOT-A7K24" : summary,
    body,
    ...(guide || !analysis ? {} : { preview: buildPreview(analysis) }),
    ...(guide ? {} : { status: "done" }),
    actions,
  };
}

function lastAnalysisFrom(stored) {
  if (!stored) return null;
  return stored.analysis || stored;
}

export function activate(ctx) {
  ctxRef = ctx;

  const analyzeBytes = async (bytes, name) => {
    const analysis = await analyzeStdf(new Uint8Array(bytes), { name: String(name || "sample.stdf").slice(0, 160) });
    await saveLast(analysis);
    return analysis;
  };

  ctx.api.handle("stdf.analyze", async ({ name, base64 } = {}) => {
    const raw = String(base64 || "");
    if (!raw) throw new Error("缺少文件内容");
    const bytes = Buffer.from(raw, "base64");
    if (!bytes.length) throw new Error("文件为空");
    if (bytes.length > MAX_BYTES) throw new Error(`文件过大：${(bytes.length / 1024 / 1024).toFixed(1)}MB > 256MB`);
    const analysis = await analyzeBytes(bytes, name);
    return { ok: true, analysis };
  });

  /** 主进程 DuckDB 缓存未命中时调用：直接读本地文件路径解析（大文件不必 base64 过 IPC） */
  ctx.api.handle("stdf.analyzeFile", async ({ path: file, name } = {}) => {
    const target = String(file || "");
    if (!target) throw new Error("缺少文件路径");
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error("不是文件");
    if (stat.size > MAX_BYTES) throw new Error(`文件过大：${(stat.size / 1024 / 1024).toFixed(1)}MB > 256MB`);
    const bytes = await fs.readFile(target);
    const analysis = await analyzeBytes(bytes, name || path.basename(target));
    return { ok: true, analysis };
  });

  /** 缓存/上次结果：保存 { analysis, cache }，下次打开面板直接恢复 */
  ctx.api.handle("stdf.remember", async ({ analysis, cache } = {}) => {
    if (!analysis?.file) return { ok: false };
    await saveLast(analysis, cache || null);
    return { ok: true };
  });

  ctx.api.handle("stdf.demo", async () => {
    const file = new URL("./sample.stdf", import.meta.url);
    const bytes = await fs.readFile(file);
    const analysis = await analyzeStdf(new Uint8Array(bytes), { name: "LOT-A7K24_CP1.stdf" });
    await saveLast(analysis, null);
    return { ok: true, analysis };
  });

  ctx.api.handle("stdf.last", async () => {
    try { return (await ctx.storage.get(KEY_LAST)) || null; } catch { return null; }
  });

  ctx.api.handle("stdf.clear", async () => {
    await ctx.storage.delete(KEY_LAST);
    return { ok: true };
  });

  ctx.commands.register("stdf.open", async (args = {}) => {
    const raw = String(args?.path || "").trim();
    if (!raw) {
      return {
        openView: "stdf",
        card: buildCard(null, { guide: true }),
        toast: "STDF 分析已打开：选 .stdf 文件或点「示例」",
      };
    }
    const stat = await fs.stat(raw);
    if (!stat.isFile()) throw new Error(`不是文件：${raw}`);
    if (stat.size > MAX_BYTES) throw new Error(`文件过大：${(stat.size / 1024 / 1024).toFixed(1)}MB > 256MB`);
    const name = path.basename(raw);
    const bytes = await fs.readFile(raw);
    const analysis = await analyzeStdf(new Uint8Array(bytes), { name });
    await saveLast(analysis);
    return {
      openView: { viewId: "stdf", payload: { openFile: { path: raw, name, size: stat.size } } },
      card: buildCard(analysis, {
        title: `STDF · ${analysis.meta?.lotId || name}`,
        openViewPayload: { openFile: { path: raw, name, size: stat.size } },
      }),
      toast: `已在 STDF 面板打开 ${name}`,
    };
  });

  ctx.commands.register("stdf.demo", async () => {
    const file = new URL("./sample.stdf", import.meta.url);
    const bytes = await fs.readFile(file);
    const analysis = await analyzeStdf(new Uint8Array(bytes), { name: "LOT-A7K24_CP1.stdf" });
    await saveLast(analysis, null);
    return {
      openView: { viewId: "stdf", payload: { loadLast: true } },
      card: buildCard(analysis, { title: "STDF 示例 · LOT-A7K24", cache: null, openViewPayload: { loadLast: true } }),
      toast: "已打开 STDF 示例（LOT-A7K24）",
    };
  });

  ctx.commands.register("stdf.last", async () => {
    const stored = await ctx.storage.get(KEY_LAST).catch(() => null);
    const analysis = lastAnalysisFrom(stored);
    if (!analysis) {
      return {
        openView: "stdf",
        card: buildCard(null, { guide: true }),
        toast: "还没有 STDF 结果：先在面板里打开文件或加载示例",
      };
    }
    return {
      openView: { viewId: "stdf", payload: { loadLast: true } },
      card: buildCard(analysis, {
        title: `最近一次 STDF · ${analysis.meta?.lotId || analysis.file?.name || "未命名"}`,
        cache: stored?.cache || null,
        openViewPayload: { loadLast: true },
      }),
      toast: "已打开最近一次 STDF 结果，继续在面板里分析",
    };
  });

  ctx.commands.register("stdf.context", async () => {
    const stored = await ctx.storage.get(KEY_LAST).catch(() => null);
    const analysis = lastAnalysisFrom(stored);
    if (!analysis) return { toast: "还没有 STDF 结果：先用 /stdf.demo 或打开面板" };
    const s = analysis.summary || {};
    const meta = analysis.meta || {};
    const topBins = (analysis.bins?.soft || []).filter((b) => Number(b.count) > 0).slice(0, 6);
    await ctx.chat.context.set({
      viewId: "stdf",
      label: `STDF · Lot ${meta.lotId || "—"}`,
      text: `${analysis.file?.name || "STDF"} · Lot ${meta.lotId || "—"} · Product ${meta.partTyp || "—"} · 良率 ${fmtPct(s.yieldPct)} · ${Number(s.total || 0).toLocaleString()} DUT（PASS ${Number(s.pass || 0).toLocaleString()} / FAIL ${Number(s.fail || 0).toLocaleString()}） · 失效 Bin Top：${topBinLines(analysis, 6)}`,
      payload: {
        file: analysis.file?.name || "",
        lotId: meta.lotId || "",
        partTyp: meta.partTyp || "",
        summary: s,
        topBins,
      },
      source: { file: analysis.file?.name || "" },
      component: "STDF 分析",
    });
    return { toast: "已把 STDF 概要带入输入框" };
  });
}

export function deactivate() {
  ctxRef = null;
}
