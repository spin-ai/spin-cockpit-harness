#!/usr/bin/env node
/** 将本仓库构建好的三个 tester 插件同步到已安装的 Cockpit Harness App（跳过 rust/target 等） */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "plugins");
const argDest = process.argv.find((a) => a.startsWith("--dest="))?.slice(7);
const destRoot = argDest || process.env.COCKPIT_APP_PLUGINS || "/Applications/Cockpit Harness.app/Contents/Resources/plugins";
const names = ["cockpit-phoenix", "cockpit-smartest8", "cockpit-smartest7", "cockpit-igxl"];
const skip = /(^|\/)(rust\/target|target|node_modules|\.DS_Store|\.git)(\/|$)/;
if (!fs.existsSync(destRoot)) { console.error(`✗ 目标目录不存在：${destRoot}`); process.exit(1); }
for (const old of ["cockpit-tester-phoenix", "cockpit-tester-igxl", "cockpit-tester-smartest", "cockpit-tester-smartest7", "cockpit-tester-smartest8", "cockpit-smartest"]) {
  try { fs.rmSync(path.join(destRoot, old), { recursive: true, force: true }); } catch { /* ignore */ }
}
let total = 0;
for (const name of names) {
  const src = path.join(srcRoot, name);
  const dst = path.join(destRoot, name);
  if (!fs.existsSync(src)) { console.error(`✗ 缺少源插件：${src}`); process.exit(1); }
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  fs.cpSync(src, dst, { recursive: true, filter: (p) => !skip.test(p.replace(/\\/g, "/")) });
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? walk(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
  const bytes = walk(dst);
  total += bytes;
  console.log(`✓ ${name} → ${dst} · ${(bytes / 1024).toFixed(0)} KB`);
}
console.log(`[sync] 完成 ${names.length} 个插件 · ${(total / 1024 / 1024).toFixed(1)} MB（已跳过 rust/target / node_modules）`);
if (process.argv.includes("--restart")) {
  spawnSync("osascript", ["-e", 'tell application "Cockpit Harness" to quit'], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1200));
  spawnSync("open", ["-a", "/Applications/Cockpit Harness.app"], { stdio: "ignore" });
  console.log("[sync] 已重启 Cockpit Harness");
}
