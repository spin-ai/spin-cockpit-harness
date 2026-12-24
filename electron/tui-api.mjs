/**
 * TUI 客户端 ↔ core 的本机接口（Unix socket / Windows named pipe）。
 *
 * 为什么走 socket 而不是让 TUI 直接读 DB：run / 审批 / agent 句柄都在主进程内存里；
 * 两处写同一个 harness.db 会互相覆盖，也会出现「UI 显示在跑但进程不在了」的假状态。
 *
 * 只用 Node 标准库：TUI 客户端（bin/cockpit-harness-tui.mjs）也直接复用同一路径约定。
 *  - GET  /health    → { ok, time }
 *  - GET  /snapshot  → 当前状态快照（任务 / 运行 / 审批 / 消息 / 机器人 / 事件）
 *  - POST /action    → { type, payload } 白名单动作（任务 / 运行 / 审批 / 项目 / 机器人 / 飞书 / 打开链接·路径 / 复制 / 预览）
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const TUI_SOCKET_ENV = "COCKPIT_HARNESS_SOCKET";
export const TUI_HOME_ENV = "COCKPIT_HARNESS_HOME";

/** 与 bin/cockpit-harness-tui.mjs 保持同一份路径口径 */
export function tuiSocketPath(env = process.env, platform = process.platform) {
  const explicit = String(env[TUI_SOCKET_ENV] || "").trim();
  if (explicit) return explicit;
  if (platform === "win32") return "\\\\.\\pipe\\cockpit-harness-tui";
  const home = String(env[TUI_HOME_ENV] || "").trim() || path.join(os.homedir(), ".cockpit-harness");
  return path.join(home, "core.sock");
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body ?? {});
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(data), "cache-control": "no-store" });
  res.end(data);
}

async function readBody(req, limit = 1024 * 1024) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw new Error("request too large");
  }
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

export function createTuiApiServer({ socketPath = tuiSocketPath(), snapshot, actions, openUrl, openPath, copyText, readPreview, openPluginFile, pluginCommand, pluginInvoke, clipboardRead, appAction, log = console } = {}) {
  let server = null;
  const socket = String(socketPath || "");

  async function handle(req, res) {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, time: Date.now(), pid: process.pid });
        return;
      }
      if (req.method === "GET" && url.pathname === "/snapshot") {
        const data = await snapshot?.();
        sendJson(res, 200, { ok: true, ...(data || {}) });
        return;
      }
      if (req.method === "POST" && url.pathname === "/action") {
        const body = await readBody(req);
        const type = String(body?.type || "");
        const payload = body?.payload && typeof body.payload === "object" ? body.payload : {};
        let result;
        if (type === "stop") result = actions.stop({ runId: String(payload.runId || "") });
        else if (type === "run") result = await actions.run({ id: String(payload.id || ""), agentId: payload.agentId || undefined });
        else if (type === "approval") result = actions.approval({ id: String(payload.id || ""), allow: Boolean(payload.allow), optionId: payload.optionId || null });
        else if (type === "createTodo") result = actions.createTodo({
          title: String(payload.title || ""), desc: String(payload.desc || ""),
          agentId: payload.agentId || null, cwd: String(payload.cwd || ""),
          projectId: payload.projectId || null, priority: payload.priority || "P2",
        });
        else if (type === "send") result = await actions.send({
          threadId: payload.threadId || undefined, text: String(payload.text || ""),
          agentId: payload.agentId || undefined, projectId: payload.projectId || undefined,
        });
        else if (type === "botChat") result = await actions.botChat({
          botId: String(payload.botId || ""), text: String(payload.text || ""),
          threadId: payload.threadId || undefined, mentions: Array.isArray(payload.mentions) ? payload.mentions : undefined,
        });
        else if (type === "imFeishuSetup") result = await actions.imFeishuSetup({ text: String(payload.text || "") });
        else if (type === "switchProject") result = actions.switchProject({ id: String(payload.id || "") });
        else if (type === "confirm") result = actions.confirm({ id: String(payload.id || "") });
        else if (type === "unconfirm") result = actions.unconfirm({ id: String(payload.id || "") });
        else if (type === "cancelTodo") result = actions.cancelTodo({ id: String(payload.id || "") });
        else if (type === "removeTodo") result = actions.removeTodo({ id: String(payload.id || "") });
        else if (type === "undoRemoveTodo") result = actions.undoRemoveTodo();
        else if (type === "assign") result = actions.assign({ id: String(payload.id || ""), agentId: String(payload.agentId || "") });
        else if (type === "botSave") result = await actions.botSave({ id: payload.id ? String(payload.id) : undefined, name: String(payload.name || "") });
        else if (type === "botStatus") result = actions.botStatus({ id: String(payload.id || ""), status: payload.status === "paused" ? "paused" : "active", mutedUntil: payload.mutedUntil });
        else if (type === "botTick") result = await actions.botTick({ botId: String(payload.botId || ""), force: Boolean(payload.force) });
        else if (type === "openUrl") result = await openUrl?.(String(payload.url || ""));
        else if (type === "openPath") result = await openPath?.(String(payload.path || ""));
        else if (type === "copyText") result = await copyText?.(String(payload.text || ""));
        else if (type === "preview") result = await readPreview?.(String(payload.target || ""));
        else if (type === "pluginOpenFile") result = await openPluginFile?.(payload);
        else if (type === "pluginCommand") result = await pluginCommand?.(payload);
        else if (type === "pluginInvoke") result = await pluginInvoke?.(payload);
        else if (type === "clipboardRead") result = await clipboardRead?.(String(payload.kind || "text"));
        else if (type === "appAction") result = await appAction?.(String(payload.name || ""), payload.args && typeof payload.args === "object" ? payload.args : {});
        else return sendJson(res, 400, { ok: false, error: `未知动作：${type}` });
        sendJson(res, 200, { ok: true, result: result === undefined ? null : result });
        return;
      }
      sendJson(res, 404, { ok: false, error: "not found" });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err?.message || err) });
    }
  }

  async function start() {
    if (server) return socket;
    if (process.platform !== "win32") {
      fs.mkdirSync(path.dirname(socket), { recursive: true, mode: 0o700 });
      try { fs.unlinkSync(socket); } catch { /* stale socket / 不存在 */ }
    }
    const next = http.createServer((req, res) => { void handle(req, res); });
    await new Promise((resolve, reject) => {
      next.once("error", reject);
      next.listen(socket, resolve);
    });
    if (process.platform !== "win32") { try { fs.chmodSync(socket, 0o600); } catch { /* ignore */ } }
    server = next;
    log.info?.(`[tui] listening ${socket}`);
    return socket;
  }

  function stop() {
    if (!server) return;
    try { server.close(); } catch { /* ignore */ }
    server = null;
    if (process.platform !== "win32") { try { fs.unlinkSync(socket); } catch { /* ignore */ } }
  }

  return { start, stop, status: () => ({ active: Boolean(server), socket }) };
}
