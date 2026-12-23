/**
 * 图表分析插件的主进程侧（utilityProcess 内运行）。
 *
 * 这里刻意很薄：解析 / 聚合 / 绘图全在 UI bundle（chartkit）里做，数据不离开本机，
 * 插件只负责「上次看到哪儿」——把数据集 + 配方存进插件私有 storage，重开面板接着看。
 *
 * UI 侧通过 iframe postMessage → host 的 pluginInvoke 调这里的 api.handle。
 */

import fs from "node:fs/promises";
import path from "node:path";

const KEY_STATE = "analytics.state";
/** 一份数据集能存多大：超过就当一次性会话，只记配方字段，不落盘（避免把 storage 撑爆） */
const MAX_STATE_BYTES = 4 * 1024 * 1024;

let ctxRef = null;

const bytes = (value) => Buffer.byteLength(JSON.stringify(value ?? null), "utf8");

function sanitizeFilters(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const out = {};
  for (const [key, spec] of Object.entries(input).slice(0, 40)) {
    const field = String(key).slice(0, 120);
    if (!field) continue;
    if (Array.isArray(spec)) {
      const values = spec.slice(0, 200).map((v) => String(v).slice(0, 200));
      if (values.length) out[field] = values;
      continue;
    }
    if (!spec || typeof spec !== "object") continue;
    if (spec.kind === "range") {
      const next = { kind: "range" };
      if (Number.isFinite(Number(spec.min)) && spec.min !== "" && spec.min != null) next.min = Number(spec.min);
      if (Number.isFinite(Number(spec.max)) && spec.max !== "" && spec.max != null) next.max = Number(spec.max);
      if (next.min != null || next.max != null) out[field] = next;
    } else if (spec.kind === "text") {
      const text = String(spec.text || "").trim().slice(0, 200);
      if (text) out[field] = { kind: "text", text };
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** 只留列名 + 行数据 + 配方 + 筛选；其余 UI 细节留在内存里 */
function sanitizeState(input) {
  if (!input || typeof input !== "object") return null;
  const dataset = input.dataset && typeof input.dataset === "object" ? input.dataset : null;
  const next = {
    dataset: dataset ? {
      name: String(dataset.name || "").slice(0, 200),
      head: Array.isArray(dataset.head) ? dataset.head.slice(0, 200).map((h) => String(h).slice(0, 120)) : [],
      keys: Array.isArray(dataset.keys) && dataset.keys.length ? dataset.keys.slice(0, 200).map((k) => String(k).slice(0, 120)) : undefined,
      // DuckDB 大数据集只存元数据 + 路径（行留在 DuckDB，避免把 2 亿行/4MB 快照写爆）
      ...(dataset.backend === "duckdb" ? {
        backend: "duckdb",
        path: String(dataset.path || "").slice(0, 2000),
        columns: Array.isArray(dataset.columns) ? dataset.columns.slice(0, 200).map((c) => ({ key: String(c.key || "").slice(0, 120), label: String(c.label || c.key || "").slice(0, 120), type: c.type === "number" ? "number" : "category" })) : [],
        rowCount: dataset.rowCount == null ? null : Math.max(0, Number(dataset.rowCount) || 0),
        format: String(dataset.format || "").slice(0, 20),
        bytes: Math.max(0, Number(dataset.bytes) || 0),
        rows: [],
      } : {
        rows: Array.isArray(dataset.rows) ? dataset.rows : [],
      }),
      source: ["file", "paste", "sample"].includes(dataset.source) ? dataset.source : "file",
    } : null,
    recipe: input.recipe && typeof input.recipe === "object" ? input.recipe : null,
    ...(sanitizeFilters(input.filters) ? { filters: sanitizeFilters(input.filters) } : {}),
    updatedAt: Date.now(),
  };
  if (bytes(next) > MAX_STATE_BYTES) {
    next.dataset = next.dataset ? { ...next.dataset, rows: [], truncated: true } : null;
    next.truncated = true;
  }
  return next;
}

export function activate(ctx) {
  ctxRef = ctx;

  ctx.api.handle("analytics.state.load", async () => {
    try {
      return (await ctx.storage.get(KEY_STATE)) ?? null;
    } catch (err) {
      ctx.log.warn(`state load failed: ${String(err?.message || err)}`);
      return null;
    }
  });

  ctx.api.handle("analytics.state.save", async (params = {}) => {
    const state = sanitizeState(params);
    // 空状态不落盘：清空之后 UI 的防抖保存不该把记录写回来
    if (!state || (!state.dataset && !state.recipe)) return { ok: false, reason: "empty" };
    await ctx.storage.set(KEY_STATE, state);
    return { ok: true, truncated: Boolean(state.truncated), bytes: bytes(state) };
  });

  /** 概览缩略图 → PNG 落到插件 dataDir/charts，返回绝对路径给 Chat 的上下文（截图可直接被读） */
  ctx.api.handle("analytics.chartImage.save", async ({ dataUrl, name } = {}) => {
    const raw = String(dataUrl || "");
    const match = /^data:image\/png;base64,(.+)$/.exec(raw);
    if (!match) throw new Error("需要 PNG dataURL");
    const dir = path.join(ctx.dataDir || ".", "charts");
    await fs.mkdir(dir, { recursive: true });
    const safe = String(name || "chart").replace(/[^\w.-]+/g, "-").slice(0, 40) || "chart";
    const file = path.join(dir, `${Date.now()}-${safe}.png`);
    await fs.writeFile(file, Buffer.from(match[1], "base64"));
    // 只留最近 30 张，避免插件数据目录无限长
    try {
      const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".png")).sort();
      for (const old of names.slice(0, Math.max(0, names.length - 30))) await fs.rm(path.join(dir, old), { force: true });
    } catch { /* 清理失败不影响这次保存 */ }
    return { path: file };
  });

  ctx.api.handle("analytics.state.clear", async () => {
    await ctx.storage.delete(KEY_STATE);
    return { ok: true };
  });

  /** 从主进程 / 助手工具接到本地文件路径：返回文本给渲染层直接导入（大文件 / 列式走 DuckDB 路径） */
  ctx.api.handle("analytics.localFile", async ({ path: file, name } = {}) => {
    const target = String(file || "").trim();
    if (!target) throw new Error("缺少文件路径");
    const st = await fs.stat(target).catch(() => null);
    if (!st || !st.isFile()) throw new Error(`文件不存在：${target}`);
    const base = String(name || path.basename(target));
    const duck = st.size > 40 * 1024 * 1024 || /\.(parquet|pq|ndjson|jsonl)$/i.test(base);
    if (duck) return { path: target, name: base, size: st.size, duck: true };
    return { path: target, name: base, size: st.size, duck: false, text: await fs.readFile(target, "utf8") };
  });

  ctx.commands.register("analytics.open", () => ({
    openView: "analytics",
    card: {
      title: "图表分析 · 选择数据",
      summary: "选择本地数据文件，或在右侧面板粘贴表格 / 使用示例数据。",
      body: "支持 CSV / TSV / JSON / `.ymfig` / Parquet；也可以直接把 Excel / Sheets 复制进面板。",
      status: "info",
      actions: [
        {
          id: "pick", label: "选择数据文件…", kind: "primary",
          pickFile: {
            accept: ".csv,.tsv,.txt,.json,.ndjson,.jsonl,.parquet,.pq,.ymfig",
            pluginId: "ai.cockpit.analytics", viewId: "analytics",
          },
        },
        { id: "open", label: "打开面板", openView: { viewId: "analytics" } },
      ],
    },
    toast: "图表分析已打开：选择数据文件，或在面板粘贴表格",
  }));
}

export function deactivate() {
  ctxRef = null;
}
