/**
 * 图表分析插件自检：主进程侧只做「上次看到哪儿」，所以用例就锁三件事。
 *
 *   npm test -- analytics
 *
 *   1) save → load 往返：数据集、配方原样回来；
 *   2) 超大数据集不被静默存满（超过 4MB 丢行、标 truncated，配方仍保留）；
 *   3) clear 之后 load 为空，且脏入参（null / 字符串）不写坏 storage。
 *
 * UI（chartkit 22 种图）不在 Node 里跑：那是 iframe bundle，
 * 用 `npm run build:analytics-ui` + 插件面板看，见 docs/arch/PLUGIN-analytics.md。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const kv = new Map();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "analytics-plugin-"));
const ctx = {
  manifest: { id: "ai.cockpit.analytics" },
  dataDir,
  log: { info() {}, warn() {}, error() {} },
  api: { handle() {} },
  commands: { register() {} },
  storage: {
    async get(key) { return kv.get(key) ?? null; },
    async set(key, value) { kv.set(key, value); return true; },
    async delete(key) { kv.delete(key); return true; },
  },
};

const handlers = new Map();
ctx.api.handle = (method, handler) => { handlers.set(method, handler); return () => handlers.delete(method); };

const { activate } = await import("../plugins/cockpit-analytics/main.mjs");
await activate(ctx);

const call = (method, params) => {
  const handler = handlers.get(method);
  assert.ok(handler, `未注册的方法：${method}`);
  return handler(params);
};

// 1) 往返
const dataset = {
  name: "yield.csv",
  source: "file",
  head: ["lot", "wafer", "良率"],
  rows: [["L2401", "W01", 97.2], ["L2401", "W02", 98.1]],
};
const recipe = { type: "bar", x: "lot", y: "良率", agg: "avg", topN: 20 };
const saved = await call("analytics.state.save", { dataset, recipe });
assert.equal(saved.ok, true);
const loaded = await call("analytics.state.load");
assert.equal(loaded.dataset.name, "yield.csv");
assert.equal(loaded.dataset.head.length, 3);
assert.equal(loaded.dataset.rows.length, 2);
assert.equal(loaded.recipe.type, "bar");
assert.ok(loaded.updatedAt > 0);

// 1.1) DuckDB 大数据集：只存路径 + 列元数据 + 总行数，不把样本/原始行写进 storage
const duckSaved = await call("analytics.state.save", {
  dataset: {
    name: "big.parquet",
    source: "file",
    backend: "duckdb",
    path: "/data/big.parquet",
    head: ["lot", "良率"],
    keys: ["lot", "良率"],
    columns: [{ key: "lot", label: "lot", type: "category" }, { key: "良率", label: "良率", type: "number" }],
    rowCount: 200000000,
    rows: [],
  },
  recipe: { type: "bar", x: "lot", y: "良率", agg: "avg" },
});
assert.equal(duckSaved.ok, true);
const duckLoaded = await call("analytics.state.load");
assert.equal(duckLoaded.dataset.backend, "duckdb");
assert.equal(duckLoaded.dataset.path, "/data/big.parquet");
assert.equal(duckLoaded.dataset.rowCount, 200000000);
assert.equal(duckLoaded.dataset.columns.length, 2);
assert.equal(duckLoaded.dataset.rows.length, 0, "DuckDB 行数据不落插件 storage");
assert.equal(duckLoaded.recipe.type, "bar");

// 1.2) 筛选后状态：多选 / 数值区间 / 文本包含都能往返；脏值不写
await call("analytics.state.save", {
  dataset,
  recipe,
  filters: {
    lot: ["L2401"],
    yield: { kind: "range", min: 90, max: 99 },
    bad: { kind: "text", text: "  " },
  },
});
const withFilters = await call("analytics.state.load");
assert.deepEqual(withFilters.filters.lot, ["L2401"]);
assert.deepEqual(withFilters.filters.yield, { kind: "range", min: 90, max: 99 });
assert.equal(withFilters.filters.bad, undefined);

// 2) 超大数据集：只保留配方，不把 storage 撑爆
const bigRows = Array.from({ length: 200000 }, (_, i) => [`L${i}`, "W01", i * 0.001]);
const trimmed = await call("analytics.state.save", { dataset: { ...dataset, rows: bigRows }, recipe });
assert.equal(trimmed.ok, true);
assert.equal(trimmed.truncated, true);
const afterBig = await call("analytics.state.load");
assert.deepEqual(afterBig.dataset.head, dataset.head);
assert.equal(afterBig.dataset.rows.length, 0, "超限时行数据应被丢弃");
assert.equal(afterBig.recipe.type, "bar", "配方必须保住：重开还能接着配图");

// 3) 脏入参 / clear
assert.equal((await call("analytics.state.save", {})).ok, false);
assert.equal((await call("analytics.state.save", null)).ok, false);
assert.equal((await call("analytics.state.load")).recipe.type, "bar", "脏入参不得覆盖已有状态");
const cleared = await call("analytics.state.clear");
assert.equal(cleared.ok, true);
assert.equal(await call("analytics.state.load"), null);

// 4) 概览缩略图落盘：PNG dataURL → dataDir/charts/*.png，返回绝对路径
const onePxPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const savedImg = await call("analytics.chartImage.save", { dataUrl: onePxPng, name: "bar · 概览" });
assert.ok(savedImg.path && fs.existsSync(savedImg.path), "PNG 应落到 dataDir/charts");
assert.equal(path.dirname(savedImg.path), path.join(dataDir, "charts"));
assert.equal(fs.readFileSync(savedImg.path).subarray(1, 4).toString(), "PNG");
await assert.rejects(() => call("analytics.chartImage.save", { dataUrl: "not-a-png" }), /PNG dataURL/);

fs.rmSync(dataDir, { recursive: true, force: true });
console.log("analytics plugin: ok");
