#!/usr/bin/env node
/**
 * Build the GridCraft panel plugin from the ZCode GridCraft distribution.
 * The panel is the real GridCraft editor; main.mjs + engine/server.mjs provide the
 * MCP bridge so selection can be read back for Chat context.
 *
 * node scripts/build-gridcraft-mcp-plugin.mjs \
 *   --dist "/Users/spin/.zcode/cli/plugins/cache/zcode-plugins-official/gridcraft/0.2.4/dist" \
 *   --out release/plugins/gridcraft.cockpit-plugin
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import AdmZip from "adm-zip";

const args = process.argv.slice(2);
const arg = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? String(args[i + 1] || fallback) : fallback;
};
const dist = path.resolve(arg("dist"));
const out = path.resolve(arg("out", "release/plugins/gridcraft.cockpit-plugin"));
const template = path.resolve(arg("template", "scripts/templates/gridcraft-mcp"));
if (!fs.existsSync(path.join(dist, "panel.html"))) {
  console.error("✗ --dist 必须指向 GridCraft 的 dist（含 panel.html / server.mjs）");
  process.exit(1);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gridcraft-mcp-plugin-"));
try {
  const root = path.join(temp, "gridcraft");
  fs.mkdirSync(path.join(root, "engine"), { recursive: true });
  fs.mkdirSync(path.join(root, "ui"), { recursive: true });
  fs.cpSync(path.join(template, "ui"), path.join(root, "ui"), { recursive: true });
  fs.copyFileSync(path.join(template, "main.mjs"), path.join(root, "main.mjs"));
  fs.copyFileSync(path.join(template, "plugin.json"), path.join(root, "plugin.json"));
  for (const name of ["panel.html", "server.mjs", "assets.json", "tools.json", "BUILD.json", "assets.json"]) {
    const src = path.join(dist, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, "engine", name));
  }
  for (const name of ["assets", "licenses"]) {
    const src = path.join(dist, name);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(root, "engine", name), { recursive: true });
  }
  const zip = new AdmZip();
  zip.addLocalFolder(root);
  zip.writeZip(out);
  const buf = fs.readFileSync(out);
  console.log(`${out}\n${buf.length} bytes\nsha256 ${crypto.createHash("sha256").update(buf).digest("hex")}`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
