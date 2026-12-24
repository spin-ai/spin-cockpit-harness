#!/usr/bin/env node
/**
 * SheetTable 跨页编辑覆盖层自检：修改按 rowKey+colKey 保存，翻页/排序/换独立行对象后仍能命中；
 * 撤销/重做走逆批次，不要求目标行仍在当前页。
 */
import assert from "node:assert/strict";
import { applySheetOverlay, invertSheetChanges, sheetCellKey } from "../src/analytics/chartkit/sheetOverlay.ts";

const keyOf = (row, i) => String(row.__src ?? i);

// 第 1 页改 L1 的 temp（原始 180 → 185）
const page1 = [{ __src: 0, temp: 180 }, { __src: 1, temp: 181 }, { __src: 4, temp: 184 }];
const overrides = new Map([[sheetCellKey("1", "temp"), 185], [sheetCellKey("0", "lot"), null]]);
const shown1 = applySheetOverlay(page1, keyOf, overrides);
assert.equal(shown1[0].temp, 180, "未改单元格保持原值");
assert.equal(shown1[0].lot, null, "可覆盖为 null");
assert.equal(shown1[1].temp, 185);
assert.notEqual(shown1[1], page1[1], "只克隆被改过的行");
assert.equal(shown1[2], page1[2], "未改行保持同一引用");

// 翻到第 2 页：新行的覆盖层不串到别的行
const page2 = [{ __src: 2, temp: 182 }, { __src: 3, temp: 183 }];
const shown2 = applySheetOverlay(page2, keyOf, overrides);
assert.equal(shown2[0].temp, 182);
assert.equal(shown2[1].temp, 183);
assert.equal(shown2[0], page2[0]);

// 再翻回第 1 页（行对象是重新查出来的）：修改仍然在
const page1Again = [{ __src: 0, temp: 180 }, { __src: 1, temp: 181 }, { __src: 4, temp: 184 }];
const shownAgain = applySheetOverlay(page1Again, keyOf, overrides);
assert.equal(shownAgain[1].temp, 185);
assert.equal(shownAgain[0].lot, null);

// 撤销批次：跨页时直接按 key 回退（before/after 互换）
const batch = [{ key: "1", col: "temp", before: 181, after: 185 }];
const inverse = invertSheetChanges(batch);
assert.deepEqual(inverse, [{ key: "1", col: "temp", before: 185, after: 181 }]);
overrides.set(sheetCellKey(inverse[0].key, inverse[0].col), inverse[0].after);
const undone = applySheetOverlay(page1Again, keyOf, overrides);
assert.equal(undone[1].temp, 181, "撤销在另一页也生效");

console.log("SheetTable overlay: ok");
