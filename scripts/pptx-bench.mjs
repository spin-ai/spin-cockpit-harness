#!/usr/bin/env node
/**
 * 演示文稿基准：同一份大纲，跑两条路径，出可比的指标与 PNG 样本。
 *
 *   (a) native   —— 本插件的原生导出（SVG → DrawingML，模板版式；配了模型就是模型版式）
 *   (b) deckcraft —— DeckCraft CLI 用自己的版式排版（slide.new + 自己出 .pptx）
 *
 * 指标只取「外部可测」的数：页数、耗时、失败页、门禁计数、文件大小，
 * 以及 DeckCraft `slide.inspect` 对两份稿子的第三方复核（文本盒越界 / 压字 / 安全区）。
 * 这样 before / after 才是同一把尺子——复核代码不依赖插件内部实现。
 *
 * 用法：
 *   node scripts/pptx-bench.mjs --label before --out docs/assets/pptx/before
 *   node scripts/pptx-bench.mjs --label after  --out docs/assets/pptx/after --scale 0.5
 *
 * --cli 指定 deckcraft-cli（默认读 COCKPIT_DECKCRAFT_CLI，再退回 PATH）；
 * 找不到 CLI 时只跑 native，并在 metrics.json 里写明跳过原因。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { buildDeterministicOutline } from "../plugins/cockpit-pptx/lib/outline.mjs";
import { generateDeck } from "../plugins/cockpit-pptx/lib/runner.mjs";
import { buildPptx } from "../plugins/cockpit-pptx/lib/ooxml/deck.mjs";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);
const flag = (name, fallback = "") => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const label = flag("label", "sample");
const outDir = path.resolve(root, flag("out", `docs/assets/pptx/${label}`));
const scale = Number(flag("scale", "0.5")) || 0.5;
const engine = flag("engine", "template");
const cli = flag("cli", process.env.COCKPIT_DECKCRAFT_CLI || "deckcraft-cli");
const fixturePath = path.resolve(root, flag("outline", "scripts/fixtures/pptx-bench.md"));

const SLIDE_W = 960;
const SLIDE_H = 540;
const SAFE = { x: 48, y: 32 };

function findCli() {
  const candidates = [cli, "/private/tmp/deckcraft-unzip/bin/deckcraft-cli"];
  for (const candidate of candidates) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch { /* 试下一个 */ }
  }
  return "";
}

function rectOf(box) {
  return { x: box[0], y: box[1], width: box[2], height: box[3], right: box[0] + box[2], bottom: box[1] + box[3] };
}
function overlap(a, b) {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  return right > left && bottom > top ? (right - left) * (bottom - top) : 0;
}

/** DeckCraft 侧的第三方复核：只看它自己报的 box，不掺插件内部判据 */
function analyzeDeck(decks) {
  const stats = { slides: decks.length, textBoxes: 0, outsideCanvas: 0, outsideSafe: 0, overlaps: 0, emptyText: 0, pagesWithIssues: [] };
  for (const slide of decks) {
    const texts = (slide.shapes || []).filter((shape) => (shape.kind === "textBox" || shape.kind === "placeholder") && String(shape.text || "").trim());
    stats.textBoxes += texts.length;
    let pageIssues = 0;
    const boxes = texts.map((shape) => ({ id: shape.id, rect: rectOf(shape.box) }));
    for (const box of boxes) {
      if (box.rect.x < -1 || box.rect.y < -1 || box.rect.right > SLIDE_W + 1 || box.rect.bottom > SLIDE_H + 1) { stats.outsideCanvas += 1; pageIssues += 1; }
      else if (box.rect.x < SAFE.x || box.rect.right > SLIDE_W - SAFE.x) { stats.outsideSafe += 1; pageIssues += 1; }
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i].rect;
        const b = boxes[j].rect;
        const area = overlap(a, b);
        if (!area) continue;
        const smaller = Math.min(a.width * a.height, b.width * b.height);
        if (smaller > 0 && area / smaller > 0.12) { stats.overlaps += 1; pageIssues += 1; }
      }
    }
    if (pageIssues) stats.pagesWithIssues.push({ index: slide.index, issues: pageIssues });
  }
  return stats;
}

