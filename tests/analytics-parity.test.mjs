#!/usr/bin/env node
/**
 * 客户端 chartkit recipe 聚合 ↔ DuckDB SQL 下推的对照测试。
 * 两套实现分别给内存表 / 亿级文件出图，口径必须一致（排序允许差异，按标签对齐后比较数值）。
 *
 *   npm test -- analytics-parity
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDuckDataset, closeDuckDataset, duckChart, duckSpecial, duckExportCsv } from "../electron/analytics-duckdb.mjs";
import { buildRecipeChart } from "../src/analytics/chartkit/recipe.ts";

const approx = (a, b, eps = 1e-6) => {
  assert.equal(typeof a, "number");
  assert.equal(typeof b, "number");
  assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`);
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-parity-"));
const file = path.join(dir, "sample.csv");
const head = ["lot", "wafer", "step", "temp", "pressure", "yield", "bin", "die_x", "die_y"];
const rows = [];
for (let i = 0; i < 2400; i += 1) {
  const bin = i % 19 === 0 ? 101 : 1;
  rows.push([
    `L${i % 4}`, `W${i % 3}`, i % 2 ? "光刻" : "刻蚀",
    180 + (i % 20), Number((2 + (i % 5) * 0.1).toFixed(2)),
    bin === 1 ? 97 : 88, bin, i % 17, Math.floor(i / 17) % 17,
  ]);
}
fs.writeFileSync(file, [head.join(","), ...rows.map((r) => r.join(","))].join("\n"));
const table = { head, rows };
let meta = null;
try {
  meta = await openDuckDataset({ path: file, name: "sample.csv" });
  const chart = async (recipe) => (await duckChart({ id: meta.id, recipe, filters: {} })).data;

  // 1) 柱状图：分组 + 均值
  {
    const recipe = { type: "bar", x: "lot", y: "temp", agg: "avg", topN: 20 };
    const c = buildRecipeChart(table, recipe);
    const d = await chart(recipe);
    assert.equal(c.kind, "bar");
    for (const row of d.rows) {
      const got = c.rows.find((x) => x.label === row.label);
      assert.ok(got, `bar 缺少 ${row.label}`);
      approx(got.value, row.value);
    }
  }

  // 2) 折线图（含 Color By）：缺失点保持 NaN/null，不填 0
  {
    const recipe = { type: "line", x: "wafer", y: "temp", agg: "avg", colorBy: "lot", topN: 20 };
    const c = buildRecipeChart(table, recipe);
    const d = await chart(recipe);
    assert.deepEqual(d.labels, c.labels);
    for (const s of d.series) {
      const got = c.series.find((x) => x.label === s.label);
      assert.ok(got, `line 缺少系列 ${s.label}`);
      s.values.forEach((v, i) => {
        if (Number.isFinite(v)) approx(got.values[i], v);
        else assert.ok(got.values[i] == null || Number.isNaN(got.values[i]));
      });
    }
  }

  // 3) 帕累托：降序 + 累计占比
  {
    const recipe = { type: "pareto", x: "bin", y: "temp", agg: "avg", topN: 20 };
    const c = buildRecipeChart(table, recipe);
    const d = await chart(recipe);
    assert.equal(d.rows.length, c.rows.length);
    c.rows.forEach((row, i) => {
      assert.equal(d.rows[i].name, row.name);
      approx(d.rows[i].count, row.count);
      approx(d.rows[i].pct, row.pct, 0.011);
      approx(d.rows[i].cum, row.cum, 0.011);
    });
  }

  // 4) 直方图 / 过程能力：分箱边界与 std（DDof=1）
  {
    const hist = { type: "histogram", value: "temp", bins: 10 };
    const c = buildRecipeChart(table, hist);
    const d = await chart(hist);
    assert.deepEqual(d.counts, c.counts);
    approx(d.edges[0], c.edges[0]);
    approx(d.edges[d.edges.length - 1], c.edges[c.edges.length - 1]);
    const cap = { type: "capability", value: "temp", lsl: 175, usl: 205 };
    const cc = buildRecipeChart(table, cap);
    const dd = await chart(cap);
    approx(dd.mean, cc.mean);
    approx(dd.std, cc.std);
  }

  // 5) 热图 / 指标卡：方向（heat X=列 Y=行；scorecard X=行 Y=列）+ 值
  {
    const heat = { type: "heatmap", x: "step", y: "lot", value: "temp", agg: "avg", topN: 20 };
    const ch = buildRecipeChart(table, heat);
    const dh = await chart(heat);
    for (let ri = 0; ri < ch.rows.length; ri += 1) {
      for (let ci = 0; ci < ch.cols.length; ci += 1) {
        const expected = ch.values[ri][ci];
        const di = dh.rows.indexOf(ch.rows[ri]);
        const dj = dh.cols.indexOf(ch.cols[ci]);
        const got = di >= 0 && dj >= 0 ? dh.values[di][dj] : null;
        if (expected == null) assert.equal(got, null);
        else approx(got, expected);
      }
    }
    const score = { type: "scorecard", x: "lot", y: "step", value: "temp", agg: "avg", topN: 20 };
    const cs = buildRecipeChart(table, score);
    const ds = await chart(score);
    assert.equal(ds.rows.length, cs.rows.length);
    for (const row of cs.rows) {
      const got = ds.rows.find((r) => r.name === row.name);
      assert.ok(got, `scorecard 缺少行 ${row.name}`);
      assert.equal(got.cells.length, row.cells.length);
      row.cells.forEach((v, i) => {
        const gi = ds.cols.indexOf(cs.cols[i]);
        assert.ok(gi >= 0, `scorecard 缺少列 ${cs.cols[i]}`);
        if (v === "—") assert.equal(got.cells[gi], "—");
        else approx(Number(got.cells[gi]), Number(v), 1e-4);
      });
    }
  }

  // 6) 箱线图：QUANTILE_CONT 与前端线性分位一致
  {
    const box = { type: "box", x: "wafer", y: "temp", topN: 20 };
    const c = buildRecipeChart(table, box);
    const d = await chart(box);
    for (const g of d.groups) {
      const got = c.groups.find((x) => x.label === g.label);
      assert.ok(got);
      for (const key of ["count", "min", "q1", "median", "q3", "max", "mean", "std"]) approx(g[key], got[key], 1e-6);
    }
  }

  // 7) 散点主图：全量/代表样本点（2400 行 < limit 4000 → 两边点数与坐标一致）
  {
    const sc = { type: "scatter", x: "temp", y: "pressure", colorBy: "lot", limit: 4000 };
    const c = buildRecipeChart(table, sc);
    const d = await chart(sc);
    assert.equal(d.points.length, c.points.length);
    const keyOf = (p) => `${p.x}|${p.y}|${p.label || ""}`;
    const ds = d.points.map(keyOf).sort();
    const cs = c.points.map(keyOf).sort();
    assert.deepEqual(ds, cs);
  }

  // 8) 更多组件的 DuckDB 下推：gauge / stacked / pivot / splom / parallel
  {
    const fields = [
      { key: "lot", label: "Lot", type: "category" },
      { key: "wafer", label: "Wafer", type: "category" },
      { key: "temp", label: "Temp", type: "number" },
    ];
    const gauge = await duckSpecial({ id: meta.id, kind: "gauge", fields, filters: {} });
    const temps = rows.map((r) => r[3]);
    approx(gauge.value, temps.reduce((a, b) => a + b, 0) / temps.length);
    assert.equal(gauge.max, Math.max(...temps) > 100 ? Math.max(...temps) : 100);

    const stacked = await duckSpecial({ id: meta.id, kind: "stacked", fields, filters: {} });
    assert.equal(stacked.total, rows.length);
    assert.deepEqual(
      stacked.segments.map((s) => [s.name, s.value]),
      [["L0", 600], ["L1", 600], ["L2", 600], ["L3", 600]],
    );

    const pivot = await duckSpecial({ id: meta.id, kind: "pivot", fields, filters: {} });
    assert.deepEqual(pivot.pivot.row_dims, ["lot"]);
    assert.deepEqual(pivot.pivot.col_values.sort(), ["W0", "W1", "W2"]);
    const l0w0 = rows.filter((r) => r[0] === "L0" && r[1] === "W0").map((r) => r[3]);
    const cell = pivot.pivot.rows.find((r) => r.dims[0] === "L0").cells.W0[0];
    approx(cell, l0w0.reduce((a, b) => a + b, 0) / l0w0.length);

    const fields3 = [
      { key: "lot", label: "Lot", type: "category" },
      { key: "wafer", label: "Wafer", type: "category" },
      { key: "step", label: "Step", type: "category" },
      { key: "temp", label: "Temp", type: "number" },
    ];
    const pivot3 = await duckSpecial({ id: meta.id, kind: "pivot", fields: fields3, filters: {} });
    assert.deepEqual(pivot3.pivot.row_dims, ["lot", "wafer"]);
    assert.equal(pivot3.pivot.col_dim, "step");
    const groups = pivot3.pivot.rows.filter((r) => r.kind === "group");
    const leaves = pivot3.pivot.rows.filter((r) => r.kind === "leaf");
    assert.equal(groups.length, 4);
    assert.equal(leaves.length, 12);
    const g0 = groups.find((r) => r.dims[0] === "L0");
    const g0temps = rows.filter((r) => r[0] === "L0").map((r) => r[3]);
    approx(g0.total[0], g0temps.reduce((a, b) => a + b, 0) / g0temps.length);
    assert.ok(leaves.every((r) => r.parentKey && r.level === 1));

    const splom = await duckSpecial({ id: meta.id, kind: "splom", fields, filters: {} });
    assert.equal(splom.records.length, 800);
    const parallel = await duckSpecial({ id: meta.id, kind: "parallel", fields, filters: {} });
    assert.equal(parallel.records.length, 400);
  }

  // 8b) 声明式计算列下推：前端 applyComputed ↔ DuckDB 侧 SQL 表达式一致
  {
    const recipe = {
      type: "bar", x: "lot", y: "expr:double", agg: "avg", topN: 20,
      computed: [{ key: "expr:double", label: "Temp×2", expr: "temp * 2" }],
    };
    const c = buildRecipeChart(table, recipe);
    const d = await chart(recipe);
    assert.equal(c.kind, "bar");
    assert.equal(d.rows.length, c.rows.length);
    for (const row of d.rows) {
      const got = c.rows.find((x) => x.label === row.label);
      assert.ok(got, `computed bar 缺少 ${row.label}`);
      approx(got.value, row.value);
    }
  }

  // 8c) 更多配方图：控制图 / XBar-R / I-MR / 晶圆图 / 小倍数 / 雷达 / 相关矩阵 / 组合图
  {
    const control = { type: "control", x: "lot", y: "temp", agg: "avg", topN: 20 };
    const cc = buildRecipeChart(table, control);
    const cd = await chart(control);
    assert.deepEqual(cd.labels, cc.labels);
    assert.deepEqual(cd.series, cc.series);
    approx(cd.center, cc.center); approx(cd.ucl, cc.ucl); approx(cd.lcl, cc.lcl);

    const xbar = { type: "xbar_r", x: "temp", y: "pressure", subgroupSize: 5 };
    const xc = buildRecipeChart(table, xbar);
    const xd = await chart(xbar);
    assert.deepEqual(xd.points, xc.points);
    assert.deepEqual(xd.ranges, xc.ranges);
    approx(xd.ucl, xc.ucl); approx(xd.lcl, xc.lcl); approx(xd.lclR, xc.lclR);

    const imr = { type: "imr", value: "temp" };
    const ic = buildRecipeChart(table, imr);
    const id = await chart(imr);
    assert.deepEqual(id.points, ic.points);
    approx(id.xbar, ic.xbar); approx(id.ucl, ic.ucl); approx(id.lcl, ic.lcl); approx(id.uclMr, ic.uclMr);

    const wafer = { type: "wafermap", x: "die_x", y: "die_y", value: "bin", colorMode: "bin", notchDeg: 90 };
    const wc = buildRecipeChart(table, wafer);
    const wd = await chart(wafer);
    assert.equal(wd.n, wc.n);
    assert.deepEqual(wd.cells.map((c) => JSON.stringify(c)).sort(), wc.cells.map((c) => JSON.stringify(c)).sort());

    const trellis = { type: "trellis", x: "die_x", y: "die_y", value: "bin", facetBy: "wafer", colorMode: "bin", notchDeg: 90, topN: 24 };
    const tc = buildRecipeChart(table, trellis);
    const td = await chart(trellis);
    assert.equal(td.items.length, tc.items.length);
    for (const it of td.items) {
      const got = tc.items.find((x) => x.label === it.label);
      assert.ok(got, `trellis 缺少 ${it.label}`);
      assert.equal(it.n, got.n);
      assert.deepEqual(it.cells.map((c) => JSON.stringify(c)).sort(), got.cells.map((c) => JSON.stringify(c)).sort());
    }

    const radar = { type: "radar", x: "lot", y: "temp", axes: ["temp", "pressure"], agg: "avg", seriesBy: "lot" };
    const rc = buildRecipeChart(table, radar);
    const rd = await chart(radar);
    assert.deepEqual(rd.axes.map((a) => a.key), rc.axes.map((a) => a.key));
    for (const s of rd.series) {
      const got = rc.series.find((x) => x.label === s.label);
      assert.ok(got, `radar 缺少 ${s.label}`);
      s.values.forEach((v, i) => approx(v, got.values[i]));
    }

    const corr = { type: "corrmatrix", x: "lot", y: "temp", axes: ["temp", "pressure"], method: "pearson" };
    const oc = buildRecipeChart(table, corr);
    const od = await chart(corr);
    assert.deepEqual(od.names, oc.names);
    oc.matrix.forEach((row, i) => row.forEach((v, j) => approx(od.matrix[i][j], v, 1e-5)));

    const combo = { type: "combination", x: "lot", y: "temp", barField: "temp", line: "pressure" };
    const co = buildRecipeChart(table, combo);
    const cd2 = await chart(combo);
    assert.deepEqual(cd2.data.map((r) => r.label), co.data.map((r) => r.label));
    co.data.forEach((r, i) => { approx(cd2.data[i].bar, r.bar); approx(cd2.data[i].line, r.line); });
  }

  // 8d) 散点误差范围字段下推
  {
    const scErr = { type: "scatter", x: "temp", y: "pressure", errorField: "temp", limit: 4000 };
    const c = buildRecipeChart(table, scErr);
    const d = await chart(scErr);
    assert.equal(d.points.length, c.points.length);
    assert.deepEqual(
      d.points.map((p) => `${p.x}|${p.error?.y}`).sort(),
      c.points.map((p) => `${p.x}|${p.error?.y}`).sort(),
    );
  }

  // 8e) 相关矩阵 Spearman / 偏相关 + 谱系图前后端一致
  {
    for (const recipe of [
      { type: "corrmatrix", x: "lot", y: "temp", axes: ["temp", "pressure", "yield"], method: "spearman" },
      { type: "corrmatrix", x: "lot", y: "temp", axes: ["temp", "pressure", "yield"], method: "pearson", mode: "partial" },
    ]) {
      const c = buildRecipeChart(table, recipe);
      const d = await chart(recipe);
      assert.deepEqual(d.names, c.names);
      c.matrix.forEach((row, i) => row.forEach((v, j) => approx(d.matrix[i][j], v, 1e-5)));
    }
    const gen = { type: "genealogy", x: "lot", y: "temp", unit: "lot", die: "wafer", lot: "lot", wafer: "wafer", topN: 20 };
    const c = buildRecipeChart(table, gen);
    const d = await chart(gen);
    assert.deepEqual(d.trunk, c.trunk);
    const norm = (g) => g.lanes.map((l) => ({ id: l.id, label: l.label, nodes: l.nodes.map((n) => n.id).sort() })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(norm(d), norm(c));
  }

  // 8f) 更多组件配置：GraphicalTable 聚合 + 透视表显式行列/度量
  {
    const gFields = [
      { key: "lot", label: "Lot", type: "category" },
      { key: "temp", label: "Temp", type: "number" },
      { key: "pressure", label: "Pressure", type: "number" },
    ];
    const gt = await duckSpecial({ id: meta.id, kind: "graphical", fields: gFields, filters: {} });
    assert.equal(gt.columns.length, 2);
    assert.equal(gt.records.length, 4);
    const l0 = gt.records.find((r) => r.__row === "L0");
    const l0temps = rows.filter((r) => r[0] === "L0").map((r) => r[3]);
    approx(l0.m0, l0temps.reduce((a, b) => a + b, 0) / l0temps.length);

    const pFields = [
      { key: "lot", label: "Lot", type: "category" },
      { key: "wafer", label: "Wafer", type: "category" },
      { key: "step", label: "Step", type: "category" },
      { key: "temp", label: "Temp", type: "number" },
    ];
    const pc = await duckSpecial({ id: meta.id, kind: "pivot", fields: pFields, filters: {}, config: { rowDims: ["wafer"], colDim: "lot", measure: null } });
    assert.deepEqual(pc.pivot.row_dims, ["wafer"]);
    assert.equal(pc.pivot.col_dim, "lot");
    assert.equal(pc.pivot.measures[0].agg, "count");
    assert.equal(pc.pivot.rows.length, 3);
    assert.equal(pc.pivot.rows[0].total[0], 800);
  }

  // 9) DuckDB 导出携带会话修改：只替换命中行，其余行保持不变
  {
    const out = path.join(dir, "edited.csv");
    const base = rows[0];
    const exported = await duckExportCsv({
      id: meta.id, filters: {}, path: out,
      edits: [{ base, changes: { temp: 199, step: "改后" } }],
    });
    assert.equal(exported.edits, 1);
    const lines = fs.readFileSync(out, "utf8").trim().split("\n");
    assert.equal(lines.length, rows.length + 1);
    assert.equal(lines[0], head.join(","));
    const first = lines[1].split(",");
    assert.equal(first[0], base[0]);
    assert.equal(first[2], "改后");
    assert.equal(first[3], "199");
    assert.equal(lines[2], rows[1].join(","), "未改动的行保持原值");
  }

  console.log("analytics parity: ok");
} finally {
  if (meta?.id) await closeDuckDataset(meta.id);
  fs.rmSync(dir, { recursive: true, force: true });
}
