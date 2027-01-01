#!/usr/bin/env node
/**
 * 把 pi agent（@earendil-works/pi-coding-agent）的 RPC 运行时复制进 App（extraResources/pi）。
 *
 * 为什么是 pi 而不是 dsh：纯聊天默认走 pi RPC（`electron/agent-session/pi-rpc.mjs`），
 * dsh 单文件运行时 311MB；pi 的 bundle 是纯 JS（10MB，provider 协议都打进去了）+ 两个
 * 动态加载的小依赖，打包后 ~14MB，跨平台同一份。
 *
 * 只带运行必须的东西：
 *   dist/bundle/                     主程序（cli.js + chunks，自包含）
 *   package.json                     版本 / piConfig
 *   node_modules/jiti                加载 ~/.pi/extensions 的 TS 扩展（需要时动态 require）
 *   node_modules/@silvia-odwyer/photon-node  图片缩放 wasm
 *
 * 执行不需要单独装 Node：主进程用 Electron 的 `ELECTRON_RUN_AS_NODE=1` 直接跑
 * `Resources/pi/dist/bundle/cli.js`（和 agent-cli 垫片同一套）。
 *
 * 来源查找顺序：PI_PACKAGE_DIR > PI_BIN 指向的包 > `which pi` 解析到的包 > 仓库 node_modules。
 *
 * 用法：
 *   node scripts/bundle-pi.mjs            # 当前机器上装好的 pi
 *   node scripts/bundle-pi.mjs --optional # 失败则跳过（回退系统 PATH / 设置里的 pi）
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const destDir = path.join(root, "resources", "pi");
const optional = process.argv.includes("--optional");
const PACKAGE_NAME = "@earendil-works/pi-coding-agent";

function fail(message) {
  if (optional) {
    console.warn(`[bundle:pi] skipped: ${message}`);
    console.warn("[bundle:pi] app 将回退到系统 PATH / 设置里的 pi。");
    process.exit(0);
  }
  console.error(`[bundle:pi] ${message}`);
  process.exit(1);
}

function packageRootOf(binPath) {
  if (!binPath) return null;
  let real = "";
  try { real = fs.realpathSync(binPath); } catch { return null; }
  let dir = path.dirname(real);
  for (let i = 0; i < 8; i++) {
    const pkgPath = path.join(dir, "package.json");
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (pkg.name === PACKAGE_NAME) return { dir, pkg };
    } catch { /* 继续往上找 */ }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

function readPackageDir(dir) {
  if (!dir) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    if (pkg.name !== PACKAGE_NAME) return null;
    if (!fs.existsSync(path.join(dir, "dist", "bundle", "cli.js"))) return null;
    return { dir, pkg };
  } catch { return null; }
}

function findPi() {
  const tries = [];
  if (process.env.PI_PACKAGE_DIR) tries.push(() => readPackageDir(process.env.PI_PACKAGE_DIR));
  if (process.env.PI_BIN) tries.push(() => packageRootOf(process.env.PI_BIN));
  tries.push(() => {
    const which = spawnSync("which", ["pi"], { encoding: "utf8" });
    return which.status === 0 ? packageRootOf(String(which.stdout || "").trim()) : null;
  });
  tries.push(() => {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const res = spawnSync(npm, ["root", "-g"], { encoding: "utf8", shell: process.platform === "win32" });
    if (res.status !== 0) return null;
    return readPackageDir(path.join(String(res.stdout || "").trim(), ...PACKAGE_NAME.split("/")));
  });
  tries.push(() => readPackageDir(path.join(root, "node_modules", ...PACKAGE_NAME.split("/"))));
  for (const attempt of tries) {
    try { const hit = attempt(); if (hit) return hit; } catch { /* 下一个 */ }
  }
  return null;
}

const found = findPi();
if (!found) fail(`找不到 ${PACKAGE_NAME}（先 npm i -g ${PACKAGE_NAME}，或设 PI_PACKAGE_DIR / PI_BIN）`);

const { dir: srcDir, pkg } = found;
const RUNTIME_DEPS = [
  "node_modules/jiti",
  "node_modules/@silvia-odwyer/photon-node",
  // codemode 的 wasm 运行时：默认 MCP exposure=codemode 时需要，漏了会让 codemode 直接报 Cannot find module
  "node_modules/quickjs-wasi",
];
const copies = [
  ["dist/bundle", "dist/bundle"],
  ["package.json", "package.json"],
  ...RUNTIME_DEPS.map((rel) => [rel, rel]),
];
for (const [rel] of copies) {
  if (!fs.existsSync(path.join(srcDir, rel))) {
    if (rel === "node_modules/jiti" || rel === "node_modules/@silvia-odwyer/photon-node" || rel === "node_modules/quickjs-wasi") continue; // 可选运行时依赖
    fail(`源码包缺少 ${rel}：${srcDir}`);
  }
}

fs.rmSync(destDir, { recursive: true, force: true });
fs.mkdirSync(destDir, { recursive: true });
for (const [from, to] of copies) {
  const src = path.join(srcDir, from);
  if (!fs.existsSync(src)) continue;
  fs.cpSync(src, path.join(destDir, to), { recursive: true });
}
// electron-builder 的 extraResources 会默认跳过名为 node_modules 的目录：
// 同一份运行时依赖再放一份 runtime-deps，打包时用 extraResources 的 to 映射回 pi/node_modules
fs.mkdirSync(path.join(destDir, "runtime-deps"), { recursive: true });
for (const rel of RUNTIME_DEPS) {
  const from = path.join(srcDir, rel);
  if (!fs.existsSync(from)) continue;
  const target = path.join(destDir, "runtime-deps", ...rel.split("node_modules/").pop().split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(from, target, { recursive: true });
}
fs.writeFileSync(path.join(destDir, ".gitignore"), "# 由 scripts/bundle-pi.mjs 生成，不入库\n*\n!.gitignore\n");
fs.writeFileSync(path.join(destDir, "manifest.json"), JSON.stringify({
  name: pkg.name,
  version: pkg.version,
  entry: "dist/bundle/cli.js",
  source: srcDir,
  files: copies.map(([rel]) => rel).filter((rel) => fs.existsSync(path.join(destDir, rel))),
  bundledAt: new Date().toISOString(),
}, null, 2) + "\n");

const size = (function walk(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? walk(p) : fs.statSync(p).size;
  }
  return total;
})(destDir);
console.log(`[bundle:pi] ${pkg.name}@${pkg.version} → resources/pi（${(size / 1024 / 1024).toFixed(1)}MB，来源 ${srcDir}）`);
