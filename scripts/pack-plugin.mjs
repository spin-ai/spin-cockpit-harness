#!/usr/bin/env node
/** Pack a plugin directory into .cockpit-plugin and print its SHA256. */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AdmZip from "adm-zip";

const args = process.argv.slice(2);
const arg = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? String(args[i + 1] || fallback) : fallback;
};
const dir = path.resolve(arg("dir", ""));
const out = path.resolve(arg("out", "plugin.cockpit-plugin"));
if (!dir || !fs.existsSync(path.join(dir, "plugin.json"))) {
  console.error("✗ --dir 必须指向包含 plugin.json 的插件目录");
  process.exit(1);
}
const zip = new AdmZip();
zip.addLocalFolder(dir);
zip.writeZip(out);
const buf = fs.readFileSync(out);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
console.log(`${out}\n${buf.length} bytes\nsha256 ${sha256}`);
