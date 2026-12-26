#!/usr/bin/env node
/**
 * 快捷键表与匹配器：`src/shortcuts.ts` 是唯一来源，这里守它两件事：
 * 1. 表本身自洽（id 唯一、绑定能解析、同一 scope 内不撞键）；
 * 2. 匹配器按平台/修饰键/符号键/序号键都对，别为了「优雅」把终端和输入框搞坏。
 *
 * 直接 import 源文件：Node ≥ 23.6 / 22.18 原生剥离类型（本仓库 engines 与 CI 都是 Node ≥ 24），
 * 不另起一套构建，也就不会出现「测试跑的是旧编译产物」。
 */
import assert from "node:assert/strict";
const mod = await import("../src/shortcuts.ts").catch((err) => {
  console.error(`需要 Node ≥ 23.6（原生类型剥离）才能直接跑 .ts：${err.message}`);
  process.exit(1);
});
const {
  SHORTCUTS, parseBinding, matchShortcut, matchedBinding, matchShortcutDigit,
  shortcutKeys, shortcutRows, shortcutDef, isEditingTarget, keyHint,
} = mod;

/** 假键盘事件：只带匹配器会读的字段 */
const ev = (init) => ({
  key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
  ...init,
});

// ── 表本身 ──────────────────────────────────────────────────────
const ids = SHORTCUTS.map((d) => d.id);
assert.equal(new Set(ids).size, ids.length, "id 不得重复");
assert.ok(ids.length >= 40, `快捷键条数不该缩水（现在 ${ids.length}）`);

const VALID_TOKENS = new Set([
  "mod", "meta", "ctrl", "alt", "shift",
  "enter", "esc", "tab", "backspace", "delete", "space",
  "arrowleft", "arrowright", "arrowup", "arrowdown",
  "=", "-", "[", "]", ",", "/", "*", "plus", "minus",
  ..."abcdefghijklmnopqrstuvwxyz", ..."0123456789",
]);
for (const def of SHORTCUTS) {
  for (const binding of [...def.darwin, ...def.other]) {
    const tokens = binding.split("+");
    assert.ok(tokens.length > 0 && tokens.every((t) => VALID_TOKENS.has(t)), `${def.id} 的绑定有未知 token：${binding}`);
    const parsed = parseBinding(binding);
    assert.ok(parsed.key, `${def.id} 的绑定缺主键：${binding}`);
  }
  assert.ok(def.label && def.label.trim(), `${def.id} 缺说明`);
}

// 同一个 scope 内同一平台不许撞键（⌘F 在终端 / 对话 / 预览里各管一摊，是允许的）
for (const mac of [true, false]) {
  const seen = new Map();
  for (const def of SHORTCUTS) {
    for (const binding of (mac ? def.darwin : def.other)) {
      const key = `${def.scope}·${binding}`;
      assert.ok(!seen.has(key), `${mac ? "macOS" : "其他平台"} ${key} 撞车：${seen.get(key)} / ${def.id}`);
      seen.set(key, def.id);
    }
  }
}

// ── 匹配器 ──────────────────────────────────────────────────────
// macOS：⌘K 命中，⌃K 不命中
assert.ok(matchShortcut(ev({ key: "k", code: "KeyK", metaKey: true }), "app.palette", true), "mac ⌘K");
assert.ok(!matchShortcut(ev({ key: "k", code: "KeyK", ctrlKey: true }), "app.palette", true), "mac ⌃K 不是面板");
// 修饰键严格：⌘⇧K 不命中面板（原来是「没写 shift 也算」，会把清屏 / 快速记录一起吞掉）
assert.ok(!matchShortcut(ev({ key: "K", code: "KeyK", metaKey: true, shiftKey: true }), "app.palette", true), "mac ⌘⇧K 不是面板");
// 其他平台：mod 折成 Ctrl
assert.ok(matchShortcut(ev({ key: "k", code: "KeyK", ctrlKey: true }), "app.palette", false), "win ⌃K");
assert.ok(!matchShortcut(ev({ key: "k", code: "KeyK", metaKey: true }), "app.palette", false), "win ⊞K 不是面板");

// 符号键：⌘+ 实际按的是 ⇧=，绑定 mod+= 要认
assert.ok(matchShortcut(ev({ key: "+", code: "Equal", metaKey: true, shiftKey: true }), "app.zoomIn", true), "mac ⌘+");
assert.ok(matchShortcut(ev({ key: "=", code: "Equal", metaKey: true }), "app.zoomIn", true), "mac ⌘=");
assert.ok(matchShortcut(ev({ key: "_", code: "Minus", metaKey: true, shiftKey: true }), "app.zoomOut", true), "mac ⌘_");
assert.ok(matchShortcut(ev({ key: "0", code: "Digit0", metaKey: true }), "app.zoomReset", true), "mac ⌘0");

// 方向键：同一个 id 的多条绑定要能分辨命中了哪一条
assert.equal(matchedBinding(ev({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true, altKey: true }), "terminal.focusPane", true), "mod+alt+arrowleft");
assert.ok(!matchShortcut(ev({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true }), "terminal.focusPane", true), "少了 ⌥ 不算切窗格");

// 括号：⇧[ 的 key 是 `{`，靠 code 兜住
assert.ok(matchShortcut(ev({ key: "{", code: "BracketLeft", metaKey: true, shiftKey: true }), "terminal.cycleTabBracket", true), "mac ⌘⇧[");
assert.ok(!matchShortcut(ev({ key: "[", code: "BracketLeft", metaKey: true, shiftKey: true }), "terminal.cycleTab", true), "⌘⇧[ 不是 ⌃Tab");

