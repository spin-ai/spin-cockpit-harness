/**
 * PluginHost: discovery, lifecycle, commands, events and a small trusted API.
 *
 * Plugins run in Electron utilityProcesses. This is isolation for crashes, not
 * an OS sandbox: installing a plugin means trusting its code.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { shell, utilityProcess } from "electron";
import { pluginMainPath, validateManifest } from "./spec.mjs";
import {
  buildPluginRouter, materializePluginRouter, resolvePluginCommandRoute, resolvePluginView,
  routeForCommand, routeForPlugin,
} from "./router.mjs";

const PLUGIN_MANIFEST = "plugin.json";

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

export class PluginHost {
  constructor({ app, getWin, store, actions, dialog, onChange, seal, open }) {
    this.app = app;
    this.getWin = getWin;
    this.store = store;
    this.actions = actions;
    this.dialog = dialog;
    this.onChange = onChange;
    // secret 类型的插件设置用 safeStorage 加密落盘；没有注入时退回明文（测试/无 keychain 环境）
    this.seal = typeof seal === "function" ? seal : (value) => String(value ?? "");
    this.open = typeof open === "function" ? open : (value) => String(value ?? "");
    this.children = new Map();
    this.activating = new Map();
    this.pending = new Map();
    this.logs = new Map();
    this.started = false;
    const here = path.dirname(fileURLToPath(import.meta.url));
    this.builtinRoot = app.isPackaged
      ? path.join(process.resourcesPath, "plugins")
      : path.join(here, "..", "..", "plugins");
    this.userRoot = path.join(app.getPath("userData"), "plugins");
    this.runtimePath = app.isPackaged
      ? path.join(process.resourcesPath, "app.asar.unpacked", "electron", "plugins", "runtime.mjs")
      : path.join(here, "runtime.mjs");
    this.nextRequest = 1;
    /** 插件路由表缓存：plugins 启停 / 版本 / 路径变了才重建 */
    this._router = null;
    this._routerKey = "";
    this._materialized = null;
    this._materializedKey = "";
  }

  routerKey() {
    return this.statePlugins().map((p) => `${p.id}:${p.enabled ? 1 : 0}:${p.version || ""}:${p.path || ""}`).sort().join("|");
  }

  router() {
    const key = this.routerKey();
    if (!this._router || this._routerKey !== key) {
      this._router = buildPluginRouter(this.statePlugins());
      this._routerKey = key;
      this._materialized = null;
      this._materializedKey = "";
    }
    return this._router;
  }

  materialized() {
    const router = this.router();
    const root = this.app?.getPath ? this.app.getPath("userData") : path.join(process.cwd(), ".cockpit-router");
    const key = `${this._routerKey}|${root}`;
    if (!this._materialized || this._materializedKey !== key) {
      this._materialized = materializePluginRouter(router, root);
      this._materializedKey = key;
    }
    return this._materialized;
  }

  binDir() {
    return this.materialized().binDir;
  }

  pluginRoute(pluginId) {
    return routeForPlugin(this.router(), pluginId);
  }

  commandRoute(pluginId, commandId) {
    const router = this.router();
    const declared = router.commands.find((c) => c.pluginId === pluginId && c.id === commandId);
    return declared ? declared.route : routeForCommand(router, pluginId, commandId);
  }

  declaredCommandRoute(pluginId, commandId) {
    const hit = this.router().commands.find((c) => c.pluginId === pluginId && c.id === commandId);
    return hit ? hit.route : "";
  }

  resolveCommand({ route = "", pluginId = "", commandId = "" } = {}) {
    const router = this.router();
    if (route) {
      const hit = resolvePluginCommandRoute(router, route);
      if (!hit) throw new Error(`未知插件命令路由：/${String(route).replace(/^\//, "")}`);
      return { pluginId: hit.pluginId, commandId: hit.id, route: hit.route };
    }
    const pid = String(pluginId || "");
    const cid = String(commandId || "");
    if (!pid && cid) {
      const hits = router.commandById.get(cid) || [];
      if (hits.length !== 1) throw new Error(`插件命令路由不明确：/${cid}${hits.length > 1 ? "（请带上插件 route）" : ""}`);
      const hit = hits[0];
      return { pluginId: hit.pluginId, commandId: hit.id, route: hit.route };
    }
    const rec = this.record(pid);
    if (!rec) throw new Error("plugin not found");
    if (!rec.enabled) throw new Error("plugin is disabled");
    const declared = router.commands.find((c) => c.pluginId === pid && c.id === cid);
    return {
      pluginId: pid,
      commandId: cid,
      route: declared ? declared.route : routeForCommand(router, pid, cid),
    };
  }

  resolveView(args = {}) {
    return resolvePluginView(this.router(), args);
  }

  async start() {
    if (this.started) return;
    this.started = true;
    fs.mkdirSync(this.userRoot, { recursive: true });
    await this.discover();
    this.migrateSecrets();
    for (const plugin of this.store.state.plugins || []) {
      if (plugin.enabled) await this.startPlugin(plugin).catch((err) => this.setError(plugin, err));
    }
    this.sync();
  }

  sync() {
    this.store.persist();
    this.onChange?.();
  }

  statePlugins() {
    if (!Array.isArray(this.store.state.plugins)) this.store.state.plugins = [];
    return this.store.state.plugins;
  }

  async discover() {
    const found = [];
    const seen = new Set();
    // builtin 先于 userRoot：同一个 id 的旧用户副本不能覆盖内置插件
    for (const [root, builtin] of [[this.builtinRoot, true], [this.userRoot, false]]) {
      let entries = [];
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(root, entry.name);
        const raw = readJson(path.join(dir, PLUGIN_MANIFEST));
        if (!raw) continue;
        try {
          const manifest = validateManifest(raw, dir, { builtin });
          if (seen.has(manifest.id)) {
            console.warn(`[plugins] skip duplicate ${manifest.id} at ${dir} (prefer builtin)`);
            continue;
          }
          seen.add(manifest.id);
          found.push({ manifest, dir, builtin });
        } catch (err) {
          console.warn(`[plugins] invalid ${dir}: ${String(err?.message || err)}`);
        }
      }
    }
    const state = this.statePlugins();
    for (const item of found) {
      const existing = state.find((p) => p.id === item.manifest.id);
      if (!existing) {
        state.push({
          id: item.manifest.id, version: item.manifest.version, path: item.dir,
          enabled: item.builtin && item.manifest.defaultEnabled !== false,
          builtin: item.builtin, manifest: item.manifest, permissions: item.manifest.permissions || [],
          installedAt: Date.now(), lastError: null, lastRunAt: null,
        });
      } else {
        existing.version = item.manifest.version;
        existing.path = item.dir;
        existing.builtin = item.builtin;
        existing.manifest = item.manifest;
        existing.permissions = item.manifest.permissions || [];
      }
    }
    // Remove records whose plugin disappeared from disk (except failed installs).
    this.store.state.plugins = state.filter((p) => found.some((f) => f.manifest.id === p.id) || !p.path || fs.existsSync(p.path));
  }

  /** 把历史上明文存的 secret 迁成密文；seal 不可用（无钥匙串）时原样保留，不丢值 */
  migrateSecrets() {
    let changed = 0;
    for (const plugin of this.statePlugins()) {
      const specs = Array.isArray(plugin.manifest?.contributes?.settings) ? plugin.manifest.contributes.settings : [];
      for (const spec of specs) {
        if (String(spec.type || "") !== "secret") continue;
        const key = String(spec.key);
        const row = this.kv(plugin.id, key, "settings");
        if (!row || !row.value) continue;
        if (typeof row.value === "string" && row.value.startsWith("enc:")) continue;
        const before = String(row.value);
        this.setKv(plugin.id, key, before, "settings");
        if (String(this.kv(plugin.id, key, "settings")?.value || "") !== before) changed += 1;
      }
    }
    if (changed) {
      this.store.persist();
      console.log(`[plugins] migrated ${changed} secret setting(s) to encrypted storage`);
    }
    return changed;
  }

  record(id) {
    return this.statePlugins().find((p) => p.id === id) || null;
  }

  dataDir(id) {
    const dir = path.join(this.userRoot, id, "data");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  logPath(id) {
    const dir = path.join(this.userRoot, id, "logs");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "runtime.log");
  }

  appendLog(id, level, message) {
    const line = `[${new Date().toISOString()}] ${level} ${String(message).slice(0, 4000)}\n`;
    try { fs.appendFileSync(this.logPath(id), line); } catch { /* ignore */ }
    if (level === "error") console.warn(`[plugin:${id}] ${message}`);
  }

  async executeCommand(pluginId, commandId, args = {}) {
    const plugin = this.record(pluginId);
    if (!plugin) throw new Error("plugin not found");
    if (!plugin.enabled) throw new Error("plugin is disabled");
    const child = await this.startPlugin(plugin).catch((err) => { this.setError(plugin, err); throw err; });
    return this.command(child, plugin, commandId, args);
  }

  async command(child, plugin, commandId, args = {}) {
    return new Promise((resolve, reject) => {
      const id = `c${this.nextRequest++}`;
      // 120s：视觉解析/云端大模型这类命令本来就慢；30s 会在真正的长任务上误报超时
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("plugin command timeout")); }, 120000);
      this.pending.set(id, { pluginId: plugin.id, resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      child.postMessage({ type: "command", id, commandId, args });
    });
  }

  /** 中断插件正在跑的长任务；插件自己 abort 请求，命令会以错误结束 */
  cancel(pluginId) {
    const child = this.children.get(String(pluginId || ""));
    if (!child) return false;
    try { child.postMessage({ type: "cancel" }); return true; } catch { return false; }
  }

  async invoke(pluginId, method, params = {}) {
    const plugin = this.record(pluginId);
    if (!plugin) throw new Error("plugin not found");
    if (!plugin.enabled) throw new Error("plugin is disabled");
    const child = await this.startPlugin(plugin);
    return new Promise((resolve, reject) => {
      const id = `v${this.nextRequest++}`;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("plugin request timeout")); }, 120000);
      this.pending.set(id, { pluginId: plugin.id, resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      child.postMessage({ type: "invoke", id, method, params });
    });
  }

  async startPlugin(plugin) {
    // 正在激活时不要去拿「还没 ready」的 child：那会让 invoke 早于 api.handle 注册，
    // 报 "unknown plugin method: wiki.*"（启动后第一次点页面很容易撞上）
    if (this.activating?.has(plugin.id)) return this.activating.get(plugin.id);
    if (this.children.has(plugin.id)) return this.children.get(plugin.id);
    if (!plugin.enabled) throw new Error("plugin is disabled");
    if (!fs.existsSync(this.runtimePath)) throw new Error(`plugin runtime not found: ${this.runtimePath}`);
    if (!plugin.manifest?.main) throw new Error("plugin main is missing");
    const dir = path.resolve(plugin.path);
    pluginMainPath(dir, plugin.manifest);
    const route = this.pluginRoute(plugin.id);
    const binDir = this.binDir();
    const pathParts = [path.join(dir, "bin"), binDir, process.env.PATH || ""].filter(Boolean);
    const child = utilityProcess.fork(this.runtimePath, [dir], {
      env: {
        ...process.env,
        PATH: pathParts.join(path.delimiter),
        COCKPIT_PLUGIN_ID: plugin.id,
        COCKPIT_PLUGIN_DIR: dir,
        COCKPIT_PLUGIN_ROUTE: route,
        COCKPIT_PLUGIN_BIN_DIR: binDir,
      },
      stdio: "pipe",
    });
    this.children.set(plugin.id, child);
    child.on("message", (message) => this.handleMessage(plugin.id, message));
    child.on("exit", (code) => {
      this.children.delete(plugin.id);
      this.activating?.delete(plugin.id);
      // 进程没了还挂着的请求必须立刻失败：否则界面一直「解析中…」，最长卡到 120s 超时
      for (const [id, entry] of [...this.pending.entries()]) {
        if (entry.pluginId !== plugin.id) continue;
        this.pending.delete(id);
        entry.reject(new Error(`插件进程退出（${code ?? "signal"}），请重试`));
      }
      const p = this.record(plugin.id);
      if (p && p.enabled) this.appendLog(plugin.id, "warn", `runtime exited (${code})`);
      this.onChange?.();
    });
    child.stderr?.on("data", (buf) => this.appendLog(plugin.id, "info", buf.toString().slice(-2000)));
    const activation = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("plugin activate timeout")), 15000);
        const ready = (evt) => {
          const msg = evt?.data ?? evt;
          if (msg?.type === "ready") { clearTimeout(timer); child.off("message", ready); resolve(child); }
          else if (msg?.type === "activate-error") { clearTimeout(timer); child.off("message", ready); reject(new Error(msg.error)); }
        };
      child.on("message", ready);
      child.postMessage({
        type: "activate",
        manifest: plugin.manifest,
        dir,
        dataDir: this.dataDir(plugin.id),
      });
    }).finally(() => this.activating.delete(plugin.id));
    this.activating.set(plugin.id, activation);
    try {
      await activation;
    } catch (err) {
      this.stopPlugin(plugin.id, false);
      throw err;
    }
    plugin.lastError = null;
    plugin.lastRunAt = Date.now();
    this.appendLog(plugin.id, "info", `activated ${plugin.version}`);
    this.sync();
    return child;
  }

  stopPlugin(id, deactivate = true) {
    const child = this.children.get(id);
    if (!child) return;
    this.children.delete(id);
    try { child.postMessage({ type: "deactivate" }); } catch { /* ignore */ }
    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, deactivate ? 800 : 0);
  }

  async setEnabled(id, enabled) {
    const plugin = this.record(id);
    if (!plugin) throw new Error("plugin not found");
    plugin.enabled = Boolean(enabled);
    if (plugin.enabled) await this.startPlugin(plugin).catch((err) => { this.setError(plugin, err); throw err; });
    else this.stopPlugin(id, true);
    this.sync();
    return plugin;
  }

  setError(plugin, err) {
    plugin.lastError = String(err?.message || err).slice(0, 800);
    this.appendLog(plugin.id, "error", plugin.lastError);
    this.sync();
  }

  async handleMessage(pluginId, message) {
    const msg = message?.data ?? message;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "log") { this.appendLog(pluginId, msg.level || "info", msg.message || ""); return; }
    if (msg.type === "ready" || msg.type === "activate-error") return;
    if (msg.type === "invoke-result" || msg.type === "command-result") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || "plugin failed"));
      return;
    }
    if (msg.type === "api") {
      try {
        const result = await this.handleApi(pluginId, msg.method, msg.params || {});
        this.children.get(pluginId)?.postMessage({ type: "response", id: msg.id, ok: true, result });
      } catch (err) {
        this.children.get(pluginId)?.postMessage({ type: "response", id: msg.id, ok: false, error: String(err?.message || err).slice(0, 1000) });
      }
    }
  }

  kv(pluginId, key, scope = "settings") {
    const id = scope === "storage" ? `storage:${key}` : key;
    if (!Array.isArray(this.store.state.pluginKv)) this.store.state.pluginKv = [];
    return this.store.state.pluginKv.find((x) => x.pluginId === pluginId && x.key === id) || null;
  }

  /** manifest 里声明的 secret 键：落盘加密、回读解密 */
  secretSpec(pluginId, key) {
    const plugin = this.record(pluginId);
    const specs = Array.isArray(plugin?.manifest?.contributes?.settings) ? plugin.manifest.contributes.settings : [];
    return specs.find((spec) => String(spec.key) === String(key) && String(spec.type || "") === "secret") || null;
  }

  /** 读出插件设置值（secret 解密；解密失败返回空串，不把密文当值用） */
  readSetting(pluginId, key) {
    const row = this.kv(pluginId, String(key), "settings");
    if (!row) return null;
    const raw = row.value;
    if (!this.secretSpec(pluginId, key)) return raw;
    if (typeof raw !== "string" || !raw) return "";
    return this.open(raw);
  }

  setKv(pluginId, key, value, scope = "settings") {
    const id = scope === "storage" ? `storage:${key}` : key;
    if (!Array.isArray(this.store.state.pluginKv)) this.store.state.pluginKv = [];
    const secret = scope === "settings" && this.secretSpec(pluginId, key);
    const stored = secret ? (value ? this.seal(String(value)) : "") : value;
    const row = this.store.state.pluginKv.find((x) => x.pluginId === pluginId && x.key === id);
    if (row) { row.value = stored; row.updatedAt = Date.now(); }
    else this.store.state.pluginKv.push({ pluginId, key: id, value: stored, updatedAt: Date.now() });
    this.store.persist();
  }

  async handleApi(pluginId, method, params) {
    const plugin = this.record(pluginId);
    if (!plugin) throw new Error("plugin not found");
    const permission = (name) => (plugin.permissions || []).includes(name);
    switch (method) {
      case "settings.get": return this.readSetting(pluginId, String(params.key));
      case "settings.set": this.setKv(pluginId, String(params.key), params.value, "settings"); return true;
      case "storage.get": return this.kv(pluginId, String(params.key), "storage")?.value ?? null;
      case "storage.set": this.setKv(pluginId, String(params.key), params.value, "storage"); return true;
      case "storage.delete": {
        this.store.state.pluginKv = (this.store.state.pluginKv || []).filter((x) => !(x.pluginId === pluginId && x.key === `storage:${params.key}`));
        this.store.persist();
        return true;
      }
      case "todos.list": {
        const list = this.store.state.todos.map((t) => ({ id: t.id, key: t.key, title: t.title, desc: t.desc, status: t.status, projectId: t.projectId }));
        return list;
      }
      case "todos.get": return this.store.state.todos.find((t) => t.id === params.id) || null;
      case "todos.create": {
        if (!permission("tasks:write")) throw new Error("permission denied: tasks:write");
        const input = params.input || {};
        const todo = this.actions.createTodo({ title: String(input.title || "").slice(0, 200), desc: String(input.desc || ""), priority: input.priority || "P2" });
        if (Array.isArray(input.tags) && input.tags.length) {
          todo.tags = [...new Set([...(todo.tags || []), ...input.tags.map(String)])];
          todo.updatedAt = Date.now();
          this.store.persist();
        }
        return { id: todo.id, key: todo.key, title: todo.title, status: todo.status };
      }
      case "todos.update": {
        if (!permission("tasks:write")) throw new Error("permission denied: tasks:write");
        const patch = params.patch || {};
        return this.actions.updateTodo({ id: params.id, ...patch });
      }
      case "runs.list": return this.store.state.runs.map((r) => ({ id: r.id, todoId: r.todoId, status: r.status, error: r.error }));
      case "runs.stop": this.actions.stop({ runId: params.runId }); return true;
      case "missions.list": return this.store.state.todos.filter((t) => t.kind === "mission").map((t) => ({ id: t.id, title: t.title, state: t.missionState, status: t.status }));
      case "missions.finish": {
        const mission = this.store.state.todos.find((t) => t.id === params.id && t.kind === "mission");
        if (!mission) throw new Error("mission not found");
        if (mission.missionState !== "in_review") throw new Error("mission is not in review");
        this.actions.confirm({ id: mission.id });
        return true;
      }
      case "links.attach": {
        if (!Array.isArray(this.store.state.todoLinks)) this.store.state.todoLinks = [];
        const link = params.link || {};
        const row = { id: `tl${crypto.randomUUID().slice(0, 8)}`, todoId: params.todoId, pluginId, kind: String(link.kind || "external"), ref: String(link.ref || ""), title: String(link.title || ""), createdAt: Date.now() };
        this.store.state.todoLinks.push(row);
        this.store.persist();
        return row;
      }
      case "links.list": return (this.store.state.todoLinks || []).filter((l) => l.todoId === params.todoId && l.pluginId === pluginId);
      case "knowledge.search":
      case "knowledge.syncSource":
      case "knowledge.removeSource":
      case "knowledge.syncAll":
      case "knowledge.stats": {
        // 只有内置 Wiki 能读写统一索引；第三方插件不给这条路（避免往索引里灌内容）
        if (!permission("knowledge:search")) throw new Error("permission denied: knowledge:search");
        const bridge = this.actions?.knowledge;
        if (!bridge) throw new Error("知识检索不可用");
        if (method === "knowledge.search") return bridge.search(String(params.query || ""), params.options || {});
        if (method === "knowledge.syncSource") return bridge.syncSource(params);
        if (method === "knowledge.removeSource") return bridge.removeSource(params);
        if (method === "knowledge.syncAll") return bridge.syncAll(params);
        return bridge.stats();
      }
      case "fs.pickDirectory": {
        if (!permission("fs:vault")) throw new Error("permission denied: fs:vault");
        const res = await this.dialog.showOpenDialog(this.getWin(), { properties: ["openDirectory", "createDirectory"] });
        return res.canceled ? null : res.filePaths[0] || null;
      }
      case "fs.reveal": {
        // 只做「在文件夹里显示」：project 插件也能用，但它拿不到读取权限
        if (!permission("fs:vault") && !permission("fs:project")) throw new Error("permission denied: fs:project");
        shell.showItemInFolder(String(params.file || ""));
        return true;
      }
      case "fs.projectRoot": {
        if (!permission("fs:project")) throw new Error("permission denied: fs:project");
        return path.resolve(this.store.state.projectPath || process.cwd());
      }
      case "fs.writeProjectBinary": {
        if (!permission("fs:project")) throw new Error("permission denied: fs:project");
        const root = this.store.state.projectPath || process.cwd();
        const full = path.resolve(root, String(params.rel || ""));
        if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error("path outside project");
        const data = Buffer.from(String(params.base64 || ""), "base64");
        if (data.length > 64 * 1024 * 1024) throw new Error("文件过大（>64MB）");
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, data);
        return true;
      }
      case "fs.readProjectFile": {
        if (!permission("fs:project")) throw new Error("permission denied: fs:project");
        const root = this.store.state.projectPath || process.cwd();
        const full = path.resolve(root, String(params.rel || ""));
        if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error("path outside project");
        return fs.readFileSync(full, "utf8");
      }
      case "fs.writeProjectFile": {
        if (!permission("fs:project")) throw new Error("permission denied: fs:project");
        const root = this.store.state.projectPath || process.cwd();
        const full = path.resolve(root, String(params.rel || ""));
        if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error("path outside project");
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, String(params.text || ""));
        return true;
      }
      case "chat.draft": {
        const input = params.input || {};
        const win = this.getWin();
        win?.webContents.send("harness:plugin-chat-draft", { pluginId, threadId: String(params.threadId || ""), text: String(input.text || ""), context: input.context || null });
        return true;
      }
      case "chat.insert": {
        if (!permission("chat:write")) throw new Error("permission denied: chat:write");
        const input = params.input || {};
        const card = input.card != null
          ? this.normalizeChatCard(pluginId, input.card)
          : (input.text ? this.normalizeChatCard(pluginId, { title: plugin.name || "插件消息", body: String(input.text || "") }) : null);
        this.getWin()?.webContents.send("harness:plugin-chat-effect", {
          pluginId, action: "insert", threadId: input.threadId ? String(input.threadId) : "",
          text: String(input.text || ""), card,
        });
        return true;
      }
      case "chat.updateCard": {
        if (!permission("chat:write")) throw new Error("permission denied: chat:write");
        this.getWin()?.webContents.send("harness:plugin-chat-effect", {
          pluginId, action: "update-card", threadId: params.threadId ? String(params.threadId) : "",
          cardId: String(params.cardId || ""), patch: params.patch || {},
        });
        return true;
      }
      case "chat.context.set": {
        if (!permission("ui:context")) throw new Error("permission denied: ui:context");
        const raw = params.context && typeof params.context === "object" ? params.context : {};
        const context = {
          kind: "plugin-element",
          pluginId,
          viewId: String(raw.viewId || ""),
          label: String(raw.label || "插件元素").slice(0, 160),
          text: String(raw.text || "").slice(0, 4000),
          payload: raw.payload && typeof raw.payload === "object" ? raw.payload : undefined,
          source: raw.source && typeof raw.source === "object" ? { file: String(raw.source.file || ""), line: Number(raw.source.line) || undefined } : null,
          box: raw.box && typeof raw.box === "object" ? raw.box : undefined,
          url: String(raw.url || `plugin://${encodeURIComponent(pluginId)}/`),
          selector: String(raw.selector || `${plugin.name || pluginId} · ${raw.label || "元素"}`),
          tag: "plugin",
          outerHTML: "",
          component: String(raw.component || ""),
        };
        this.getWin()?.webContents.send("harness:plugin-context", { pluginId, threadId: String(params.threadId || ""), context });
        return true;
      }
      case "chat.context.clear": {
        if (!permission("ui:context")) throw new Error("permission denied: ui:context");
        this.getWin()?.webContents.send("harness:plugin-context", { pluginId, threadId: String(params.threadId || ""), context: null });
        return true;
      }
      case "chat.openPanel": {
        if (!permission("ui:panel") && !permission("ui:view")) throw new Error("permission denied: ui:panel");
        const viewId = String(params.viewId || "");
        const view = this.resolveView({ pluginId, viewId });
        this.getWin()?.webContents.send("harness:plugin-open-view", { id: viewId, pluginId, route: view?.route || "", payload: params.payload ?? null });
        return true;
      }
      case "notify": {
        this.getWin()?.webContents.send("harness:plugin-notify", { message: String(params.message || ""), level: params.options?.level || "info" });
        return true;
      }
      case "ui.openView": {
        const viewId = String(params.id || "");
        const view = this.resolveView({ pluginId, viewId }) || this.resolveView({ viewId });
        this.getWin()?.webContents.send("harness:plugin-open-view", { id: viewId, pluginId: view?.pluginId || pluginId, route: view?.route || "" });
        return true;
      }
      case "ui.post": {
        if (!permission("ui:view")) throw new Error("permission denied: ui:view");
        this.getWin()?.webContents.send("harness:plugin-event", {
          pluginId,
          event: String(params.event || ""),
          payload: params.payload ?? null,
        });
        return true;
      }
      case "secrets.get": return null;
      case "secrets.set": return true;
      case "secrets.delete": return true;
      default: throw new Error(`unsupported plugin API: ${method}`);
    }
  }

  /** 校验并收敛插件 ChatCard 的字段（白名单，避免插件把任意结构写进消息 meta） */
  normalizeChatCard(pluginId, raw, base = null) {
    const plugin = this.record(pluginId);
    if (!plugin) throw new Error("plugin not found");
    if (!plugin.enabled) throw new Error("plugin is disabled");
    const src = raw && typeof raw === "object" ? raw : {};
    const prev = base && typeof base === "object" ? base : {};
    const str = (value, max) => (value == null ? undefined : String(value).slice(0, max));
    const actionsRaw = Array.isArray(src.actions) ? src.actions : (base ? prev.actions : undefined);
    const actions = Array.isArray(actionsRaw) ? actionsRaw.slice(0, 6).map((a) => {
      if (!a || typeof a !== "object" || !a.label) return null;
      const out = {
        id: String(a.id || "").slice(0, 80) || undefined,
        label: String(a.label).slice(0, 80),
        kind: a.kind === "primary" || a.kind === "danger" ? a.kind : "default",
        confirm: a.confirm ? String(a.confirm).slice(0, 240) : undefined,
      };
      if (a.command && typeof a.command === "object" && a.command.commandId) {
        const targetPlugin = String(a.command.pluginId || pluginId);
        const commandId = String(a.command.commandId).slice(0, 120);
        out.command = {
          pluginId: targetPlugin,
          commandId,
          route: this.declaredCommandRoute(targetPlugin, commandId) || undefined,
          args: a.command.args ?? undefined,
        };
      }
      if (a.openView && typeof a.openView === "object" && a.openView.viewId) {
        const targetPlugin = String(a.openView.pluginId || pluginId);
        const viewId = String(a.openView.viewId).slice(0, 120);
        out.openView = {
          pluginId: targetPlugin,
          viewId,
          route: this.router().views.find((v) => v.pluginId === targetPlugin && v.id === viewId)?.route,
          payload: a.openView.payload ?? undefined,
        };
      }
      if (a.pickFile && typeof a.pickFile === "object" && (a.pickFile.commandId || a.pickFile.viewId)) {
        const targetPlugin = a.pickFile.pluginId ? String(a.pickFile.pluginId).slice(0, 120) : pluginId;
        const commandId = a.pickFile.commandId ? String(a.pickFile.commandId).slice(0, 120) : undefined;
        out.pickFile = {
          accept: a.pickFile.accept ? String(a.pickFile.accept).slice(0, 200) : undefined,
          pluginId: targetPlugin,
          commandId,
          route: commandId ? this.declaredCommandRoute(targetPlugin, commandId) || undefined : undefined,
          viewId: a.pickFile.viewId ? String(a.pickFile.viewId).slice(0, 120) : undefined,
          field: ["path", "image", "text"].includes(a.pickFile.field) ? a.pickFile.field : undefined,
          args: a.pickFile.args && typeof a.pickFile.args === "object" ? a.pickFile.args : undefined,
        };
      }
      if (a.paste && typeof a.paste === "object" && a.paste.commandId && ["image", "path", "text"].includes(a.paste.kind)) {
        const targetPlugin = a.paste.pluginId ? String(a.paste.pluginId).slice(0, 120) : pluginId;
        const commandId = String(a.paste.commandId).slice(0, 120);
        out.paste = {
          kind: a.paste.kind,
          pluginId: targetPlugin,
          commandId,
          route: this.declaredCommandRoute(targetPlugin, commandId) || undefined,
          args: a.paste.args && typeof a.paste.args === "object" ? a.paste.args : undefined,
        };
      }
      if (a.openSettings && typeof a.openSettings === "object") {
        out.openSettings = {
          section: a.openSettings.section ? String(a.openSettings.section).slice(0, 60) : "plugins",
          pluginId: a.openSettings.pluginId ? String(a.openSettings.pluginId).slice(0, 120) : undefined,
          key: a.openSettings.key ? String(a.openSettings.key).slice(0, 120) : undefined,
        };
      }
      if (!out.command && !out.openView && !out.pickFile && !out.paste && !out.openSettings) return null;
      return out;
    }).filter(Boolean) : undefined;
    const filesRaw = Array.isArray(src.files) ? src.files : (base ? prev.files : undefined);
    const files = Array.isArray(filesRaw) ? filesRaw.slice(0, 6).map((f) => {
      if (!f || typeof f !== "object" || !f.path) return null;
      return {
        path: String(f.path).slice(0, 600),
        name: f.name ? String(f.name).slice(0, 200) : undefined,
        title: f.title ? String(f.title).slice(0, 200) : undefined,
      };
    }).filter(Boolean) : undefined;
    const previewRaw = src.preview !== undefined ? src.preview : (base ? prev.preview : undefined);
    const preview = previewRaw && typeof previewRaw === "object" && !Array.isArray(previewRaw) && String(previewRaw.kind || "").trim()
      ? (() => { try { return JSON.stringify(previewRaw).length <= 240000 ? previewRaw : undefined; } catch { return undefined; } })()
      : undefined;
    const progressRaw = src.progress && typeof src.progress === "object" ? src.progress : (base ? prev.progress : null);
    const progress = progressRaw ? {
      done: Math.max(0, Number(progressRaw.done) || 0),
      total: Math.max(0, Number(progressRaw.total) || 0),
      text: str(progressRaw.text, 160),
    } : undefined;
    return {
      id: String(src.id || prev.id || `pc-${crypto.randomUUID().slice(0, 8)}`).slice(0, 120),
      pluginId,
      pluginRoute: this.pluginRoute(pluginId),
      viewId: str(src.viewId ?? prev.viewId, 120),
      title: String(src.title ?? prev.title ?? plugin.name ?? "插件").slice(0, 160),
      summary: str(src.summary ?? prev.summary, 400),
      body: str(src.body ?? prev.body, 8000),
      data: src.data !== undefined ? src.data : (base ? prev.data : undefined),
      preview,
      files: files && files.length ? files : undefined,
      status: ["info", "running", "done", "failed"].includes(src.status) ? src.status : (base ? prev.status : undefined),
      progress,
      actions: actions && actions.length ? actions : undefined,
    };
  }

  /** 把 Chat 事件（message.sent / turn.started / turn.completed…）推给声明了 chat:read 的插件 */
  emitChat(event, payload) {
    const ev = String(event || "").startsWith("chat.") ? String(event) : `chat.${String(event || "")}`;
    for (const [id, child] of this.children) {
      const plugin = this.record(id);
      if (!plugin?.enabled) continue;
      const perms = plugin.manifest?.permissions || [];
      const events = plugin.manifest?.contributes?.events || [];
      if (!perms.includes("chat:read") && !events.includes(ev)) continue;
      try { child.postMessage({ type: "event", event: ev, payload: payload || {} }); } catch { /* ignore */ }
    }
  }

  commands() {
    const router = this.router();
    const enabled = new Map(this.statePlugins().map((p) => [p.id, Boolean(p.enabled)]));
    return (router.commands || []).filter((c) => enabled.get(c.pluginId)).map((c) => ({
      pluginId: c.pluginId,
      id: c.id,
      commandId: c.id,
      route: c.route,
      namespace: c.namespace,
      title: c.title || c.id,
      description: c.description || "",
    }));
  }

  /** manifest 里声明的设置项（供设置页渲染；值从 plugin kv 读） */
  settingsFor(pluginId) {
    const plugin = this.record(pluginId);
    if (!plugin) throw new Error("plugin not found");
    const specs = Array.isArray(plugin.manifest?.contributes?.settings) ? plugin.manifest.contributes.settings : [];
    return specs.map((spec) => {
      const key = String(spec.key);
      const row = this.kv(pluginId, key);
      const type = String(spec.type || "string");
      return {
        key,
        type,
        title: String(spec.title || key),
        description: String(spec.description || ""),
        options: Array.isArray(spec.options) ? spec.options : undefined,
        placeholder: spec.placeholder ? String(spec.placeholder) : "",
        // secret 不回读明文：只告诉设置页「已设置」，避免密钥进 renderer state
        value: type === "secret" ? "" : (row?.value ?? spec.default ?? ""),
        hasValue: type === "secret" ? Boolean(this.readSetting(pluginId, key)) : undefined,
      };
    });
  }

  setSetting(pluginId, key, value) {
    const plugin = this.record(pluginId);
    if (!plugin) throw new Error("plugin not found");
    const specs = Array.isArray(plugin.manifest?.contributes?.settings) ? plugin.manifest.contributes.settings : [];
    const spec = specs.find((s) => String(s.key) === String(key));
    if (!spec) throw new Error(`未声明的插件设置项：${key}`);
    const type = String(spec.type || "string");
    let next;
    if (type === "number") {
      next = Number(value);
      if (!Number.isFinite(next)) throw new Error(`${key} 需要数字`);
    } else if (type === "boolean") {
      next = Boolean(value);
    } else if (type === "enum") {
      const allowed = (spec.options || []).map((o) => String(o?.value ?? o));
      if (!allowed.includes(String(value))) throw new Error(`${key} 不在可选项内`);
      next = String(value);
    } else {
      next = String(value ?? "").slice(0, 4000);
    }
    this.setKv(pluginId, String(key), next);
    this.onChange?.();
    return { key: String(key), value: type === "secret" ? "" : next, hasValue: type === "secret" ? Boolean(next) : undefined };
  }

  views() {
    return (this.router().views || []).map((v) => ({ ...v }));
  }

  /** 已启用插件贡献给 pi 的 skill / extension：统一经路由表落成 wrapper / 改名 skill 后再传 CLI 参数 */
  piResourceArgs() {
    return this.materialized().piArgs;
  }

  /** Community catalog shipped with the app; built-in plugins come from statePlugins(). */
  catalog() {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.builtinRoot, "catalog.json"), "utf8"));
      return Array.isArray(raw?.community) ? raw.community : [];
    } catch {
      return [];
    }
  }

  /** Resolve a UI asset for plugin://; stays inside the plugin directory. */
  uiAsset(id, rel) {
    const plugin = this.record(id);
    // 未启用时只允许读图片：市场要显示插件包自带的图标，但不该把它的 UI / 脚本放出来
    const imageOnly = /\.(svg|png|jpe?g|webp|gif)$/i.test(String(rel || ""));
    if (!plugin || (!plugin.enabled && !imageOnly)) return null;
    const base = path.resolve(plugin.path);
    const target = path.resolve(base, String(rel || ""));
    if (target !== base && !target.startsWith(base + path.sep)) return null;
    try {
      if (!fs.statSync(target).isFile()) return null;
    } catch {
      return null;
    }
    return target;
  }

  emit(event, payload) {
    for (const [id, child] of this.children) {
      const plugin = this.record(id);
      if (!plugin?.enabled) continue;
      const events = plugin.manifest?.contributes?.events || [];
      if (!events.includes(event)) continue;
      try { child.postMessage({ type: "event", event, payload }); } catch { /* ignore */ }
    }
  }

  async installFromUrl(url, { sha256 = "", maxBytes = 128 * 1024 * 1024 } = {}) {
    const raw = String(url || "").trim();
    if (!/^https:\/\//i.test(raw) && !/^http:\/\/127\.0\.0\.1(:\d+)?\//i.test(raw)) {
      throw new Error("只允许 https，或本机 127.0.0.1 的调试地址");
    }
    const res = await fetch(raw, { redirect: "follow", signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error("插件包超过 128MB");
    const digest = crypto.createHash("sha256").update(buf).digest("hex");
    if (sha256 && digest !== String(sha256).toLowerCase()) throw new Error("SHA256 校验失败");
    const temp = path.join(this.userRoot, `.download-${crypto.randomUUID()}.cockpit-plugin`);
    fs.mkdirSync(this.userRoot, { recursive: true });
    fs.writeFileSync(temp, buf);
    try {
      const record = await this.installFromZip(temp);
      return { ...record, sha256: digest, bytes: buf.length };
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  async installFromZip(file) {
    const zip = new AdmZip(file);
    const temp = path.join(this.userRoot, `.install-${crypto.randomUUID()}`);
    fs.mkdirSync(temp, { recursive: true });
    try {
      for (const entry of zip.getEntries()) {
        const name = String(entry.entryName || "").replace(/\\/g, "/");
        if (name.startsWith("/") || name.split("/").includes("..")) throw new Error("插件包包含非法路径");
      }
      zip.extractAllTo(temp, true);
      let root = temp;
      const direct = path.join(temp, PLUGIN_MANIFEST);
      if (!fs.existsSync(direct)) {
        const dirs = fs.readdirSync(temp, { withFileTypes: true }).filter((e) => e.isDirectory());
        const found = dirs.find((e) => fs.existsSync(path.join(temp, e.name, PLUGIN_MANIFEST)));
        if (!found) throw new Error("插件包没有 plugin.json");
        root = path.join(temp, found.name);
      }
      return await this.installFromFolder(root);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  async installFromFolder(dir) {
    if (!dir) return null;
    const raw = readJson(path.join(dir, PLUGIN_MANIFEST));
    if (!raw) throw new Error("选择的目录没有 plugin.json");
    const manifest = validateManifest(raw, dir, { builtin: false });
    const existing = this.record(manifest.id);
    if (existing?.builtin) {
      throw new Error(`内置插件已随应用提供，不能单独安装覆盖：${manifest.id}（在插件页启用 / 禁用即可）`);
    }
    if (existing) this.stopPlugin(existing.id, false);
    const target = path.join(this.userRoot, manifest.id);
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(dir, target, { recursive: true });
    const plugin = validateManifest(raw, target, { builtin: false });
    let record = existing;
    if (record) {
      record.path = target;
      record.version = plugin.version;
      record.manifest = plugin;
      record.permissions = plugin.permissions || [];
      record.enabled = false;
      record.builtin = false;
      record.lastError = null;
      record.lastRunAt = null;
    } else {
      record = {
        id: plugin.id, version: plugin.version, path: target, enabled: false, builtin: false,
        manifest: plugin, permissions: plugin.permissions || [], installedAt: Date.now(), lastError: null, lastRunAt: null,
      };
      this.statePlugins().push(record);
    }
    this.sync();
    return record;
  }

  async remove(id) {
    const plugin = this.record(id);
    if (!plugin) throw new Error("plugin not found");
    if (plugin.builtin) throw new Error("内置插件不能卸载，只能禁用");
    this.stopPlugin(id, false);
    this.store.state.plugins = this.statePlugins().filter((p) => p.id !== id);
    this.store.state.pluginKv = (this.store.state.pluginKv || []).filter((kv) => kv.pluginId !== id);
    this.store.state.todoLinks = (this.store.state.todoLinks || []).filter((l) => l.pluginId !== id);
    fs.rmSync(plugin.path, { recursive: true, force: true });
    this.sync();
    return true;
  }

  async stopAll() {
    for (const id of [...this.children.keys()]) this.stopPlugin(id, false);
  }
}
