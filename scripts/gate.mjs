#!/usr/bin/env node
/**
 * 一键门禁（`npm run gate`）：把散着的检查串成一条链，全绿才算可发。
 *
 * 默认步骤（顺序固定）：
 *   typecheck → build → verify:*（`scripts/verify-*.mjs` 自动发现）→ tests
 *
 * 用法：
 *   npm run gate                  # 全量
 *   npm run gate -- --list        # 只列步骤（不执行）
 *   npm run gate -- --only=typecheck,tests
 *   npm run gate -- --skip-build  # 不重新 build（改完代码直接跑静态检查时用）
 *   npm run gate -- --e2e         # 追加端到端（需要显示器 / xvfb）
 *   npm run gate -- --fail-fast   # 第一个失败就停
 *   npm run gate -- --verbose     # 把每一步的输出都打出来（默认只在失败时打尾部）
 *
 * 需要外部工具的门禁（`verify:wade` 要 wade / opencode / gh）缺工具时标 **skip** 而不是失败；
 * e2e 在没有显示器（且没有 xvfb-run）时同样 skip —— 跳过会写清原因，不算通过。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

/** 命令是否存在（ENOENT 视为没有；其它（比如 --version 返回 1）视为存在） */
function hasCommand(name) {
  const r = spawnSync(name, ["--version"], { stdio: "ignore" });
  return !(r.error && r.error.code === "ENOENT");
}

function hasDisplay() {
  if (process.platform !== "linux") return true;
  if (process.env.DISPLAY) return true;
  return hasCommand("xvfb-run");
}

/**
 * 纯函数：按环境生成步骤表（单测直接调它，不 spawn 任何进程）。
 * @param {{ verifyScripts?: string[], includeE2e?: boolean, skipBuild?: boolean, has?: (name: string) => boolean, display?: boolean, node?: string }} opts
 */
export function buildSteps(opts = {}) {
  const {
    verifyScripts = [],
    includeE2e = false,
    skipBuild = false,
    has = hasCommand,
    display = hasDisplay(),
    node = process.execPath,
  } = opts;
  const steps = [];
  steps.push({ id: "typecheck", cmd: [NPM, "run", "--silent", "typecheck"], label: "tsc --noEmit" });
  if (!skipBuild) steps.push({ id: "build", cmd: [NPM, "run", "--silent", "build"], label: "vite build" });

  for (const file of [...verifyScripts].sort()) {
    const name = file.replace(/^verify-/, "").replace(/\.mjs$/, "");
    // 需要外部工具的校验：缺工具时跳过（跳过会写明原因，不算通过）
    const needs = name === "wade" ? ["wade", "opencode", "gh"] : [];
    const missing = needs.filter((c) => !has(c));
    steps.push({
      id: `verify:${name}`,
      cmd: [node, path.join("scripts", file)],
      label: file,
      ...(missing.length ? { skip: `缺少外部工具：${missing.join(" / ")}` } : {}),
    });
  }

  steps.push({ id: "tests", cmd: [NPM, "run", "--silent", "test"], label: "node tests/run.mjs" });

  if (includeE2e) {
    for (const suite of ["execution", "two-face"]) {
      steps.push({
        id: `e2e:${suite}`,
        cmd: [node, "scripts/e2e/run.mjs", `--suite=${suite}`],
        label: `e2e --suite=${suite}`,
        ...(display ? {} : { skip: "没有显示器（DISPLAY）也没有 xvfb-run" }),
      });
    }
  }
  return steps;
}

/** 纯函数：汇总结果 → 一行摘要 + 是否通过 */
export function summarize(results) {
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  const skipped = results.filter((r) => r.status === "skip").length;
  const ms = results.reduce((sum, r) => sum + (r.ms || 0), 0);
  return { passed, failed, skipped, ms, ok: failed === 0 };
}

function parseArgs(argv) {
  const out = { list: false, only: null, skipBuild: false, e2e: false, failFast: false, verbose: false };
  for (const a of argv) {
    if (a === "--list") out.list = true;
    else if (a === "--skip-build") out.skipBuild = true;
    else if (a === "--e2e") out.e2e = true;
    else if (a === "--fail-fast") out.failFast = true;
    else if (a === "--verbose" || a === "-v") out.verbose = true;
    else if (a.startsWith("--only=")) out.only = a.slice("--only=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "-h" || a === "--help") out.help = true;
  }
  return out;
}

function runStep(step) {
  const started = Date.now();
  const r = spawnSync(step.cmd[0], step.cmd.slice(1), { cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 });
  const ms = Date.now() - started;
  const output = `${r.stdout || ""}${r.stderr || ""}`;
  const status = r.status === 0 ? "pass" : "fail";
  return { ...step, status, ms, output, code: r.status };
}

function tail(text, lines = 30) {
  const all = String(text || "").trimEnd().split("\n");
  return all.slice(-lines).join("\n");
}

function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 22).map((l) => l.replace(/^ \* ?/, "")).join("\n"));
    return 0;
  }
  const verifyScripts = fs.readdirSync(path.join(ROOT, "scripts")).filter((n) => /^verify-.*\.mjs$/.test(n));
  let steps = buildSteps({ verifyScripts, includeE2e: args.e2e, skipBuild: args.skipBuild });
  if (args.only) {
    const want = new Set(args.only);
    steps = steps.filter((s) => want.has(s.id));
    const unknown = args.only.filter((id) => !steps.some((s) => s.id === id));
    if (unknown.length) {
      console.error(`未知步骤：${unknown.join(", ")}（用 --list 看可用步骤）`);
      return 2;
    }
  }
  if (args.list) {
    for (const s of steps) console.log(`${s.id.padEnd(24)} ${s.label || ""}${s.skip ? `  [skip: ${s.skip}]` : ""}`);
    return 0;
  }

  console.log(`gate · ${steps.length} 步 · ${ROOT}`);
  const results = [];
  for (const step of steps) {
    if (step.skip) {
      console.log(`- ${step.id.padEnd(22)} skip · ${step.skip}`);
      results.push({ ...step, status: "skip", ms: 0 });
      continue;
    }
    process.stdout.write(`… ${step.id.padEnd(22)} `);
    const res = runStep(step);
    results.push(res);
    if (res.status === "pass") {
      console.log(`✓ ${fmtMs(res.ms)}`);
      if (args.verbose && res.output.trim()) console.log(res.output.trimEnd());
    } else {
      console.log(`✗ ${fmtMs(res.ms)}（exit ${res.code}）`);
      console.log(tail(res.output, 30).split("\n").map((l) => `    ${l}`).join("\n"));
      if (args.failFast) break;
    }
  }

  const sum = summarize(results);
  const failed = results.filter((r) => r.status === "fail");
  console.log("");
  console.log(`gate: ${sum.passed} 通过 · ${sum.skipped} 跳过 · ${sum.failed} 失败 · ${fmtMs(sum.ms)}`);
  if (!sum.ok) {
    console.log(`失败步骤：${failed.map((r) => r.id).join(", ")}`);
    return 1;
  }
  if (sum.skipped) console.log("注意：有步骤被跳过（见上），它们没有被验证。");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
