/**
 * 插件 → pi 资源（skill / extension）路径解析。
 *
 * 插件 manifest 声明的 `contributes.skills` / `contributes.extensions`
 * 由宿主在启动 pi 时转成 `--skill <path>` / `--extension <path>`；
 * 这里只做纯路径校验，不依赖 Electron，方便单测与 verify-plugins 共用。
 */
import fs from "node:fs";
import path from "node:path";

export const PI_RESOURCE_FIELDS = [
  { key: "skills", flag: "--skill" },
  { key: "extensions", flag: "--extension" },
];

function entryPath(entry) {
  if (typeof entry === "string") return entry.trim();
  if (entry && typeof entry === "object") return String(entry.path || "").trim();
  return "";
}

/**
 * 校验并解析一个插件的资源路径。
 * 返回 `{ skills: [{ rel, abs }], extensions: [{ rel, abs }] }`。
 * 路径必须是插件目录内的相对路径（`..` / 绝对路径 / 逃逸都拒绝）。
 */
export function validatePluginResourcePaths(contributes, dir) {
  const root = path.resolve(String(dir || ""));
  const out = { skills: [], extensions: [] };
  for (const { key } of PI_RESOURCE_FIELDS) {
    const list = contributes?.[key];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) throw new Error(`contributes.${key} must be an array`);
    for (const entry of list) {
      const rel = entryPath(entry);
      if (!rel) throw new Error(`contributes.${key} path is required`);
      if (path.isAbsolute(rel)) throw new Error(`contributes.${key} path must be relative: ${rel}`);
      const abs = path.resolve(root, rel);
      if (abs === root || !abs.startsWith(root + path.sep)) {
        throw new Error(`contributes.${key} path escapes plugin directory: ${rel}`);
      }
      out[key].push({ rel, abs });
    }
  }
  return out;
}

/** 所有已启用插件声明的 pi skill / extension 绝对路径（只返回真实存在的） */
export function pluginPiResourcePaths(plugins = []) {
  const skills = [];
  const extensions = [];
  const seen = new Set();
  const ordered = [...(Array.isArray(plugins) ? plugins : [])]
    .filter((p) => p && p.enabled && p.manifest && p.path)
    .sort((a, b) => String(a.id || "").localeCompare(String(b.id || "")));
  for (const plugin of ordered) {
    let resolved;
    try { resolved = validatePluginResourcePaths(plugin.manifest.contributes, plugin.path); } catch { continue; }
    for (const item of resolved.skills) {
      const key = `skill:${item.abs}`;
      if (seen.has(key)) continue;
      try { if (!fs.existsSync(item.abs)) continue; } catch { continue; }
      seen.add(key);
      skills.push(item.abs);
    }
    for (const item of resolved.extensions) {
      const key = `extension:${item.abs}`;
      if (seen.has(key)) continue;
      try { if (!fs.existsSync(item.abs)) continue; } catch { continue; }
      seen.add(key);
      extensions.push(item.abs);
    }
  }
  return { skills, extensions };
}

/** 转成 pi CLI 参数，例如 ["--skill", "/.../skills/deepdive", "--extension", "/.../extensions/tools.ts"] */
export function buildPiResourceArgs(plugins = []) {
  const { skills, extensions } = pluginPiResourcePaths(plugins);
  const args = [];
  for (const skill of skills) args.push("--skill", skill);
  for (const extension of extensions) args.push("--extension", extension);
  return args;
}
