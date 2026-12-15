/**
 * DeskDive 插件（utilityProcess 内运行）。
 *
 * DeskDive 的 `deskdive mcp` 在本机是单实例的（第二个会卡住等桌面控制权），
 * 而 Cockpit 里可能同时有多条 pi 会话（Chat / 小龙 / 多个会话）。
 * 所以这里由插件主进程持有**唯一一条** `deskdive mcp` 子进程，并通过本机回环
 * HTTP（带随机 token）暴露给 pi 扩展里的扁平工具（deskdive_observe / open / click ...）。
 *
 * 同时负责：
 *  - 管理 `deskdive` 二进制：按平台下载 GitHub Release、SHA256 校验、装到
 *    `~/.local/bin/deskdive`（Windows：`%LOCALAPPDATA%\DeskDive\bin\deskdive.exe`）；
 *  - 命令 / API：安装更新、`deskdive doctor --json` 体检；
 *  - 桥接文件 `~/.config/deskdive/cockpit-bridge.json`（0600），供 pi 扩展发现 url + token。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const RELEASE_BASE = "https://github.com/lymvista/DeskDive/releases";
const DEFAULT_VERSION = "latest";
const DOWNLOAD_TIMEOUT_MS = 90_000;
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const MCP_TIMEOUT_MS = 60_000;
const ALLOWED_TOOLS = new Set([
  "desktop_observe",
  "desktop_act",
  "overlay_annotate",
  "session_status",
  "session_resume",
  "session_stop",
]);

let ctxRef = null;
let bridge = null;
let mcpProc = null;
let mcpReady = null;
let mcpSeq = 1;
let mcpQueue = Promise.resolve();
const mcpPending = new Map();

function nowMs() { return Date.now(); }
function isWindows() { return process.platform === "win32"; }

function installTarget() {
  if (isWindows()) {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "DeskDive", "bin", "deskdive.exe");
  }
  return path.join(os.homedir(), ".local", "bin", "deskdive");
}

function bridgePath() {
  if (isWindows()) {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "DeskDive", "cockpit-bridge.json");
  }
  return path.join(os.homedir(), ".config", "deskdive", "cockpit-bridge.json");
}

function executable(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    if (!isWindows()) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

function findDeskdive() {
  const candidates = [];
  if (process.env.DESKDIVE_BIN) candidates.push(process.env.DESKDIVE_BIN);
  candidates.push(installTarget());
  if (process.platform === "darwin") candidates.push("/opt/homebrew/bin/deskdive", "/usr/local/bin/deskdive");
  else if (process.platform === "linux") candidates.push("/usr/local/bin/deskdive", "/usr/bin/deskdive");
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, isWindows() ? "deskdive.exe" : "deskdive"));
  }
  for (const file of candidates) {
    if (executable(file)) return file;
  }
  return "";
}

function releaseAsset() {
  const platform = process.platform;
  const arch = process.arch;
  const table = {
    "darwin-arm64": "deskdive-aarch64-apple-darwin.tar.gz",
    "darwin-x64": "deskdive-x86_64-apple-darwin.tar.gz",
    "linux-arm64": "deskdive-aarch64-unknown-linux-gnu.tar.gz",
    "linux-x64": "deskdive-x86_64-unknown-linux-gnu.tar.gz",
    "win32-x64": "deskdive-x86_64-pc-windows-msvc.zip",
  };
  return table[`${platform}-${arch}`] || "";
}

function releaseBase(version) {
  const v = String(version || DEFAULT_VERSION).trim() || DEFAULT_VERSION;
  return v === "latest"
    ? `${RELEASE_BASE}/latest/download`
    : `${RELEASE_BASE}/download/${encodeURIComponent(v)}`;
}

async function downloadBuffer(url, { timeout = DOWNLOAD_TIMEOUT_MS, limit = MAX_DOWNLOAD_BYTES } = {}) {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}: ${url}`);
  const length = Number(res.headers.get("content-length") || 0);
  if (length && length > limit) throw new Error(`文件过大：${(length / 1024 / 1024).toFixed(1)}MB`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > limit) throw new Error(`文件过大：${(buf.length / 1024 / 1024).toFixed(1)}MB`);
  return buf;
}

function expectedSha256(sumsText, assetName) {
  for (const line of String(sumsText || "").split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) continue;
    if (m[2].trim() === assetName) return m[1].toLowerCase();
  }
  throw new Error(`SHA256SUMS 里没有 ${assetName}`);
}

function findFileNamed(root, name) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === name) return full;
    }
  }
  return "";
}

async function extractBinary(archivePath, assetName, stage) {
  const outDir = path.join(stage, "out");
  await fsp.mkdir(outDir, { recursive: true });
  if (assetName.endsWith(".zip")) {
    const ps = `Expand-Archive -LiteralPath ${JSON.stringify(archivePath)} -DestinationPath ${JSON.stringify(outDir)} -Force`;
    await execFileAsync("powershell", ["-NoProfile", "-Command", ps], { timeout: 60_000 });
  } else {
    await execFileAsync("tar", ["-xzf", archivePath, "-C", outDir], { timeout: 60_000 });
  }
  return findFileNamed(outDir, isWindows() ? "deskdive.exe" : "deskdive");
}

async function installDeskdive(version = DEFAULT_VERSION) {
  const asset = releaseAsset();
  if (!asset) throw new Error(`DeskDive 暂不支持当前平台：${process.platform}/${process.arch}`);
  const base = releaseBase(version);
  const target = installTarget();
  ctxRef?.log?.info?.(`deskdive install ${asset} → ${target}`);

  const [archiveBuf, sumsBuf] = await Promise.all([
    downloadBuffer(`${base}/${asset}`),
    downloadBuffer(`${base}/SHA256SUMS`, { limit: 1024 * 1024 }),
  ]);
  const expected = expectedSha256(sumsBuf.toString("utf8"), asset);
  const actual = crypto.createHash("sha256").update(archiveBuf).digest("hex");
  if (actual !== expected) throw new Error(`SHA256 校验失败：期望 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…`);

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-deskdive-"));
  try {
    const archivePath = path.join(stage, asset);
    fs.writeFileSync(archivePath, archiveBuf);
    const extracted = await extractBinary(archivePath, asset, stage);
    if (!extracted) throw new Error("归档里没有找到 deskdive 可执行文件");
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const tmpTarget = `${target}.tmp-${process.pid}`;
    await fsp.copyFile(extracted, tmpTarget);
    if (!isWindows()) await fsp.chmod(tmpTarget, 0o755);
    await fsp.rename(tmpTarget, target);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }

  let versionText = "";
  try { versionText = String((await execFileAsync(target, ["--version"], { timeout: 10_000 })).stdout || "").trim(); } catch { /* ignore */ }
  return { ok: true, path: target, asset, sha256: actual, version: versionText };
}