// 序号键
assert.equal(matchShortcutDigit(ev({ key: "3", code: "Digit3", metaKey: true }), "app.projectByIndex", true), 3);
assert.ok(!matchShortcutDigit(ev({ key: "3", code: "Digit3", metaKey: true, shiftKey: true }), "app.projectByIndex", true), "⌘⇧3 是切标签，不是切项目");
assert.equal(matchShortcutDigit(ev({ key: "#", code: "Digit3", metaKey: true, shiftKey: true }), "terminal.tabByIndex", true), 3);
assert.equal(matchShortcutDigit(ev({ key: "1", code: "Numpad1", metaKey: true }), "app.projectByIndex", true), 1);

// 单键：j / k 只在没有修饰键时算
assert.ok(matchShortcut(ev({ key: "j", code: "KeyJ" }), "app.threadNext", true), "j");
assert.ok(!matchShortcut(ev({ key: "j", code: "KeyJ", metaKey: true }), "app.threadNext", true), "⌘J 是对话标签");

// 终端在 Windows/Linux 上的替代组合
assert.ok(matchShortcut(ev({ key: "t", code: "KeyT", ctrlKey: true, shiftKey: true }), "terminal.newTab", false), "win ⌃⇧T 新标签");
assert.equal(matchedBinding(ev({ key: "t", code: "KeyT", ctrlKey: true, shiftKey: true }), "app.newTerminal", false), "ctrl+shift+t");
// 快速记录不再占 ⌘⇧K（那是终端清屏，也是全局键，会抢别的应用）
assert.ok(matchShortcut(ev({ key: "K", code: "KeyK", metaKey: true, shiftKey: true }), "terminal.clear", true), "mac ⌘⇧K 清屏");
assert.ok(!matchShortcut(ev({ key: "k", code: "KeyK", metaKey: true, shiftKey: true }), "global.quickCapture", true), "mac ⌘⇧K 不再是快速记录");
assert.ok(matchShortcut(ev({ key: "k", code: "KeyK", metaKey: true, ctrlKey: true, altKey: true }), "global.quickCapture", true), "mac ⌃⌥⌘K 快速记录");

// 预览前进后退：⌘[ / ⌘] 与 ⇧ 复合的切标签区分开；非 macOS 用 Alt+方向
assert.ok(matchShortcut(ev({ key: "[", code: "BracketLeft", metaKey: true }), "preview.back", true), "mac ⌘[");
assert.ok(!matchShortcut(ev({ key: "{", code: "BracketLeft", metaKey: true, shiftKey: true }), "preview.back", true), "⌘⇧[ 是切标签，不是后退");
assert.equal(matchedBinding(ev({ key: "ArrowLeft", code: "ArrowLeft", altKey: true }), "preview.back", false), "alt+arrowleft");
assert.equal(matchedBinding(ev({ key: "ArrowRight", code: "ArrowRight", altKey: true }), "preview.forward", false), "alt+arrowright");

// ── 键帽 ────────────────────────────────────────────────────────
assert.equal(shortcutKeys(shortcutDef("terminal.focusPane"), true), "⌘ ⌥ ←→↑↓");
assert.equal(shortcutKeys(shortcutDef("app.zoomIn"), true), "⌘ +");
assert.equal(shortcutKeys(shortcutDef("app.reopenTab"), true), "⌘ ⇧ T");
assert.equal(shortcutKeys(shortcutDef("app.reopenTab"), false), "Ctrl+Alt+T");
assert.equal(shortcutKeys(shortcutDef("app.projectByIndex"), true), "⌘ 1…9");
assert.equal(shortcutKeys(shortcutDef("terminal.paste"), true), "", "macOS 没有替代粘贴键");
assert.equal(keyHint("app.reopenTab"), shortcutKeys(shortcutDef("app.reopenTab")), "keyHint 跟随当前平台的键帽（macOS ⌘ ⇧ T / 其它 Ctrl+Alt+T）");

assert.equal(keyHint("no.such.id"), "");
const groups = shortcutRows(true);
assert.ok(groups.some((g) => g.scope === "terminal") && groups.some((g) => g.scope === "app"));
assert.ok(groups.every((g) => g.rows.length > 0), "空分组不该出现");

// ── 输入中不抢键 ────────────────────────────────────────────────
const fakeEl = (tagName, { contenteditable = false, xterm = false } = {}) => ({
  tagName,
  classList: { contains: (c) => xterm && c === "xterm-helper-textarea" },
  closest: (sel) => (contenteditable && sel.includes("contenteditable") ? {} : null),
});
assert.equal(isEditingTarget(fakeEl("INPUT")), true);
assert.equal(isEditingTarget(fakeEl("TEXTAREA")), true);
assert.equal(isEditingTarget(fakeEl("DIV", { contenteditable: true })), true);
assert.equal(isEditingTarget(fakeEl("TEXTAREA", { xterm: true })), false, "xterm 的 helper textarea 不算输入中");
assert.equal(isEditingTarget(fakeEl("DIV")), false);
assert.equal(isEditingTarget(null), false);

console.log(`✓ shortcuts · ${SHORTCUTS.length} 条定义 / ${groups.length} 组 / 匹配器与键帽均符合预期`);
