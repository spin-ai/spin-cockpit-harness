#!/usr/bin/env node
/**
 * Build the macOS-first DeckCraft plugin: template + deckcraft-cli binary.
 * The app does not bundle the engine; the .cockpit-plugin is downloaded/installed separately.
 *
 * node scripts/build-deckcraft-cli-plugin.mjs \
 *   --cli /path/to/deckcraft-cli \
 *   --out deckcraft-macos.cockpit-plugin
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
const template = path.resolve(arg("template", "scripts/templates/deckcraft-cli"));
const cli = path.resolve(arg("cli"));
const web = path.resolve(arg("web", ""));
const out = path.resolve(arg("out", "deckcraft-macos.cockpit-plugin"));
if (!fs.existsSync(cli)) {
  console.error(`✗ --cli 不存在：${cli}`);
  process.exit(1);
}
if (web && !fs.existsSync(path.join(web, "index.html"))) {
  console.error(`✗ --web 必须指向解压后的 deckcraft-web（含 index.html）`);
  process.exit(1);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "deckcraft-cli-plugin-"));
try {
  const root = path.join(temp, "deckcraft");
  fs.cpSync(template, root, { recursive: true });
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  fs.copyFileSync(cli, path.join(root, "bin", process.platform === "win32" ? "deckcraft-cli.exe" : "deckcraft-cli"));
  fs.chmodSync(path.join(root, "bin", process.platform === "win32" ? "deckcraft-cli.exe" : "deckcraft-cli"), 0o755);
  if (web) {
    fs.cpSync(web, path.join(root, "editor"), { recursive: true });
    const manifestPath = path.join(root, "plugin.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.description = "DeckCraft：预览 / 轻改（原生 CLI，中文正常）+ 完整编辑器（web，中文需字体补丁）。";
    manifest.contributes.views.push({
      id: "deckcraft-editor",
      title: "DeckCraft 编辑器",
      location: "workbench.page",
      entry: "editor/index.html",
      icon: "layers"
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }
  const zip = new AdmZip();
  zip.addLocalFolder(root);
  zip.writeZip(out);
  const buf = fs.readFileSync(out);
  console.log(`${out}\n${buf.length} bytes\nsha256 ${crypto.createHash("sha256").update(buf).digest("hex")}`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
