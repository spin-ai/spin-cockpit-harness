/**
 * `npm run gate` / `npm run ship` 的纯逻辑自检（不真的起子进程）。
 *
 * 锁四件事：
 *  1) `scripts/verify-*.mjs` 每个都在 gate 里（新增校验脚本忘了接进门禁会被这里拦）；
 *  2) 步骤顺序：typecheck → build → verify:* → tests；`--skip-build` / `--e2e` 生效；
 *  3) 缺外部工具的步骤标 skip（不算通过也不判红），没显示器时 e2e 也 skip；
 *  4) ship 的 tag 规则：必须与 package.json 版本一致。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildSteps, summarize } from "../scripts/gate.mjs";
import { normalizeTag, tagMatchesVersion } from "../scripts/ship.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const verifyScripts = fs.readdirSync(path.join(ROOT, "scripts")).filter((n) => /^verify-.*\.mjs$/.test(n));

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` · ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
};

// ── 1. 覆盖率 ───────────────────────────────────────────────────────────
{
  const steps = buildSteps({ verifyScripts });
  const ids = steps.map((s) => s.id);
  const missing = verifyScripts.filter((f) => !ids.includes(`verify:${f.replace(/^verify-/, "").replace(/\.mjs$/, "")}`));
  check("每个 scripts/verify-*.mjs 都在 gate 里", missing.length === 0, missing.length ? `漏了 ${missing.join(", ")}` : `${verifyScripts.length} 个`);
  check("默认步骤顺序", ids[0] === "typecheck" && ids[1] === "build" && ids.at(-1) === "tests", ids.join(" → "));
  check("每个步骤都有可执行命令", steps.every((s) => Array.isArray(s.cmd) && s.cmd.length >= 2));
}

// ── 2. 参数 ─────────────────────────────────────────────────────────────
{
  const noBuild = buildSteps({ verifyScripts, skipBuild: true });
  check("--skip-build 去掉 build", !noBuild.some((s) => s.id === "build") && noBuild.some((s) => s.id === "typecheck"));
  const withE2e = buildSteps({ verifyScripts, includeE2e: true, display: true });
  check("--e2e 追加端到端", withE2e.some((s) => s.id === "e2e:execution") && withE2e.some((s) => s.id === "e2e:two-face"));
}

// ── 3. skip 语义 ────────────────────────────────────────────────────────
{
  const noTools = buildSteps({ verifyScripts, has: () => false, display: false, includeE2e: true });
  const wade = noTools.find((s) => s.id === "verify:wade");
  check("缺外部工具时 verify:wade 标 skip（带原因）", Boolean(wade?.skip) && /wade/.test(wade.skip), wade?.skip || "没标 skip");
  const e2e = noTools.find((s) => s.id === "e2e:execution");
  check("没有显示器时 e2e 标 skip", Boolean(e2e?.skip) && /显示器/.test(e2e.skip), e2e?.skip || "没标 skip");
  const tools = buildSteps({ verifyScripts, has: () => true, display: true, includeE2e: true });
  check("工具齐备时不 skip", !tools.some((s) => s.skip));
}

// ── 4. 汇总 ─────────────────────────────────────────────────────────────
{
  const sum = summarize([{ status: "pass", ms: 10 }, { status: "skip", ms: 0 }, { status: "pass", ms: 5 }]);
  check("summarize 统计与通过判定", sum.passed === 2 && sum.skipped === 1 && sum.failed === 0 && sum.ok === true && sum.ms === 15);
  const bad = summarize([{ status: "pass", ms: 1 }, { status: "fail", ms: 2 }]);
  check("有失败时 ok=false", bad.failed === 1 && bad.ok === false);
}

// ── 5. ship 的 tag 规则 ─────────────────────────────────────────────────
{
  check("normalizeTag 补 v", normalizeTag("0.4.1") === "v0.4.1" && normalizeTag("v0.4.1") === "v0.4.1" && normalizeTag("  ") === "");
  check("tag 必须与 package.json 版本一致", tagMatchesVersion("v0.4.0", "0.4.0") === true && tagMatchesVersion("0.4.0", "0.4.0") === true);
  check("版本不一致 / 空 tag 拒绝", tagMatchesVersion("v0.4.1", "0.4.0") === false && tagMatchesVersion("", "0.4.0") === false);
}

const failed = results.filter((r) => !r).length;
console.log(`\ngate/ship: ${results.length - failed}/${results.length} passed`);
