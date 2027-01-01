#!/usr/bin/env node
/** Build the three tester-simulation plugins (Phoenix / SmarTest 8 / IG-XL).
 *
 *  - Phoenix: Rust WASM kernel + TestMind frontend (`VITE_TM_PLATFORM=phoenix`) + plugin-bridge.js
 *  - SmarTest 8 / IG-XL: same TestMind frontend isolated by `VITE_TM_PLATFORM=...` + plugin-bridge.js
 *
 *  UI 不再另做一套：复用 spin-testmind-app/frontend 的完整 TestMind 工作台；
 *  Phoenix 的 /api/* 经 bridge 转到 plugin.invoke("tester.http")，统一走 Rust WASM 内核。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const phoenixDir = path.join(root, "plugins", "cockpit-phoenix");
const onlyUi = process.argv.includes("--ui") && !process.argv.includes("--wasm");
const kernels = [
  { platform: "phoenix", crate: path.join(root, "plugins", "cockpit-phoenix", "rust"), out: path.join(root, "plugins", "cockpit-phoenix", "tester-sim.wasm"), artifact: "cockpit_phoenix_sim_plugin.wasm" },
  { platform: "smartest8", crate: path.join(root, "plugins", "cockpit-smartest8", "rust"), out: path.join(root, "plugins", "cockpit-smartest8", "smartest8-kernel.wasm"), artifact: "cockpit_smartest8_kernel.wasm" },
  { platform: "smartest7", crate: path.join(root, "plugins", "cockpit-smartest7", "rust"), out: path.join(root, "plugins", "cockpit-smartest7", "smartest7-kernel.wasm"), artifact: "cockpit_smartest7_kernel.wasm" },
  { platform: "igxl", crate: path.join(root, "plugins", "cockpit-igxl", "rust"), out: path.join(root, "plugins", "cockpit-igxl", "igxl-kernel.wasm"), artifact: "cockpit_igxl_kernel.wasm" },
];
for (const k of kernels) {
  if (!onlyUi || !fs.existsSync(k.out)) {
    execFileSync("cargo", ["build", "--release", "--target", "wasm32-unknown-unknown"], { cwd: k.crate, stdio: "inherit" });
    const wasm = path.join(k.crate, "target/wasm32-unknown-unknown/release", k.artifact);
    fs.copyFileSync(wasm, k.out);
    console.log(`✓ ${path.relative(root, k.out)} · ${k.platform} Rust WASM · ${(fs.statSync(k.out).size / 1024).toFixed(1)} KB`);
  }
}

/** 只保留入口可达的 JS chunk、当前平台所需资源；避免把其它平台/控制台打进插件包。 */
function pruneUiAssets(uiOut) {
  const assetsDir = path.join(uiOut, "assets");
  const indexFile = path.join(uiOut, "index.html");
  if (!fs.existsSync(indexFile) || !fs.existsSync(assetsDir)) return;
  const html = fs.readFileSync(indexFile, "utf8");
  const entry = (html.match(/src="\.\/assets\/([^"]+\.js)"/) || [])[1];
  if (!entry) return;
  const ignored = /^(EdgeApp|OpsApp|ArchitecturePage)-/;
  const keep = new Set([entry]);
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    const abs = path.join(assetsDir, file);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    for (const m of text.matchAll(/["'`]\.\/([A-Za-z0-9_.-]+\.js)["'`]/g)) {
      const dep = m[1];
      if (ignored.test(dep) || keep.has(dep)) continue;
      keep.add(dep);
      queue.push(dep);
    }
  }
  for (const f of fs.readdirSync(assetsDir)) {
    if (f.endsWith(".js") && !keep.has(f)) fs.rmSync(path.join(assetsDir, f), { force: true });
  }
  // 单平台插件不渲染平台选择页 / 架构图集；删除无关图片资源
  fs.rmSync(path.join(uiOut, "images"), { recursive: true, force: true });
  fs.rmSync(path.join(uiOut, "refs"), { recursive: true, force: true });
  fs.rmSync(path.join(assetsDir, "diagrams"), { recursive: true, force: true });
  fs.rmSync(path.join(assetsDir, "refs"), { recursive: true, force: true });
}


if (process.argv.includes("--ui")) {
  const feDir = path.resolve(root, "..", "spin-testmind-app", "frontend");
  if (!fs.existsSync(path.join(feDir, "package.json"))) {
    console.error(`✗ 找不到 TestMind 前端源码：${feDir}`);
    process.exit(1);
  }
  const feVite = path.join(feDir, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");
  const vite = fs.existsSync(feVite) ? feVite : path.join(root, "node_modules/.bin", process.platform === "win32" ? "vite.cmd" : "vite");
  const targets = [
    { platform: "phoenix", dir: phoenixDir },
    { platform: "smartest", variant: "smt8", dir: path.join(root, "plugins", "cockpit-smartest8") },
    { platform: "smartest", variant: "smt7", dir: path.join(root, "plugins", "cockpit-smartest7") },
    { platform: "igxl", dir: path.join(root, "plugins", "cockpit-igxl") },
  ];
  for (const target of targets) {
    if (!fs.existsSync(path.join(target.dir, "plugin.json"))) {
      console.error(`✗ 找不到插件目录：${target.dir}`);
      process.exit(1);
    }
    const uiOut = path.join(target.dir, "ui");
    fs.rmSync(uiOut, { recursive: true, force: true });
    execFileSync(vite, ["build"], {
      cwd: feDir,
      stdio: "inherit",
      env: {
        ...process.env,
        TM_VITE_BASE: "./",
        TM_VITE_OUT_DIR: uiOut,
        VITE_TM_PLATFORM: target.platform,
      },
    });
    const bridgeSrc = path.join(target.dir, "ui-src", "plugin-bridge.js");
    const bridgeDst = path.join(uiOut, "plugin-bridge.js");
    fs.mkdirSync(uiOut, { recursive: true });
    fs.copyFileSync(bridgeSrc, bridgeDst);
    const indexFile = path.join(uiOut, "index.html");
    let html = fs.readFileSync(indexFile, "utf8");
    html = html.replace(/<html([^>]*)>/, (m, attrs) => `<html${attrs.replace(/\sdata-tm-platform="[^"]*"/g, '').replace(/\sdata-tm-variant="[^"]*"/g, '')} data-tm-platform="${target.platform}"${target.variant ? ` data-tm-variant="${target.variant}"` : ''}>`);
    if (!html.includes("plugin-bridge.js")) {
      html = html.replace("</head>", `    <script src="./plugin-bridge.js"></script>\n  </head>`);
    }
    fs.writeFileSync(indexFile, html);
    pruneUiAssets(uiOut);
    const sizeKb = fs.readdirSync(uiOut, { recursive: true }).reduce((n, f) => {
      const a = path.join(uiOut, String(f));
      try { return n + (fs.statSync(a).isFile() ? fs.statSync(a).size : 0); } catch { return n; }
    }, 0);
    console.log(`✓ ${path.relative(root, uiOut)} · ${target.platform} 工作台 + plugin-bridge.js · ${(sizeKb / 1024).toFixed(0)} KB`);
  }
}
