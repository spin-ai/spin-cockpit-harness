/**
 * Plugin utility process runtime.
 *
 * Loads one plugin's ESM entry, exposes a narrow RPC context, and forwards
 * API/command/event calls to the Electron main process PluginHost.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";

const port = process.parentPort;
const pluginDir = process.argv[2];
let manifest = null;
let moduleRef = null;
let dataDir = "";

const api = new Map();
const commands = new Map();
const listeners = new Map();
const cancelers = new Set();
const pending = new Map();
let nextId = 1;
/** 当前命令来自哪条会话：ctx.chat.* 用它在多会话之间把上下文 / 草稿送回正确的对话 */
const commandThread = new AsyncLocalStorage();

function send(message) {
  try { port?.postMessage(message); } catch { /* host gone */ }
}

function request(method, params = {}) {
  const id = `p${nextId++}`;
  const threadId = commandThread.getStore() || "";
  const payload = threadId && typeof params === "object" && params && !("threadId" in params)
    ? { ...params, threadId }
    : params;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timeout`)); }, 30000);
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (err) => { clearTimeout(timer); reject(err); } });
    send({ type: "api", id, method, params: payload });
  });
}

const ctx = {
  get manifest() { return manifest; },
  get dataDir() { return dataDir; },
  log: {
    info: (message) => send({ type: "log", level: "info", message: String(message) }),
    warn: (message) => send({ type: "log", level: "warn", message: String(message) }),
    error: (message) => send({ type: "log", level: "error", message: String(message) }),
  },
  api: {
    handle(method, handler) {
      api.set(String(method), handler);
      return () => api.delete(String(method));
    },
  },
  commands: {
    register(id, handler) {
      commands.set(String(id), handler);
      return () => commands.delete(String(id));
    },
  },
  cancel: {
    /** 长任务（视觉解析）要能被用户中断：主进程发 cancel，插件 abort 自己的请求 */
    register(handler) {
      cancelers.add(handler);
      return () => cancelers.delete(handler);
    },
  },
  events: {
    on(event, handler) {
      const key = String(event);
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(handler);
      return () => listeners.get(key)?.delete(handler);
    },
  },
  settings: {
    get: (key) => request("settings.get", { key: String(key) }),
    set: (key, value) => request("settings.set", { key: String(key), value }),
  },
  storage: {
    get: (key) => request("storage.get", { key: String(key) }),
    set: (key, value) => request("storage.set", { key: String(key), value }),
    delete: (key) => request("storage.delete", { key: String(key) }),
  },
  /** 知识检索（统一索引）：页面 / 资料进同一份 SAG2 索引，需 knowledge:search 权限 */
  knowledge: {
    search: (query, options) => request("knowledge.search", { query: String(query || ""), options: options || {} }),
    syncSource: (input) => request("knowledge.syncSource", { kind: String(input?.kind || "page"), id: String(input?.id || ""), title: String(input?.title || ""), content: String(input?.content || "") }),
    removeSource: (input) => request("knowledge.removeSource", { kind: String(input?.kind || "page"), id: String(input?.id || "") }),
    syncAll: (input) => request("knowledge.syncAll", { pages: input?.pages || [], sources: input?.sources || [] }),
    stats: () => request("knowledge.stats", {}),
  },
  todos: {
    list: (filter) => request("todos.list", { filter: filter || {} }),
    get: (id) => request("todos.get", { id: String(id) }),
    create: (input) => request("todos.create", { input: input || {} }),
    update: (id, patch) => request("todos.update", { id: String(id), patch: patch || {} }),
  },
  runs: {
    list: (filter) => request("runs.list", { filter: filter || {} }),
    stop: (runId) => request("runs.stop", { runId: String(runId) }),
  },
  missions: {
    list: (filter) => request("missions.list", { filter: filter || {} }),
    finish: (id, summary) => request("missions.finish", { id: String(id), summary: String(summary || "") }),
  },
  fs: {
    pickDirectory: (options) => request("fs.pickDirectory", { options: options || {} }),
    projectRoot: () => request("fs.projectRoot", {}),
    readProjectFile: (rel) => request("fs.readProjectFile", { rel: String(rel) }),
    writeProjectFile: (rel, text) => request("fs.writeProjectFile", { rel: String(rel), text: String(text) }),
    writeProjectBinary: (rel, base64) => request("fs.writeProjectBinary", { rel: String(rel), base64: String(base64) }),
    reveal: (file) => request("fs.reveal", { file: String(file) }),
  },
  net: {
    /** 插件出网必须声明 net 权限；未声明的插件拿不到这个能力 */
    fetchJson: async (url, init) => {
      const permissions = Array.isArray(manifest?.permissions) ? manifest.permissions : [];
      if (!permissions.includes("net")) throw new Error("permission denied: net");
      const res = await fetch(url, init);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    /** 需要 multipart / 非 JSON 响应（视觉解析上传图片）时用；同样需要 net 权限 */
    fetch: async (url, init) => {
      const permissions = Array.isArray(manifest?.permissions) ? manifest.permissions : [];
      if (!permissions.includes("net")) throw new Error("permission denied: net");
      const res = await fetch(url, init);
      const text = await res.text();
      return { ok: res.ok, status: res.status, contentType: String(res.headers.get("content-type") || ""), text };
    },
  },
  executors: { register: () => { throw new Error("executor plugins are not enabled yet"); } },
  tools: { register: () => { throw new Error("agent tool plugins are not enabled yet"); } },
  chat: {
    draft: (input) => request("chat.draft", { input: input || {} }),
    /** 往当前/指定对话里落一条插件消息或标准卡片（需要 chat:write 权限） */
    insert: (input) => request("chat.insert", { input: input || {} }),
    updateCard: (cardId, patch) => request("chat.updateCard", { cardId: String(cardId || ""), patch: patch || {} }),
    context: {
      set: (context) => request("chat.context.set", { context: context || {} }),
      clear: () => request("chat.context.clear", {}),
    },
    openPanel: (viewId, payload) => request("chat.openPanel", { viewId: String(viewId || ""), payload: payload ?? null }),
    /** 订阅对话事件：message.sent / turn.started / turn.completed / context.changed（需要 chat:read） */
    on: (event, handler) => {
      const key = String(event || "").startsWith("chat.") ? String(event) : `chat.${String(event || "")}`;
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(handler);
      return () => listeners.get(key)?.delete(handler);
    },
  },
  links: {
    attach: (todoId, link) => request("links.attach", { todoId: String(todoId), link: link || {} }),
    list: (todoId) => request("links.list", { todoId: String(todoId) }),
  },
  secrets: {
    get: (key) => request("secrets.get", { key: String(key) }),
    set: (key, value) => request("secrets.set", { key: String(key), value: String(value) }),
    delete: (key) => request("secrets.delete", { key: String(key) }),
  },
  notify: (message, options) => request("notify", { message: String(message), options: options || {} }),
  ui: {
    openView: (id) => request("ui.openView", { id: String(id) }),
    /** 插件 → 渲染层的进度推送（PPT 页级进度这类长任务用；需要 ui:view 权限） */
    post: (event, payload) => request("ui.post", { event: String(event), payload: payload ?? null }),
  },
};

function onMessage(event) {
  const msg = event?.data ?? event;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "response") {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || "plugin API failed"));
    return;
  }
  if (msg.type === "activate") {
    manifest = msg.manifest;
    dataDir = msg.dataDir || "";
    (async () => {
      try {
        moduleRef = await import(pathToFileURL(path.join(pluginDir, manifest.main || "main.mjs")).href);
        if (typeof moduleRef.activate !== "function") throw new Error("plugin has no activate(ctx) export");
        await moduleRef.activate(ctx);
        send({ type: "ready" });
      } catch (err) {
        send({ type: "activate-error", error: String(err?.stack || err) });
      }
    })();
    return;
  }
  if (msg.type === "invoke") {
    (async () => {
      try {
        const handler = api.get(String(msg.method));
        if (!handler) throw new Error(`unknown plugin method: ${msg.method}`);
        const result = await handler(msg.params || {});
        send({ type: "invoke-result", id: msg.id, ok: true, result });
      } catch (err) {
        send({ type: "invoke-result", id: msg.id, ok: false, error: String(err?.message || err) });
      }
    })();
    return;
  }
  if (msg.type === "command") {
    const threadId = String(msg.args?.threadId || "");
    commandThread.run(threadId, async () => {
      try {
        const handler = commands.get(String(msg.commandId));
        if (!handler) throw new Error(`command not registered: ${msg.commandId}`);
        send({ type: "command-result", id: msg.id, ok: true, result: await handler(msg.args) });
      } catch (err) {
        send({ type: "command-result", id: msg.id, ok: false, error: String(err?.message || err) });
      }
    });
    return;
  }
  if (msg.type === "event") {
    const set = listeners.get(String(msg.event));
    if (!set) return;
    for (const handler of set) {
      Promise.resolve(handler(msg.payload)).catch((err) => send({ type: "log", level: "error", message: `event ${msg.event}: ${String(err?.message || err)}` }));
    }
    return;
  }
  if (msg.type === "cancel") {
    for (const handler of cancelers) {
      try { handler(); } catch (err) { send({ type: "log", level: "warn", message: `cancel: ${String(err?.message || err)}` }); }
    }
    return;
  }
  if (msg.type === "deactivate") {
    Promise.resolve(moduleRef?.deactivate?.()).finally(() => process.exit(0));
  }
}

port?.on("message", onMessage);
port?.start?.();
// MessagePort 不 ref 事件循环：不加这个，插件空闲几十秒后进程就自己退了，
// 下一条命令要重新 fork + activate（还会让「正在跑的请求」被半路掐断）。
const keepAlive = setInterval(() => { /* 仅为保持事件循环 */ }, 1 << 30);
keepAlive.unref?.();
process.on("uncaughtException", (err) => send({ type: "log", level: "error", message: String(err?.stack || err) }));
process.on("unhandledRejection", (err) => send({ type: "log", level: "error", message: String(err?.stack || err) }));
