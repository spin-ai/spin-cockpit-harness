/**
 * 插件规范（manifest 校验唯一实现）。
 *
 * Host 发现/安装插件、verify-plugins 静态门禁都走这里，避免「文档一套、运行时另一套」。
 * 纯 Node 标准库，不依赖 Electron，方便单测。
 */
import fs from "node:fs";
import path from "node:path";
import { validatePluginResourcePaths } from "./pi-resources.mjs";

export const PLUGIN_API_VERSION = 1;

export const PLUGIN_PATTERNS = {
  /** reverse-DNS，例如 ai.cockpit.notes / com.artcraft.deckcraft */
  id: /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/,
  version: /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
  route: /^[a-z][a-z0-9_-]{1,31}$/,
  slug: /^[a-z0-9][a-z0-9-]{0,63}$/,
  command: /^[A-Za-z][A-Za-z0-9_.:-]{1,119}$/,
  view: /^[a-z][a-z0-9-]{0,39}$/,
  settingKey: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
  cliName: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
  event: /^(app|todo|run|mission|message|chat|plugin)\.[A-Za-z0-9_.-]+$/,
  permission: /^[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?$/,
};

export const VIEW_LOCATIONS = new Set(["main", "sidebar", "settings.section", "workbench.panel", "workbench.page"]);
// directory 是旧 Notes 的 vault 路径类型；UI 按文本输入处理，保留兼容
export const SETTING_TYPES = new Set(["string", "number", "boolean", "enum", "secret", "directory"]);
export const KNOWN_PERMISSIONS = new Set([
  "state:read", "tasks:write", "runs:dispatch",
  "fs:project", "fs:vault", "storage:sqlite",
  "net", "spawn", "process:spawn", "secrets:read", "notify",
  "ui:view", "ui:context", "ui:panel",
  "chat:read", "chat:write", "agent:tools", "knowledge:search",
]);

function assetPath(dir, rel) {
  const raw = String(rel || "").trim();
  if (!raw) return null;
  if (path.isAbsolute(raw)) return null;
  const root = path.resolve(String(dir || ""));
  const full = path.resolve(root, raw);
  if (full === root || !full.startsWith(root + path.sep)) return null;
  return full;
}

export function pluginMainPath(dir, manifest) {
  const main = String(manifest?.main || "main.js").replace(/^[/\\]+/, "");
  const full = path.resolve(String(dir || ""), main);
  const root = path.resolve(String(dir || ""));
  if (full === root || !full.startsWith(root + path.sep)) throw new Error("plugin main outside plugin directory");
  return full;
}

function requireString(value, label, max = 2000) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required`);
  const text = value.trim();
  if (text.length > max) throw new Error(`${label} is too long (max ${max})`);
  return text;
}

function validateStringArray(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((item, i) => requireString(item, `${label}[${i}]`, 200));
}

export function validateManifest(raw, dir, { builtin = false } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("plugin.json is invalid");
  const id = String(raw.id || "").trim();
  if (!PLUGIN_PATTERNS.id.test(id) || id.length > 120) throw new Error("plugin.id must be reverse-DNS (e.g. com.example.plugin)");
  const apiVersion = Number(raw.apiVersion || 0);
  if (apiVersion !== PLUGIN_API_VERSION) throw new Error(`plugin requires apiVersion ${apiVersion}, host supports ${PLUGIN_API_VERSION}`);
  const name = requireString(raw.name, "plugin.name", 120);
  const version = requireString(raw.version, "plugin.version", 40);
  if (!PLUGIN_PATTERNS.version.test(version)) throw new Error(`plugin.version must be semver: ${version}`);
  if (!raw.main) throw new Error("plugin.main is required");
  const mainFile = pluginMainPath(dir, raw);
  if (!fs.existsSync(mainFile)) throw new Error(`plugin.main not found: ${String(raw.main)}`);
  if (raw.description !== undefined && typeof raw.description !== "string") throw new Error("plugin.description must be a string");
  if (raw.defaultEnabled !== undefined && typeof raw.defaultEnabled !== "boolean") throw new Error("plugin.defaultEnabled must be a boolean");

  const route = raw.route === undefined || raw.route === null || raw.route === "" ? "" : String(raw.route).trim();
  if (route && !PLUGIN_PATTERNS.route.test(route)) throw new Error(`plugin.route is invalid: ${route}`);
  const slug = raw.slug === undefined || raw.slug === null || raw.slug === "" ? "" : String(raw.slug).trim();
  if (slug && !PLUGIN_PATTERNS.slug.test(slug)) throw new Error(`plugin.slug is invalid: ${slug}`);
  const firstParty = builtin || /^ai\.cockpit\./.test(id);
  if (slug && !firstParty && /^cockpit(?:-|$)/i.test(slug)) throw new Error(`community plugin slug must not start with cockpit: ${slug}`);

  const icon = raw.icon === undefined || raw.icon === null ? "" : String(raw.icon).trim();
  if (icon && /\.(svg|png|jpe?g|gif|webp)$/i.test(icon)) {
    const full = assetPath(dir, icon);
    if (!full) throw new Error(`plugin.icon escapes plugin directory: ${icon}`);
    if (!fs.existsSync(full)) throw new Error(`plugin.icon not found: ${icon}`);
  }

  if (raw.engines !== undefined) {
    if (!raw.engines || typeof raw.engines !== "object" || Array.isArray(raw.engines)) throw new Error("plugin.engines must be an object");
    if (raw.engines.cockpit !== undefined) requireString(raw.engines.cockpit, "plugin.engines.cockpit", 80);
  }

  const contributes = raw.contributes && typeof raw.contributes === "object" && !Array.isArray(raw.contributes) ? raw.contributes : {};
  const permissions = validateStringArray(raw.permissions, "plugin.permissions");
  for (const perm of permissions) {
    if (!PLUGIN_PATTERNS.permission.test(perm)) throw new Error(`plugin.permissions has invalid key: ${perm}`);
    if (!KNOWN_PERMISSIONS.has(perm)) throw new Error(`plugin.permissions has unknown permission: ${perm}`);
  }

  // commands
  const commands = Array.isArray(contributes.commands) ? contributes.commands : [];
  if (contributes.commands !== undefined && !Array.isArray(contributes.commands)) throw new Error("contributes.commands must be an array");
  const commandIds = new Set();
  const normalizedCommands = commands.map((cmd, i) => {
    if (!cmd || typeof cmd !== "object" || Array.isArray(cmd)) throw new Error(`contributes.commands[${i}] must be an object`);
    const cid = requireString(cmd.id, `contributes.commands[${i}].id`, 120);
    if (!PLUGIN_PATTERNS.command.test(cid)) throw new Error(`contributes.commands[${i}].id is invalid: ${cid}`);
    if (commandIds.has(cid)) throw new Error(`duplicate command id: ${cid}`);
    commandIds.add(cid);
    return {
      ...cmd,
      id: cid,
      title: requireString(cmd.title, `contributes.commands[${i}].title`, 160),
      description: cmd.description ? String(cmd.description).slice(0, 600) : "",
    };
  });

  // views
  const views = Array.isArray(contributes.views) ? contributes.views : [];
  if (contributes.views !== undefined && !Array.isArray(contributes.views)) throw new Error("contributes.views must be an array");
  const viewIds = new Set();
  const normalizedViews = views.map((view, i) => {
    if (!view || typeof view !== "object" || Array.isArray(view)) throw new Error(`contributes.views[${i}] must be an object`);
    const vid = requireString(view.id, `contributes.views[${i}].id`, 120);
    if (!PLUGIN_PATTERNS.view.test(vid)) throw new Error(`contributes.views[${i}].id is invalid: ${vid}`);
    if (viewIds.has(vid)) throw new Error(`duplicate view id: ${vid}`);
    viewIds.add(vid);
    const title = requireString(view.title, `contributes.views[${i}].title`, 120);
    const location = view.location === undefined ? "main" : String(view.location);
    if (!VIEW_LOCATIONS.has(location)) throw new Error(`contributes.views[${i}].location is unknown: ${location}`);
    let entry = view.entry === undefined || view.entry === null ? "" : String(view.entry).trim();
    if (entry) {
      const full = assetPath(dir, entry.split("?")[0].replace(/^\/+/, ""));
      if (!full) throw new Error(`contributes.views[${i}].entry escapes plugin directory: ${entry}`);
      if (!fs.existsSync(full) && (location === "workbench.panel" || location === "workbench.page")) {
        throw new Error(`contributes.views[${i}].entry not found: ${entry}`);
      }
    } else if ((location === "workbench.panel" || location === "workbench.page") && view.native !== true) {
      throw new Error(`contributes.views[${i}] (${location}) requires entry or native: true`);
    }
    return { ...view, id: vid, title, location, ...(entry ? { entry } : {}) };
  });

  // events / skills / extensions
  const events = validateStringArray(contributes.events, "contributes.events");
  for (const ev of events) if (!PLUGIN_PATTERNS.event.test(ev)) throw new Error(`contributes.events has invalid event: ${ev}`);
  validatePluginResourcePaths(contributes, dir);

  // activation references
  const activation = validateStringArray(raw.activation, "plugin.activation");
  for (const act of activation) {
    if (act === "onStartup") continue;
    const m = act.match(/^(onCommand|onView|onRun|onEvent):(.+)$/);
    if (!m) throw new Error(`plugin.activation has invalid entry: ${act}`);
    const [, kind, ref] = m;
    if (kind === "onCommand" && !commandIds.has(ref)) throw new Error(`plugin.activation refers to undeclared command: ${ref}`);
    if (kind === "onView" && !viewIds.has(ref)) throw new Error(`plugin.activation refers to undeclared view: ${ref}`);
  }

  // CLI
  const cliRaw = contributes.cli;
  if (cliRaw !== undefined && !Array.isArray(cliRaw)) throw new Error("contributes.cli must be an array");
  const cli = (Array.isArray(cliRaw) ? cliRaw : []).map((entry, i) => {
    const rel = typeof entry === "string" ? entry.trim() : String(entry?.path || "").trim();
    const full = assetPath(dir, rel);
    if (!full) throw new Error(`contributes.cli[${i}].path must stay inside plugin`);
    if (!fs.existsSync(full)) throw new Error(`contributes.cli[${i}].path not found: ${rel}`);
    const cliName = String((entry && typeof entry === "object" && entry.name) || path.basename(rel)).trim();
    if (!PLUGIN_PATTERNS.cliName.test(cliName)) throw new Error(`contributes.cli[${i}].name is invalid: ${cliName}`);
    return { name: cliName, path: rel };
  });

  // settings
  const settingsRaw = contributes.settings;
  if (settingsRaw !== undefined && !Array.isArray(settingsRaw)) throw new Error("contributes.settings must be an array");
  const settingKeys = new Set();
  const settings = (Array.isArray(settingsRaw) ? settingsRaw : []).map((spec, i) => {
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new Error(`contributes.settings[${i}] must be an object`);
    const key = requireString(spec.key, `contributes.settings[${i}].key`, 64);
    if (!PLUGIN_PATTERNS.settingKey.test(key)) throw new Error(`contributes.settings[${i}].key is invalid: ${key}`);
    if (settingKeys.has(key)) throw new Error(`duplicate setting key: ${key}`);
    settingKeys.add(key);
    const type = String(spec.type || "string");
    if (!SETTING_TYPES.has(type)) throw new Error(`contributes.settings[${i}].type is unknown: ${type}`);
    if (type === "enum" && (!Array.isArray(spec.options) || !spec.options.length)) throw new Error(`contributes.settings[${i}] enum needs options`);
    return { ...spec, key, type, title: String(spec.title || key).slice(0, 120), description: String(spec.description || "").slice(0, 600) };
  });

  return {
    ...raw,
    id,
    name,
    slug: slug || undefined,
    route: route || undefined,
    icon: icon || undefined,
    description: String(raw.description || "").slice(0, 2000),
    version,
    apiVersion,
    defaultEnabled: raw.defaultEnabled,
    permissions,
    activation,
    contributes: {
      ...contributes,
      commands: normalizedCommands,
      views: normalizedViews,
      events,
      settings,
      cli,
    },
  };
}

/** 轻量 catalog（插件市场目录）条目校验；与 manifest 共用命名红线。 */
export function validateCatalogEntry(raw, builtin = false) {
  if (!raw || typeof raw !== "object") throw new Error("catalog entry is invalid");
  const id = String(raw.id || "").trim();
  if (!PLUGIN_PATTERNS.id.test(id)) throw new Error(`catalog id must be reverse-DNS: ${id}`);
  const slug = String(raw.slug || "").trim();
  if (slug && !PLUGIN_PATTERNS.slug.test(slug)) throw new Error(`catalog slug is invalid: ${slug}`);
  if (slug && !builtin && /^cockpit(?:-|$)/i.test(slug)) throw new Error(`community catalog slug must not start with cockpit: ${slug}`);
  if (!raw.name || !raw.version) throw new Error("catalog entry needs name/version");
  if (Number(raw.apiVersion || 1) !== PLUGIN_API_VERSION) throw new Error("catalog entry apiVersion mismatch");
  return raw;
}
