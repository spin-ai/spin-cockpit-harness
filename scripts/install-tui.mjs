#!/usr/bin/env node
/**
 * 安装 TUI 版本：只装终端界面 + headless core 运行时，不往 /Applications 放 GUI 图标。
 *
 *   node scripts/install-tui.mjs                 # 从 release/mac-arm64 打包产物安装
 *   node scripts/install-tui.mjs --app <path>    # 指定 App 构建产物
 *   node scripts/install-tui.mjs --install-tmux  # 缺 tmux 时尝试 brew install tmux
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const valueOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const has = (flag) => argv.includes(flag);
const APP_NAME = "Cockpit Harness.app";

function platformBinDir() {
  const osn = process.platform === "win32" ? "win" : process.platform;
  return `${osn}-${process.arch}`;
}

function resolveTuiBinary(appDir) {
  const exe = process.platform === "win32" ? "cockpit-harness-tui.exe" : "cockpit-harness-tui";
  const candidates = [
    path.join(ROOT, "resources", "bin", platformBinDir(), exe),
    path.join(appDir || "", "Contents", "Resources", "bin", platformBinDir(), exe),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

export function installTui({ appDir, binDir } = {}) {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    console.error("[tui] 目前安装脚本支持 macOS / Linux");
    process.exit(1);
  }
  const srcApp = appDir || (process.platform === "darwin"
    ? path.join(ROOT, "release", "mac-arm64", APP_NAME)
    : path.join(ROOT, "release", "linux-unpacked"));
  if (!fs.existsSync(srcApp)) {
    console.error(`[tui] 找不到构建产物：${srcApp}\n先跑 npm run pack`);
    process.exit(1);
  }
  const home = os.homedir();
  const tuiHome = path.join(home, ".cockpit-harness");
  fs.mkdirSync(tuiHome, { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(path.join(tuiHome, ".metadata_never_index"), ""); } catch { /* ignore */ }
  // 1) TUI 单文件二进制
  const tuiBin = resolveTuiBinary(srcApp);
  if (!tuiBin) {
    console.error("[tui] 找不到 cockpit-harness-tui 二进制；先跑 node scripts/build-tui.mjs");
    process.exit(1);
  }
  const binDirTarget = path.join(tuiHome, "bin");
  fs.mkdirSync(binDirTarget, { recursive: true });
  const installedBin = path.join(binDirTarget, "cockpit-harness-tui");
  fs.copyFileSync(tuiBin, installedBin);
  fs.chmodSync(installedBin, 0o755);
  // 2) headless core 运行时：已有 /Applications 的 GUI 版就直接复用（只保留一份 app）；
  //    纯 TUI 安装（没有 GUI）才把 core 放到 ~/.cockpit-harness/app
  const guiApp = process.platform === "darwin" ? "/Applications/Cockpit Harness.app" : "";
  let coreTarget;
  if (guiApp && fs.existsSync(guiApp)) {
    coreTarget = guiApp;
    console.log(`[tui] 复用已安装的 GUI core：${guiApp}`);
  } else {
    const appTargetDir = path.join(tuiHome, "app");
    fs.rmSync(appTargetDir, { recursive: true, force: true });
    fs.mkdirSync(appTargetDir, { recursive: true });
    coreTarget = process.platform === "darwin"
      ? path.join(appTargetDir, APP_NAME)
      : path.join(appTargetDir, "cockpit-harness");
    execFileSync("ditto", [srcApp, coreTarget], { stdio: "inherit" });
    spawnSync("xattr", ["-dr", "com.apple.quarantine", coreTarget], { stdio: "ignore" });
  }
  // 3) PATH 里的启动命令（优先 /usr/local/bin，不可写就 ~/.local/bin）
  const targets = [];
  if (binDir) targets.push(binDir);
  else {
    try { fs.accessSync("/usr/local/bin", fs.constants.W_OK); targets.push("/usr/local/bin"); } catch { /* ignore */ }
    targets.push(path.join(home, ".local/bin"));
  }
  const shim = process.platform === "darwin"
    ? `#!/bin/sh\nCORE="\${COCKPIT_HARNESS_CORE:-$HOME/.cockpit-harness/app/Cockpit Harness.app/Contents/MacOS/Cockpit Harness}"\n[ -x "$CORE" ] || CORE="/Applications/Cockpit Harness.app/Contents/MacOS/Cockpit Harness"\nexport COCKPIT_HARNESS_CORE="$CORE"\nexec "$HOME/.cockpit-harness/bin/cockpit-harness-tui" "$@"\n`
    : `#!/bin/sh\nexport COCKPIT_HARNESS_CORE="\${COCKPIT_HARNESS_CORE:-$HOME/.cockpit-harness/app/cockpit-harness}"\nexec "$HOME/.cockpit-harness/bin/cockpit-harness-tui" "$@"\n`;
  const installedTo = [];
  for (const dir of [...new Set(targets)]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "cockpit-harness-tui");
      fs.writeFileSync(file, shim, { mode: 0o755 });
      installedTo.push(file);
    } catch (err) { console.warn(`[tui] 写 ${dir} 失败：${String(err?.message || err)}`); }
  }
  // 4) tmux：恢复能力依赖它；缺了只提示，不静默假装可用
  const tmuxOk = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;
  if (!tmuxOk) {
    console.log("[tui] 未检测到 tmux：断线恢复需要 tmux。");
    if (has("--install-tmux")) {
      const brew = spawnSync("brew", ["install", "tmux"], { stdio: "inherit" });
      if (brew.status !== 0) console.warn("[tui] brew install tmux 失败，请手动安装");
    } else {
      console.log("[tui] 建议：brew install tmux（或重跑加 --install-tmux）");
    }
  }
  console.log(`[tui] 已安装 TUI 客户端：${installedBin}`);
  console.log(`[tui] headless core：${coreTarget}`);
  for (const f of installedTo) console.log(`[tui] 命令入口：${f}`);
  if (!installedTo.some((f) => f.startsWith("/usr/local/bin"))) {
    console.log("[tui] 如果 ~/.local/bin 不在 PATH：export PATH=\"$HOME/.local/bin:$PATH\"");
  }
  console.log("[tui] 使用：cockpit-harness-tui [--session <name>]");
  return { installedBin, coreTarget, installedTo };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installTui({ appDir: valueOf("--app") || undefined, binDir: valueOf("--bin-dir") || undefined });
}
