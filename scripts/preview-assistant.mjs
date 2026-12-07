#!/usr/bin/env node
/**
 * 小A同学（配置助手）面板的渲染层预览（无 Electron 窗口、不抢焦点）。
 *
 *   node scripts/preview-assistant.mjs
 *
 * 面板是 Chat 的一条专用会话，所以这里验证的是「同一套行为」：
 *  - 空态 / 流式（harness:bot-delta）/ 失败卡 / 缺密钥；
 *  - 提议 → 应用 → 撤销（渲染层只传消息 id，patch 留在主进程）；
 *  - `?state=history`：关掉再打开（重新挂载）时历史与已应用的卡都还在。
 * 截图落在 .preview/assistant-*.png（哑图，用来看排布与三态，不做像素回归）。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, ".preview");
const SCALE = Number(process.env.PREVIEW_SCALE) || 2;

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once("error", reject);
  srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const PORT = await freePort();
const CDP_PORT = await freePort();

const CHROME = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
].find((p) => fs.existsSync(p));
if (!CHROME) {
  console.error("找不到 Chrome / Chromium；这个预览需要它（headless 跑渲染层）");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (fn, timeout = 15000, label = "") => {
  const t0 = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - t0 > timeout) throw new Error(`超时等待${label ? `：${label}` : ""}`);
    await sleep(120);
  }
};

const children = [];
const cleanup = () => { for (const child of children) { try { child.kill("SIGTERM"); } catch { /* ignore */ } } };
process.on("exit", cleanup);
process.on("SIGINT", () => { cleanup(); process.exit(130); });

function start(cmd, args, env = {}) {
  const child = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const TRACE = Boolean(process.env.PREVIEW_TRACE);
  child.stdout.on("data", (d) => { if (TRACE) process.stderr.write(`[vite] ${String(d).slice(0, 400)}`); });
  child.stderr.on("data", (d) => { if (TRACE) process.stderr.write(`[vite:err] ${String(d).slice(0, 1200)}`); });
  return child;
}

start(process.execPath, [path.join(root, "node_modules", "vite", "bin", "vite.js"), "--port", String(PORT), "--strictPort", "--host", "127.0.0.1", "--logLevel", "error"]);
await wait(async () => {
  try { return (await fetch(`http://127.0.0.1:${PORT}/preview-assistant.html`)).ok; } catch { return false; }
}, 30000, "vite");

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-preview-"));
start(CHROME, [
  "--headless=new", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${userDataDir}`,
  "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--hide-scrollbars",
  ...(process.getuid?.() === 0 ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
  `--force-device-scale-factor=${SCALE}`, "--window-size=1600,1000", "about:blank",
]);
const target = await wait(async () => {
  try {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    return list.find((t) => t.type === "page");
  } catch { return null; }
}, 30000, "chrome");

const ws = new WebSocket(target.webSocketDebuggerUrl);
let seq = 0;
const pendingCalls = new Map();
const consoleErrors = [];
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    consoleErrors.push((msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" "));
  }
  if (msg.method === "Runtime.exceptionThrown") {
    consoleErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || "exception");
  }
  if (!msg.id || !pendingCalls.has(msg.id)) return;
  const { resolve, reject } = pendingCalls.get(msg.id);
  pendingCalls.delete(msg.id);
  if (msg.error) reject(new Error(msg.error.message)); else resolve(msg);
};
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pendingCalls.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const run = async (code) => {
  const res = await send("Runtime.evaluate", { expression: `(async()=>{ ${code} })()`, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) throw new Error(res.result.exceptionDetails.exception?.description || res.result.exceptionDetails.text);
  return res.result?.result?.value;
};
const ev = (expr) => run(`return (${expr});`);
const shot = async (file) => {
  const res = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(res.result.data, "base64"));
  return file;
};

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: SCALE, mobile: false });

let fails = 0;
const check = (name, ok, detail = "") => {
  if (!ok) fails += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const openState = async (state, theme = "light") => {
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/preview-assistant.html?state=${state}&theme=${theme}` });
  await wait(async () => (await ev(`!!document.querySelector(".assistant-dock")`)), 20000, `面板挂载（${state}）`);
};

