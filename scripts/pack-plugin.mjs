#!/usr/bin/env node
/** Pack a plugin directory into .cockpit-plugin (manifest validated; skips dev artifacts) and print SHA256. */
import path from "node:path";
import { packPluginDir } from "../electron/plugins/pack.mjs";

const args = process.argv.slice(2);
const arg = (name, fallback = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? String(args[i + 1] || fallback) : fallback;
};
const dir = path.resolve(arg("dir", ""));
const out = path.resolve(arg("out", "plugin.cockpit-plugin"));
if (!dir) {
  console.error("✗ 用法：node scripts/pack-plugin.mjs --dir <插件目录> --out <输出.cockpit-plugin>");
  process.exit(1);
}
try {
  const res = packPluginDir(dir, out);
  console.log(`${res.out}\n${res.bytes} bytes · ${res.entries} files (source ${res.sourceBytes} bytes)\n${res.id} · route ${res.route} · v${res.version}${res.builtin ? " · builtin namespace" : ""}\nsha256 ${res.sha256}`);
} catch (err) {
  console.error(`✗ 打包失败：${String(err?.message || err)}`);
  process.exit(1);
}
