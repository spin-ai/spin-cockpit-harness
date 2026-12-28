#!/usr/bin/env node
/**
 * Skia 绘制几何回归（不依赖 DOM / canvas 实现）：
 * 用记录式假 Canvas2D 跑通所有配方的 drawRecipeChart，锁住「不抛异常 / 有命中热区 / 能画到文字与图形」，
 * 并覆盖折线缺失值三档与 hover 十字准星、导出固定尺寸。
 */
import assert from "node:assert/strict";
import { drawRecipeChart } from "../src/analytics/skia/drawRecipe.ts";
import { buildRecipeChart } from "../src/analytics/chartkit/recipe.ts";
import { skiaTheme } from "../src/analytics/skia/theme.ts";

function makeCtx() {
  const ops = { text: [], fill: 0, stroke: 0, lineTo: 0, rect: 0 };
  const ctx = {
    ops,
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "left", textBaseline: "alphabetic",
    globalAlpha: 1, textRendering: "auto",
    save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() { ops.lineTo += 1; },
    arc() {}, arcTo() {}, fill() { ops.fill += 1; }, stroke() { ops.stroke += 1; },
    fillRect() { ops.rect += 1; }, strokeRect() { ops.rect += 1; },
    setLineDash() {}, rotate() {}, translate() {}, scale() {}, clearRect() {}, setTransform() {},
    measureText(s) { return { width: String(s).length * 6 }; },
    fillText(s) { ops.text.push(String(s)); },
  };
  return ctx;
}

const head = ["lot", "wafer", "step", "temp", "pressure", "yield", "bin", "die_x", "die_y", "unit"];
const rows = [];
for (let i = 0; i < 240; i += 1) {
  const bin = i % 19 === 0 ? 101 : 1;
  rows.push([
    `L${i % 4}`, `W${i % 3}`, i % 2 ? "光刻" : "刻蚀",
    180 + (i % 20), Number((2 + (i % 5) * 0.1).toFixed(2)),
    bin === 1 ? 97 : 88, bin, i % 17, Math.floor(i / 17) % 17, `U${i % 8}`,
  ]);
}
const LIGHT = skiaTheme("light");
const DARK = skiaTheme("dark");
const table = { head, rows };

const recipes = [
  { type: "bar", x: "lot", y: "temp", agg: "avg" },
  { type: "bar", x: "lot", y: "temp", agg: "avg", vertical: false },
  { type: "line", x: "wafer", y: "temp", agg: "avg", colorBy: "lot" },
  { type: "line", x: "wafer", y: "temp", agg: "avg", lineStyle: "area" },
  { type: "line", x: "wafer", y: "temp", agg: "avg", lineStyle: "bar", missingMode: "zero" },
  { type: "line", x: "wafer", y: "temp", agg: "avg", missingMode: "skip" },
  { type: "scatter", x: "temp", y: "pressure", colorBy: "lot", trendline: true, jitter: true, errorField: "temp" },
  { type: "scatter", x: "temp", y: "pressure", scatterMode: "density" },
  { type: "box", x: "wafer", y: "temp", showPoints: true, showCI: true },
  { type: "histogram", value: "temp", bins: 12 },
  { type: "capability", value: "temp", lsl: 170, usl: 210 },
  { type: "heatmap", x: "step", y: "lot", value: "temp", agg: "avg" },
  { type: "scorecard", x: "lot", y: "step", value: "temp", agg: "avg" },
  { type: "rank", x: "lot", y: "temp", agg: "avg" },
  { type: "pareto", x: "bin", y: "temp", agg: "avg" },
  { type: "radar", x: "lot", y: "temp", axes: ["temp", "pressure"], seriesBy: "lot" },
  { type: "control", x: "lot", y: "temp", agg: "avg" },
  { type: "combination", x: "lot", y: "temp", barField: "temp", line: "pressure" },
  { type: "genealogy", x: "lot", y: "temp", unit: "lot", die: "wafer", lot: "lot", wafer: "wafer" },
  { type: "distribution_alt", value: "temp", view: "ecdf" },
  { type: "distribution_alt", value: "temp", view: "probability" },
  { type: "distribution_alt", value: "temp", view: "violin" },
  { type: "trellis", x: "die_x", y: "die_y", value: "bin", facetBy: "wafer", colorMode: "bin", notchDeg: 90 },
  { type: "corrmatrix", x: "lot", y: "temp", axes: ["temp", "pressure"], method: "pearson" },
  { type: "xbar_r", x: "temp", y: "pressure", subgroupSize: 5 },
  { type: "imr", value: "temp" },
  { type: "wafermap", x: "die_x", y: "die_y", value: "bin", colorMode: "bin", notchDeg: 90 },
  { type: "wafermap", x: "die_x", y: "die_y", value: "temp", colorMode: "param", lsl: 185, usl: 195 },
];

for (const recipe of recipes) {
  const data = buildRecipeChart(table, recipe);
  assert.ok(data, `${recipe.type} 应生成数据`);
  const ctx = makeCtx();
  const frame = { width: 640, height: 320, theme: LIGHT, export: false, hover: null };
  const hits = drawRecipeChart(ctx, frame, data, recipe);
  const density = (recipe.type === "scatter" && recipe.scatterMode === "density") || recipe.type === "capability" || (recipe.type === "distribution_alt" && recipe.view === "violin");
  assert.ok(Array.isArray(hits) && (density || hits.length > 0), `${recipe.type} 应有命中热区`);
  assert.ok(ctx.ops.fill + ctx.ops.stroke + ctx.ops.rect > 0, `${recipe.type} 应产生绘制指令`);
  if (recipe.type !== "wafermap" && recipe.type !== "trellis") {
    assert.ok(ctx.ops.text.length > 0, `${recipe.type} 应绘制文字/坐标`);
  }
  // 导出固定尺寸 + 暗色主题也能跑通
  const exp = makeCtx();
  const expHits = drawRecipeChart(exp, { width: 1600, height: 900, theme: DARK, export: true, hover: null }, data, recipe);
  assert.ok(Array.isArray(expHits) && (density || expHits.length > 0), `${recipe.type} 导出应正常`);
}

// 折线 hover 十字准星：frame.hover 命中某类目时多画一条竖线
{
  const recipe = { type: "line", x: "wafer", y: "temp", agg: "avg" };
  const data = buildRecipeChart(table, recipe);
  const base = makeCtx();
  drawRecipeChart(base, { width: 640, height: 320, theme: LIGHT, export: false, hover: null }, data, recipe);
  const hov = makeCtx();
  drawRecipeChart(hov, { width: 640, height: 320, theme: LIGHT, export: false, hover: "W0" }, data, recipe);
  assert.ok(hov.ops.lineTo > base.ops.lineTo, "hover 应额外画十字准星线");
}

console.log("chart render: ok");
