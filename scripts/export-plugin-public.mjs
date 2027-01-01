#!/usr/bin/env node
/**
 * 从主程序源码提取「插件公开运行时」到 ../spin-cockpit-harness-plugin/plugin-public/。
 *
 * 产物：
 *   plugin-public/runtime/runtime.json      机器可读：ctx / host API / TUI actions / 权限 / 事件 / env / 限制
 *   plugin-public/runtime/runtime-api.md    人读运行时 API 表（由 runtime.json 生成）
 *   plugin-public/spec/manifest.schema.json manifest JSON Schema（与 electron/plugins/spec.mjs 同步）
 *
 * 用法：
 *   node scripts/export-plugin-public.mjs            # 写入
 *   node scripts/export-plugin-public.mjs --check    # 只校验是否与主程序一致（verify-plugins 用）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as viteBuild } from "vite";
import react from "@vitejs/plugin-react";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");

function pluginRepoRoot() {
  const link = path.join(root, "plugins");
  try { return path.dirname(fs.realpathSync(link)); } catch { return path.resolve(root, "..", "spin-cockpit-harness-plugin"); }
}
const publicRoot = path.join(pluginRepoRoot(), "plugin-public");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const spec = await import(pathToFileURL(path.join(root, "electron/plugins/spec.mjs")).href);

function extractCtxShape(source) {
  const start = source.indexOf("const ctx = {");
  const end = source.indexOf("function onMessage", start);
  const text = start >= 0 ? source.slice(start, end > start ? end : undefined) : "";
  const shape = {};
  const stack = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("//") || line.trim().startsWith("*")) continue;
    const indent = (line.match(/^\s*/) || [""])[0].length;
    if (indent <= 0) continue;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack.length ? stack[stack.length - 1].obj : shape;
    const inlineObjM = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*\{\s*([A-Za-z0-9_]+)\s*(?::|\()/);
    if (inlineObjM) {
      if (!(inlineObjM[1] in parent)) parent[inlineObjM[1]] = { [inlineObjM[2]]: null };
      continue;
    }
    const objM = line.match(/^\s*(?:get\s+)?([A-Za-z0-9_]+)\s*:\s*\{/);
    if (objM) {
      const next = {};
      parent[objM[1]] = next;
      stack.push({ indent, obj: next });
      continue;
    }
    const methodM = line.match(/^\s*(?:get\s+)?([A-Za-z0-9_]+)\s*(?::|\([^)]*\)\s*(?:=>|\{))/);
    const control = new Set(["return", "if", "else", "for", "while", "const", "let", "throw", "try", "catch"]);
    if (methodM && !control.has(methodM[1]) && !(methodM[1] in parent)) {
      parent[methodM[1]] = null;
    }
  }
  return shape;
}

