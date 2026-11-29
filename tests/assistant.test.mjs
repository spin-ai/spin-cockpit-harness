#!/usr/bin/env node
/**
 * 配置助手（docs/arch/ARCH-assistant.md）：
 *   - 设置快照脱敏：密钥值不进 prompt、不进渲染层；
 *   - 模型输出解析（纯 JSON / 代码块 / 不是 JSON）；
 *   - 变更预览：未知键 / 密钥 / 类型 / 范围 / 重复；
 *   - 预览 → 应用 → 撤销走的是同一条 settings 写入路径（同一套校验 + 审计）。
 *
 * 不启动 Electron：`electron/assistant.mjs` 是纯函数；应用/撤销在这里用一个
 * 与主进程同语义的小 store 模拟，并静态检查主进程确实调了 actions.setSettings。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SECRET_KEYS, SETTINGS_CATALOG, destructiveChange, displayValue, envKeyNames,
  formatSettingsBrief, normalizeChangeValue, parseAssistantJSON, planChanges,
  settingsSnapshot, writableByAssistant,
} from "../electron/assistant.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mainSrc = fs.readFileSync(path.join(root, "electron", "main.mjs"), "utf8");

let checks = 0;
const check = (label, fn) => {
  try { fn(); checks += 1; } catch (err) {
    console.error(`✗ ${label}`);
    console.error(String(err?.message || err));
    process.exit(1);
  }
};

const SPEC = {
  theme: { kind: "enum", values: ["system", "light", "dark"] },
  chatFontSize: { kind: "number", min: 11, max: 16 },
  enterToSend: { kind: "boolean" },
  previewHomeUrl: { kind: "string", max: 500 },
  approvalPolicy: { kind: "enum", values: ["ask", "allow", "deny"] },
  previewPermissionSites: { kind: "string", max: 20000 },
  previewIgnoreCertErrors: { kind: "boolean" },
  dshEnv: { kind: "string", max: 4000 },
};

check("快照：密钥只显示已配置 / 未配置，明文不出主进程", () => {
  const snapshot = settingsSnapshot({
    theme: "dark",
    chatFontSize: 13,
    dshEnv: "ARK_API_KEY=sk-live-abcdef1234567890\nDEEPSEEK_API_KEY=sk-other-999888777",
    imTelegramToken: "123456:AAH-secret",
  });
  const serialized = JSON.stringify(snapshot);
  assert.ok(!serialized.includes("sk-live-abcdef"), "dshEnv 的值不能出现在快照里");
  assert.ok(!serialized.includes("sk-other-999"), "第二个密钥也不能出现");
  assert.ok(!serialized.includes("AAH-secret"), "Telegram token 不能出现");
  const env = snapshot.find((item) => item.key === "dshEnv");
  assert.equal(env.value, "已配置（ARK_API_KEY / DEEPSEEK_API_KEY）", "只列变量名");
  const tg = snapshot.find((item) => item.key === "imTelegramToken");
  assert.equal(tg.value, "已配置");
  const theme = snapshot.find((item) => item.key === "theme");
  assert.equal(theme.value, "dark");
});

check("快照：没配密钥显示未配置（不猜）", () => {
  const snapshot = settingsSnapshot({ dshEnv: "", imFeishuAppSecret: "" });
  assert.equal(snapshot.find((item) => item.key === "dshEnv").value, "未配置");
  assert.equal(snapshot.find((item) => item.key === "imFeishuAppSecret").value, "未配置");
});

check("envKeyNames：只取变量名，注释和空行跳过", () => {
  assert.deepEqual(envKeyNames("# 注释\n A=1\nexport B = 2\nnot a line\nC=3"), ["A", "B", "C"]);
});

check("brief：按分区、带 key 与生效时机", () => {
  const brief = formatSettingsBrief(settingsSnapshot({ theme: "dark" }));
  assert.ok(brief.includes("[外观]"));
  assert.ok(brief.includes("主题 · theme = dark"));
  assert.ok(brief.includes("密钥·只读"), "密钥项要标出来，模型才知道不能改");
});

check("parseAssistantJSON：纯 JSON / 代码块 / 不是 JSON", () => {
  const plain = parseAssistantJSON('{"answer":"在哪改","changes":[{"key":"theme","value":"dark","reason":"暗一点"}]}');
  assert.equal(plain.answer, "在哪改");
  assert.equal(plain.changes[0].key, "theme");
  const fenced = parseAssistantJSON('好的：\n```json\n{"answer":"改好了","changes":[]}\n```');
  assert.equal(fenced.answer, "改好了");
  assert.deepEqual(fenced.changes, []);
  const prose = parseAssistantJSON("设置 → 外观 → 主题，现在是 system。");
  assert.equal(prose.answer, "设置 → 外观 → 主题，现在是 system。");
  assert.deepEqual(prose.changes, [], "不是 JSON 时不假装有变更");
  const junk = parseAssistantJSON("");
  assert.deepEqual(junk, { answer: "", changes: [] });
});

check("normalizeChangeValue：枚举 / 数字夹取 / 布尔 / 字符串", () => {
  assert.deepEqual(normalizeChangeValue(SPEC.theme, "dark"), { ok: true, value: "dark" });
  assert.equal(normalizeChangeValue(SPEC.theme, "purple").ok, false);
  assert.deepEqual(normalizeChangeValue(SPEC.chatFontSize, 99), { ok: true, value: 16, note: "已夹到允许范围 11–16" });
  assert.equal(normalizeChangeValue(SPEC.chatFontSize, "大").ok, false);
  assert.deepEqual(normalizeChangeValue(SPEC.enterToSend, "关"), { ok: true, value: false });
  assert.deepEqual(normalizeChangeValue(SPEC.previewHomeUrl, "http://localhost:3000/"), { ok: true, value: "http://localhost:3000/" });
  assert.equal(normalizeChangeValue(undefined, 1).ok, false);
});

check("planChanges：只收能改的、只算真的变了的", () => {
  const plan = planChanges({
    current: { theme: "system", chatFontSize: 13, approvalPolicy: "ask", dshEnv: "ARK_API_KEY=x", previewPermissionSites: '{"a":["media"]}' },
    changes: [
      { key: "theme", value: "dark", reason: "夜里看" },
      { key: "chatFontSize", value: 13 },            // 没变：不生成变更行
      { key: "dshEnv", value: "ARK_API_KEY=y" },     // 密钥：拒
      { key: "nonsense", value: 1 },                 // 未知：拒
      { key: "chatFontSize", value: 15 },            // 重复键：第一条说了算
      { key: "approvalPolicy", value: "allow" },     // 放宽边界
      { key: "previewPermissionSites", value: "" },  // 清空站点授权
      { key: "enterToSend", value: "maybe" },        // 类型不合法
    ],
    spec: SPEC,
  });
  assert.deepEqual(Object.keys(plan.patch).sort(), ["approvalPolicy", "previewPermissionSites", "theme"]);
  assert.equal(plan.patch.theme, "dark");
  assert.equal(plan.rows.find((row) => row.key === "theme").from, "system");
  assert.equal(plan.rows.find((row) => row.key === "theme").to, "dark");
  assert.equal(plan.rows.find((row) => row.key === "theme").reason, "夜里看");
  assert.ok(plan.blocked.some((line) => line.includes("dshEnv") && line.includes("密钥")), "密钥类要拒绝");
  assert.ok(plan.blocked.some((line) => line.includes("nonsense")), "未知键要拒绝");
  assert.ok(plan.blocked.some((line) => line.includes("enterToSend")), "非法值要拒绝");
  assert.ok(plan.notes.some((line) => line.includes("已经是这个值")), "同值不生成变更");
  assert.ok(plan.notes.some((line) => line.includes("重复出现")), "重复键只保留第一条");
  assert.equal(plan.destructive, true);
  assert.equal(plan.rows.find((row) => row.key === "approvalPolicy").danger, true);
  assert.equal(plan.rows.find((row) => row.key === "theme").danger, false);
});

check("destructiveChange：放宽边界的那几种", () => {
  assert.equal(destructiveChange("approvalPolicy", "allow", "ask"), true);
  assert.equal(destructiveChange("approvalPolicy", "deny", "ask"), false);
  assert.equal(destructiveChange("previewIgnoreCertErrors", true, false), true);
  assert.equal(destructiveChange("previewPermissionSites", "", '{"a":["media"]}'), true);
  assert.equal(destructiveChange("previewPermissionSites", '{"a":["media"]}', ""), false);
  assert.equal(destructiveChange("theme", "dark", "system"), false);
});

check("writableByAssistant：密钥 / 内部字段 / 未知键都不可写", () => {
  assert.equal(writableByAssistant("theme"), true);
  for (const key of SECRET_KEYS) assert.equal(writableByAssistant(key), false, `${key} 不可写`);
  const internal = SETTINGS_CATALOG.filter((entry) => entry.internal).map((entry) => entry.key);
  assert.ok(internal.length > 0, "目录里应至少有一个内部字段");
  for (const key of internal) assert.equal(writableByAssistant(key), false, `${key} 不可写`);
  assert.equal(writableByAssistant("no-such-key"), false);
});

check("displayValue：布尔 / 空值 / 长文本", () => {
  assert.equal(displayValue("enterToSend", true), "开");
  assert.equal(displayValue("enterToSend", false), "关");
  assert.equal(displayValue("previewHomeUrl", ""), "（空）");
  assert.equal(displayValue("unknown-key", "x".repeat(200)).length, 161);
});

/* ── 预览 → 应用 → 撤销 ─────────────────────────────────────────────
 * 用一个和主进程同语义的小 store：setSettings = sanitize + merge + addEvent。
 * 断言三件事：apply 之后值变了且写了审计；undo 之后回到原值且也写了审计；
 * 主进程的 assistantApply / assistantUndo 确实调用 actions.setSettings（不是自己 persist）。 */
