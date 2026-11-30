#!/usr/bin/env node
/**
 * 构建 sagd（Rust sidecar）并放到 `resources/bin/<os>-<arch>/sagd`。
 *
 * 方案 §10.2：产物不入库，由构建脚本/CI 生成；打包走 extraResources（`bin` 目录），
 * 运行时不接受用户可写路径。
 *
 * 用法：
 *   node scripts/build-sagd.mjs                 # 当前平台，release
 *   node scripts/build-sagd.mjs --debug         # 调试构建（快，体积大）
 *   node scripts/build-sagd.mjs --platform linux --arch x64   # 需本机有对应 Rust target
 *
 * 没有 Rust 工具链时**明确失败**，不伪造产物：Node 路径始终可用，sidecar 是可选项。
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const RUST_DIR = path.join(ROOT, "rust");

function parseArgs(argv) {
  const out = { platform: process.platform, arch: process.arch, debug: false, target: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--debug") out.debug = true;
    else if (argv[i] === "--platform") out.platform = argv[++i];
    else if (argv[i] === "--arch") out.arch = argv[++i];
    else if (argv[i] === "--target") out.target = argv[++i];
  }
  return out;
}

const TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};

function binDirName(platform, arch) {
  const os = platform === "win32" ? "win" : platform === "darwin" ? "darwin" : platform;
  return `${os}-${arch}`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const key = `${args.platform}-${args.arch}`;
  const target = args.target || TARGETS[key];
  if (!target) {
    console.error(`不支持的平台组合：${key}（见 scripts/build-sagd.mjs 的 TARGETS）`);
    process.exit(2);
  }
  const probe = spawnSync("cargo", ["--version"], { encoding: "utf8" });
  if (probe.status !== 0) {
    console.error("没有 Rust 工具链（cargo 不可用）。Node 检索路径仍然可用；要构建 sidecar 请先安装 Rust。");
    process.exit(2);
  }

  const argv = ["build", "-p", "sagd", "--target", target];
  if (!args.debug) argv.push("--release");
  console.log(`$ cargo ${argv.join(" ")}`);
  const build = spawnSync("cargo", argv, { cwd: RUST_DIR, stdio: "inherit" });
  if (build.status !== 0) {
    console.error("cargo build 失败；sidecar 不产出，Node 路径不受影响。");
    process.exit(build.status ?? 1);
  }

  const exe = args.platform === "win32" ? "sagd.exe" : "sagd";
  const profile = args.debug ? "debug" : "release";
  // cargo 把 target 平台产物放在 target/<target>/ 只有显式 --target 时；本机默认 target 直接
  // 落在 target/<profile>/。两处都找，否则会复制到上一次构建的旧二进制（静默跑旧代码）。
  const candidates = [
    path.join(RUST_DIR, "target", target, profile, exe),
    path.join(RUST_DIR, "target", profile, exe),
  ];
  const from = candidates.find((file) => fs.existsSync(file));
  if (!from) {
    console.error(`找不到构建产物：${candidates.join(" / ")}`);
    process.exit(2);
  }
  const toDir = path.join(ROOT, "resources/bin", binDirName(args.platform, args.arch));
  fs.mkdirSync(toDir, { recursive: true });
  const to = path.join(toDir, exe);
  fs.copyFileSync(from, to);
  if (args.platform !== "win32") fs.chmodSync(to, 0o755);
  const bytes = fs.statSync(to).size;
  console.log(`→ ${path.relative(ROOT, to)}（${(bytes / 1024 / 1024).toFixed(1)} MB）`);
}

main();