function extractHostApi(source) {
  const methods = {};
  const re = /\bcase\s+"([^"]+)":/g;
  const hits = [...source.matchAll(re)].map((m) => ({ name: m[1], at: m.index, endLabel: m.index + m[0].length }));
  let pendingLabels = [];
  for (let i = 0; i < hits.length; i += 1) {
    const end = i + 1 < hits.length ? hits[i + 1].at : source.length;
    const block = source.slice(hits[i].at, end);
    const code = block.slice(hits[i].endLabel - hits[i].at).trim();
    pendingLabels.push(hits[i].name);
    if (!code) continue; // 空 case 落穿到下一分支，共享同一权限
    const perms = [...new Set([...block.matchAll(/permission\("([^"]+)"\)/g)].map((m) => m[1]))];
    for (const name of pendingLabels) methods[name] = { permissions: perms };
    pendingLabels = [];
  }
  return methods;
}

function extractTuiActions(source) {
  return [...new Set([...source.matchAll(/type\s*===\s*"([^"]+)"/g)].map((m) => m[1]))];
}

function extractAppActions(mainSource) {
  const start = mainSource.indexOf("const allowed = new Set([");
  if (start < 0) return [];
  const end = mainSource.indexOf("]);", start);
  const block = mainSource.slice(start, end > start ? end : start + 4000);
  return [...new Set([...block.matchAll(/"([a-zA-Z][A-Za-z0-9]+)"/g)].map((m) => m[1]))];
}

function extractChatEvents(mainSource) {
  const names = [...mainSource.matchAll(/emitChatEvent\("([^"]+)"/g)].map((m) => m[1]);
  const out = new Set();
  for (const n of names) out.add(n.startsWith("chat.") ? n : `chat.${n}`);
  out.add("chat.message.sent");
  out.add("chat.turn.started");
  out.add("chat.turn.completed");
  return [...out].sort();
}

const hostSource = read("electron/plugins/host.mjs");
const runtimeSource = read("electron/plugins/runtime.mjs");
const mainSource = read("electron/main.mjs");
const tuiSource = read("electron/tui-api.mjs");

const runtime = {
  specVersion: 1,
  apiVersion: spec.PLUGIN_API_VERSION,
  generatedFrom: {
    runtime: "electron/plugins/runtime.mjs",
    host: "electron/plugins/host.mjs",
    spec: "electron/plugins/spec.mjs",
    router: "electron/plugins/router.mjs",
    tuiApi: "electron/tui-api.mjs",
    main: "electron/main.mjs",
  },
  permissions: [...spec.KNOWN_PERMISSIONS].sort(),
  settingTypes: [...spec.SETTING_TYPES].sort(),
  viewLocations: [...spec.VIEW_LOCATIONS].sort(),
  patterns: Object.fromEntries(Object.entries(spec.PLUGIN_PATTERNS).map(([k, re]) => [k, re.source])),
  ctx: extractCtxShape(runtimeSource),
  hostApi: extractHostApi(hostSource),
  chatEvents: extractChatEvents(mainSource),
  tuiActions: extractTuiActions(tuiSource),
  appActions: extractAppActions(mainSource),
  cardStatuses: ["info", "running", "done", "failed"],
  cardActions: ["command", "openView", "pickFile", "paste", "openSettings"],
  routeRules: {
    pluginNamespace: "manifest.route -> commands common prefix -> slug (without cockpit-) -> id tail; dedupe with -2",
    slashCommand: "<route>.<local>; legacy id kept only when globally unique",
    view: "<route>.<viewId>",
    tool: "unique name unchanged; collision gets <route>__<name>",
    extensionCommand: "unique name unchanged; collision gets <route>:<name>",
    mcpServer: "unique name unchanged; collision gets <route>_<name>",
    skill: "unique name unchanged; duplicate gets <route>-<name> copy",
    cli: "always cockpit-<route>-<name> shim on PATH",
  },
  env: [
    { name: "COCKPIT_PLUGIN_ID", scope: "plugin utilityProcess", desc: "当前插件 id" },
    { name: "COCKPIT_PLUGIN_DIR", scope: "plugin utilityProcess", desc: "当前插件包目录绝对路径" },
    { name: "COCKPIT_PLUGIN_ROUTE", scope: "plugin utilityProcess", desc: "当前插件 route namespace" },
    { name: "COCKPIT_PLUGIN_BIN_DIR", scope: "plugin utilityProcess + pi", desc: "路由 CLI shim 目录（cockpit-<route>-<name>）" },
    { name: "COCKPIT_THREAD_ID", scope: "pi process", desc: "当前对话 thread id；extension 调 pluginCommand 时带上它" },
    { name: "COCKPIT_HARNESS_SOCKET", scope: "pi process + plugin", desc: "本机 core socket 路径（POST /action）" },
    { name: "COCKPIT_HARNESS_HOME", scope: "host/plugin", desc: "默认 socket 目录（~/.cockpit-harness）" },
  ],
  limits: {
    pluginRequestTimeoutMs: 30000,
    hostCommandTimeoutMs: 120000,
    activateTimeoutMs: 15000,
    maxCardActions: 6,
    maxCardFiles: 6,
    maxCardBodyChars: 8000,
    maxCardSummaryChars: 400,
    maxContextTextChars: 4000,
    maxPluginTitleChars: 120,
  },
};

function runtimeMarkdown(rt) {
  const lines = [];
  lines.push("# Plugin Runtime API（自动提取）");
  lines.push("");
  lines.push("> 本文件由 `spin-cockpit-harness/scripts/export-plugin-public.mjs` 从主程序源码生成，不要手改。");
  lines.push(`> specVersion: ${rt.specVersion} · apiVersion: ${rt.apiVersion}`);
  lines.push("");
  lines.push("## 1. ctx（activate(ctx) 收到的上下文）");
  lines.push("");
  const walk = (obj, prefix = "", depth = 0) => {
    for (const [k, v] of Object.entries(obj || {})) {
      const name = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object") {
        lines.push(`${"  ".repeat(depth)}- \`${name}\``);
        walk(v, name, depth + 1);
      } else {
        lines.push(`${"  ".repeat(depth)}- \`${name}()\``);
      }
    }
  };
  walk(rt.ctx);
  lines.push("");
  lines.push("## 2. Host API（RPC method）");
  lines.push("");
  lines.push("| method | 需要的权限 |");
  lines.push("|---|---|");
  for (const [name, meta] of Object.entries(rt.hostApi)) {
    lines.push(`| \`${name}\` | ${meta.permissions.length ? meta.permissions.map((p) => `\`${p}\``).join(" / ") : "—"} |`);
  }
  lines.push("");
  lines.push("## 3. 权限");
  lines.push("");
  lines.push(rt.permissions.map((p) => `\`${p}\``).join(" · "));
  lines.push("");
  lines.push("## 4. Chat 事件");
  lines.push("");
  lines.push(rt.chatEvents.map((e) => `\`${e}\``).join(" · "));
  lines.push("");
  lines.push("## 5. 对话卡片动作 / 状态");
  lines.push("");
  lines.push(`- actions: ${rt.cardActions.map((a) => `\`${a}\``).join(" · ")}`);
  lines.push(`- status: ${rt.cardStatuses.map((s) => `\`${s}\``).join(" · ")}`);
  lines.push("");
  lines.push("## 6. TUI socket actions（POST /action）");
  lines.push("");
  lines.push(rt.tuiActions.map((a) => `\`${a}\``).join(" · "));
  lines.push("");
  lines.push("## 7. appAction 白名单（插件 extension 可调）");
  lines.push("");
  lines.push(rt.appActions.map((a) => `\`${a}\``).join(" · "));
  lines.push("");
  lines.push("## 8. 环境变量");
  lines.push("");
  lines.push("| 变量 | 作用域 | 说明 |");
  lines.push("|---|---|---|");
  for (const e of rt.env) lines.push(`| \`${e.name}\` | ${e.scope} | ${e.desc} |`);
  lines.push("");
  lines.push("## 9. 限制");
  lines.push("");
  lines.push("| 项 | 值 |");
  lines.push("|---|---|");
  for (const [k, v] of Object.entries(rt.limits)) lines.push(`| \`${k}\` | ${v} |`);
  lines.push("");
  lines.push("## 10. 路由规则");
  lines.push("");
  for (const [k, v] of Object.entries(rt.routeRules)) lines.push(`- **${k}**：${v}`);
  lines.push("");
  return lines.join("\n");
}

