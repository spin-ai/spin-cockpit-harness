/**
 * 页图：把 PDF 的某一页渲成 PNG，供「引用点开看原页」用。
 *
 * 为什么不走 unpdf 的 renderPageAsImage：在 Node 24 下它内部的 transfer 会抛
 * 「Cannot transfer object of unsupported type」。直接用 pdfjs-dist(legacy) +
 * @napi-rs/canvas（预编译 skia）稳定，且不需要额外原生编译。
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { deckcraftCliPath as discoverDeckcraftCli } from "./deckcraft.mjs";

const execFileAsync = promisify(execFile);

export const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"]);
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff" };

const MAX_BYTES = 3 * 1024 * 1024;
const OFFICE_EXT = new Set([".pptx", ".pptm", ".ppt", ".odp", ".docx", ".doc", ".odt", ".rtf", ".xlsx", ".xls", ".xlsm", ".ods"]);
const PPTX_EXT = new Set([".pptx", ".pptm", ".ppt", ".odp"]);
const officePdfCache = new Map();
const deckRenderCache = new Map();

/** 找社区插件自带的 deckcraft-cli（统一走 deckcraft.mjs） */
function deckcraftCli() {
  return discoverDeckcraftCli();
}

function pngSize(buffer) {
  if (!buffer || buffer.length < 24) return { width: 0, height: 0 };
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  return { width: 0, height: 0 };
}

