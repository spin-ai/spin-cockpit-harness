#!/usr/bin/env node
/**
 * 快捷键表 ↔ 处理处：双向核对。
 *
 * 规则：`src/shortcuts.ts` 是唯一来源。加一条定义就必须有处理处；
 * 处理处写了表里没有的 id 也算失败（说明有人还在各自 if 链里加键）。
 * 另外查同一 scope 内同平台撞键、绑定写法合法、设置页由表生成。
 *
 * 为什么不 import TS：这个脚本要在 `npm run verify:*` 里独立跑，
 * 只读源码文本就够了；匹配器本身的行为由 `tests/shortcuts.test.mjs` 守。
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const checks = [];
const check = (ok, label) => { checks.push({ ok, label }); if (!ok) process.exitCode = 1; };

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx|mjs)$/.test(entry.name)) out.push(rel);
  }
  return out;
};

const registrySrc = read("src/shortcuts.ts");
const quoted = (list) => list.match(/"[^"]*"/g)?.map((s) => s.slice(1, -1)) ?? [];
const entries = registrySrc.split("\n")
  .map((line) => {
    // 绑定里会出现 `"mod+shift+]"` 这种带括号的字符串，所以按字段边界切，不按方括号配对
    const id = line.match(/^\s*\{ id: "([^"]+)"/)?.[1];
    const label = line.match(/label: "([^"]*)"/)?.[1];
    const scope = line.match(/scope: "([^"]+)"/)?.[1];
    const darwin = line.match(/darwin: \[(.*?)\],\s*other:/)?.[1];
    const other = line.match(/other: \[(.*?)\]\s*[,}]/)?.[1];
    if (!id || label === undefined || !scope || darwin === undefined || other === undefined) return null;
    return { id, label, scope, darwin: quoted(darwin), other: quoted(other) };
  })
  .filter(Boolean);

check(entries.length >= 40, `shortcuts.ts · 解析到 ${entries.length} 条定义`);
check(new Set(entries.map((e) => e.id)).size === entries.length, "shortcuts.ts · id 不重复");
check(entries.every((e) => e.label.trim()), "shortcuts.ts · 每条都有说明");

// 绑定写法：token 白名单（和 src/shortcuts.ts 的 parseBinding 对齐）
const TOKENS = new Set([
  "mod", "meta", "ctrl", "alt", "shift",
  "enter", "esc", "tab", "backspace", "delete", "space",
  "arrowleft", "arrowright", "arrowup", "arrowdown",
  "=", "-", "[", "]", ",", "/", "*", "plus", "minus",
  ..."abcdefghijklmnopqrstuvwxyz", ..."0123456789",
]);
const badTokens = [];
for (const e of entries) {
  for (const binding of [...e.darwin, ...e.other]) {
    const tokens = binding.split("+");
    if (!tokens.length || tokens.some((t) => !TOKENS.has(t))) badTokens.push(`${e.id}:${binding}`);
  }
}
check(badTokens.length === 0, `绑定写法合法${badTokens.length ? "：" + badTokens.slice(0, 6).join("、") : ""}`);

// 同一 scope + 平台不许撞键（⌘F 在终端 / 对话 / 预览各管一摊，允许）
const collisions = [];
for (const platform of ["darwin", "other"]) {
  const seen = new Map();
  for (const e of entries) {
    for (const binding of e[platform]) {
      const key = `${e.scope}·${binding}`;
      if (seen.has(key)) collisions.push(`${platform} ${key}（${seen.get(key)} / ${e.id}）`);
      else seen.set(key, e.id);
    }
  }
}
check(collisions.length === 0, `同一区域不撞键${collisions.length ? "：" + collisions.join("；") : ""}`);

// 处理处：matchShortcut / matchedBinding / matchShortcutDigit 的第二个字面量参数
const files = walk("src").filter((f) => f !== "src/shortcuts.ts");
const handled = new Map();
const CALL = /(?:matchShortcut|matchedBinding|matchShortcutDigit)\(\s*[^,]+,\s*"([^"]+)"/g;
for (const file of files) {
  const body = read(file);
  for (const m of body.matchAll(CALL)) handled.set(m[1], `${handled.get(m[1]) ? `${handled.get(m[1])}、` : ""}${file}`);
}
const ids = new Set(entries.map((e) => e.id));
const unhandled = entries.filter((e) => !handled.has(e.id) && e.scope !== "global").map((e) => e.id);
check(unhandled.length === 0, `每条定义都有处理处${unhandled.length ? "：" + unhandled.join("、") : ""}`);
const unknown = [...handled.keys()].filter((id) => !ids.has(id));
check(unknown.length === 0, `处理处没有表外的 id${unknown.length ? "：" + unknown.map((id) => `${id}(${handled.get(id)})`).join("、") : ""}`);

// 系统级那条在主进程注册：锚点注释 + 加速键都要在
const mainSrc = read("electron/main.mjs");
check(mainSrc.includes("app.quickCapture"), "electron/main.mjs · 全局键标注了 app.quickCapture");
const capture = entries.find((e) => e.id === "global.quickCapture");
const accelerator = mainSrc.match(/globalShortcut\.register\((?:process\.platform === "darwin" \? )?"([^"]+)"/)?.[1] ?? "";
const acceleratorDarwin = accelerator ? accelerator.replace(/^Control\+Alt\+Command\+/, "ctrl+alt+mod+").toLowerCase() : "";
check(capture ? acceleratorDarwin === capture.darwin[0] : false,
  `electron/main.mjs · 全局加速键与表一致（${accelerator || "未找到"} vs ${capture?.darwin[0] || "—"}）`);

// 设置页由表生成，不许再手抄一份
const settingsSrc = read("src/components/Settings.tsx");
check(/import \{[^}]*shortcutRows[^}]*\} from "\.\.\/shortcuts"/.test(settingsSrc), "Settings.tsx · 从 shortcuts.ts 取清单");
check(!/const SHORTCUTS = \[/.test(settingsSrc), "Settings.tsx · 不再手抄快捷键数组");

// 编译期/运行期入口都要在：模块被 App 引用，测试覆盖匹配器
check(read("src/App.tsx").includes('from "./shortcuts"'), "App.tsx · 使用快捷键表");
check(fs.existsSync(path.join(root, "tests/shortcuts.test.mjs")), "tests/shortcuts.test.mjs 存在");

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.label}`);
console.log(failed.length
  ? `\nverify:shortcuts · ${failed.length} 项失败`
  : `\nverify:shortcuts · ${entries.length} 条定义 / ${handled.size} 处处理`);