function manifestSchema() {
  const p = Object.fromEntries(Object.entries(spec.PLUGIN_PATTERNS).map(([k, re]) => [k, re.source]));
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://cockpit-harness.local/plugin-public/spec/manifest.schema.json",
    title: "Cockpit Harness Plugin Manifest",
    description: "Cockpit Harness plugin.json schema (specVersion 1 / apiVersion 1). Runtime validator: electron/plugins/spec.mjs.",
    type: "object",
    required: ["id", "name", "version", "apiVersion", "main"],
    additionalProperties: true,
    properties: {
      id: { type: "string", pattern: p.id, description: "反向域名，全局唯一" },
      name: { type: "string", minLength: 1, maxLength: 120 },
      slug: { type: "string", pattern: p.slug, description: "kebab-case；社区插件不得以 cockpit 开头" },
      route: { type: "string", pattern: p.route, description: "插件路由 namespace（仓库门禁要求显式声明）" },
      version: { type: "string", pattern: p.version },
      apiVersion: { const: spec.PLUGIN_API_VERSION },
      description: { type: "string", maxLength: 2000 },
      main: { type: "string", description: "包内 ESM 入口，文件必须存在" },
      icon: { type: "string", description: "包内图标相对路径或图标名" },
      defaultEnabled: { type: "boolean" },
      engines: {
        type: "object",
        properties: { cockpit: { type: "string" } },
        additionalProperties: true,
      },
      activation: {
        type: "array",
        items: { type: "string", pattern: "^(onStartup|on(Command|View|Run|Event):.+)$" },
      },
      permissions: {
        type: "array",
        items: { type: "string", enum: [...spec.KNOWN_PERMISSIONS].sort() },
      },
      contributes: {
        type: "object",
        additionalProperties: true,
        properties: {
          commands: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "title"],
              properties: { id: { type: "string", pattern: p.command }, title: { type: "string" }, description: { type: "string" } },
            },
          },
          views: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "title"],
              properties: {
                id: { type: "string", pattern: p.view },
                title: { type: "string" },
                location: { type: "string", enum: [...spec.VIEW_LOCATIONS] },
                entry: { type: "string" },
                native: { type: "boolean" },
                icon: { type: "string" },
              },
            },
          },
          skills: { type: "array", items: { oneOf: [{ type: "string" }, { type: "object", required: ["path"], properties: { path: { type: "string" } } }] } },
          extensions: { type: "array", items: { oneOf: [{ type: "string" }, { type: "object", required: ["path"], properties: { path: { type: "string" } } }] } },
          cli: { type: "array", items: { oneOf: [{ type: "string" }, { type: "object", required: ["path"], properties: { name: { type: "string", pattern: p.cliName }, path: { type: "string" } } }] } },
          events: { type: "array", items: { type: "string", pattern: p.event } },
          settings: {
            type: "array",
            items: {
              type: "object",
              required: ["key", "type"],
              properties: {
                key: { type: "string", pattern: p.settingKey },
                type: { type: "string", enum: [...spec.SETTING_TYPES].sort() },
                title: { type: "string" },
                description: { type: "string" },
                default: {},
                placeholder: { type: "string" },
                options: { type: "array" },
              },
            },
          },
        },
      },
    },
  };
}

