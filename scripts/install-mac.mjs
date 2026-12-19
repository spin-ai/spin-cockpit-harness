#!/usr/bin/env node
/**
 * 把刚打好的 macOS 安装包装到本机（默认 /Applications），方便直接双击验证。
 *
 *   node scripts/install-mac.mjs                 # 默认装 GUI 到 /Applications（必要时回落到 ~/Applications）
 *   node scripts/install-mac.mjs --variant gui   # GUI 版本
 *   node scripts/install-mac.mjs --variant tui   # TUI 版本（只装 ~/.cockpit-harness + 命令，不放 /Applications）
 *   node scripts/install-mac.mjs --variant both  # 两个都装
 *   node scripts/install-mac.mjs --open          # 装完顺手启动
 *   node scripts/install-mac.mjs --dest ~/Applications
 *   SKIP_LOCAL_INSTALL=1 npm run dist:mac        # 打包但跳过安装（CI/只出包时）
 *
 * 行为：
 * 1. 先优雅退出正在运行的 Cockpit Harness（AppleScript quit → 3s 后仍活着则 SIGTERM）
 * 2. ditto 覆盖目标 App（保留 xattr / 资源分支）
 * 3. 去掉 com.apple.quarantine（本地自签/未签名包双击不被 Gatekeeper 拦）
 * 4. 打印版本 + 内置 dsh 版本，便于确认装的是新包
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { signWithFallback } from "./dev-signing.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const APP_NAME = "Cockpit Harness.app";
const SRC = path.join(ROOT, "release", "mac-arm64", APP_NAME);

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };

if (process.env.SKIP_LOCAL_INSTALL === "1") {
  console.log("[install] SKIP_LOCAL_INSTALL=1，跳过本机安装");
  process.exit(0);
}
if (process.platform !== "darwin") {
  console.log("[install] 非 macOS，跳过");
  process.exit(0);
}
if (!fs.existsSync(SRC)) {
  console.error(`[install] 找不到构建产物：${SRC}\n先跑 npm run dist:mac 或 npm run pack`);
  process.exit(1);
}
const variantRaw = String(valueOf("--variant") || (has("--tui") ? "tui" : has("--both") ? "both" : "gui")).toLowerCase();
const variant = ["gui", "tui", "both"].includes(variantRaw) ? variantRaw : "gui";
if (variant === "tui") {
  try {
    execFileSync(process.execPath, [path.join(ROOT, "scripts/install-tui.mjs"), "--app", SRC, ...argv.filter((a) => a === "--install-tmux")], { stdio: "inherit" });
    // TUI 版也不把 staging app 留在 release/ 里被 Spotlight 索引
    try {
      const releaseDir = path.join(ROOT, "release");
      for (const entry of fs.readdirSync(releaseDir)) {
        if (!entry.startsWith("mac")) continue;
        const full = path.join(releaseDir, entry);
        if (fs.statSync(full).isDirectory()) fs.rmSync(full, { recursive: true, force: true });
      }
      fs.writeFileSync(path.join(releaseDir, ".metadata_never_index"), "");
    } catch { /* ignore */ }
  } catch (err) { console.error(String(err?.message || err)); process.exit(1); }
  process.exit(0);
}

function writableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch { return false; }
}

let destDir = valueOf("--dest");
if (!destDir) destDir = writableDir("/Applications") ? "/Applications" : path.join(os.homedir(), "Applications");
if (!writableDir(destDir)) {
  console.error(`[install] 目标目录不可写：${destDir}`);
  process.exit(1);
}
const DEST = path.join(destDir, APP_NAME);

function running() {
  const res = spawnSync("pgrep", ["-f", `${APP_NAME}/Contents/MacOS/`], { encoding: "utf8" });
  return res.status === 0 && String(res.stdout || "").trim().length > 0;
}

function quitApp() {
  if (!running()) return;
  console.log("[install] 退出正在运行的 Cockpit Harness…");
  spawnSync("osascript", ["-e", 'tell application "Cockpit Harness" to quit'], { encoding: "utf8" });
  const t0 = Date.now();
  while (Date.now() - t0 < 3000) {
    if (!running()) return;
    spawnSync("sleep", ["0.2"]);
  }
  if (running()) {
    const pids = String(spawnSync("pgrep", ["-f", `${APP_NAME}/Contents/MacOS/`], { encoding: "utf8" }).stdout || "")
      .split("\n").map((x) => x.trim()).filter(Boolean);
    for (const pid of pids) { try { process.kill(Number(pid), "SIGTERM"); } catch { /* ignore */ } }
    console.log(`[install] SIGTERM ${pids.length} 个进程`);
  }
  // SIGTERM 后仍活着的（旧窗口卡住）必须硬杀：残留进程会继续显示旧界面，让人以为「装了还是老样子」
  const t1 = Date.now();
  while (Date.now() - t1 < 2000) {
    if (!running()) return;
    spawnSync("sleep", ["0.2"]);
  }
  if (running()) {
    const pids = String(spawnSync("pgrep", ["-f", `${APP_NAME}/Contents/MacOS/`], { encoding: "utf8" }).stdout || "")
      .split("\n").map((x) => x.trim()).filter(Boolean);
    for (const pid of pids) { try { process.kill(Number(pid), "SIGKILL"); } catch { /* ignore */ } }
    console.log(`[install] SIGKILL ${pids.length} 个残留进程`);
  }
}

