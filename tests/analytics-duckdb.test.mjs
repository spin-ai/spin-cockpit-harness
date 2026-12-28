#!/usr/bin/env node
/**
 * 图表分析 DuckDB 后端自检（亿级数据下推）：不做 Electron IPC，直接测主进程模块。
 *   npm test -- analytics-duckdb
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDuckDataset, closeDuckDataset, duckRows, duckDistinct, duckChart, duckExportCsv, duckCount, cancelDuck } from "../electron/analytics-duckdb.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-duckdb-"));
const file = path.join(dir, "sample.csv");
const lines = ["lot,wafer,step,temp,pressure,yield,bin,die_x,die_y"];
for (let i = 0; i < 2400; i += 1) {
  const lot = `L${i % 4}`;
  const wafer = `W${i % 3}`;
  const bin = i % 19 === 0 ? 101 : 1;
  lines.push(`${lot},${wafer},光刻,${180 + (i % 20)},${(2 + (i % 5) * 0.1).toFixed(2)},${bin === 1 ? 97 : 88},${bin},${i % 17},${Math.floor(i / 17) % 17}`);
}
fs.writeFileSync(file, lines.join("\n"));

let meta = null;
try {
  meta = await openDuckDataset({ path: file, name: "sample.csv" });
  assert.equal(meta.backend, "duckdb");
  assert.equal(meta.rowCount, 2400);
  assert.equal(await duckCount({ id: meta.id }), 2400);
  assert.equal(meta.columns.length, 9);
  assert.ok(meta.columns.find((c) => c.key === "temp")?.type === "number");

  const rows = await duckRows({ id: meta.id, limit: 5 });
  assert.equal(rows.rows.length, 5);
  assert.equal(rows.head.length, 9);
  assert.equal(rows.offset, 0);

  const page = await duckRows({ id: meta.id, limit: 3, offset: 6, sorts: [{ key: "wafer", dir: "asc" }] });
  assert.equal(page.rows.length, 3);
  assert.equal(page.offset, 6);
  const searchRows = await duckRows({ id: meta.id, limit: 10, query: "L2" });
  assert.ok(searchRows.rows.length > 0 && searchRows.rows.every((r) => String(r[0]).includes("L2")));

  const distinct = await duckDistinct({ id: meta.id, field: "lot", limit: 31 });
  assert.equal(distinct.length, 4);
  const distinctFiltered = await duckDistinct({ id: meta.id, field: "lot", limit: 31, filters: { wafer: ["W1"] } });
  assert.equal(distinctFiltered.length, 4);
  const textFiltered = await duckChart({ id: meta.id, recipe: { type: "bar", x: "lot", y: "temp", agg: "sum", topN: 20 }, filters: { lot: { kind: "text", text: "L2" } } });
  assert.equal(textFiltered.data.rows.length, 1);
  assert.equal(textFiltered.data.rows[0].label, "L2");
  const rangeFiltered = await duckRows({ id: meta.id, limit: 5, filters: { temp: { kind: "range", min: 180, max: 180 } } });
  assert.ok(rangeFiltered.rows.length > 0 && rangeFiltered.rows.every((r) => Number(r[3]) === 180));
  const filteredCount = await duckCount({ id: meta.id, filters: { lot: { kind: "text", text: "L2" } } });
  assert.equal(filteredCount, 600);
  // 列级筛选下推：数值算子 / 枚举多选 / 空值
  const gteRows = await duckRows({ id: meta.id, limit: 5000, filters: { temp: { kind: "number", op: "gte", min: 195 } } });
  assert.ok(gteRows.rows.length > 0 && gteRows.rows.every((r) => Number(r[3]) >= 195));
  assert.equal(await duckCount({ id: meta.id, filters: { temp: { kind: "number", op: "gte", min: 195 } } }), 600);
  const eqRows = await duckRows({ id: meta.id, limit: 5000, filters: { temp: { kind: "number", op: "eq", min: 180 } } });
  assert.ok(eqRows.rows.length > 0 && eqRows.rows.every((r) => Number(r[3]) === 180));
  const enumRows = await duckRows({ id: meta.id, limit: 5000, filters: { lot: { kind: "enum", values: ["L0", "L1"] } } });
  assert.equal(enumRows.rows.length, 1200);
  assert.deepEqual(cancelDuck("missing"), { ok: false, error: "数据集已关闭" });

  const bar = await duckChart({ id: meta.id, recipe: { type: "bar", x: "lot", y: "temp", agg: "avg", topN: 20 }, filters: {} });
  assert.equal(bar.data.kind, "bar");
  assert.equal(bar.data.rows.length, 4);
  assert.ok(bar.data.rows.every((r) => Number.isFinite(r.value)));

  const filtered = await duckChart({ id: meta.id, recipe: { type: "bar", x: "lot", y: "temp", agg: "sum", topN: 20 }, filters: { lot: ["L0"] } });
  assert.equal(filtered.data.rows.length, 1);
  assert.equal(filtered.data.rows[0].label, "L0");

  const heat = await duckChart({ id: meta.id, recipe: { type: "heatmap", x: "step", y: "lot", value: "yield", agg: "avg", topN: 20 }, filters: {} });
  assert.equal(heat.data.kind, "heatmap");
  assert.equal(heat.data.rows.length, 4);
  assert.equal(heat.data.cols.length, 1);

  const hist = await duckChart({ id: meta.id, recipe: { type: "histogram", value: "temp", bins: 8 }, filters: {} });
  assert.equal(hist.data.kind, "histogram");
  assert.equal(hist.data.counts.length, 8);
  assert.equal(hist.data.counts.reduce((a, b) => a + b, 0), 2400);

  const wafer = await duckChart({ id: meta.id, recipe: { type: "wafermap", x: "die_x", y: "die_y", value: "bin", colorMode: "bin" }, filters: {} });
  assert.equal(wafer.data.kind, "wafermap");
  assert.ok(wafer.data.cells.length > 0);
  assert.ok(wafer.data.cells.some((c) => c.bin === 101), "Fail-first 应保留非 Pass Bin");

  const scatter = await duckChart({ id: meta.id, recipe: { type: "scatter", x: "temp", y: "pressure", colorBy: "lot" }, filters: {}, overview: true });
  assert.equal(scatter.data.kind, "scatter");
  assert.ok(scatter.data.points.length > 0);

  const facets = await duckChart({ id: meta.id, recipe: { type: "bar", x: "lot", y: "temp", agg: "avg", facetBy: "step" }, filters: {} });
  assert.equal(facets.facets.length, 1);
  assert.equal(facets.facets[0].data.kind, "bar");

  const overview = await duckChart({ id: meta.id, recipe: { type: "bar", x: "lot", y: "temp", agg: "avg" }, filters: {}, overview: true });
  assert.equal(overview.data.kind, "bar");

  const exported = await duckExportCsv({ id: meta.id, filters: { lot: ["L0"] }, path: path.join(dir, "out.csv") });
  const csv = fs.readFileSync(exported.path, "utf8").trim().split("\n");
  assert.equal(csv[0].split(",")[0], "lot");
  assert.ok(csv.length > 10 && csv.slice(1).every((line) => line.startsWith("L0,")));

  console.log("analytics DuckDB: ok");
} finally {
  if (meta?.id) await closeDuckDataset(meta.id);
  fs.rmSync(dir, { recursive: true, force: true });
}