async function inspectDeck(cliPath, file, count, workdir) {
  const lines = [];
  for (let index = 0; index < count; index += 1) lines.push(`slide.inspect={"index":${index}}`);
  const cmdFile = path.join(workdir, `inspect-${path.basename(file)}.txt`);
  await fsp.writeFile(cmdFile, lines.join("\n"), "utf8");
  const { stdout } = await execFileAsync(cliPath, ["run", "--in", file, "--print", "--cmd-file", cmdFile], { maxBuffer: 128 * 1024 * 1024, timeout: 180000 });
  return stdout.split("\n")
    .filter((line) => line.startsWith("slide.inspect →"))
    .map((line) => JSON.parse(line.slice("slide.inspect →".length).trim()));
}

async function deckcraftDeck(cliPath, outline, workdir) {
  const layoutOf = (page) => {
    if (page.layout_hint === "cover") return "title";
    if (page.layout_hint === "section" || page.layout_hint === "quote") return "sectionHeader";
    if (page.layout_hint === "image") return "pictureWithCaption";
    return "titleAndContent";
  };
  const commands = [`file.new={"blank":true}`];
  outline.pages.forEach((page) => {
    commands.push(`slide.new=${JSON.stringify({ layout: layoutOf(page), title: page.title, body: (page.bullets || []).join("\n") })}`);
  });
  const cmdFile = path.join(workdir, "deckcraft-cmds.txt");
  await fsp.writeFile(cmdFile, commands.join("\n"), "utf8");
  const file = path.join(workdir, "deckcraft.pptx");
  const started = Date.now();
  try {
    await execFileAsync(cliPath, ["run", "--cmd-file", cmdFile, "--save", file], { maxBuffer: 64 * 1024 * 1024, timeout: 300000 });
    const bytes = (await fsp.stat(file)).size;
    return { ok: true, file, bytes, ms: Date.now() - started, commands: commands.length };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: String(err?.message || err).slice(0, 400) };
  }
}

/** 文字墨迹：同一份稿子渲两次（带字 / 去字）做差，落在文本框外的像素就是「真溢出」 */
async function renderOverflow(cliPath, file, slides, decks, workdir) {
  const background = (decks.find((slide) => slide.background) || {}).background || "#FFFFFF";
  // 底稿：把带 <a:t> 的文字形状去掉，其余形状原样保留
  const bareSlides = slides.map((slide) => ({
    shapes: (slide.shapes || []).filter((xml) => !String(xml).includes("<a:t>")),
    media: slide.media || [],
  }));
  const bareFile = path.join(workdir, "bare.pptx");
  await fsp.writeFile(bareFile, buildPptx({ slides: bareSlides, title: "bare", background }));
  const fullDir = path.join(workdir, "full-render");
  const bareDir = path.join(workdir, "bare-render");
  await fsp.mkdir(fullDir, { recursive: true });
  await fsp.mkdir(bareDir, { recursive: true });
  await execFileAsync(cliPath, ["render", file, "--all", "--scale", "1", fullDir], { maxBuffer: 64 * 1024 * 1024, timeout: 300000 });
  await execFileAsync(cliPath, ["render", bareFile, "--all", "--scale", "1", bareDir], { maxBuffer: 64 * 1024 * 1024, timeout: 300000 });
  const { decodePng, diffMask, maskOutsideBoxes } = await import("../plugins/cockpit-pptx/lib/png.mjs");
  const pages = [];
  for (let index = 0; index < decks.length; index += 1) {
    const name = `slide-${String(index + 1).padStart(2, "0")}.png`;
    let full;
    let bare;
    try {
      full = decodePng(await fsp.readFile(path.join(fullDir, name)));
      bare = decodePng(await fsp.readFile(path.join(bareDir, name)));
    } catch { continue; }
    const mask = diffMask(full, bare);
    // inspect 的 box 是 960×540 点，render --scale 1 的像素也是 960×540，直接对得上
    const pixelBoxes = (decks[index].shapes || [])
      .filter((shape) => (shape.kind === "textBox" || shape.kind === "placeholder") && String(shape.text || "").trim())
      .map((shape) => ({ x: shape.box[0], y: shape.box[1], width: shape.box[2], height: shape.box[3] }));
    const outside = pixelBoxes.length ? maskOutsideBoxes(mask, pixelBoxes, { tolerance: 2 }) : { count: 0 };
    pages.push({ index, textPixels: mask.count, outsidePixels: outside.count, ratio: mask.count ? Number((outside.count / mask.count).toFixed(3)) : 0 });
  }
  const textPixels = pages.reduce((sum, page) => sum + page.textPixels, 0);
  const outsidePixels = pages.reduce((sum, page) => sum + page.outsidePixels, 0);
  return { pages, textPixels, outsidePixels, ratio: textPixels ? Number((outsidePixels / textPixels).toFixed(3)) : 0, pagesWithOverflow: pages.filter((page) => page.outsidePixels > 40).length };
}

