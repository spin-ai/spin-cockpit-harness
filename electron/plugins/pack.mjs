/**
 * 插件打包（.cockpit-plugin）：只打运行需要的文件，跳过开发/构建垃圾，并在打包前跑 manifest 规范校验。
 * 纯 Node（AdmZip），供 scripts/pack-plugin.mjs、pack-all-plugins 与单测共用。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AdmZip from "adm-zip";
import { validateManifest } from "./spec.mjs";

const SKIP_DIRS = new Set(["node_modules", ".git", "data", "logs", "ui-src", "target"]);
const SKIP_FILES = new Set([".DS_Store", "Thumbs.db"]);
const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;

export function pluginPackageEntries(dir, { extraSkip = [] } = {}) {
  const root = path.resolve(String(dir || ""));
  const skipDirs = new Set([...SKIP_DIRS, ...extraSkip]);
  const files = [];
  const walk = (current, relBase = "") => {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        if (rel === "rust/target") continue;
        walk(abs, rel);
      } else if (ent.isFile()) {
        if (SKIP_FILES.has(ent.name) || /\.cockpit-plugin$/i.test(ent.name)) continue;
        files.push({ rel, abs, size: fs.statSync(abs).size });
      }
    }
  };
  walk(root);
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}

export function packPluginDir(dir, out, { maxBytes = DEFAULT_MAX_BYTES, extraSkip = [] } = {}) {
  const root = path.resolve(String(dir || ""));
  const manifestPath = path.join(root, "plugin.json");
  if (!fs.existsSync(manifestPath)) throw new Error(`目录没有 plugin.json：${root}`);
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const builtin = String(raw.id || "").startsWith("ai.cockpit.");
  const manifest = validateManifest(raw, root, { builtin });
  const files = pluginPackageEntries(root, { extraSkip });
  const total = files.reduce((sum, f) => sum + f.size, 0);
  // 只限制最终 .cockpit-plugin（与宿主 installFromUrl 的 128MB 上限一致）；未压缩源文件可大于上限
  const zip = new AdmZip();
  for (const file of files) {
    const dirRel = path.posix.dirname(file.rel);
    zip.addLocalFile(file.abs, dirRel === "." ? "" : dirRel, path.posix.basename(file.rel));
  }
  const target = path.resolve(String(out || ""));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  zip.writeZip(target);
  const buf = fs.readFileSync(target);
  if (buf.length > maxBytes) {
    fs.rmSync(target, { force: true });
    throw new Error(`生成的 .cockpit-plugin 超过 ${Math.round(maxBytes / 1024 / 1024)}MB`);
  }
  return {
    id: manifest.id,
    route: manifest.route || "",
    slug: manifest.slug || manifest.id,
    version: manifest.version,
    builtin,
    entries: files.length,
    sourceBytes: total,
    bytes: buf.length,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    out: target,
  };
}

export const PACK_SKIP_RULES = { dirs: [...SKIP_DIRS, "rust/target"], files: [...SKIP_FILES, "*.cockpit-plugin"] };
