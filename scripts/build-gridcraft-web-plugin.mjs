#!/usr/bin/env node
/**
 * Build a .cockpit-plugin from a GridCraft web release folder.
 * The app does not bundle GridCraft: the plugin package carries ui/ and is installed separately.
 *
 * node scripts/build-gridcraft-web-plugin.mjs \
 *   --web /tmp/gridcraft-web/gridcraft-web-0.20.0 \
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
const web = path.resolve(arg("web"));
const out = path.resolve(arg("out", "release/plugins/gridcraft.cockpit-plugin"));
const id = arg("id", "com.artcraft.gridcraft");
const slug = arg("slug", "gridcraft");
const name = arg("name", "GridCraft");
const version = arg("version", "0.20.0");
const description = arg("description", "表格：完整 GridCraft 编辑器嵌在工作台右侧，支持 xlsx 打开、编辑与保存；浏览器字体渲染，中文正常。");
if (!fs.existsSync(path.join(web, "index.html"))) {
  console.error("✗ --web 必须指向解压后的 gridcraft-web（含 index.html）");
  process.exit(1);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gridcraft-web-plugin-"));
try {
  const root = path.join(temp, "gridcraft");
  fs.mkdirSync(path.join(root, "ui"), { recursive: true });
  fs.cpSync(web, path.join(root, "ui"), { recursive: true });
  fs.writeFileSync(path.join(root, "plugin.json"), JSON.stringify({
    id,
    slug,
    name,
    description,
    version,
    apiVersion: 1,
    engines: { cockpit: ">=0.3.0" },
    main: "main.mjs",
    defaultEnabled: true,
    activation: [`onView:${slug}`],
    permissions: ["ui:view", "fs:project"],
    contributes: {
      views: [{
        id: slug,
        title: name,
        location: "workbench.panel",
        entry: "ui/index.html",
        icon: "table"
      }]
    }
  }, null, 2) + "\n");
  fs.writeFileSync(path.join(root, "main.mjs"), `/** GridCraft 插件：UI 自带 web 引擎（wasm）；不启动外部进程。 */\nexport async function activate(ctx) { ctx.log?.info?.("gridcraft panel ready"); }\nexport function deactivate() {}\n`);
  const zip = new AdmZip();
  zip.addLocalFolder(root);
  zip.writeZip(out);
  const buf = fs.readFileSync(out);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  console.log(`${out}\n${buf.length} bytes\nsha256 ${sha256}`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
