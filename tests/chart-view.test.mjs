#!/usr/bin/env node
/** SkiaChart 画布缩放/平移几何自检。 */
import assert from "node:assert/strict";
import { clampChartView, panChartView, zoomChartView } from "../src/analytics/skia/chartView.ts";

const W = 400, H = 300;
const base = { scale: 1, tx: 0, ty: 0 };

// 围绕鼠标点放大：该点的逻辑坐标保持不动
const zoomed = zoomChartView(base, { mx: 100, my: 75, factor: 2, width: W, height: H });
assert.equal(zoomed.scale, 2);
const logicalBefore = { x: (100 - base.tx) / base.scale, y: (75 - base.ty) / base.scale };
const logicalAfter = { x: (100 - zoomed.tx) / zoomed.scale, y: (75 - zoomed.ty) / zoomed.scale };
assert.ok(Math.abs(logicalBefore.x - logicalAfter.x) < 1e-9);
assert.ok(Math.abs(logicalBefore.y - logicalAfter.y) < 1e-9);

// 缩放上下限：1..8
assert.equal(zoomChartView(zoomed, { mx: 100, my: 75, factor: 100, width: W, height: H }).scale, 8);
assert.equal(zoomChartView(base, { mx: 100, my: 75, factor: 0.01, width: W, height: H }).scale, 1);

// 平移被限制在内容边界内（放大 2 倍时 tx ∈ [-W, 0]）
const panned = panChartView(zoomed, { dx: 9999, dy: 9999, width: W, height: H });
assert.equal(panned.tx, 0);
assert.equal(panned.ty, 0);
const panned2 = panChartView(zoomed, { dx: -9999, dy: -9999, width: W, height: H });
assert.equal(panned2.tx, -W);
assert.equal(panned2.ty, -H);
assert.deepEqual(clampChartView({ scale: 1, tx: 50, ty: -20 }, W, H), { scale: 1, tx: 0, ty: 0 });

console.log("chart view: ok");
