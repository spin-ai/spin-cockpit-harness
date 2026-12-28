/**
 * DeckCraft 作为「版式与校验引擎」的接入层。
 *
 * 两条腿：
 *  1) `slide.inspect` —— 第三方读回成品 .pptx 的盒子（960×540 点），复核文本盒越界 / 压字；
 *  2) `render`       —— 第三方把成品画成 PNG。同一页渲两次（带文字 / 去掉文字）差出来的墨迹，
 *                      是「真实字体」量出来的文字外框，用来发现我们宽度估算漏掉的溢出。
 *
 * 为什么值得接：原生导出自己算字号和断行，字体度量是估算的；DeckCraft 用的是真的排版引擎
 * （Inter / PingFang，真字宽），它说没溢出才算没溢出。版式仍然由我们出（SVG → DrawingML），
 * DeckCraft 只当尺子和预览机，不参与设计、不改写我们的对象。
 *
 * 找不到 deckcraft-cli 时整层自动关闭（available:false），插件行为与以前一致。
 */
import fs from "node:fs/promises";
import crypto from "node:crypto";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { CANVAS } from "./ooxml/units.mjs";
import { buildPptx } from "./ooxml/deck.mjs";
import { checkInspectShapes } from "./geometry.mjs";
import { decodePng, diffMask, maskBounds, maskOutsideBoxes, inkRatio } from "./png.mjs";

const execFileAsync = promisify(execFile);

/** 常见安装位置：环境变量 → 宿主插件目录 → PATH */
export function resolveDeckcraftCli({ env = process.env, candidates = [] } = {}) {
  const list = [
    env.COCKPIT_DECKCRAFT_CLI,
    ...candidates,
    env.COCKPIT_DECKCRAFT_PLUGIN_DIR ? path.join(env.COCKPIT_DECKCRAFT_PLUGIN_DIR, "bin", "deckcraft-cli") : "",
  ].filter(Boolean);
  for (const candidate of list) {
    try {
      if (requireExists(candidate)) return candidate;
    } catch { /* 试下一个 */ }
  }
  return "";
}

/**
 * 扫常见位置找 deckcraft-cli：DeckCraft 是以社区插件安装的，
 * 插件目录在 <userData>/plugins/<dir>/bin/deckcraft-cli。
 */
export function discoverDeckcraftCli({ roots = [], env = process.env } = {}) {
  const direct = resolveDeckcraftCli({ env });
  if (direct) return direct;
  for (const root of roots.filter(Boolean)) {
    let entries = [];
    try { entries = fsSync.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      for (const rel of [["bin", "deckcraft-cli"], ["deckcraft-cli"]]) {
        const candidate = path.join(root, entry.name, ...rel);
        try { if (requireExists(candidate)) return candidate; } catch { /* 继续找 */ }
      }
    }
  }
  return "";
}

function requireExists(target) {
  // 同步探测，只在启动时跑几次
  return fsSync.statSync(target).isFile();
}

async function version(cli) {
  try {
    const { stdout } = await execFileAsync(cli, ["--version"], { timeout: 20000 });
    return String(stdout || "").trim().split("\n")[0];
  } catch {
    return "";
  }
}

/** 去掉所有带文字的图元：留给「底稿」渲染，和正片做差就得到文字墨迹 */
export function stripTextShapes(slides = []) {
  return slides.map((slide) => ({ ...slide, shapes: (slide.shapes || []).filter((xml) => !String(xml).includes("<a:t>")) }));
}

function inspectCommands(indices) {
  return indices.map((index) => `slide.inspect={"index":${index}}`).join("\n");
}

function pageCacheKey(slide, page, background = "") {
  return crypto.createHash("sha1")
    .update(JSON.stringify({ shapes: slide?.shapes || [], media: slide?.media || [], notes: slide?.notes || "", boxes: page?.textBoxes || [], background }))
    .digest("hex");
}

/**
 * 创建一个校验器。返回的函数签名与 runner 的 verifier 约定一致：
 *   ({ buffer, slides, pages }) → { available, pages, previews, stats, issues }
 */
