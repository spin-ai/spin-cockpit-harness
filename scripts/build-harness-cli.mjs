#!/usr/bin/env node
/**
 * 构建 `harness` CLI（Rust）并放到 `resources/bin/<os>-<arch>/harness`。
 *
 * 和 build-sagd.mjs 同一套产物约定：产物不入库，由构建脚本 / CI 生成；
 * 打包走 extraResources（`bin` 目录），运行时优先用 Rust 二进制，没构建出来才回退 Node 脚本。
 *
 * 用法：
 *   node scripts/build-harness-cli.mjs                 # 当前平台，release
 *   node scripts/build-harness-cli.mjs --debug         # 调试构建
 *   node scripts/build-harness-cli.mjs --platform linux --arch x64   # 需本机有对应 Rust target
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
  const os = platform === "win32" ? "win" : platform;
  return `${os}-${arch}`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const key = `${args.platform}-${args.arch}`;
  const target = args.target || TARGETS[key];
  if (!target) {
    console.error(`不支持的平台组合：${key}（见 scripts/build-harness-cli.mjs 的 TARGETS）`);
    process.exit(2);
  }
  const probe = spawnSync("cargo", ["--version"], { encoding: "utf8" });
  if (probe.status !== 0) {
    console.error("没有 Rust 工具链（cargo 不可用）。Node 回退脚本仍然可用；要构建 harness 请先安装 Rust。");
    process.exit(2);
  }

  const argv = ["build", "-p", "harness-cli", "--target", target];
  if (!args.debug) argv.push("--release");
  console.log(`$ cargo ${argv.join(" ")}`);
  const build = spawnSync("cargo", argv, { cwd: RUST_DIR, stdio: "inherit" });
  if (build.status !== 0) {
    console.error("cargo build 失败；harness 二进制不产出，继续使用 Node 回退脚本。");
    process.exit(build.status ?? 1);
  }

  const exe = args.platform === "win32" ? "harness.exe" : "harness";
  const profile = args.debug ? "debug" : "release";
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