/** 受控 textarea：用原生 setter 写值，再派发 input，React 才认 */
const typeQuestion = (text) => run(`
  const el = document.querySelector(".assistant-dock .ds-composer-input");
  if (!el) throw new Error("找不到输入框");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  setter.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 60));
  return el.value;
`);

const clickByText = (selector, text) => run(`
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((node) => (node.textContent || "").includes(${JSON.stringify(text)}));
  if (!el) throw new Error("找不到按钮：" + ${JSON.stringify(text)});
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  return true;
`);

try {
  // 1) 正常态：空态 → 流式问答 → 变更预览 → 应用 → 撤销
  await openState("ok");
  check("头部有「小A同学」", await ev(`document.querySelector(".assistant-head").textContent.includes("小A同学")`));
  check("空态给出三个示例问题", (await ev(`document.querySelectorAll(".assistant-empty .chat-empty-hints button").length`)) === 3);
  check("转录用 Chat 的容器（.chat-scroll）", await ev(`!!document.querySelector(".assistant-dock .chat-scroll")`));
  check("composer 用 Chat 的外壳（.ds-composer）", await ev(`!!document.querySelector(".assistant-dock .ds-composer .ds-composer-input")`));
  await shot(path.join(OUT, "assistant-empty.png"));

  await clickByText(".assistant-empty .chat-empty-hints button", "主题");
  // 等这一轮流式结束（否则会在半个回答 / sending=true 的时候往下点）
  await wait(async () => (await ev(`(document.querySelector(".assistant-dock .ds-assistant-body")?.textContent || "").includes("不用重启")`)), 15000, "助手回答");
  check("回答给出设置路径（走 Chat 的 markdown 渲染）", await ev(`document.querySelector(".assistant-dock .ds-assistant-body").textContent.includes("设置 → 外观 → 主题")`));
  check("用户气泡用 Chat 的 .ds-user / .ds-bubble", await ev(`!!document.querySelector(".assistant-dock .ds-user .ds-bubble")`));
  check("纯问答不生成变更卡片", (await ev(`document.querySelectorAll(".assistant-change").length`)) === 0);

  await typeQuestion("并发上限改成 2 会怎样？");
  await run(`document.querySelector(".assistant-dock .ds-send").dispatchEvent(new MouseEvent("click", { bubbles: true })); await new Promise((r) => setTimeout(r, 80)); return true;`);
  await wait(async () => (await ev(`!!document.querySelector(".assistant-change")`)), 20000, "变更预览");
  check("两条提问都在历史里", (await ev(`document.querySelectorAll(".assistant-dock .ds-user").length`)) >= 2);
  check("预览行显示设置名与 key", await ev(`document.querySelector(".assistant-diff-label").textContent.includes("全局并发上限")`));
  check("预览显示旧值 0", (await ev(`document.querySelector(".assistant-diff-from").textContent.trim()`)) === "0");
  check("预览显示新值 2", (await ev(`document.querySelector(".assistant-diff-to").textContent.trim()`)) === "2");
  check("预览阶段还没调用 apply", (await ev(`!window.__applied`)) === true);
  await shot(path.join(OUT, "assistant-preview.png"));

  await clickByText(".assistant-change-actions .btn", "应用");
  await wait(async () => (await ev(`!!document.querySelector(".assistant-ok")`)), 10000, "应用完成");
  check("应用后显示「已应用」", await ev(`document.querySelector(".assistant-ok").textContent.includes("已应用")`));
  check("应用只带消息 id（patch 留在主进程）", await ev(`window.__applied && !!window.__applied.messageId && window.__applied.patch === undefined`));
  check("应用后出现撤销按钮", await ev(`[...document.querySelectorAll(".assistant-change-actions .btn")].some((b) => b.textContent.includes("撤销"))`));
  await shot(path.join(OUT, "assistant-applied.png"));

  await clickByText(".assistant-change-actions .btn", "撤销");
  await wait(async () => (await ev(`document.querySelector(".assistant-change").textContent.includes("已撤销")`)), 10000, "撤销完成");
  check("撤销只带消息 id", await ev(`window.__undone && !!window.__undone.messageId`));
  check("撤销后可以重新应用", await ev(`[...document.querySelectorAll(".assistant-change-actions .btn")].some((b) => b.textContent.includes("重新应用"))`));
  await shot(path.join(OUT, "assistant-undone.png"));

  // 2) 关掉再打开：历史与变更卡都在（同一张 messages 表）
  await openState("history");
  await wait(async () => (await ev(`!!document.querySelector(".assistant-change")`)), 10000, "历史里的变更卡");
  check("重开后有历史（2 问 2 答）", (await ev(`document.querySelectorAll(".assistant-dock .ds-user").length`)) === 2
    && (await ev(`document.querySelectorAll(".assistant-dock .ds-assistant-body").length`)) === 2);
  check("重开后变更卡还在（不是关掉即清空）", await ev(`document.querySelector(".assistant-diff-to").textContent.trim() === "2"`));
  await shot(path.join(OUT, "assistant-history.png"));

  // 3) 加载态（流式还没吐字）
  await openState("loading");
  await typeQuestion("主题在哪改？");
  await run(`document.querySelector(".assistant-dock .ds-send").dispatchEvent(new MouseEvent("click", { bubbles: true })); await new Promise((r) => setTimeout(r, 120)); return true;`);
  await wait(async () => (await ev(`!!document.querySelector(".assistant-dock .ds-shimmer")`)), 10000, "加载态");
  check("加载态显示「正在读设置」", await ev(`document.querySelector(".assistant-dock .ds-shimmer").textContent.includes("正在读设置")`));
  await shot(path.join(OUT, "assistant-loading.png"));

  // 4) 错误态：失败卡落在对话里（不是只有页头 banner）
  await openState("error");
  await typeQuestion("主题在哪改？");
  await run(`document.querySelector(".assistant-dock .ds-send").dispatchEvent(new MouseEvent("click", { bubbles: true })); await new Promise((r) => setTimeout(r, 120)); return true;`);
  await wait(async () => (await ev(`!!document.querySelector(".assistant-dock .ds-fail")`)), 10000, "错误态");
  check("错误态显示模型失败原因", await ev(`document.querySelector(".assistant-dock .ds-fail").textContent.includes("模型调用失败")`));
  check("失败也留痕：问题还在转录里", (await ev(`document.querySelectorAll(".assistant-dock .ds-system").length`)) >= 1);
  await shot(path.join(OUT, "assistant-error.png"));

  // 5) 缺密钥
  await openState("nokey");
  await wait(async () => (await ev(`!!document.querySelector(".assistant-empty")`)), 10000, "缺 key 空态");
  check("缺 key 时直接给「去设置」按钮", await ev(`document.querySelector(".assistant-empty").textContent.includes("去设置里填 ARK_API_KEY")`));
  await shot(path.join(OUT, "assistant-nokey.png"));

  // 6) 暗色（同一份面板，不另做一套样式）
  await openState("history", "dark");
  await shot(path.join(OUT, "assistant-dark.png"));
  check("暗色主题生效", (await ev(`document.documentElement.dataset.theme`)) === "dark");
} catch (err) {
  fails += 1;
  console.error(`✗ ${String(err?.message || err)}`);
} finally {
  ws.close();
  cleanup();
  for (const one of consoleErrors) console.error(`  控制台报错：${one.slice(0, 300)}`);
  const noise = consoleErrors.filter((line) => !/Failed to load resource|favicon/i.test(line));
  if (noise.length) fails += 1;
  console.log(fails ? `\n失败 ${fails} 项` : "\n全部通过 · 截图：.preview/assistant-*.png");
  process.exit(fails ? 1 : 0);
}