export function createDeckcraftVerifier({
  cli = "", workDir = "", renderScale = 1, timeoutMs = 180000, render = true, keepPng = true, cache = null,
} = {}) {
  let background = "";
  let cached = null;
  const pageCache = cache instanceof Map ? cache : new Map();
  return async function verify({ buffer, slides = [], pages = [], background: deckBackground = "", onlyIndexes = null } = {}) {
    if (deckBackground) background = deckBackground;
    if (!cli) return { available: false, reason: "没找到 deckcraft-cli（COCKPIT_DECKCRAFT_CLI 未设置）" };
    if (!cached) cached = { version: await version(cli) };
    const started = Date.now();
    const dir = workDir || await fs.mkdtemp(path.join(os.tmpdir(), "pptx-verify-"));
    await fs.mkdir(dir, { recursive: true });
    const deckPath = path.join(dir, "verify.pptx");
    const allIndexes = pages.map((_, index) => index);
    const selected = Array.isArray(onlyIndexes) && onlyIndexes.length
      ? [...new Set(onlyIndexes.map(Number).filter((index) => index >= 0 && index < pages.length))].sort((a, b) => a - b)
      : allIndexes;
    const results = selected.map((index) => ({ index, page_id: pages[index]?.page_id, issues: [] }));
    const resultByIndex = new Map(results.map((entry) => [entry.index, entry]));
    const keys = new Map(selected.map((index) => [index, pageCacheKey(slides[index], pages[index], background)]));
    const missing = selected.filter((index) => !pageCache.has(keys.get(index)));
    try {
      if (missing.length) {
        await fs.writeFile(deckPath, buffer);
        const inspect = await inspectDeck(cli, deckPath, dir, missing, pages.length, timeoutMs);
        const inspectByIndex = new Map(inspect.map((entry) => [Number(entry.index), entry]));
        for (const index of missing) {
          const entry = inspectByIndex.get(index);
          if (!entry) {
            resultByIndex.get(index).issues.push({ level: "warn", code: "INSPECT_MISSING", message: `DeckCraft 没有返回第 ${index + 1} 页的检查结果` });
            continue;
          }
          const checked = checkInspectShapes(entry);
          resultByIndex.get(index).issues.push(...checked.issues);
          resultByIndex.get(index).shapes = (entry.shapes || []).length;
        }
        if (render) {
          const full = await renderDeck(cli, deckPath, path.join(dir, "full"), renderScale, timeoutMs, missing, pages.length);
          const bareBuffer = buildPptx({
            slides: stripTextShapes(slides),
            title: "verify-bare",
            background: background || "FFFFFF",
          });
          const barePath = path.join(dir, "verify-bare.pptx");
          await fs.writeFile(barePath, bareBuffer);
          const bare = await renderDeck(cli, barePath, path.join(dir, "bare"), renderScale, timeoutMs, missing, pages.length);
          for (const index of missing) {
            const page = pages[index];
            const fullPng = full.get(index);
            const barePng = bare.get(index);
            const result = resultByIndex.get(index);
            if (!fullPng || !barePng) {
              result.issues.push({ level: "warn", code: "RENDER_MISSING", message: `DeckCraft 没有渲出第 ${index + 1} 页` });
              continue;
            }
            const analyzed = await analyzeRender(fullPng, barePng, page);
            result.issues.push(...analyzed.issues);
            result.render = analyzed.stats;
            if (render) pageCache.set(keys.get(index), { png: fullPng, issues: result.issues.map((i) => ({ ...i })), render: result.render, shapes: result.shapes });
          }
        }
      }
      // 缓存命中：直接复用上次该页的核对结果与 PNG 预览
      const previews = [];
      for (const index of selected) {
        const result = resultByIndex.get(index);
        const cachedPage = pageCache.get(keys.get(index));
        if (cachedPage && !missing.includes(index)) {
          result.issues = cachedPage.issues.map((i) => ({ ...i }));
          result.render = cachedPage.render || result.render;
          result.shapes = cachedPage.shapes ?? result.shapes;
          if (keepPng && cachedPage.png) previews.push({ index, data: cachedPage.png });
        } else {
          if (keepPng) {
            const cachedNow = pageCache.get(keys.get(index));
            if (cachedNow?.png) previews.push({ index, data: cachedNow.png });
            else {
              // render=false 或没有缓存 PNG：从临时渲染结果里找
              const p = path.join(dir, "full", `${String(index + 1).padStart(2, "0")}.png`);
              try { previews.push({ index, data: await fs.readFile(p) }); } catch { /* ignore */ }
            }
          }
        }
      }

      const orderedResults = selected.map((index) => resultByIndex.get(index));
      const issues = orderedResults.flatMap((entry) => entry.issues);
      return {
        available: true,
        tool: { cli, version: cached.version },
        pages: orderedResults,
        previews: keepPng ? previews.sort((a, b) => a.index - b.index) : [],
        stats: {
          inspected: orderedResults.length,
          checked: missing.length,
          cached: selected.length - missing.length,
          renderMs: Date.now() - started,
          issues: issues.length,
          errors: issues.filter((issue) => issue.level === "error").length,
          warnings: issues.filter((issue) => issue.level === "warn").length,
        },
      };
    } catch (err) {
      return { available: false, reason: `DeckCraft 校验失败：${String(err?.message || err).slice(0, 300)}` };
    } finally {
      if (!workDir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };
}

async function inspectDeck(cli, deckPath, dir, indices, totalCount, timeoutMs) {
  const cmdFile = path.join(dir, "inspect.txt");
  await fs.writeFile(cmdFile, inspectCommands(indices), "utf8");
  const { stdout } = await execFileAsync(cli, ["run", "--in", deckPath, "--print", "--cmd-file", cmdFile], { timeout: timeoutMs, maxBuffer: 128 * 1024 * 1024 });
  const entries = String(stdout || "").split("\n").filter((line) => line.startsWith("slide.inspect →")).map((line) => JSON.parse(line.slice("slide.inspect →".length).trim()));
  if (entries.length < indices.length) throw new Error(`slide.inspect 只返回了 ${entries.length}/${indices.length} 页`);
  return entries;
}

async function renderDeck(cli, deckPath, into, scale, timeoutMs, indices = null, totalCount = 0) {
  await fs.mkdir(into, { recursive: true });
  const frames = new Map();
  const all = !indices || (totalCount > 0 && indices.length >= totalCount);
  if (all) {
    await execFileAsync(cli, ["render", deckPath, "--all", "--scale", String(scale), into], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    const names = (await fs.readdir(into))
      .filter((name) => name.endsWith(".png"))
      .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0));
    for (let index = 0; index < names.length; index += 1) frames.set(index, await fs.readFile(path.join(into, names[index])));
    return frames;
  }
  for (const index of indices) {
    const outPath = path.join(into, `slide-${String(index + 1).padStart(2, "0")}.png`);
    await execFileAsync(cli, ["render", deckPath, "--slide", String(index), "--scale", String(scale), outPath], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    frames.set(index, await fs.readFile(outPath));
  }
  return frames;
}

/** 单页渲染自检：文字墨迹必须落在本页某个文本框里 */
export async function analyzeRender(fullPng, barePng, page = {}) {
  const full = decodePng(fullPng);
  const bare = decodePng(barePng);
  const mask = diffMask(full, bare);
  const stats = { width: full.width, height: full.height, textPixels: mask.count, inkRatio: Number(inkRatio(bare).toFixed(4)) };
  const issues = [];
  const scale = full.width / CANVAS.width;
  const boxes = (page.textBoxes || []).map((box) => ({
    x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale,
  }));
  if (!boxes.length) return { issues, stats };

  const outside = maskOutsideBoxes(mask, boxes, { tolerance: Math.max(2, Math.round(3 * scale)) });
  stats.outsidePixels = outside.count;
  stats.outsideBounds = outside.bounds;
  const ratio = mask.count > 0 ? outside.count / mask.count : 0;
  if (mask.count < 12) {
    issues.push({ level: "warn", code: "RENDER_TEXT_MISSING", message: "DeckCraft 渲染里几乎看不到文字墨迹" });
  } else if (outside.count > 40 && ratio > 0.004) {
    const bounds = outside.bounds || {};
    issues.push({
      level: "error",
      code: "RENDER_TEXT_OVERFLOW",
      message: `DeckCraft 实渲染：${outside.count} 个文字像素落在文本框外（${Math.round(ratio * 100)}%，区域 x=${Math.round((bounds.x || 0) / scale)}, y=${Math.round((bounds.y || 0) / scale)}, w=${Math.round((bounds.width || 0) / scale)}）`,
      pixels: outside.count,
      ratio: Number(ratio.toFixed(4)),
    });
  }
  const bounds = maskBounds(mask);
  stats.textBounds = bounds ? { x: Math.round(bounds.x / scale), y: Math.round(bounds.y / scale), width: Math.round(bounds.width / scale), height: Math.round(bounds.height / scale) } : null;
  return { issues, stats };
}

/** 便捷：一次性校验一个 buffer（不做修复循环），给 CLI / 基准脚本用 */
export async function verifyDeckBuffer({ buffer, slides, pages, cli, workDir = "", render = true }) {
  const verifier = createDeckcraftVerifier({ cli, workDir, render });
  return verifier({ buffer, slides, pages });
}
