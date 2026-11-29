#!/usr/bin/env node
/**
 * Build the GridCraft plugin the same way DeckCraft is built: template + gridcraft-cli binary.
 * The app does not bundle the engine; the .cockpit-plugin is installed separately.
 *
 * node scripts/build-gridcraft-cli-plugin.mjs \
 *   --cli /path/to/gridcraft-cli \
 *   --out gridcraft-macos.cockpit-plugin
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
const template = path.resolve(arg("template", "scripts/templates/gridcraft-cli"));
const cli = path.resolve(arg("cli"));
const out = path.resolve(arg("out", "gridcraft-macos.cockpit-plugin"));
if (!args.includes("--cli")) {
  console.error("✗ 缺少 --cli <gridcraft-cli 路径>（GridCraft 的 CLI 不在本仓库）");
  process.exit(1);
}
if (!fs.existsSync(cli)) {
  console.error(`✗ --cli 不存在：${cli}`);
  process.exit(1);
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gridcraft-cli-plugin-"));
try {
  const root = path.join(temp, "gridcraft");
  fs.cpSync(template, root, { recursive: true });
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  const exe = process.platform === "win32" ? "gridcraft-cli.exe" : "gridcraft-cli";
  fs.copyFileSync(cli, path.join(root, "bin", exe));
  fs.chmodSync(path.join(root, "bin", exe), 0o755);
  const zip = new AdmZip();
  zip.addLocalFolder(root);
  zip.writeZip(out);
  const buf = fs.readFileSync(out);
  console.log(`${out}\n${buf.length} bytes\nsha256 ${crypto.createHash("sha256").update(buf).digest("hex")}`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