async function versionOf(bin) {
  try {
    const { stdout } = await execFileAsync(bin, ["--version"], { timeout: 10_000 });
    return String(stdout || "").trim();
  } catch { return ""; }
}

/* ── 共享 DeskDive MCP 进程 + 回环 HTTP 桥 ─────────────────────────── */

function rejectAllPending(error) {
  for (const [id, p] of mcpPending) {
    clearTimeout(p.timer);
    mcpPending.delete(id);
    p.reject(error);
  }
}

function stopMcp() {
  const child = mcpProc;
  mcpProc = null;
  mcpReady = null;
  rejectAllPending(new Error("deskdive mcp stopped"));
  if (!child) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => { if (settled) return; settled = true; resolve(); };
    child.once("exit", finish);
    try { child.kill("SIGTERM"); } catch { finish(); }
    setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } finish(); }, 1000);
  });
}

function mcpRequest(method, params, timeoutMs = MCP_TIMEOUT_MS, child = mcpProc) {
  return new Promise((resolve, reject) => {
    if (!child || child.killed || !child.stdin?.writable) return reject(new Error("deskdive mcp 未运行"));
    const id = mcpSeq++;
    const timer = setTimeout(() => {
      mcpPending.delete(id);
      reject(new Error(`deskdive ${method} 超时（${timeoutMs}ms）`));
    }, timeoutMs);
    mcpPending.set(id, { resolve, reject, timer });
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    } catch (err) {
      clearTimeout(timer);
      mcpPending.delete(id);
      reject(err);
    }
  });
}

