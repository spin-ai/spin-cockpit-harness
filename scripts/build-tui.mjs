#!/usr/bin/env node
/**
 * 构建 cockpit-harness-tui（Rust TUI），放到 resources/bin/<os>-<arch>/cockpit-harness-tui。
 * 用法：node scripts/build-tui.mjs [--debug] [--platform linux --arch x64]
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUST_DIR = path.join(ROOT, "rust");
const TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};
const args = { platform: process.platform, arch: process.arch, debug: false, target: null };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--debug") args.debug = true;
  else if (argv[i] === "--platform") args.platform = argv[++i];
  else if (argv[i] === "--arch") args.arch = argv[++i];
  else if (argv[i] === "--target") args.target = argv[++i];
}
const key = `${args.platform}-${args.arch}`;
const target = args.target || TARGETS[key];
if (!target) { console.error(`不支持的平台组合：${key}`); process.exit(2); }
const probe = spawnSync("cargo", ["--version"], { encoding: "utf8" });
if (probe.status !== 0) { console.error("没有 Rust 工具链（cargo 不可用），无法构建 cockpit-harness-tui"); process.exit(2); }
const cargoArgs = ["build", "-p", "cockpit-harness-tui", "--target", target];
if (!args.debug) cargoArgs.push("--release");
console.log(`$ cargo ${cargoArgs.join(" ")}`);
const build = spawnSync("cargo", cargoArgs, { cwd: RUST_DIR, stdio: "inherit" });
if (build.status !== 0) process.exit(build.status ?? 1);
const profile = args.debug ? "debug" : "release";
const exe = args.platform === "win32" ? "cockpit-harness-tui.exe" : "cockpit-harness-tui";
const candidates = [
  path.join(RUST_DIR, "target", target, profile, exe),
  path.join(RUST_DIR, "target", profile, exe),
];
const from = candidates.find((f) => fs.existsSync(f));
if (!from) { console.error(`找不到构建产物：${candidates.join(" / ")}`); process.exit(2); }
const binDir = `${args.platform === "win32" ? "win" : args.platform}-${args.arch}`;
const toDir = path.join(ROOT, "resources", "bin", binDir);
fs.mkdirSync(toDir, { recursive: true });
const to = path.join(toDir, exe);
fs.copyFileSync(from, to);
if (args.platform !== "win32") fs.chmodSync(to, 0o755);
console.log(`→ ${path.relative(ROOT, to)}（${(fs.statSync(to).size / 1024 / 1024).toFixed(1)} MB）`);
