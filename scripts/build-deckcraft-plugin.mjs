#!/usr/bin/env node
/**
 * Build a .cockpit-plugin from a DeckCraft web release folder.
 * The app does not bundle DeckCraft: the plugin package carries ui/ and is downloaded/installed separately.
 *
 * node scripts/build-deckcraft-plugin.mjs --web /path/to/deckcraft-web-0.19.1 --out deckcraft.cockpit-plugin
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
const web = path.resolve(arg("web"));
const out = path.resolve(arg("out", "deckcraft-web.cockpit-plugin"));
const id = arg("id", "com.artcraft.deckcraft-web");
const slug = arg("slug", "deckcraft-web");
const name = arg("name", "DeckCraft 编辑器");
const location = arg("location", "workbench.page");
const description = arg("description", "完整 DeckCraft 编辑器（web）：版式 / 形状 / 图表 / 动画。中文需要字体补丁。");
if (!fs.existsSync(path.join(web, "index.html"))) {
  console.error("✗ --web 必须指向解压后的 deckcraft-web（含 index.html）");
  process.exit(1);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "deckcraft-plugin-"));
try {
  const root = path.join(temp, "deckcraft");
  fs.mkdirSync(path.join(root, "ui"), { recursive: true });
  fs.cpSync(web, path.join(root, "ui"), { recursive: true });
  fs.writeFileSync(path.join(root, "plugin.json"), JSON.stringify({
    id,
    slug,
    name,
    description,
    version: "0.19.1",
    apiVersion: 1,
    engines: { cockpit: ">=0.3.0" },
    main: "main.mjs",
    defaultEnabled: true,
    activation: [`onView:${slug}`],
    permissions: ["ui:view"],
    contributes: {
      views: [{
        id: slug,
        title: name,
        location,
        entry: "ui/index.html",
        icon: "layers"
      }]
    }
  }, null, 2) + "\n");
  fs.writeFileSync(path.join(root, "main.mjs"), `/** DeckCraft 插件：UI 自带 web 引擎；P4 的 MCP 走包内 CLI/后续 bridge。 */\nexport async function activate(ctx) { ctx.log?.info?.("deckcraft panel ready"); }\nexport function deactivate() {}\n`);
  const zip = new AdmZip();
  zip.addLocalFolder(root);
  zip.writeZip(out);
  const buf = fs.readFileSync(out);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  console.log(`${out}\n${buf.length} bytes\nsha256 ${sha256}`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
