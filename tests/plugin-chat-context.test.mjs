/**
 * 插件在 Chat 里的多来源上下文自检。
 *
 *   npm test -- plugin-chat-context
 *
 * 锁两件事：
 *   1) 不同插件的上下文可以同时进同一条 prompt，各自成段、互不覆盖；
 *   2) 单个上下文的既有格式不变（DOM / plugin 都保留 payload / 截图 / 来源）。
 */
import assert from "node:assert/strict";
import { formatContext } from "../electron/ui-context.mjs";

const analytics = {
  kind: "plugin-element", pluginId: "ai.cockpit.analytics", viewId: "analytics",
  label: "柱状图 · W01", text: "W01 yield 87.82", payload: { row: "W01", value: 87.82 },
  url: "plugin://ai.cockpit.analytics/", selector: "图表分析 · 柱状图 · W01", tag: "plugin", outerHTML: "",
};
const stdf = {
  kind: "plugin-element", pluginId: "ai.cockpit.stdf", viewId: "stdf",
  label: "DUT", text: "LOT-A7K24", payload: { lot: "LOT-A7K24", yieldPct: 88.98 },
  url: "plugin://ai.cockpit.stdf/", selector: "STDF 分析 · DUT", tag: "plugin", outerHTML: "",
};
const dom = {
  kind: "dom-element", url: "http://localhost:5173/", selector: "button.primary", tag: "button",
  text: "保存", outerHTML: "<button>保存</button>",
};

const all = formatContext([analytics, stdf, dom], "standard");
assert.ok(all.indexOf("ai.cockpit.analytics") < all.indexOf("ai.cockpit.stdf"), "两个插件都保留且顺序稳定");
assert.ok(all.includes("<plugin-context plugin=\"ai.cockpit.analytics\""), "analytics 上下文保留");
assert.ok(all.includes("<plugin-context plugin=\"ai.cockpit.stdf\""), "stdf 上下文保留");
assert.ok(all.includes("LOT-A7K24") && all.includes("87.82"), "payload / 文本都进 prompt");
assert.ok(all.includes("<ui-context "), "DOM 上下文同样保留");
assert.equal(formatContext([], "standard"), "", "空数组不产生空块");
assert.equal(formatContext(null), "", "空值安全");

console.log("plugin chat context: ok");
