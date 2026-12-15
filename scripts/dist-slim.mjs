#!/usr/bin/env node
/**
 * 瘦身打包：不带内置 pi / dsh（沿用系统 PATH 里的 pi、dsh）。
 *
 *   node scripts/dist-slim.mjs [--dir]     # 默认 mac dmg + 安装到本机；--dir 只出 unpacked
 *
 * 做法：把 resources/pi（和还在的 resources/dsh）临时挪走（extraResources 就不会被塞进包），构建完再挪回来。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const dirOnly = process.argv.includes("--dir");
const staged = [["pi", path.join(ROOT, "resources", "pi")], ["dsh", path.join(ROOT, "resources", "dsh")]]
  .filter(([, dir]) => fs.existsSync(dir))
  .map(([name, dir]) => ({ name, dir, hidden: path.join(ROOT, "resources", `.${name}-hidden`) }));

try {
  for (const item of staged) {
    fs.rmSync(item.hidden, { recursive: true, force: true });
    fs.renameSync(item.dir, item.hidden);
    console.log(`[slim] 临时移出 resources/${item.name}（本次不内置执行引擎）`);
  }
  execFileSync("npx", ["vite", "build"], { cwd: ROOT, stdio: "inherit" });
  const args = ["electron-builder", "--config.directories.output=release-slim"];
  if (!dirOnly) args.push("--mac", "dmg");
  execFileSync("npx", args, { cwd: ROOT, stdio: "inherit" });
  console.log(`[slim] 完成 → ${path.join(ROOT, "release-slim")}`);
  if (!dirOnly) {
    try { execFileSync("node", ["scripts/install-mac.mjs"], { cwd: ROOT, stdio: "inherit" }); } catch { /* 安装失败不影响出包 */ }
  }
} finally {
  for (const item of staged) {
    if (fs.existsSync(item.hidden)) {
      fs.rmSync(item.dir, { recursive: true, force: true });
      fs.renameSync(item.hidden, item.dir);
      console.log(`[slim] 已恢复 resources/${item.name}`);
    }
  }
}
