/**
 * 插件路由表（Host 唯一事实源）。
 *
 * 插件都往 Chat / pi / PATH 里塞东西（plugin card、slash command、tool/skill、CLI），
 * 直接全局注册就会撞车。这里先给每个插件分配唯一 namespace（route），再把所有贡献物
 * 映射成唯一路由：
 *   - slash command: `<route>.<local>`（同名冲突自动加后缀，旧 id 作为唯一别名保留）
 *   - tool / extension command / MCP server: 重名时后到的那个加 `<route>__` 前缀
 *   - skill: 重名时生成一份带 `<route>-` 名称的副本
 *   - CLI: 统一落成 `cockpit-<route>-<name>` shim，不往全局 PATH 里塞裸名字
 *   - view: `<route>.<viewId>`，按 route / pluginId 解析，不按裸 id 猜
 *
 * 纯路径解析 + 文件系统只读，便于单测与 verify-plugins 复用。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROUTE_RE = /[^a-z0-9_-]+/g;

export function sanitizeRoute(value) {
  return String(value || "").toLowerCase().replace(ROUTE_RE, "-").replace(/^-+|-+$/g, "");
}

function commandIdOf(c) { return String(c?.id || c?.commandId || "").trim(); }

function deriveBaseRoute(plugin) {
  const manifest = plugin?.manifest || {};
  const declared = sanitizeRoute(manifest.route);
  if (declared) return declared;
  const commands = (Array.isArray(manifest.contributes?.commands) ? manifest.contributes.commands : [])
    .map(commandIdOf).filter(Boolean);
  const prefixes = commands.map((id) => id.includes(".") ? id.split(".")[0] : "").filter(Boolean);
  if (prefixes.length && prefixes.every((p) => p.toLowerCase() === prefixes[0].toLowerCase())) return sanitizeRoute(prefixes[0]);
  const slug = sanitizeRoute(String(manifest.slug || "").replace(/^cockpit-/i, ""));
  if (slug) return slug;
  const tail = sanitizeRoute(String(plugin?.id || "").split(/[.:/]/).pop());
  return tail || "plugin";
}

function entryPath(entry) {
  if (typeof entry === "string") return entry.trim();
  if (entry && typeof entry === "object") return String(entry.path || "").trim();
  return "";
}

function insidePlugin(dir, rel) {
  if (!rel) return null;
  if (path.isAbsolute(rel)) return null;
  const root = path.resolve(String(dir || ""));
  const abs = path.resolve(root, rel);
  if (abs === root || !abs.startsWith(root + path.sep)) return null;
  return abs;
}

function readSkillName(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
    const m = text.match(/^---\s*\n[\s\S]*?^name:\s*["']?([^\n"']+?)["']?\s*$/m);
    if (m && m[1]) return m[1].trim();
  } catch { /* fall back to dir name */ }
  return path.basename(String(dir || ""));
}

function rewriteSkillName(markdown, name) {
  const text = String(markdown || "");
  if (/^---\s*\n[\s\S]*?^name:/m.test(text)) {
    return text.replace(/^(---\s*\n[\s\S]*?^name:\s*).*$/m, `$1${name}`);
  }
  return `---\nname: ${name}\n---\n\n${text}`;
}

