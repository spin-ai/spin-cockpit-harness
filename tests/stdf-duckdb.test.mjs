/**
 * STDF DuckDB 持久缓存：首次解析写缓存，二次打开命中；DUT 分页 / 趋势 / DUT 全部测项查询。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeStdf } from "../plugins/cockpit-stdf/stdf-wasm.mjs";
import { openStdfCache, stdfCacheDutRows, stdfCacheDieValues, stdfCacheTrend } from "../electron/stdf-duckdb.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sample = path.join(root, "plugins/cockpit-stdf/sample.stdf");
const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "stdf-cache-"));

const wasmPath = path.join(root, "plugins/cockpit-stdf/stdf.wasm");

const first = await openStdfCache({ path: sample, name: "sample.stdf", cacheRoot, wasmPath });
assert.equal(first.cache.cached, false, "首次打开应写缓存");
assert.equal(first.analysis.meta.lotId, "LOT-A7K24");
assert.ok(fs.existsSync(first.cache.path), "DuckDB 缓存文件应落盘");
assert.equal(first.cache.rowsComplete, true);
assert.equal(first.analysis.tests[0].points?.length, 0, "缓存路径用轻量分析，趋势点走 DuckDB");

const second = await openStdfCache({ path: sample, name: "sample.stdf", cacheRoot, wasmPath });
assert.equal(second.cache.cached, true, "第二次打开应命中缓存");
assert.equal(second.cache.sha256, first.cache.sha256);
assert.equal(second.analysis.summary.total, first.analysis.summary.total);

// DUT 分页 + 站点过滤
const page1 = await stdfCacheDutRows({ sha256: first.cache.sha256, offset: 0, limit: 100, cacheRoot });
assert.equal(page1.total, 2496);
assert.equal(page1.rows.length, 100);
assert.equal(page1.rows[0].partId, first.analysis.wafers[0].dies[0].partId);
const page2 = await stdfCacheDutRows({ sha256: first.cache.sha256, offset: 100, limit: 100, cacheRoot });
assert.notEqual(page2.rows[0].partId, page1.rows[0].partId, "分页不重复");
const siteFiltered = await stdfCacheDutRows({ sha256: first.cache.sha256, sites: [0], limit: 10, cacheRoot });
assert.equal(siteFiltered.total, 2496);
assert.ok(siteFiltered.rows.every((r) => r.site === 0));

// DUT 全部测试项（来自 DuckDB measurements join）
const dut = page1.rows[0];
const vals = await stdfCacheDieValues({ sha256: first.cache.sha256, waferId: dut.waferId, partId: dut.partId, cacheRoot });
assert.equal(vals.length, 2);
assert.deepEqual(vals.map((v) => v.testNum), [100, 200]);
assert.ok(vals.every((v) => Number.isFinite(v.value) && v.testTxt));

// 趋势：按测试项 + 站点过滤
const trend = await stdfCacheTrend({ sha256: first.cache.sha256, testNum: 100, limit: 4000, cacheRoot });
assert.equal(trend.length, 2496);
assert.equal(trend[0].part, dut.partId);
assert.ok(Number.isFinite(trend[0].v));

fs.rmSync(cacheRoot, { recursive: true, force: true });
fs.rmSync(`${cacheRoot}.wal`, { force: true });