function extractRecipeTypeList(recipeSource) {
  const m = recipeSource.match(/export type RecipeChartType = ([^\n]+)/);
  if (!m) return [];
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

function extractRecipeSchemas(schemaSource) {
  const out = [];
  const re = /\n  ([A-Za-z0-9_]+): \{\s*\n\s*group: '([^']+)',\s*\n\s*label: '([^']+)',\s*\n\s*description: '([^']*)'/g;
  for (const m of schemaSource.matchAll(re)) out.push({ type: m[1], group: m[2], label: m[3], description: m[4] });
  return out;
}

function extractPublicExports(entrySource) {
  const names = [];
  for (const m of entrySource.matchAll(/export\s+(?:type\s+)?\{([\s\S]*?)\}/g)) {
    for (const part of m[1].split(",")) {
      const raw = part.trim().replace(/^type\s+/, "");
      if (!raw) continue;
      const name = raw.split(/\s+as\s+/).pop().trim();
      if (name) names.push(name);
    }
  }
  return [...new Set(names)].sort();
}

function extractChartkitCss() {
  const base = read("src/analytics/chartkit.css");
  const analytics = read("src/analytics/analytics.css");
  const slice = (startMark, endMark) => {
    const a = analytics.indexOf(startMark);
    if (a < 0) return "";
    const b = endMark ? analytics.indexOf(endMark, a) : -1;
    return analytics.slice(a, b > a ? b : undefined).trim();
  };
  const ctxCss = slice("/* ---- 图表右键菜单", "/* ---- 暗色");
  const waferStart = analytics.indexOf("\n.wafer-card {");
  const waferEnd = analytics.indexOf('\n[data-theme="dark"] .analytics svg ellipse', waferStart);
  const waferCss = waferStart >= 0 ? analytics.slice(waferStart + 1, waferEnd > waferStart ? waferEnd : undefined).trim() : "";
  const zoomBar = analytics.match(/\.analytics \.analytics-chart\{[^}]*\}[\s\S]*?\.analytics \.an-zoom-bar\{[\s\S]*?\n\}/)?.[0] || "";
  return [
    "/* Cockpit Harness ChartKit public stylesheet（自动提取；需放在 .analytics 容器内使用） */",
    base.trim(),
    "\n/* ---- 公共补充：晶圆布局 / 右键菜单 / 缩放浮层（来自 analytics.css）---- */",
    ctxCss,
    waferCss,
    zoomBar,
    "",
  ].filter(Boolean).join("\n");
}