function startMcp() {
  if (mcpProc && !mcpProc.killed && mcpReady) return mcpReady;
  const bin = findDeskdive();
  if (!bin) return Promise.reject(new Error("DeskDive 未安装：运行插件命令「安装 / 更新 DeskDive」"));
  rejectAllPending(new Error("deskdive mcp restarting"));
  const child = spawn(bin, ["mcp"], { stdio: ["pipe", "pipe", "pipe"], env: process.env });
  mcpProc = child;
  let buffer = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && mcpPending.has(msg.id)) {
        const p = mcpPending.get(msg.id);
        mcpPending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(String(msg.error?.message || JSON.stringify(msg.error))));
        else p.resolve(msg.result ?? {});
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-4000); });
  child.on("error", (err) => {
    if (mcpProc === child) mcpProc = null;
    rejectAllPending(new Error(`deskdive mcp 启动失败：${err?.message || err}`));
  });
  child.on("exit", (code) => {
    if (mcpProc === child) mcpProc = null;
    const tail = String(stderr || "").trim().split("\n").pop() || "";
    rejectAllPending(new Error(`deskdive mcp 已退出（${code ?? "signal"}）${tail ? `：${tail}` : ""}`));
  });
  mcpReady = (async () => {
    await mcpRequest("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "cockpit-harness", version: "1.0" },
    }, 20_000, child);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
  })().catch(async (err) => {
    if (mcpReady) mcpReady = null;
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
    if (mcpProc === child) mcpProc = null;
    throw err;
  });
  return mcpReady;
}

function callMcp(tool, args = {}) {
  const run = async () => {
    await startMcp();
    const res = await mcpRequest("tools/call", { name: tool, arguments: args }, MCP_TIMEOUT_MS);
    return res;
  };
  const p = mcpQueue.then(run, run);
  mcpQueue = p.catch(() => { /* keep queue alive */ });
  return p;
}

async function startBridge() {
  if (bridge?.server?.listening) return bridge;
  const token = crypto.randomBytes(24).toString("hex");
  const server = http.createServer(async (req, res) => {
    const reply = (code, body) => {
      if (res.writableEnded) return;
      res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/health") {
      return reply(200, { ok: true, installed: Boolean(findDeskdive()), bridge: Boolean(bridge) });
    }
    if (req.method !== "POST" || req.url !== "/call") return reply(404, { ok: false, error: "not found" });
    if (String(req.headers.authorization || "") !== `Bearer ${token}`) return reply(403, { ok: false, error: "forbidden" });
    let raw = "";
    try {
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 24 * 1024 * 1024) { req.destroy(); return; }
      }
    } catch { return; }
    let body;
    try { body = JSON.parse(raw || "{}"); } catch { return reply(400, { ok: false, error: "invalid JSON" }); }
    const tool = String(body?.tool || "");
    const args = body?.args && typeof body.args === "object" && !Array.isArray(body.args) ? body.args : {};
    if (!ALLOWED_TOOLS.has(tool)) return reply(400, { ok: false, error: `unknown tool: ${tool}` });
    try {
      const result = await callMcp(tool, args);
      return reply(200, { ok: true, result });
    } catch (err) {
      return reply(200, { ok: false, error: String(err?.message || err) });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  const file = bridgePath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ url, token, pid: process.pid, createdAt: nowMs() }, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
  bridge = { server, url, token, file };
  // 预热唯一一条 deskdive mcp，首个工具调用更快；失败不阻塞插件激活，调用时再报错。
  void startMcp().catch((err) => ctxRef?.log?.warn?.(`deskdive mcp warmup: ${String(err?.message || err)}`));
  return bridge;
}

async function stopBridge() {
  const current = bridge;
  bridge = null;
  if (current?.file) {
    try { fs.rmSync(current.file, { force: true }); } catch { /* ignore */ }
  }
  if (current?.server) {
    await new Promise((resolve) => {
      try { current.server.close(() => resolve()); } catch { resolve(); }
      setTimeout(resolve, 800);
    });
  }
  await stopMcp();
}

