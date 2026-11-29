/**
 * GridCraft 插件：包内自带 GridCraft web（wasm）和 ZCode 的 MCP 桥。
 * UI 里的 MCP Apps 宿主把 panel 的 tools/call 转到这个进程；进程再和 engine/server.mjs 说话。
 * 这样 panel 的 canvas 状态（当前选中单元格）可以通过 inspect_workbook 取回来。
 */
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
let pluginDir = moduleDir;
let ctxRef = null;
let child = null;
let nextId = 1;
let buffer = "";
let pending = new Map();
let starting = null;

function serverPath() {
  return path.join(pluginDir, "engine", "server.mjs");
}

async function workspaceRoot() {
  try {
    return await ctxRef.fs.projectRoot();
  } catch {
    return process.cwd();
  }
}

async function startServer() {
  if (child) return;
  if (starting) return starting;
  starting = (async () => {
    const root = await workspaceRoot();
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      ZCODE_WORKSPACE_ROOT: root,
      ZCODE_PLUGIN_ROOT: path.join(pluginDir, "engine"),
      ZCODE_PROJECT_DIR: root,
    };
    child = spawn(process.execPath, [serverPath()], {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) entry.reject(new Error(msg.error.message || "MCP error"));
          else entry.resolve(msg.result);
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => ctxRef?.log?.warn?.(String(chunk).trim().slice(0, 500)));
    child.on("exit", (code) => {
      child = null;
      for (const [, entry] of pending) { clearTimeout(entry.timer); entry.reject(new Error(`GridCraft engine exited (${code ?? "signal"})`)); }
      pending = new Map();
    });
    await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "cockpit-harness", version: "0.3.0" },
    }, 30000);
    notify("notifications/initialized", {});
  })().finally(() => { starting = null; });
  return starting;
}

function write(msg) {
  if (!child?.stdin?.writable) throw new Error("GridCraft engine 没起来");
  child.stdin.write(JSON.stringify(msg) + "\n");
}

function rpc(method, params = {}, timeout = 180000) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`GridCraft 请求超时：${method}`));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    try {
      write({ jsonrpc: "2.0", id, method, params });
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err);
    }
  });
}

function notify(method, params = {}) {
  write({ jsonrpc: "2.0", method, params });
}

export async function activate(ctx) {
  ctxRef = ctx;
  pluginDir = process.env.COCKPIT_PLUGIN_DIR || moduleDir;
  ctx.api.handle("gridcraft.mcp", async ({ method, params } = {}) => {
    await startServer();
    return rpc(String(method || ""), params || {});
  });
  ctx.api.handle("gridcraft.tool", async ({ name, args } = {}) => {
    await startServer();
    return rpc("tools/call", { name: String(name || ""), arguments: args || {} });
  });
  ctx.api.handle("gridcraft.stop", async () => {
    try { child?.kill(); } catch { /* ignore */ }
    child = null;
    return { ok: true };
  });
  ctx.log?.info?.(`gridcraft plugin · ${pluginDir}`);
}

export function deactivate() {
  try { child?.kill(); } catch { /* ignore */ }
  child = null;
}
