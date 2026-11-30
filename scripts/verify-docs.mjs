#!/usr/bin/env node
/**
 * 文档校验：状态头 / 状态词 / 链接 / 索引登记。
 *
 * 规则见 docs/README.md §7，索引见 §5。
 * 只检查 docs/ 下的文档；resources/wiki/ 是发布到 GitHub Wiki 的另一套语料，
 * 里面的 ./wiki/*.png 由 scripts/publish-wiki.mjs 在发布时改写，不在此校验。
 */
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const docsDir = path.join(root, "docs");
const INDEX = path.join(docsDir, "README.md");

const LAYERS = new Set(["需求", "架构", "指南", "叙事"]);
const STATUS = new Set(["已落地", "部分落地", "提案", "记录", "已取代"]);
const HEAD = /^> 层：(\S+) · 状态：(\S+) · 核对：(\d{4}-\d{2}-\d{2}) · 覆盖：(.+)$/;
/**
 * 死引用检查的范围：只认本仓库自己的目录（我们的 `src/` 是扁平的，没有 `src/main`、`src/shared`、`src/cli`），
 * 那些 `src/main/bots/...` 是对照 ORCA 源码的路径，不在此检查。
 */
const CODE_PREFIX = ["src/components/", "src/App.tsx", "src/types.ts", "src/styles.css", "src/office/", "src/wiki/", "src/selectors/", "src/i18n.tsx", "electron/", "plugins/", "scripts/", "tests/", "docs/", "site/", "public/", "resources/"];
/** 行内出现这些词，说明该路径是历史记录 / 计划 / 示例，不要求存在 */
const HISTORICAL = ["已删除", "已改名", "已迁移", "已移出", "待建", "拟新", "规划", "计划", "未建", "示例", "例如", "占位"];

const checks = [];
const check = (ok, label) => { checks.push({ ok, label }); if (!ok) process.exitCode = 1; };

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, out);
    else if (entry.name.endsWith(".md")) out.push(abs);
  }
  return out;
}

const toPosix = (p) => p.split(path.sep).join("/");
// 本地保留、不入库的目录（见 .gitignore）：新克隆的仓库里根本没有这些文件，
// 所以不能要求它们存在，也不能要求它们的正文过状态头检查。
const LOCAL_ONLY = [
  "docs/articles/",
  // 检索评测语料：是被检索的数据（页面原文），不是文档；不要求状态头、不进索引表
  "docs/eval/wiki-pages/",
];
const relOf = (abs) => toPosix(path.relative(root, abs));
const isLocalOnly = (abs) => LOCAL_ONLY.some((prefix) => relOf(abs).startsWith(prefix));

const files = walk(docsDir).filter((abs) => abs !== INDEX && !isLocalOnly(abs));
const localOnly = walk(docsDir).filter((abs) => abs !== INDEX && isLocalOnly(abs));
const index = fs.readFileSync(INDEX, "utf8");
// 索引登记只认 §5「全量索引」表：写在别的章节（比如 §5.1 权威表）不算登记
const indexStart = index.indexOf("## 5. 全量索引");
const indexEnd = index.indexOf("## 5.1");
const indexTable = indexStart >= 0 && indexEnd > indexStart ? index.slice(indexStart, indexEnd) : index;
check(indexStart >= 0 && indexEnd > indexStart, "docs/README.md · 找到 §5 索引表");

let links = 0;
let deadRefs = 0;
for (const abs of files) {
  const rel = toPosix(path.relative(root, abs));
  const text = fs.readFileSync(abs, "utf8");

  // 1. 状态头
  const first = text.split("\n")[0].trim();
  const head = first.match(HEAD);
  check(Boolean(head), `${rel} · 状态头`);
  if (head) {
    check(LAYERS.has(head[1]), `${rel} · 层 ${head[1]}`);
    check(STATUS.has(head[2]), `${rel} · 状态 ${head[2]}`);
    check(!head[4].includes(" · "), `${rel} · 覆盖 不含 · `);
  }

  // 1b. 死引用：声明「已落地 / 部分落地」的文档里，指向本仓库的代码路径必须真实存在。
  // 状态为 提案 / 记录 / 已取代 的文档跳过——它们本来就可以引用「计划要建、从未建过」的文件。
  if (head && ["已落地", "部分落地"].includes(head[2])) {
    for (const line of text.split("\n")) {
      if (HISTORICAL.some((k) => line.includes(k))) continue;
      for (const match of line.matchAll(/`([^`]+)`/g)) {
        const raw = match[1].trim();
        if (!CODE_PREFIX.some((p) => raw.startsWith(p))) continue;
        if (/[*?[\]{}<>]/.test(raw)) continue; // 通配 / 占位，不要求存在
        const target = raw.split("#")[0].replace(/:\d+(:\d+)?$/, "");
        if (!target.endsWith(".md") && !target.endsWith(".mjs") && !target.endsWith(".tsx") && !target.endsWith(".ts") && !target.endsWith(".css") && !target.endsWith(".json") && !target.endsWith(".html")) continue;
        deadRefs += 1;
        check(fs.existsSync(path.resolve(root, target)), `${rel} · 引用不存在的文件 ${target}`);
      }
    }
  }

  // 2. 索引登记（只认 §5 表）
  check(indexTable.includes(`](${toPosix(path.relative(docsDir, abs))})`), `${rel} · 已在 docs/README.md §5 索引表登记`);

  // 3. 链接
  for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    links += 1;
    const clean = target.split("#")[0];
    if (!clean) continue;
    const resolved = path.resolve(path.dirname(abs), clean);
    if (isLocalOnly(resolved)) continue;
    check(fs.existsSync(resolved), `${rel} · 链接 ${target}`);
  }
}

// 4. 索引里列出的文件必须存在（本地保留目录除外）
for (const match of index.matchAll(/\]\(([^)\s]+\.md)\)/g)) {
  const target = match[1];
  const abs = path.resolve(docsDir, target);
  if (isLocalOnly(abs)) continue;
  check(fs.existsSync(abs), `docs/README.md · 索引项 ${target}`);
}

// 5. README 版本与 package.json 一致（见 docs/README.md §5.1 / §8）
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
const versionLine = readme.match(/当前版本：`v?([^`]+)`/);
check(Boolean(versionLine), "README.md · 当前版本行");
if (versionLine) check(versionLine[1] === pkg.version, `README.md · 版本 ${versionLine[1]} 与 package.json ${pkg.version} 一致`);

const failed = checks.filter((c) => !c.ok);
for (const item of checks) if (!item.ok) console.log(`✗ ${item.label}`);
console.log(`\nDocs: ${files.length} 篇 · ${links} 条内链 · ${deadRefs} 条代码引用 · ${checks.length} 项检查 · ${failed.length} 项失败`);
if (localOnly.length) console.log(`本地保留（不入库，已跳过）：${localOnly.length} 篇 · ${LOCAL_ONLY.join(", ")}`);
console.log(`Docs verification: ${process.exitCode ? "failed" : "passed"}`);