async function buildChartkitBundle() {
  const entry = path.join(root, "src/analytics/chartkit/public.ts");
  const res = await viteBuild({
    configFile: false,
    root,
    logLevel: "silent",
    plugins: [react()],
    build: {
      write: false,
      emptyOutDir: true,
      cssCodeSplit: false,
      lib: { entry, formats: ["es"], fileName: "cockpit-chartkit" },
      rollupOptions: { external: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"] },
    },
  });
  const outputs = Array.isArray(res) ? res : [res];
  let code = "";
  for (const item of outputs) {
    for (const file of item.output || []) {
      if (file.type === "chunk" && file.isEntry) code = file.code;
    }
  }
  if (!code) throw new Error("chartkit bundle build produced no entry chunk");
  return code.endsWith("\n") ? code : `${code}\n`;
}

function chartkitMarkdown(meta) {
  const lines = [];
  lines.push("# ChartKit Public API（自动提取）");
  lines.push("");
  lines.push("> 本文件由 `spin-cockpit-harness/scripts/export-plugin-public.mjs` 生成，不要手改。");
  lines.push(`> specVersion: ${meta.specVersion} · 入口：\`${meta.entry}\` · 样式：\`${meta.style}\` · 类型：\`${meta.types}\``);
  lines.push("");
  lines.push("## 组件");
  lines.push("");
  lines.push("| 组件 | 说明 |");
  lines.push("|---|---|");
  for (const c of meta.components) lines.push(`| \`${c.name}\` | ${c.description} |`);
  lines.push("");
  lines.push("## 配方图类型（RecipeChart）");
  lines.push("");
  lines.push("| type | 分组 | 名称 | 说明 |");
  lines.push("|---|---|---|---|");
  for (const r of meta.recipeSchemas) lines.push(`| \`${r.type}\` | ${r.group} | ${r.label} | ${r.description.replace(/\|/g, "\\|")} |`);
  lines.push("");
  lines.push("## 导出清单");
  lines.push("");
  lines.push(meta.exports.map((n) => `\`${n}\``).join(" · "));
  lines.push("");
  lines.push("## 宿主约定");
  lines.push("");
  for (const r of meta.hostRequirements) lines.push(`- ${r}`);
  lines.push("");
  lines.push("## 快速用法");
  lines.push("");
  lines.push("```tsx");
  lines.push("import React from 'react';");
  lines.push("import { createRoot } from 'react-dom/client';");
  lines.push("import { RecipeChart, ContextMenuHost, RECIPE_SCHEMAS, makeRecipe, normalizeRecipeTable } from './dist/cockpit-chartkit.js';");
  lines.push("import './tokens.css';");
  lines.push("import './dist/cockpit-chartkit.css';");
  lines.push("");
  lines.push("function App() {");
  lines.push("  const table = { head: ['Wafer', 'Yield'], keys: ['wafer', 'yield'], rows: [['W01', 87.8], ['W02', 89.4]] };");
  lines.push("  const fields = normalizeRecipeTable(table).fields;");
  lines.push("  const recipe = makeRecipe('bar', fields);");
  lines.push("  return (");
  lines.push('    <div className="analytics">');
  lines.push("      {recipe && <RecipeChart table={table} recipe={recipe} height={260} />}");
  lines.push("      <ContextMenuHost />");
  lines.push("    </div>");
  lines.push("  );");
  lines.push("}");
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}

const recipeTypes = extractRecipeTypeList(read("src/analytics/chartkit/recipe.ts"));
const recipeSchemas = extractRecipeSchemas(read("src/analytics/chartkit/recipeSchema.ts"));
const publicExports = extractPublicExports(read("src/analytics/chartkit/public.ts"));
const chartkitMeta = {
  specVersion: 1,
  packageName: "@cockpit-harness/chartkit",
  entry: "chartkit/dist/cockpit-chartkit.js",
  style: "chartkit/dist/cockpit-chartkit.css",
  tokens: "chartkit/tokens.css",
  types: "chartkit/index.d.ts",
  scopeClass: "analytics",
  reactExternal: true,
  peerDependencies: { react: ">=18", "react-dom": ">=18" },
  components: [
    { name: "RecipeChart", description: "按 ChartRecipe 渲染 Skia 图表（22 种配方：柱/线/散点/箱线/热图/帕累托/晶圆图/控制图/小倍数等）" },
    { name: "DataTable", description: "表格：排序 / 筛选 / 分组 / 虚拟滚动 / 分页 / 导出 CSV/Excel / 列显隐 / 条件格式 / 汇总" },
    { name: "SheetTable", description: "Excel 式表格编辑层：选区 / 复制粘贴 TSV / 撤销重做 / 跨页覆盖层（基于 DataTable）" },
    { name: "PivotTable", description: "透视表 / 交叉表：层级行维 + 列维 + 度量 / 小计 / 合计 / 热力" },
    { name: "GraphicalTable", description: "Spotfire 风格指标卡矩阵（行实体 × 列指标 + 相对条 + 语义色）" },
    { name: "WaferLegend", description: "晶圆图图例：Bin 分布可点击隐显 / 参数连续色阶 + LSL/USL" },
    { name: "ContextMenuHost", description: "右键菜单挂载宿主（放在应用根节点；DataTable / ChartFrame 右键菜单需要）" },
  ],
  recipeTypes,
  recipeSchemas,
  exports: publicExports,
  hostRequirements: [
    "根容器加 `.analytics` class（CSS 作用域与 token 映射都在它下面）",
    "引入 `tokens.css`（用系统/宿主 token 覆盖亦可）+ `dist/cockpit-chartkit.css`",
    "应用根节点挂一次 `<ContextMenuHost />`（DataTable / 图表右键菜单靠它渲染 portal）",
    "bundle 把 `react` / `react-dom` 作为 peerDependency external；插件 iframe 用自己的 React（≥18）",
    "深色主题：在 iframe `html` 或 `.analytics` 上设 data-theme=dark（或 dataset.theme），并重定义 tokens.css 里的变量",
    "canvas 导出：可调用 `chartImageToDataUrl(container)`（1600×900 固定 light 尺寸）",
  ],
};
const chartkitBundle = await buildChartkitBundle();
const chartkitCss = extractChartkitCss();

const outputs = [
  [path.join(publicRoot, "runtime", "runtime.json"), `${JSON.stringify(runtime, null, 2)}\n`],
  [path.join(publicRoot, "runtime", "runtime-api.md"), runtimeMarkdown(runtime)],
  [path.join(publicRoot, "spec", "manifest.schema.json"), `${JSON.stringify(manifestSchema(), null, 2)}\n`],
  [path.join(publicRoot, "chartkit", "chartkit.json"), `${JSON.stringify(chartkitMeta, null, 2)}\n`],
  [path.join(publicRoot, "chartkit", "chartkit-api.md"), chartkitMarkdown(chartkitMeta)],
  [path.join(publicRoot, "chartkit", "dist", "cockpit-chartkit.js"), chartkitBundle],
  [path.join(publicRoot, "chartkit", "dist", "cockpit-chartkit.css"), chartkitCss],
];

if (checkOnly) {
  let ok = true;
  for (const [file, content] of outputs) {
    let current = null;
    try { current = fs.readFileSync(file, "utf8"); } catch { current = null; }
    const normalize = (text) => String(text ?? "").replace(/\r\n/g, "\n");
    if (normalize(current) !== normalize(content)) {
      console.error(`✗ plugin-public 未同步：${path.relative(pluginRepoRoot(), file)}（运行 node scripts/export-plugin-public.mjs）`);
      ok = false;
    }
  }
  if (ok) console.log("✓ plugin-public runtime / chartkit extraction in sync");
  process.exitCode = ok ? 0 : 1;
} else {
  for (const [file, content] of outputs) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, "utf8");
    console.log(`wrote ${path.relative(pluginRepoRoot(), file)}`);
  }
}
