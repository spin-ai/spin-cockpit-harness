/**
 * STDF 分析插件：Rust WASM 内核 + 插件包。
 * 断言解析结果与 yieldmind-app 样例口径一致（Lot / 良率 / Wafer / Bin / Test）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeStdf } from "../plugins/cockpit-stdf/stdf-wasm.mjs";
import { analyzeStdfLight, streamStdfRows } from "../electron/stdf-wasm.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = path.join(root, "plugins/cockpit-stdf");
const sample = fs.readFileSync(path.join(pluginDir, "sample.stdf"));

// 1) 插件包结构
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8"));
assert.equal(manifest.id, "ai.cockpit.stdf");
assert.equal(manifest.apiVersion, 1);
assert.equal(manifest.contributes.views[0].id, "stdf");
assert.equal(manifest.contributes.views[0].native, true);
assert.ok(fs.existsSync(path.join(pluginDir, "stdf.wasm")), "Rust WASM 内核应随插件包存在");
assert.ok(fs.existsSync(path.join(pluginDir, "rust/src/lib.rs")), "Rust 源码应随插件存在");
assert.match(fs.readFileSync(path.join(pluginDir, "main.mjs"), "utf8"), /stdf\.analyze/);

// 2) 样例解析：LOT-A7K24（8 片 × 312 die）
const a = await analyzeStdf(new Uint8Array(sample), { name: "LOT-A7K24_CP1.stdf" });
assert.equal(a.file.endian, "big");
assert.equal(a.meta.lotId, "LOT-A7K24");
assert.equal(a.meta.partTyp, "YM-C28A");
assert.equal(a.summary.wafers, 8);
assert.equal(a.summary.total, 2496);
assert.equal(a.summary.pass + a.summary.fail, a.summary.total);
assert.ok(a.summary.yieldPct > 80 && a.summary.yieldPct < 95, `yield ${a.summary.yieldPct}`);
assert.equal(a.wafers.length, 8);
assert.ok(a.wafers.every((w) => w.total === 312 && w.dies.length === 312));
assert.equal(a.tests.length, 2);
assert.deepEqual(a.tests.map((t) => t.testTxt), ["Vt_Lin", "Iddq"]);
assert.ok(a.tests[0].n === 2496 && Number.isFinite(a.tests[0].mean) && Number.isFinite(a.tests[0].std));
assert.ok(a.tests[0].cpk != null && Number.isFinite(a.tests[0].cpk));
assert.ok(a.tests[0].median != null && Number.isFinite(a.tests[0].median));
assert.equal(a.tests[0].points?.length, 2496, "逐 DUT 趋势点（每个 DUT 一个）");
assert.ok(a.tests[0].points[0].part && Number.isFinite(a.tests[0].points[0].v));
assert.deepEqual(a.wafers[0].dies[0].vals?.map((v) => v[0]), [100, 200], "DUT 全部测试项值");
assert.equal(a.sites?.[0]?.total, 2496);
assert.ok(a.bins.soft.some((b) => b.bin === "1" && b.count === a.summary.pass));
assert.ok(a.bins.soft.some((b) => b.bin === "9" && b.count > 0));
assert.ok(a.tests[0].hist.counts.length === 16 && a.tests[0].hist.edges.length === 17);

// 3) 坏文件明确报错（不是静默空结果）
await assert.rejects(() => analyzeStdf(new Uint8Array([0, 1, 2, 3])), /STDF|截断/);

// 4) 主进程用的 Rust 轻量分析 + 流式归一化行（百万级 PTR 走这条路灌 DuckDB）
const wasmPath = path.join(pluginDir, "stdf.wasm");
const light = await analyzeStdfLight(new Uint8Array(sample), { name: "sample.stdf", wasmPath });
assert.equal(light.summary.total, 2496);
assert.equal(light.tests[0].points?.length, 0);
let diesRows = 0;
let measRows = 0;
await streamStdfRows(new Uint8Array(sample), {
  wasmPath, chunkRows: 1000,
  onChunk(chunk) {
    for (const line of chunk.split("\n")) {
      if (line.startsWith("d\t")) diesRows += 1;
      else if (line.startsWith("m\t")) measRows += 1;
    }
  },
});
assert.equal(diesRows, 2496, "流式行：每颗 die 一行");
assert.equal(measRows, 4992, "流式行：每次测量一行");

// 5) 协议边界样例：小端 / OPT_FLAG 缩放字节消费 / 截断 MPR+FTR 容错 / 截断报错
const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(root, "tests/fixtures/stdf", name)));
const le = await analyzeStdf(fixture("edge_le_wafer.stdf"), { name: "edge_le_wafer.stdf" });
assert.equal(le.file.endian, "little");
assert.equal(le.summary.total, 24, "小端 2 片 × 12 die");
assert.equal(le.summary.measurements, 48);
assert.equal(le.sites?.length, 2);
const vt = le.tests.find((t) => t.testNum === 100);
assert.ok(vt, "应读出 Vt_Lin");
assert.equal(vt.loLimit, 0.45, "OPT_FLAG=1 时仍要消费 RES_SCAL 字节，后续 LO/HI_LIMIT 才不错位");
assert.equal(vt.hiLimit, 0.55);
assert.equal(vt.units, "V");

const ft = await analyzeStdf(fixture("edge_ft_multisite.stdf"), { name: "edge_ft_multisite.stdf" });
assert.equal(ft.file.endian, "little");
assert.equal(ft.summary.total, 4);
assert.equal(ft.summary.measurements, 12, "PTR + MPR + FTR 都算测量（被截短的 MPR/FTR 也不丢）");
assert.ok(ft.tests.some((t) => t.testTxt === "FT0" && t.n === 1));
await assert.rejects(() => analyzeStdf(fixture("edge_truncated.stdf"), { name: "edge_truncated.stdf" }), /截断/);
