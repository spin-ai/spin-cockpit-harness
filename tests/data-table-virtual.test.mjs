#!/usr/bin/env node
/**
 * DataTable 超大表虚拟滚动几何自检：
 * 1000 万行不能再用「总高度 = 行数 × 行高」的 spacer（280M px 超过浏览器元素高度上限），
 * 必须走压缩滚动条，且首尾行 / 滚轮位置 / 原生滚动条位置要能互相映射。
 *
 *   npm test -- data-table-virtual
 */
import assert from "node:assert/strict";
import {
  MAX_VIRTUAL_PX,
  computeVirtualWindow,
  nativeTopFromVirtual,
  virtualTopFromNative,
} from "../src/analytics/chartkit/virtualScroll.ts";

const TOTAL = 10_000_000;
const ROW_H = 28;
const VIEWPORT = 360;
const OVERSCAN = 6;

// 1) 1000 万行：启用压缩滚动，DOM 内容高度封顶在安全范围
const top = computeVirtualWindow({ total: TOTAL, rowHeight: ROW_H, viewportH: VIEWPORT, virtualTop: 0, overscan: OVERSCAN });
assert.equal(top.scaled, true);
assert.equal(top.firstRow, 0);
assert.equal(top.vStart, 0);
assert.ok(top.topPad + (top.vEnd - top.vStart) * ROW_H + top.bottomPad <= MAX_VIRTUAL_PX + ROW_H, "DOM 高度应封顶");
assert.ok(top.vEnd - top.vStart < 64, "只渲染视口附近行");
assert.equal(top.nativeTop, 0);

// 2) 滚轮按虚拟像素逐行移动：中段只换窗口不跳页
const virtualTop = 123_456_789;
const mid = computeVirtualWindow({ total: TOTAL, rowHeight: ROW_H, viewportH: VIEWPORT, virtualTop, overscan: OVERSCAN });
assert.equal(mid.scaled, true);
assert.equal(mid.firstRow, Math.floor(virtualTop / ROW_H));
assert.ok(mid.vStart <= mid.firstRow && mid.firstRow < mid.vEnd);
assert.ok(mid.nativeTop <= MAX_VIRTUAL_PX);
const nextRow = computeVirtualWindow({ total: TOTAL, rowHeight: ROW_H, viewportH: VIEWPORT, virtualTop: virtualTop + ROW_H, overscan: OVERSCAN });
assert.equal(nextRow.firstRow, mid.firstRow + 1, "滚轮 1 行 = 虚拟位置 + 1 行高");

// 3) 拖到最底能到达最后一行（不会因为 CSS 高度上限卡在 ~1.2M 行）
const maxVirtualTop = (TOTAL - Math.ceil(VIEWPORT / ROW_H)) * ROW_H;
const bottom = computeVirtualWindow({ total: TOTAL, rowHeight: ROW_H, viewportH: VIEWPORT, virtualTop: maxVirtualTop, overscan: OVERSCAN });
assert.equal(bottom.scaled, true);
assert.equal(bottom.vEnd, TOTAL);
assert.equal(bottom.firstRow, TOTAL - Math.ceil(VIEWPORT / ROW_H));
assert.ok(bottom.nativeTop > 0);

// 4) 原生滚动条 ↔ 虚拟位置映射可往返（滚轮设置原生 scrollTop，拖拽再读回）
for (const frac of [0, 0.001, 0.25, 0.5, 0.999, 1]) {
  const vt = maxVirtualTop * frac;
  const native = nativeTopFromVirtual({ total: TOTAL, rowHeight: ROW_H, viewportH: VIEWPORT, virtualTop: vt });
  const back = virtualTopFromNative({ total: TOTAL, rowHeight: ROW_H, viewportH: VIEWPORT, nativeTop: native });
  assert.ok(Math.abs(back - vt) <= 1, `roundtrip ${frac}: ${back} vs ${vt}`);
  assert.ok(native <= MAX_VIRTUAL_PX);
}

// 5) 普通小表仍走精确像素路径（不改变现有行为）
const small = computeVirtualWindow({ total: 1000, rowHeight: ROW_H, viewportH: VIEWPORT, virtualTop: 2800, overscan: OVERSCAN });
assert.equal(small.scaled, false);
assert.equal(small.firstRow, 100);
assert.equal(small.vStart, 94);
assert.equal(small.topPad, 94 * ROW_H);
assert.equal(small.nativeTop, 2800);

console.log("DataTable virtual scroll: ok");