function plist(app, key) {
  const res = spawnSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, path.join(app, "Contents", "Info.plist")], { encoding: "utf8" });
  return res.status === 0 ? String(res.stdout).trim() : null;
}

quitApp();

console.log(`[install] ${SRC}\n      →  ${DEST}`);
try {
  if (fs.existsSync(DEST)) fs.rmSync(DEST, { recursive: true, force: true });
  execFileSync("ditto", [SRC, DEST], { stdio: "inherit" });
} catch (err) {
  console.error(`[install] 拷贝失败：${String(err?.message || err)}`);
  console.error("[install] 若 /Applications 需要权限，试：sudo chown -R $(whoami) /Applications 或 --dest ~/Applications");
  process.exit(1);
}

// 未签名包：去掉隔离属性，避免双击被拦
spawnSync("xattr", ["-dr", "com.apple.quarantine", DEST], { encoding: "utf8" });

// 重签：electron-builder 跳过签名时（identity 为 null），Electron 自带的 linker-signed 签名
// 和重打后的资源对不上，`spctl` 会报 “code has no resources but signature indicates they must be
// present”，macOS 缓存不了校验结果，新拷贝的 700MB+ 包首次启动要重新验一遍完整性（“启动中”卡很久）。
//
// 而且**签名身份必须稳定**：钥匙串里 safeStorage 的加密密钥按应用签名认人，ad-hoc 签名的身份
// 就是本次构建的 CDHash，换个包就换一个人 —— 表现就是每次重装都弹一次「请输入登录密码」。
// `dev-signing.mjs` 用一张本地自签名证书签，身份变成「证书 + bundle id」，重装多少次都不变。
const signed = signWithFallback(DEST);
if (!signed.ok) console.log(`[install] ${signed.message}`);
else if (signed.requirement) console.log(`[install] ${signed.requirement}`);

const version = plist(DEST, "CFBundleShortVersionString") || "unknown";
const dsh = path.join(DEST, "Contents", "Resources", "dsh", "dsh");
const piManifestPath = path.join(DEST, "Contents", "Resources", "pi", "manifest.json");
let engineVersion = "未内置";
try {
  const pi = JSON.parse(fs.readFileSync(piManifestPath, "utf8"));
  if (pi?.version) engineVersion = `pi ${pi.version}`;
} catch { /* 没有内置 pi */ }
if (engineVersion === "未内置" && fs.existsSync(dsh)) {
  const res = spawnSync(dsh, ["--version"], { encoding: "utf8", timeout: 15000 });
  engineVersion = `dsh ${String(res.stdout || res.stderr || "").trim().split("\n")[0] || "unknown"}`;
}
console.log(`[install] 已安装 v${version} · ${engineVersion}`);

if (variant === "both") {
  try {
    execFileSync(process.execPath, [path.join(ROOT, "scripts/install-tui.mjs"), "--app", SRC, ...argv.filter((a) => a === "--install-tmux")], { stdio: "inherit" });
  } catch (err) { console.error(`[install] TUI 部分安装失败：${String(err?.message || err)}`); process.exitCode = 1; }
}

// 构建产物（release/mac-arm64/*.app）会同时出现在 Spotlight / Launchpad：
// 装完后删掉 staging app，只留 DMG（可分发）和 /Applications（已安装），避免看起来装了两份。
try {
  const releaseDir = path.join(ROOT, "release");
  for (const entry of fs.readdirSync(releaseDir)) {
    if (!entry.startsWith("mac")) continue;
    const full = path.join(releaseDir, entry);
    if (fs.statSync(full).isDirectory()) {
      fs.rmSync(full, { recursive: true, force: true });
      console.log(`[install] 清理构建 staging：release/${entry}`);
    }
  }
} catch { /* 清理失败不影响安装 */ }

// 构建产物目录不要被 Spotlight 索引（DMG 仍保留）
try {
  fs.writeFileSync(path.join(ROOT, "release", ".metadata_never_index"), "");
} catch { /* 目录不可写就跳过 */ }

if (has("--open")) {
  console.log("[install] 启动…");
  spawnSync("open", ["-a", DEST], { stdio: "inherit" });
}