/** 用 DeckCraft 原生 CLI 把整份 PPT 渲成 PNG，按页缓存（一页也能只读缓存的结果） */
async function deckcraftSlides(file) {
  const cli = deckcraftCli();
  if (!cli) return null;
  const stat = fs.statSync(file);
  const key = `${path.resolve(file)}@${stat.mtimeMs}@${stat.size}`;
  const cached = deckRenderCache.get(key);
  if (cached && fs.existsSync(cached.dir)) return cached;
  const outDir = path.join(os.tmpdir(), "cockpit-deckcraft-render", crypto.createHash("sha1").update(key).digest("hex").slice(0, 12));
  if (fs.existsSync(outDir)) {
    const existing = fs.readdirSync(outDir).filter((name) => /^slide-\d+\.png$/i.test(name));
    if (existing.length) {
      const entry = { dir: outDir, files: existing.sort() };
      deckRenderCache.set(key, entry);
      return entry;
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  try {
    await execFileAsync(cli, ["render", file, "--all", "--scale", "1", outDir], {
      timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    fs.rmSync(outDir, { recursive: true, force: true });
    const err = new Error(`DeckCraft 渲染失败：${String(error?.message || error)}`);
    err.code = "deckcraft-render";
    throw err;
  }
  const files = fs.readdirSync(outDir)
    .filter((name) => /^slide-\d+\.png$/i.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0));
  if (!files.length) {
    fs.rmSync(outDir, { recursive: true, force: true });
    const err = new Error("DeckCraft 没有渲出页面");
    err.code = "deckcraft-render";
    throw err;
  }
  const entry = { dir: outDir, files };
  deckRenderCache.set(key, entry);
  return entry;
}

export async function deckcraftSlideImage(file, pageNo = 1) {
  const rendered = await deckcraftSlides(file);
  if (!rendered) return null;
  const index = Math.max(0, Math.min(rendered.files.length - 1, (Number(pageNo) || 1) - 1));
  const buffer = fs.readFileSync(path.join(rendered.dir, rendered.files[index]));
  const { width, height } = pngSize(buffer);
  return { buffer, width, height, kind: "image", mime: "image/png", pages: rendered.files.length };
}

function sofficeBinary() {
  const candidates = [
    process.env.SOFFICE_BIN,
    "/opt/homebrew/bin/soffice",
    "/usr/local/bin/soffice",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    "soffice",
    "libreoffice",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) { if (fs.existsSync(candidate)) return candidate; }
    else return candidate;
  }
  return "soffice";
}

/** Office → PDF（LibreOffice headless），按文件路径 + mtime/size 缓存；用于页图 / 图片型幻灯片 OCR。 */
export async function officeToPdf(file) {
  const stat = fs.statSync(file);
  const cacheKey = `${path.resolve(file)}@${stat.mtimeMs}@${stat.size}`;
  const cached = officePdfCache.get(cacheKey);
  if (cached && fs.existsSync(cached)) return cached;
  const outDir = path.join(os.tmpdir(), "cockpit-office-render");
  fs.mkdirSync(outDir, { recursive: true });
  const digest = crypto.createHash("sha1").update(cacheKey).digest("hex").slice(0, 12);
  const stem = path.basename(file, path.extname(file)).replace(/[^a-zA-Z0-9_\-\u4e00-\u9fff]+/g, "_").slice(0, 40) || "doc";
  const pdfPath = path.join(outDir, `${stem}-${digest}.pdf`);
  if (fs.existsSync(pdfPath)) { officePdfCache.set(cacheKey, pdfPath); return pdfPath; }
  const bin = sofficeBinary();
  try {
    await execFileAsync(bin, [
      "--headless", "--norestore", "--nolockcheck", "--nodefault",
      "--convert-to", "pdf", "--outdir", outDir, file,
    ], { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    const err = new Error(`Office 渲染失败（需要安装 LibreOffice）：${String(error?.message || error)}`);
    err.code = "office-render";
    throw err;
  }
  // LibreOffice 输出名偶尔会归一化文件名；优先按预期路径找，找不到就找最新生成的 pdf
  let generated = pdfPath;
  if (!fs.existsSync(generated)) {
    const candidate = path.join(outDir, `${path.basename(file, path.extname(file))}.pdf`);
    if (fs.existsSync(candidate)) generated = candidate;
    else {
      const latest = fs.readdirSync(outDir).filter((name) => name.endsWith(".pdf"))
        .map((name) => ({ name, mtime: fs.statSync(path.join(outDir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)[0];
      if (latest) generated = path.join(outDir, latest.name);
    }
  }
  if (!fs.existsSync(generated)) {
    const err = new Error("Office 转 PDF 没有产出文件");
    err.code = "office-render";
    throw err;
  }
  if (generated !== pdfPath) {
    try { fs.renameSync(generated, pdfPath); } catch { /* 用原路径也行 */ }
  }
  const finalPath = fs.existsSync(pdfPath) ? pdfPath : generated;
  officePdfCache.set(cacheKey, finalPath);
  return finalPath;
}

let runtimePromise = null;
function runtime() {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const canvas = await import("@napi-rs/canvas");
      // pdf.js 的 display 层会直接 new DOMMatrix / Path2D
      globalThis.DOMMatrix = canvas.DOMMatrix;
      if (typeof globalThis.Path2D === "undefined") globalThis.Path2D = canvas.Path2D;
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      return { canvas, pdfjs };
    })();
  }
  return runtimePromise;
}

/** 同一份文件只保留一个 PDF 文档句柄（按 mtime 失效）。 */
const openDocs = new Map();

async function openPdf(file) {
  const mtime = fs.statSync(file).mtimeMs;
  const key = `${file}@${mtime}`;
  const cached = openDocs.get(key);
  if (cached) return cached;
  const { pdfjs } = await runtime();
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false, disableFontFace: true }).promise;
  openDocs.clear();
  openDocs.set(key, doc);
  return doc;
}

/**
 * 从 PPTX 里抽出某一页引用到的大图（整页截图型幻灯片）。
 * 没有 LibreOffice 渲染器时，这是图片型 PPT 的可视化兜底：取该 slide 关系里最大的内嵌图片。
 */
export async function pptxSlideImage(file, pageNo = 1) {
  let JSZip;
  try {
    JSZip = (await import("jszip")).default ?? (await import("jszip"));
  } catch { return null; }
  try {
    const zip = await JSZip.loadAsync(fs.readFileSync(file));
    const slideNo = Math.max(1, Number(pageNo) || 1);
    const relsPath = `ppt/slides/_rels/slide${slideNo}.xml.rels`;
    const rels = await zip.file(relsPath)?.async("string");
    if (!rels) return null;
    const targets = [...String(rels).matchAll(/Target="([^"]+)"/g)]
      .map((match) => match[1])
      .filter((target) => /\.(png|jpe?g|webp|bmp|gif)$/i.test(target))
      .map((target) => {
        if (target.startsWith("/")) return target.slice(1);
        return path.posix.normalize(path.posix.join("ppt/slides", target));
      });
    if (!targets.length) return null;
    const images = [];
    for (const target of [...new Set(targets)]) {
      const entry = zip.file(target);
      if (!entry) continue;
      const buffer = await entry.async("nodebuffer");
      if (!buffer?.length) continue;
      images.push({ target, buffer });
    }
    if (!images.length) return null;
    images.sort((a, b) => b.buffer.length - a.buffer.length);
    const best = images[0];
    const ext = path.extname(best.target).toLowerCase();
    const mime = ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".bmp": "image/bmp", ".gif": "image/gif" })[ext] || "image/png";
    const width = ext === ".png" && best.buffer.length >= 24 ? best.buffer.readUInt32BE(16) : 0;
    const height = ext === ".png" && best.buffer.length >= 24 ? best.buffer.readUInt32BE(20) : 0;
    return { buffer: best.buffer, width, height, kind: "image", mime };
  } catch { return null; }
}

/**
 * @param {string} file
 * @param {number} pageNo 1-based
 * @param {{ scale?: number }} [opts]
 * @returns {Promise<{buffer: Buffer, width: number, height: number, kind: "pdf"|"image", pages?: number}>}
 */
export async function pageImage(file, pageNo = 1, { scale = 1.6 } = {}) {
  const ext = path.extname(file).toLowerCase();
  if (!fs.existsSync(file)) {
    const err = new Error(`原文件已不存在：${file}`);
    err.code = "not-found";
    throw err;
  }
  if (IMAGE_EXT.has(ext)) {
    return { buffer: fs.readFileSync(file), width: 0, height: 0, kind: "image", mime: MIME[ext] || "image/png" };
  }
  if (OFFICE_EXT.has(ext)) {
    let firstError = null;
    // PPT / 演示：优先 DeckCraft 原生 CLI（快、中文正常、不依赖 LibreOffice）
    if (PPTX_EXT.has(ext)) {
      try {
        const slide = await deckcraftSlideImage(file, pageNo);
        if (slide) return slide;
      } catch (error) {
        firstError = error;
      }
    }
    try {
      const pdfPath = await officeToPdf(file);
      const out = await pageImage(pdfPath, pageNo, { scale });
      return { ...out, kind: "pdf", mime: "image/png", pages: out.pages };
    } catch (renderError) {
      firstError = firstError || renderError;
      if ([".pptx", ".pptm"].includes(ext)) {
        const slide = await pptxSlideImage(file, pageNo);
        if (slide) return slide;
      }
      throw firstError;
    }
  }
  if (ext !== ".pdf") {
    const err = new Error(`该格式没有页图：${ext || "(无扩展名)"}`);
    err.code = "no-page-image";
    throw err;
  }

  const { canvas } = await runtime();
  const doc = await openPdf(file);
  const page = await doc.getPage(Math.max(1, Math.min(Number(pageNo) || 1, doc.numPages)));
  const render = async (s) => {
    const viewport = page.getViewport({ scale: s });
    const c = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport, canvas: c }).promise;
    return { buffer: c.toBuffer("image/png"), width: c.width, height: c.height };
  };

  let out = await render(scale);
  // 扫描件整页 PNG 可能很大：超阈值降一档分辨率再试
  if (out.buffer.length > MAX_BYTES) out = await render(Math.max(1, scale * 0.65));
  return { ...out, kind: "pdf", mime: "image/png", pages: doc.numPages };
}
