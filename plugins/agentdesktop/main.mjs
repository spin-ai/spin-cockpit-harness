/**
 * Agent Desktop 插件（utilityProcess 内运行）。
 *
 * agent-desktop 是外部 CLI（Vercel Labs，Apache-2.0）：通过系统可访问性树
 * （macOS AX / Windows UI Automation / Linux AT-SPI）headless 操作桌面。
 * 插件负责：定位 CLI、状态/权限体检、引导授权、安装（npm -g）；
 * pi 会话里的工具由 contributions.extensions 的 agentdesktop-tools.ts 注册。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
let ctxRef = null;

function isWindows() { return process.platform === "win32"; }

function executable(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    if (!isWindows()) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

function findAgentDesktop() {
  const names = isWindows() ? ["agent-desktop.exe", "agent-desktop.cmd", "agent-desktop"] : ["agent-desktop"];
  const candidates = [];
  if (process.env.AGENT_DESKTOP_BIN) candidates.push(process.env.AGENT_DESKTOP_BIN);
  if (isWindows()) {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    for (const name of names) candidates.push(path.join(appData, "npm", name));
    candidates.push(path.join(local, "Programs", "agent-desktop", "agent-desktop.exe"));
  } else {
    candidates.push(
      path.join(os.homedir(), ".local", "bin", "agent-desktop"),
      "/opt/homebrew/bin/agent-desktop",
      "/usr/local/bin/agent-desktop",
      path.join(os.homedir(), ".bun", "bin", "agent-desktop"),
    );
  }
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) candidates.push(path.join(dir, name));
  }
  for (const file of candidates) {
    if (executable(file)) return file;
  }
  return "";
}

function shellQuote(arg) {
  const text = String(arg ?? "");
  if (!/[\s"&|<>^]/.test(text)) return text;
  return `"${text.replace(/"/g, '\\"')}"`;
}

async function runBin(bin, args, options = {}) {
  if (isWindows() && /\.(cmd|bat)$/i.test(bin)) {
    const cmd = process.env.ComSpec || "cmd.exe";
    const line = [bin, ...args].map(shellQuote).join(" ");
    return execFileAsync(cmd, ["/d", "/s", "/c", line], options);
  }
  return execFileAsync(bin, args, options);
}

async function versionOf(bin) {
  try {
    const { stdout } = await runBin(bin, ["--version"], { timeout: 10_000 });
    return String(stdout || "").trim();
  } catch { return ""; }
}

async function status() {
  const bin = findAgentDesktop();
  const base = {
    installed: Boolean(bin),
    path: bin,
    version: bin ? await versionOf(bin) : "",
    platform: process.platform,
    arch: process.arch,
  };
  if (!bin) return base;
  try {
    const { stdout } = await runBin(bin, ["status"], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
    const report = JSON.parse(String(stdout || "{}"));
    return { ...base, ok: report?.ok !== false, data: report?.data ?? null, raw: report };
  } catch (err) {
    return { ...base, ok: false, error: String(err?.stderr || err?.message || err).slice(0, 800) };
  }
}

function findNpm() {
  const name = isWindows() ? "npm.cmd" : "npm";
  const candidates = [
    isWindows() ? path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", name) : "/opt/homebrew/bin/npm",
    "/usr/local/bin/npm",
    path.join(os.homedir(), ".local", "bin", npmName()),
    path.join(os.homedir(), ".volta", "bin", name),
  ];
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, name));
  }
  return candidates.find(executable) || name;
}
function npmName() { return isWindows() ? "npm.cmd" : "npm"; }

async function installCli() {
  const npm = findNpm();
  const res = await runBin(npm, ["install", "-g", "agent-desktop"], { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 });
  return {
    ok: true,
    output: String(res.stdout || res.stderr || "").slice(-2000),
    status: await status(),
  };
}

function permissionSummary(report) {
  const perms = report?.data?.permissions || report?.permissions || {};
  const entries = Object.entries(perms).map(([k, v]) => `${k}=${v?.state ?? v}`);
  if (!entries.length) return "";
  return entries.join(" · ");
}

export async function activate(ctx) {
  ctxRef = ctx;

  ctx.api.handle("agentdesktop.status", () => status());
  ctx.api.handle("agentdesktop.install", () => installCli());
  ctx.commands.register("agentdesktop.install", async () => {
    ctx.notify("正在安装 agent-desktop（npm install -g）…", { level: "info" });
    const result = await installCli();
    if (result.status?.installed) {
      ctx.notify(`Agent Desktop 已安装：${result.status.version || result.status.path}`, { level: "info" });
    } else {
      ctx.notify("安装命令已执行，但 PATH 里仍未找到 agent-desktop，请重启应用或手动检查", { level: "warning" });
    }
    return result;
  });
  ctx.commands.register("agentdesktop.status", async () => {
    const report = await status();
    if (!report.installed) {
      ctx.notify("未找到 agent-desktop CLI；运行命令「安装 Agent Desktop CLI」或 npm i -g agent-desktop", { level: "warning" });
      return report;
    }
    const summary = permissionSummary(report);
    const acc = report?.data?.permissions?.accessibility?.state;
    const level = report.ok && (!acc || acc === "granted") ? "info" : "warning";
    ctx.notify(`Agent Desktop ${report.version || ""} ${summary ? `· ${summary}` : ""}`, { level });
    return report;
  });
  ctx.commands.register("agentdesktop.guide", async () => {
    const bin = findAgentDesktop();
    if (!bin) {
      ctx.notify("未找到 agent-desktop CLI；先安装", { level: "warning" });
      return { ok: false, error: "not installed" };
    }
    const res = await runBin(bin, ["permissions", "--guide"], { timeout: 20_000 });
    return { ok: true, output: String(res.stdout || "").slice(0, 1000) };
  });
  ctx.log.info("agentdesktop plugin activated");
}

export function deactivate() {
  ctxRef = null;
}