async function render(cliPath, file, into, deckScale) {
  await fsp.mkdir(into, { recursive: true });
  const started = Date.now();
  await execFileAsync(cliPath, ["render", file, "--all", "--scale", String(deckScale), into], { maxBuffer: 64 * 1024 * 1024, timeout: 300000 });
  const files = (await fsp.readdir(into)).filter((name) => name.endsWith(".png")).sort();
  return { ms: Date.now() - started, files };
}

async function main() {
  const workdir = await fsp.mkdtemp(path.join(os.tmpdir(), "pptx-bench-"));
  const markdown = fs.readFileSync(fixturePath, "utf8");
  const topic = (/^#\s+(.+)$/m.exec(markdown) || [, "基准演示"])[1].trim();
  const outline = buildDeterministicOutline({ topic, markdown, pageCount: 12 });
  await fsp.mkdir(outDir, { recursive: true });

  const metrics = {
    label,
    generatedAt: new Date().toISOString(),
    commit: (await execFileAsync("git", ["rev-parse", "--short", "HEAD"], { cwd: root }).then((r) => r.stdout.trim()).catch(() => "")),
    outline: { title: outline.title, pages: outline.pages.length, source: path.relative(root, fixturePath) },
    native: null,
    deckcraft: null,
    inspect: null,
    renders: null,
  };

  // (a) 原生导出
  const nativeFile = path.join(outDir, "native.pptx");
  const nativeStarted = Date.now();
  const deck = await generateDeck({ outline, mode: "quick", engine, concurrency: 5 });
  const nativeMs = Date.now() - nativeStarted;
  await fsp.writeFile(nativeFile, deck.buffer);
  await fsp.writeFile(path.join(outDir, "native.report.json"), JSON.stringify(deck.report, null, 2));
  await fsp.writeFile(path.join(outDir, "outline.json"), JSON.stringify(outline, null, 2));
  metrics.native = {
    pages: deck.pages.length,
    written: deck.report.totals.slides,
    failedPages: deck.report.failedPages,
    failureRate: deck.report.failedPages.length / deck.pages.length,
    ms: nativeMs,
    bytes: deck.buffer.length,
    gateErrors: deck.report.totals.gateErrors,
    gateWarnings: deck.report.totals.gateWarnings,
    objects: deck.report.totals.objects,
    texts: deck.report.totals.texts,
    engines: deck.pages.map((page) => page.engine),
    filters: [...new Set(deck.pages.flatMap((page) => (page.gates?.issues || []).map((issue) => issue.code)))],
    reasons: deck.pages.map((page) => ({ page: page.page_id, issues: (page.gates?.issues || []).map((issue) => `${issue.code}${issue.downgraded ? "(warn)" : ""}`) })),
    fixes: deck.pages.reduce((sum, page) => sum + (page.gates?.fixes?.length || 0), 0),
  };

  // 精细模式（默认）在同一份大纲上的表现：会不会整份都交不出来
  let precise = null;
  try {
    const started = Date.now();
    const result = await generateDeck({ outline, mode: "precise", engine, concurrency: 5 });
    precise = { ok: true, ms: Date.now() - started, written: result.report.totals.slides, failed: result.report.failedPages.length };
  } catch (err) {
    precise = { ok: false, error: String(err?.message || err).slice(0, 200) };
  }
  metrics.native.precise = precise;

  const cliPath = findCli();
  if (!cliPath) {
    metrics.deckcraft = { skipped: "没找到 deckcraft-cli（用 --cli 或 COCKPIT_DECKCRAFT_CLI 指定）" };
    await fsp.writeFile(path.join(outDir, "metrics.json"), JSON.stringify(metrics, null, 2));
    console.log(`native ${metrics.native.pages} 页 / ${nativeMs}ms / 门禁 error ${metrics.native.gateErrors}；DeckCraft 不可用，已跳过对比`);
    return;
  }
  try { await execFileAsync(cliPath, ["--version"], { timeout: 30000 }); } catch { /* 版本拿不到不致命 */ }

  // (b) DeckCraft 路径
  metrics.deckcraft = await deckcraftDeck(cliPath, outline, workdir);
  if (metrics.deckcraft.ok) {
    await fsp.copyFile(metrics.deckcraft.file, path.join(outDir, "deckcraft.pptx"));
    metrics.deckcraft.file = path.join(outDir, "deckcraft.pptx");
  }

  // 两条路径都用 DeckCraft 复核（同一把尺子）
  const nativeInspect = await inspectDeck(cliPath, nativeFile, deck.pages.length, workdir).catch((err) => ({ error: String(err?.message || err) }));
  const dcInspect = metrics.deckcraft.ok ? await inspectDeck(cliPath, metrics.deckcraft.file, deck.pages.length, workdir).catch((err) => ({ error: String(err?.message || err) })) : null;
  metrics.inspect = {
    native: Array.isArray(nativeInspect) ? analyzeDeck(nativeInspect) : nativeInspect,
    deckcraft: Array.isArray(dcInspect) ? analyzeDeck(dcInspect) : dcInspect,
  };
  metrics.renderOverflow = Array.isArray(nativeInspect)
    ? await renderOverflow(cliPath, nativeFile, deck.slides, nativeInspect, workdir).catch((err) => ({ error: String(err?.message || err).slice(0, 300) }))
    : null;

  // PNG：正片 + 关键页放大
  const renders = { native: null, deckcraft: null };
  const nativePng = path.join(outDir, "native");
  renders.native = await render(cliPath, nativeFile, nativePng, scale).catch((err) => ({ error: String(err?.message || err) }));
  const keyPages = [0, Math.min(2, deck.pages.length - 1), Math.min(7, deck.pages.length - 1)];
  for (const index of keyPages) {
    await execFileAsync(cliPath, ["render", nativeFile, "--slide", String(index), "--scale", "1", path.join(nativePng, `key-${String(index + 1).padStart(2, "0")}.png`)]).catch(() => {});
  }
  if (metrics.deckcraft.ok) {
    renders.deckcraft = await render(cliPath, metrics.deckcraft.file, path.join(outDir, "deckcraft"), scale).catch((err) => ({ error: String(err?.message || err) }));
    await execFileAsync(cliPath, ["render", metrics.deckcraft.file, "--slide", "2", "--scale", "1", path.join(outDir, "deckcraft", "key-03.png")]).catch(() => {});
  }
  metrics.renders = {
    native: renders.native?.files?.length || 0,
    deckcraft: renders.deckcraft?.files?.length || 0,
    renderMs: { native: renders.native?.ms, deckcraft: renders.deckcraft?.ms },
    dir: path.relative(root, outDir),
  };

  await fsp.writeFile(path.join(outDir, "metrics.json"), JSON.stringify(metrics, null, 2));
  console.log(JSON.stringify({
    label, native: { pages: metrics.native.pages, ms: metrics.native.ms, gateErrors: metrics.native.gateErrors, failed: metrics.native.failedPages.length },
    deckcraft: { ms: metrics.deckcraft.ms, bytes: metrics.deckcraft.bytes, ok: metrics.deckcraft.ok },
    inspect: metrics.inspect,
  }, null, 2));
}

await main();