async function doctorDeskdive() {
  const bin = findDeskdive();
  if (!bin) return { ok: false, installed: false, error: "未找到 deskdive 二进制；先运行命令「安装 / 更新 DeskDive」" };
  // DeskDive 的 mcp 与 doctor 不能同时占桌面控制：先停共享 MCP 进程，体检后下一条工具调用会自动重启。
  await stopMcp();
  let raw = "";
  let failed = null;
  try {
    const res = await execFileAsync(bin, ["doctor", "--json"], { timeout: 45_000, maxBuffer: 8 * 1024 * 1024 });
    raw = String(res.stdout || "");
  } catch (err) {
    raw = String(err?.stdout || "");
    if (!raw.trim()) {
      return { ok: false, installed: true, path: bin, error: String(err?.stderr || err?.message || err).slice(0, 800) };
    }
    failed = err;
  }
  let report = null;
  try { report = JSON.parse(raw); } catch {
    return { ok: false, installed: true, path: bin, error: "doctor --json 返回不是合法 JSON", raw: raw.slice(0, 800) };
  }
  const checks = Array.isArray(report?.checks) ? report.checks : [];
  const issues = checks.filter((c) => !c?.ok);
  return {
    ok: issues.length === 0 && !failed,
    installed: true,
    path: bin,
    version: await versionOf(bin),
    status: report?.status || (issues.length ? "issues" : "ready"),
    checks,
    issues,
    nextSteps: Array.isArray(report?.next_steps) ? report.next_steps : [],
  };
}

async function status() {
  const bin = findDeskdive();
  return {
    installed: Boolean(bin),
    path: bin || installTarget(),
    target: installTarget(),
    version: bin ? await versionOf(bin) : "",
    platform: process.platform,
    arch: process.arch,
    asset: releaseAsset(),
    bridge: Boolean(bridge?.server?.listening),
    mcpRunning: Boolean(mcpProc && !mcpProc.killed),
  };
}

export async function activate(ctx) {
  ctxRef = ctx;

  ctx.api.handle("deskdive.status", () => status());
  ctx.api.handle("deskdive.doctor", () => doctorDeskdive());
  ctx.api.handle("deskdive.install", async ({ version } = {}) => {
    const result = await installDeskdive(version || DEFAULT_VERSION);
    ctx.notify(`DeskDive 已安装：${result.version || result.path}`, { level: "info" });
    return result;
  });

  ctx.commands.register("deskdive.install", async (args = {}) => {
    const result = await installDeskdive(args?.version || DEFAULT_VERSION);
    ctx.notify(`DeskDive 已安装：${result.version || result.path}`, { level: "info" });
    return result;
  });
  ctx.commands.register("deskdive.doctor", async () => {
    ctx.notify("DeskDive 体检中…", { level: "info" });
    const report = await doctorDeskdive();
    if (!report.installed) {
      ctx.notify(report.error || "DeskDive 未安装", { level: "warning" });
      return report;
    }
    if (report.issues?.length) {
      ctx.notify(`DeskDive 体检：${report.issues.length} 项待处理（${report.issues.slice(0, 3).map((c) => c.name).join("、")}）`, { level: "warning" });
    } else {
      ctx.notify(`DeskDive 体检通过${report.version ? ` · ${report.version}` : ""}`, { level: "info" });
    }
    return report;
  });

  await startBridge().catch((err) => ctx.log.error(`bridge start failed: ${String(err?.message || err)}`));
  const cleanup = () => {
    try { if (bridge?.file) fs.rmSync(bridge.file, { force: true }); } catch { /* ignore */ }
    try { mcpProc?.kill("SIGTERM"); } catch { /* ignore */ }
  };
  process.once("exit", cleanup);
  process.once("SIGTERM", () => { cleanup(); process.exit(0); });
  process.once("SIGINT", () => { cleanup(); process.exit(0); });
  ctx.log.info("deskdive plugin activated");
}

export async function deactivate() {
  await stopBridge().catch(() => {});
  ctxRef = null;
}