/** 静态扫一个 extension 文件声明了哪些 tool / command / MCP server（只用于分配路由，不执行代码）。 */
export function scanExtensionDecls(file) {
  const out = { tools: [], commands: [], mcpServers: [] };
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return out; }
  for (const m of text.matchAll(/registerTool\s*\(\s*\{[^}]*?\bname\s*:\s*["']([^"']+)["']/g)) {
    if (m[1]) out.tools.push(m[1]);
  }
  for (const m of text.matchAll(/registerCommand\s*\(\s*["']([^"']+)["']/g)) {
    if (m[1]) out.commands.push(m[1]);
  }
  for (const m of text.matchAll(/registerMcpServer\s*\(\s*["']([^"']+)["']/g)) {
    if (m[1]) out.mcpServers.push(m[1]);
  }
  return out;
}

function pluginCliEntries(plugin) {
  const dir = String(plugin?.path || "");
  const contributes = plugin?.manifest?.contributes || {};
  const entries = [];
  if (Array.isArray(contributes.cli)) {
    for (const entry of contributes.cli) {
      const rel = entryPath(entry);
      const abs = insidePlugin(dir, rel);
      if (!abs) continue;
      const name = String(typeof entry === "object" && entry?.name ? entry.name : path.basename(rel)).trim();
      if (name) entries.push({ name, rel, abs });
    }
    return entries;
  }
  // 没显式声明时，自动识别包内 bin/ 顶层可执行文件（DeckCraft / GridCraft 这类自带 Rust CLI 的包）
  try {
    const binDir = path.join(dir, "bin");
    for (const ent of fs.readdirSync(binDir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const abs = path.join(binDir, ent.name);
      if (process.platform !== "win32") {
        try { fs.accessSync(abs, fs.constants.X_OK); } catch { continue; }
      }
      entries.push({ name: ent.name.replace(/\.exe$/i, ""), rel: `bin/${ent.name}`, abs });
    }
  } catch { /* no bin/ */ }
  return entries;
}

function uniqueName(base, used) {
  let name = base;
  let n = 2;
  while (used.has(name)) name = `${base}-${n++}`;
  used.add(name);
  return name;
}

/**
 * 构建路由表。包含所有 discovered 插件（含禁用）来稳定分配 namespace，
 * 只有 enabled 插件会出现在可执行路由 / pi 资源计划里。
 */
export function buildPluginRouter(plugins = []) {
  const ordered = [...(Array.isArray(plugins) ? plugins : [])]
    .filter((p) => p && p.id && p.manifest)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const usedRoutes = new Set();
  const routeOf = {};
  for (const plugin of ordered) {
    const base = deriveBaseRoute(plugin) || "plugin";
    routeOf[plugin.id] = uniqueName(base, usedRoutes);
  }
  const enabled = ordered.filter((p) => p.enabled && p.path && fs.existsSync(p.path));
  const pluginEntries = ordered.map((p) => ({
    id: p.id,
    name: String(p.manifest.name || p.id),
    slug: String(p.manifest.slug || ""),
    route: routeOf[p.id],
    enabled: Boolean(p.enabled),
  }));

  // slash 命令：canonical route = `<route>.<local>`；旧 id 只在全局唯一时作为兼容别名
  const commandByRoute = new Map();
  const aliasCandidates = new Map();
  const commands = [];
  const usedCommandRoutes = new Set();
  for (const plugin of enabled) {
    const ns = routeOf[plugin.id];
    for (const c of Array.isArray(plugin.manifest.contributes?.commands) ? plugin.manifest.contributes.commands : []) {
      const id = commandIdOf(c);
      if (!id) continue;
      const lower = id.toLowerCase();
      const local = lower.startsWith(`${ns}.`) ? id.slice(ns.length + 1)
        : lower.startsWith(`${ns}:`) ? id.slice(ns.length + 1)
          : id;
      const baseRoute = `${ns}.${local}`;
      const route = uniqueName(baseRoute, usedCommandRoutes);
      const entry = {
        route,
        pluginId: plugin.id,
        namespace: ns,
        id,
        commandId: id,
        title: String(c.title || id),
        description: String(c.description || ""),
      };
      commands.push(entry);
      commandByRoute.set(route, entry);
      if (id !== route) {
        const list = aliasCandidates.get(id) || [];
        list.push(entry);
        aliasCandidates.set(id, list);
      }
    }
  }
  const commandAliases = {};
  for (const [alias, entries] of aliasCandidates) {
    if (entries.length === 1 && !commandByRoute.has(alias)) {
      commandAliases[alias] = entries[0].route;
      commandByRoute.set(alias, entries[0]);
    }
  }
  // 兼容旧 id 直接命中（即使 id 与 route 相同上面已进 map；这里只保证 resolve 入口统一）
  const commandById = new Map();
  for (const c of commands) {
    const list = commandById.get(c.id) || [];
    list.push(c);
    commandById.set(c.id, list);
  }

  // pi 资源路由：tool / extension command / MCP server 重名才加 route 前缀，现有唯一名字保持兼容
  const usedTools = new Set();
  const usedExtCommands = new Set();
  const usedMcp = new Set();
  const extensions = [];
  for (const plugin of enabled) {
    const ns = routeOf[plugin.id];
    const list = Array.isArray(plugin.manifest.contributes?.extensions) ? plugin.manifest.contributes.extensions : [];
    list.forEach((entry, index) => {
      const rel = entryPath(entry);
      const abs = insidePlugin(plugin.path, rel);
      if (!abs || !fs.existsSync(abs)) return;
      const decls = scanExtensionDecls(abs);
      const toolMap = {};
      for (const name of decls.tools) {
        if (toolMap[name]) continue;
        if (usedTools.has(name)) {
          const assigned = uniqueName(`${ns}__${name}`, usedTools);
          toolMap[name] = assigned;
        } else {
          usedTools.add(name);
          toolMap[name] = name;
        }
      }
      const commandMap = {};
      for (const name of decls.commands) {
        if (commandMap[name]) continue;
        if (usedExtCommands.has(name)) commandMap[name] = uniqueName(`${ns}:${name}`, usedExtCommands);
        else { usedExtCommands.add(name); commandMap[name] = name; }
      }
      const mcpMap = {};
      for (const name of decls.mcpServers) {
        if (mcpMap[name]) continue;
        if (usedMcp.has(name)) mcpMap[name] = uniqueName(`${ns}_${name}`, usedMcp);
        else { usedMcp.add(name); mcpMap[name] = name; }
      }
      extensions.push({ pluginId: plugin.id, namespace: ns, rel, abs, index, toolMap, commandMap, mcpMap });
    });
  }

  // skills：重名时后到的插件生成改名副本（不直接丢，避免功能消失）
  const usedSkills = new Set();
  const skills = [];
  for (const plugin of enabled) {
    const ns = routeOf[plugin.id];
    const list = Array.isArray(plugin.manifest.contributes?.skills) ? plugin.manifest.contributes.skills : [];
    for (const entry of list) {
      const rel = entryPath(entry);
      const abs = insidePlugin(plugin.path, rel);
      if (!abs || !fs.existsSync(abs)) continue;
      const name = readSkillName(abs);
      let routedName = name;
      let materialize = false;
      if (usedSkills.has(name)) {
        routedName = uniqueName(`${ns}-${name}`, usedSkills);
        materialize = true;
      } else {
        usedSkills.add(name);
      }
      skills.push({ pluginId: plugin.id, namespace: ns, rel, abs, name, routedName, materialize });
    }
  }

  // CLI：统一 cockpit-<route>-<name>，不把裸二进制名暴露到全局 PATH
  const usedCli = new Set();
  const cli = [];
  for (const plugin of enabled) {
    const ns = routeOf[plugin.id];
    for (const entry of pluginCliEntries(plugin)) {
      const routedName = uniqueName(`cockpit-${ns}-${sanitizeRoute(entry.name) || "cli"}`, usedCli);
      cli.push({ pluginId: plugin.id, namespace: ns, name: entry.name, routedName, rel: entry.rel, abs: entry.abs });
    }
  }

  // views：route = `<route>.<viewId>`；同时保留 pluginId，解析时优先按 route/pluginId
  const views = [];
  for (const plugin of enabled) {
    const ns = routeOf[plugin.id];
    for (const v of Array.isArray(plugin.manifest.contributes?.views) ? plugin.manifest.contributes.views : []) {
      if (!v?.id) continue;
      views.push({
        ...v,
        pluginId: plugin.id,
        pluginRoute: ns,
        route: `${ns}.${v.id}`,
      });
    }
  }

  return {
    version: 1,
    pluginEntries,
    routeOf,
    commands,
    commandByRoute,
    commandAliases,
    commandById,
    extensions,
    skills,
    cli,
    views,
  };
}

export function routeForPlugin(router, pluginId) {
  return String(router?.routeOf?.[String(pluginId || "")] || "");
}

/** 一条命令的 canonical route（不要求它已声明在 manifest 里；卡片里的内部命令也走同一规则）。 */
export function routeForCommand(router, pluginId, commandId) {
  const pid = String(pluginId || "");
  const cid = String(commandId || "");
  const declared = (router?.commands || []).find((c) => c.pluginId === pid && c.id === cid);
  if (declared) return declared.route;
  const ns = routeForPlugin(router, pid);
  if (!ns || !cid) return "";
  const lower = cid.toLowerCase();
  const local = lower.startsWith(`${ns}.`) ? cid.slice(ns.length + 1)
    : lower.startsWith(`${ns}:`) ? cid.slice(ns.length + 1)
      : cid;
  return `${ns}.${local}`;
}

/** 解析 slash route：先 canonical，再唯一别名；不接受裸局部名（避免跨插件重名歧义）。 */
export function resolvePluginCommandRoute(router, input) {
  const raw = String(input || "").trim().replace(/^\//, "");
  if (!raw) return null;
  const hit = router?.commandByRoute?.get(raw)
    || (router?.commandAliases && router.commandAliases[raw] ? router.commandByRoute.get(router.commandAliases[raw]) : null);
  if (!hit) return null;
  const plugin = router.pluginEntries.find((p) => p.id === hit.pluginId);
  if (!plugin?.enabled) return null;
  return hit;
}

export function resolvePluginView(router, { route = "", pluginId = "", viewId = "" } = {}) {
  const list = router?.views || [];
  if (route) return list.find((v) => v.route === String(route)) || null;
  if (pluginId && viewId) return list.find((v) => v.pluginId === pluginId && v.id === viewId) || null;
  if (viewId) {
    const hits = list.filter((v) => v.id === viewId);
    return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function wrapperSource(ext) {
  const toolMap = JSON.stringify(ext.toolMap || {});
  const commandMap = JSON.stringify(ext.commandMap || {});
  const mcpMap = JSON.stringify(ext.mcpMap || {});
  return `// generated by Cockpit plugin router — do not edit\nimport mod from ${JSON.stringify(pathToFileURL(ext.abs).href)};\nconst TOOL_MAP: Record<string, string> = ${toolMap};\nconst COMMAND_MAP: Record<string, string> = ${commandMap};\nconst MCP_MAP: Record<string, string> = ${mcpMap};\nexport default function (pi: any) {\n  const wrapped = new Proxy(pi, {\n    get(target: any, prop: string | symbol) {\n      if (prop === "registerTool") return (tool: any) => target.registerTool({ ...tool, name: TOOL_MAP[tool.name] || tool.name });\n      if (prop === "registerCommand") return (name: string, options: any) => target.registerCommand(COMMAND_MAP[name] || name, options);\n      if (prop === "registerMcpServer") return (name: string, config: any) => target.registerMcpServer(MCP_MAP[name] || name, config);\n      const value = target[prop];\n      return typeof value === "function" ? value.bind(target) : value;\n    },\n  });\n  return mod(wrapped);\n}\n`;
}

/**
 * 把路由计划落到 userData/plugin-router/：
 *   - extensions/: 每个 extension 一个 wrapper（只做工具/命令/MCP 名路由）
 *   - skills/: 重名 skill 的改名副本
 *   - bin/: cockpit-<route>-<name> CLI shim
 * 返回给 pi CLI 用的事实参数与 PATH 目录。
 */
export function materializePluginRouter(router, userDataDir) {
  const root = path.join(String(userDataDir || ""), "plugin-router");
  const extDir = path.join(root, "extensions");
  const skillDir = path.join(root, "skills");
  const binDir = path.join(root, "bin");
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(skillDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const extensionPaths = [];
  for (const ext of router.extensions || []) {
    const name = `ext-${sanitizeRoute(ext.pluginId)}-${ext.index || 0}.ts`;
    const file = path.join(extDir, name);
    const source = wrapperSource(ext);
    try {
      if (fs.readFileSync(file, "utf8") !== source) fs.writeFileSync(file, source, "utf8");
    } catch { fs.writeFileSync(file, source, "utf8"); }
    extensionPaths.push(file);
  }

  const skillPaths = [];
  for (const skill of router.skills || []) {
    let target = skill.abs;
    if (skill.materialize && skill.routedName !== skill.name) {
      const dir = path.join(skillDir, sanitizeRoute(skill.pluginId), sanitizeRoute(skill.routedName) || "skill");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      try { fs.cpSync(skill.abs, dir, { recursive: true }); } catch { fs.mkdirSync(dir, { recursive: true }); }
      const mdPath = path.join(dir, "SKILL.md");
      let md = "";
      try { md = fs.readFileSync(mdPath, "utf8"); } catch { md = `# ${skill.routedName}\n`; }
      fs.writeFileSync(mdPath, rewriteSkillName(md, skill.routedName), "utf8");
      target = dir;
    }
    skillPaths.push(target);
  }

  // CLI shims：只保留当前路由里的名字，旧文件清掉，避免卸载/改名后残留撞名
  const wanted = new Set();
  for (const item of router.cli || []) {
    const win = process.platform === "win32";
    const fileName = win ? `${item.routedName}.cmd` : item.routedName;
    wanted.add(fileName);
    const file = path.join(binDir, fileName);
    const body = win
      ? `@echo off\r\n"${String(item.abs).replace(/"/g, '""')}" %*\r\n`
      : `#!/bin/sh\nexec ${shQuote(item.abs)} "$@"\n`;
    fs.writeFileSync(file, body, "utf8");
    if (!win) { try { fs.chmodSync(file, 0o755); } catch { /* ignore */ } }
  }
  try {
    for (const name of fs.readdirSync(binDir)) {
      if (!wanted.has(name)) fs.rmSync(path.join(binDir, name), { force: true });
    }
  } catch { /* ignore */ }

  const piArgs = [];
  for (const p of skillPaths) piArgs.push("--skill", p);
  for (const p of extensionPaths) piArgs.push("--extension", p);
  return { root, extDir, skillDir, binDir, skillPaths, extensionPaths, piArgs };
}
