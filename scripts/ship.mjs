#!/usr/bin/env node
/**
 * 一条龙发版（`npm run ship`）：gate → 工作区干净 → 推送当前分支 →（可选）打 tag。
 *
 * 用法：
 *   npm run ship                     # 跑 gate，然后 push 当前分支
 *   npm run ship -- --tag v0.4.1     # 再打 tag 并推 tag（必须与 package.json 的版本一致）
 *   npm run ship -- --no-gate        # 跳过 gate（不推荐；只给紧急热修）
 *   npm run ship -- --allow-dirty    # 允许带着未提交改动推（不推荐）
 *   npm run ship -- --dry-run        # 只打印要执行的命令
 *
 * 原则：只做快进推送（落后上游直接拒绝，不自动 merge/rebase）；永不 force push；
 * tag 与 package.json 版本不一致时拒绝。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 纯函数：`0.4.1` / `v0.4.1` → `v0.4.1` */
export function normalizeTag(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  return v.startsWith("v") ? v : `v${v}`;
}

/** 纯函数：tag 是否与 package.json 的 version 一致（比较时忽略前导 v） */
export function tagMatchesVersion(tag, version) {
  const t = normalizeTag(tag).replace(/^v/, "");
  return Boolean(t) && t === String(version || "").trim();
}

function parseArgs(argv) {
  const out = { tag: "", gate: true, allowDirty: false, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tag") out.tag = normalizeTag(argv[++i] || "");
    else if (a.startsWith("--tag=")) out.tag = normalizeTag(a.slice("--tag=".length));
    else if (a === "--no-gate") out.gate = false;
    else if (a === "--allow-dirty") out.allowDirty = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "-h" || a === "--help") out.help = true;
  }
  return out;
}

function git(args, opts = {}) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: opts.capture === false ? "inherit" : "pipe" });
  return { ok: r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}`.trim(), code: r.status };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("用法：npm run ship [-- --tag vX.Y.Z] [--no-gate] [--allow-dirty] [--dry-run]");
    return 0;
  }
  const say = (msg) => console.log(`[ship] ${msg}`);
  const run = (cmd, argv, opts = {}) => {
    say(`$ ${cmd} ${argv.join(" ")}`);
    if (args.dryRun) return { ok: true, code: 0 };
    return spawnSync(cmd, argv, { cwd: ROOT, stdio: opts.capture ? "pipe" : "inherit", encoding: "utf8" });
  };

  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  if (args.tag && !tagMatchesVersion(args.tag, version)) {
    console.error(`[ship] tag ${args.tag} 与 package.json 的版本 ${version} 不一致（tag 要写成 v${version}）`);
    return 2;
  }

  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).out;
  if (!branch || branch === "HEAD") {
    console.error("[ship] 当前是 detached HEAD，先切回一个分支");
    return 2;
  }
  const dirty = git(["status", "--porcelain"]).out;
  if (dirty && !args.allowDirty) {
    console.error(`[ship] 工作区不干净（${dirty.split("\n").length} 个文件未提交），先 commit 或加 --allow-dirty`);
    return 2;
  }

  if (args.gate) {
    const g = run(process.execPath, [path.join("scripts", "gate.mjs")]);
    if (g.code !== 0) {
      console.error("[ship] gate 未通过，停止");
      return 1;
    }
  }

  const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!args.dryRun) git(["fetch", "--quiet", "origin"]);
  if (upstream.ok) {
    const behind = Number(git(["rev-list", "--count", "HEAD..@{u}"]).out || "0");
    if (behind > 0) {
      console.error(`[ship] 落后上游 ${behind} 个提交，先拉取（git pull --ff-only）再发`);
      return 1;
    }
  }

  const pushArgs = upstream.ok ? ["push", "origin", branch] : ["push", "-u", "origin", branch];
  const pushed = run("git", pushArgs);
  if (pushed && pushed.code !== 0) return 1;

  if (args.tag) {
    if (git(["rev-parse", "-q", "--verify", `refs/tags/${args.tag}`]).ok) {
      console.error(`[ship] tag ${args.tag} 已存在`);
      return 2;
    }
    const tagged = run("git", ["tag", "-a", args.tag, "-m", args.tag]);
    if (tagged && tagged.code !== 0) return 1;
    const pushedTag = run("git", ["push", "origin", args.tag]);
    if (pushedTag && pushedTag.code !== 0) return 1;
  }

  say(args.dryRun ? "dry-run：以上命令都没有真的执行" : `完成：${branch}${args.tag ? ` · ${args.tag}` : ""}`);
  if (args.tag) say("下一步：npm run dist（三平台打包）或 gh release create " + args.tag);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
