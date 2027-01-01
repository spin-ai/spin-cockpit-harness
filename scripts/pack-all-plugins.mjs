#!/usr/bin/env node
/** Pack every discovered plugin under plugins/ into release/plugins/<slug>.cockpit-plugin. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packPluginDir } from "../electron/plugins/pack.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? String(args[i + 1] || fallback) : fallback;
};
const pluginsRoot = path.join(root, "plugins");
const outDir = path.resolve(arg("out", path.join(root, "release", "plugins")));
const only = new Set(args.includes("--only") ? String(arg("only", "")).split(",").map((s) => s.trim()).filter(Boolean) : []);
let failed = 0;
let count = 0;
fs.mkdirSync(outDir, { recursive: true });
for (const ent of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
  if (!ent.isDirectory()) continue;
  const dir = path.join(pluginsRoot, ent.name);
  if (!fs.existsSync(path.join(dir, "plugin.json"))) continue;
  if (only.size && !only.has(ent.name)) continue;
  count += 1;
  const raw = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
  const slug = String(raw.slug || raw.id || ent.name).replace(/^cockpit-/, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
  const out = path.join(outDir, `${slug}.cockpit-plugin`);
  try {
    const res = packPluginDir(dir, out);
    console.log(`✓ ${ent.name} → ${path.relative(root, res.out)} · ${res.entries} files · ${(res.bytes / 1024).toFixed(0)}KB · ${res.id} · route ${res.route}`);
  } catch (err) {
    failed += 1;
    console.error(`✗ ${ent.name}: ${String(err?.message || err)}`);
  }
}
console.log(`\n插件打包：成功 ${count - failed} / ${count}${failed ? ` · 失败 ${failed}` : ""}`);
process.exitCode = failed ? 1 : 0;