check("预览 → 应用 → 撤销（端到端语义）", () => {
  const original = { theme: "system", chatFontSize: 13, approvalPolicy: "ask", previewPermissionSites: "" };
  const store = {
    settings: { ...original },
    events: [],
    addEvent(type, text) { this.events.push({ type, text }); },
    setSettings(patch) {
      const next = {};
      for (const [key, value] of Object.entries(patch)) {
        if (!SPEC[key]) continue;
        const norm = normalizeChangeValue(SPEC[key], value);
        if (!norm.ok) throw new Error(`${key}: ${norm.error}`);
        next[key] = norm.value;
      }
      this.settings = { ...this.settings, ...next };
      this.addEvent("settings.changed", `settings.changed ${Object.keys(next).join(",")}`);
      return this.settings;
    },
  };

  // 1) 预览：模型的提议 → diff 行 + patch，此时一个字节都还没落盘
  const answer = '{"answer":"主题和字号都能改。","changes":[{"key":"theme","value":"dark","reason":"夜里看"},{"key":"chatFontSize","value":15}]}';
  const parsed = parseAssistantJSON(answer);
  const plan = planChanges({ current: store.settings, changes: parsed.changes, spec: SPEC });
  assert.equal(plan.rows.length, 2);
  assert.deepEqual(store.settings, original, "预览不落盘");
  assert.equal(store.events.length, 0);

  // 2) 应用：走 setSettings（同一套校验 + 审计），并记住撤销所需的前值
  const previous = {};
  for (const key of Object.keys(plan.patch)) previous[key] = store.settings[key];
  store.setSettings(plan.patch);
  assert.equal(store.settings.theme, "dark");
  assert.equal(store.settings.chatFontSize, 15);
  assert.ok(store.events.some((event) => event.type === "settings.changed" && event.text.includes("theme")), "应用要进 settings.changed 审计");

  // 3) 撤销：把前值原路写回
  store.setSettings(previous);
  assert.deepEqual(store.settings, original, "撤销后回到应用前");
  assert.equal(store.events.filter((event) => event.type === "settings.changed").length, 2, "撤销也要有审计");

  // 4) 第二次撤销不能把「已经撤销」的值再写一遍（主进程用 used 标记）
  assert.match(mainSrc, /if \(record\.used\) return \{ ok: false/);
});

check("主进程：应用 / 撤销走 actions.setSettings，且密钥写不进去", () => {
  const applyBlock = mainSrc.slice(mainSrc.indexOf("assistantApply:"), mainSrc.indexOf("assistantUndo:"));
  assert.ok(applyBlock.includes("actions.setSettings(clean)"), "应用必须走现有 settings 写入路径");
  assert.ok(applyBlock.includes("writableByAssistant(key)"), "应用前要再拦一次密钥");
  assert.ok(applyBlock.includes('confirm !== true'), "放宽边界的变更必须二次确认");
  const undoBlock = mainSrc.slice(mainSrc.indexOf("assistantUndo:"), mainSrc.indexOf("terminalTakeControl:"));
  assert.ok(undoBlock.includes("actions.setSettings(record.previous)"), "撤销也走同一条写入路径");
  assert.ok(!/store\.persist\(\)/.test(applyBlock + undoBlock), "助手不自己 persist");
});

check("目录覆盖 SETTINGS_SPEC 的每一个键（防漂移）", () => {
  const start = mainSrc.indexOf("const SETTINGS_SPEC = {");
  const end = mainSrc.indexOf("\n};", start);
  assert.ok(start > 0 && end > start, "找不到 SETTINGS_SPEC");
  const keys = [...mainSrc.slice(start, end).matchAll(/^\s{2}([A-Za-z_][A-Za-z0-9_]*):\s*\{/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 40, `SETTINGS_SPEC 键数量异常：${keys.length}`);
  const known = new Set(SETTINGS_CATALOG.map((entry) => entry.key));
  const missing = keys.filter((key) => !known.has(key));
  assert.deepEqual(missing, [], `设置清单缺少：${missing.join(", ")}`);
  const extra = [...known].filter((key) => !keys.includes(key));
  assert.deepEqual(extra, [], `清单里多出 SETTINGS_SPEC 没有的键：${extra.join(", ")}`);
});

console.log(`assistant: ${checks} 组断言通过`);
