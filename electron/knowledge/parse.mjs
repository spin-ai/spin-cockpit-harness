/**
 * 多格式解析。三层降级：
 *   L1 文本直抽（md/txt/html/pdf 文本层/docx/xlsx/pptx/epub/rtf/odt…）
 *   L2 PDF → 页图（渲染交给 UI，这里按坐标抽文本；扫描页交给 VLM）
 *   L3 扫描件 / 图片型 PDF / 图片 → 交 VLM（Ark 多模态）或外部 OCR 引擎
 *
 * 解析器全部是动态 import：依赖没装就抛 parser-missing，不阻塞主流程。
 * 统一输出 { pages: [{ page_no, markdown }], parser }
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { deckcraftInfo, deckcraftInspectSlides } from "./deckcraft.mjs";

const execFileAsync = promisify(execFile);

const TEXT_EXT = new Set([".md", ".markdown", ".txt", ".text", ".log", ".csv", ".tsv", ".json", ".yaml", ".yml", ".ini", ".toml", ".sql", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".sh", ".zsh", ".html", ".htm"]);
const CODE_EXT = new Set([".js", ".mjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".sh", ".zsh", ".sql"]);
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"]);

function attempt(name) {
  const err = new Error(`解析器未安装：${name}`);
  err.code = "parser-missing";
  return err;
}

function decodeHtml(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, "&")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n) || 32));
}

function htmlInline(html) {
  return decodeHtml(String(html || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**")
    .replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**")
    .replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*")
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ").trim();
}

/** HTML → Markdown：保留标题、表格、列表；EPUB / DOCX 回退都用它。 */
function htmlToMarkdown(html) {
  let text = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  text = text.replace(/<table[\s\S]*?<\/table>/gi, (table) => {
    const rows = [];
    for (const tr of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [];
      for (const cell of tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)) {
        cells.push(htmlInline(cell[1]).replace(/\n/g, " "));
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return "";
    const width = Math.max(...rows.map((row) => row.length));
    const pad = (row) => [...row, ...Array(Math.max(0, width - row.length)).fill("")];
    const lines = [
      `| ${pad(rows[0]).join(" | ")} |`,
      `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
      ...rows.slice(1).map((row) => `| ${pad(row).join(" | ")} |`),
    ];
    return `\n\n${lines.join("\n")}\n\n`;
  });
  text = text
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, inner) => `\n\n${"#".repeat(Number(level))} ${htmlInline(inner)}\n\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => `\n- ${htmlInline(inner)}\n`)
    .replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => `\n> ${htmlInline(inner)}\n`)
    .replace(/<\/(p|div|section|article|tr|ul|ol)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  text = decodeHtml(text);
  return text.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 代码/纯文本：包一层围栏，保持可读。 */
function asMarkdown(raw, ext) {
  const body = String(raw).replace(/\r\n/g, "\n").trim();
  if (CODE_EXT.has(ext)) return `\`\`\`${ext.slice(1)}\n${body}\n\`\`\``;
  return body;
}

/** PDF：按坐标重建行（保留表格列之间的间隔），比直接 join 文本更可用。 */
async function parsePdfWithPdfjs(file) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(fs.readFileSync(file)),
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true,
  }).promise;
  const pages = [];
  try {
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const items = (content.items || [])
        .map((item) => ({
          str: String(item.str || ""),
          x: Number(item.transform?.[4] || 0),
          y: Number(item.transform?.[5] || 0),
          w: Number(item.width || 0),
          h: Math.abs(Number(item.transform?.[3] || item.height || 0)) || 10,
        }))
        .filter((item) => item.str.trim());
      const lines = [];
      for (const item of items) {
        let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2.5);
        if (!line) {
          line = { y: item.y, items: [] };
          lines.push(line);
        }
        line.items.push(item);
      }
      lines.sort((a, b) => b.y - a.y);
      const markdown = lines.map((line) => {
        line.items.sort((a, b) => a.x - b.x);
        let out = "";
        let prevEnd = null;
        let prevH = 10;
        for (const item of line.items) {
          if (prevEnd != null) {
            const gap = item.x - prevEnd;
            if (gap > Math.max(14, prevH * 1.2)) out += "\t";
            else if (gap > 1.5) out += " ";
          }
          out += item.str;
          prevEnd = item.x + item.w;
          prevH = item.h;
        }
        return out.replace(/[ \t]+$/g, "");
      }).filter(Boolean).join("\n").trim();
      pages.push({ page_no: i, markdown });
    }
  } finally {
    try { await doc.destroy(); } catch { /* ignore */ }
  }
  return { pages, parser: "pdfjs" };
}

async function parsePdf(file) {
  try {
    return await parsePdfWithPdfjs(file);
  } catch (pdfjsError) {
    let unpdf;
    try {
      unpdf = await import("unpdf");
    } catch {
      throw attempt("unpdf");
    }
    try {
      const buf = fs.readFileSync(file);
      const { getDocumentProxy, extractText } = unpdf;
      const doc = await getDocumentProxy(new Uint8Array(buf));
      const { text } = await extractText(doc, { mergePages: false });
      const pages = (Array.isArray(text) ? text : [text]).map((md, i) => ({
        page_no: i + 1,
        markdown: String(md || "").trim(),
      }));
      return { pages, parser: "unpdf" };
    } catch (error) {
      const err = new Error(`PDF 解析失败：${String(error?.message || pdfjsError?.message || error)}`);
      err.code = error?.code || "pdf-parse-error";
      throw err;
    }
  }
}

async function parseDocx(file) {
  let mammoth;
  try {
    mammoth = await import("mammoth");
  } catch {
    throw attempt("mammoth");
  }
  try {
    if (typeof mammoth.convertToMarkdown === "function") {
      const { value } = await mammoth.convertToMarkdown({ path: file });
      const md = String(value || "").trim();
      if (md) return { pages: [{ page_no: 1, markdown: md }], parser: "mammoth" };
    }
    const { value } = await mammoth.convertToHtml({ path: file });
    return { pages: [{ page_no: 1, markdown: htmlToMarkdown(value) }], parser: "mammoth" };
  } catch (error) {
    const err = new Error(`DOCX 解析失败：${String(error?.message || error)}`);
    err.code = "docx-parse-error";
    throw err;
  }
}

/** XLSX / XLS：每个 sheet 一页，输出 Markdown 表格（保留列头、列边界，便于检索和引用）。 */
async function parseXlsx(file) {
  let XLSX;
  try {
    XLSX = (await import("xlsx")).default ?? (await import("xlsx"));
  } catch {
    throw attempt("xlsx");
  }
  const book = XLSX.read(fs.readFileSync(file), { type: "buffer", cellDates: true });
  const pages = [];
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    if (!sheet) continue;
    const rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false, blankrows: false });
    const rows = rawRows
      .map((row) => (Array.isArray(row) ? row : []).map((cell) => String(cell ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim()))
      .filter((row) => row.some((cell) => cell !== ""));
    if (!rows.length) continue;
    const width = Math.max(...rows.map((row) => row.length));
    const pad = (row) => [...row, ...Array(Math.max(0, width - row.length)).fill("")];
    const lines = [
      `## ${name}`,
      "",
      `| ${pad(rows[0]).join(" | ")} |`,
      `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
      ...rows.slice(1).map((row) => `| ${pad(row).join(" | ")} |`),
    ];
    pages.push({ page_no: pages.length + 1, markdown: lines.join("\n") });
  }
  if (!pages.length) return { pages: [{ page_no: 1, markdown: "" }], parser: "xlsx" };
  return { pages, parser: "xlsx" };
}

function pptxNodeText(node) {
  if (!node) return "";
  if (typeof node.text === "string" && node.text.trim()) return node.text.trim();
  return (node.children || []).map(pptxNodeText).filter(Boolean).join(" ");
}

function pptxSlideMarkdown(slide, index) {
  const lines = [];
  const visit = (node) => {
    if (!node) return;
    if (node.type === "table") {
      const rows = [];
      const walkRows = (n) => {
        if (!n) return;
        if (n.type === "row") {
          const cells = [];
          const walkCells = (c) => {
            if (!c) return;
            if (c.type === "cell") { cells.push(pptxNodeText(c).replace(/\s+/g, " ").trim()); return; }
            for (const child of c.children || []) walkCells(child);
          };
          for (const child of n.children || []) walkCells(child);
          if (cells.length) rows.push(cells);
          return;
        }
        for (const child of n.children || []) walkRows(child);
      };
      walkRows(node);
      if (rows.length) {
        const width = Math.max(...rows.map((row) => row.length));
        const pad = (row) => [...row, ...Array(Math.max(0, width - row.length)).fill("")];
        lines.push({
          text: `| ${pad(rows[0]).join(" | ")} |\n| ${Array.from({ length: width }, () => "---").join(" | ")} |\n${rows.slice(1).map((row) => `| ${pad(row).join(" | ")} |`).join("\n")}`,
          y: node.bounds?.y ?? 0, x: node.bounds?.x ?? 0,
        });
        return;
      }
    }
    if (node.type === "paragraph" || node.type === "heading" || node.type === "list") {
      const text = String(node.text || "").trim();
      if (text) lines.push({ text, y: node.bounds?.y ?? 0, x: node.bounds?.x ?? 0 });
      return;
    }
    for (const child of node.children || []) visit(child);
  };
  visit(slide);
  lines.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const body = lines.map((line) => line.text).join("\n\n").trim();
  // 没有文字层的幻灯片保持空白：交给 ingest 的 zhulong / VLM 渲染页图识别，不要写占位文案冒充正文
  return body ? `## 第 ${index + 1} 页\n\n${body}` : "";
}

/**
 * PPTX / PPT / ODP：优先用 DeckCraft CLI 的 info + slide.inspect。
 * 拿到的是真实形状顺序 + 演讲者备注，比纯文本抽取更完整；没有 DeckCraft 时回退 officeparser。
 */
async function parseDeckWithDeckcraft(file) {
  const info = await deckcraftInfo(file);
  const slides = Array.isArray(info?.slides) ? info.slides : [];
  if (!slides.length) return null;
  const inspected = await deckcraftInspectSlides(file, slides.length).catch(() => []);
  const pages = slides.map((slide, index) => {
    const detail = inspected[index] || {};
    const shapes = (Array.isArray(detail.shapes) ? detail.shapes : [])
      .filter((shape) => typeof shape?.text === "string" && shape.text.trim())
      .map((shape) => {
        const box = Array.isArray(shape.box) ? shape.box : [0, 0, 0, 0];
        return { text: shape.text.trim(), x: Number(box[0] || 0), y: Number(box[1] || 0) };
      });
    shapes.sort((a, b) => {
      if (Math.abs(a.y - b.y) > 6) return a.y - b.y;
      return a.x - b.x;
    });
    const body = shapes.map((shape) => shape.text).join("\n\n").trim();
    const notes = String(detail.notes ?? slide.notes ?? "").trim();
    return {
      page_no: index + 1,
      markdown: body ? `## 第 ${index + 1} 页\n\n${body}` : "",
      ...(notes ? { notes } : {}),
    };
  });
  return { pages, parser: "deckcraft" };
}

async function parseOffice(file) {
  let officeparser;
  try {
    officeparser = await import("officeparser");
  } catch {
    throw attempt("officeparser");
  }
  const Parser = officeparser.OfficeParser || officeparser.default?.OfficeParser || officeparser.default;
  try {
    if (Parser?.parseOffice) {
      const ast = await Parser.parseOffice(file);
      const slides = Array.isArray(ast?.content) ? ast.content.filter((node) => node?.type === "slide") : [];
      if (slides.length) {
        return {
          pages: slides.map((slide, i) => ({ page_no: i + 1, markdown: pptxSlideMarkdown(slide, i) })),
          parser: "officeparser",
        };
      }
      if (typeof ast?.to === "function") {
        const md = await ast.to("md").catch(() => null);
        const text = String(md?.value || "").trim();
        if (text) return { pages: [{ page_no: 1, markdown: text }], parser: "officeparser" };
      }
    }
    const legacy = officeparser.parseOfficeAsync ?? officeparser.default?.parseOfficeAsync;
    if (typeof legacy === "function") {
      const text = await legacy(file);
      return { pages: [{ page_no: 1, markdown: String(text || "").trim() }], parser: "officeparser" };
    }
    const text = String(Parser?.parseOffice ? await Parser.parseOffice(file) : "");
    return { pages: [{ page_no: 1, markdown: text }], parser: "officeparser" };
  } catch (error) {
    const err = new Error(`Office 解析失败：${String(error?.message || error)}`);
    err.code = error?.code || "office-parse-error";
    throw err;
  }
}

async function parseLegacyDoc(file) {
  if (process.platform !== "darwin") {
    const err = new Error("旧版 .doc 本地解析仅支持 macOS（textutil）；请另存为 .docx 或改用 MinerU/PaddleOCR-VL");
    err.code = "unsupported";
    throw err;
  }
  try {
    const { stdout } = await execFileAsync("textutil", ["-convert", "txt", "-stdout", file], { maxBuffer: 64 * 1024 * 1024 });
    return { pages: [{ page_no: 1, markdown: String(stdout || "").trim() }], parser: "textutil" };
  } catch (error) {
    const err = new Error(`旧版 .doc 解析失败：${String(error?.message || error)}`);
    err.code = "doc-parse-error";
    throw err;
  }
}

async function parseEpub(file) {
  let epub2;
  try {
    epub2 = await import("epub2");
  } catch {
    throw attempt("epub2");
  }
  const EPub = epub2.EPub ?? epub2.default?.EPub;
  const book = await EPub.createAsync(file);
  const pages = [];
  for (const chapter of book.flow || []) {
    const html = await book.getChapterRawAsync(chapter.id);
    pages.push({ page_no: pages.length + 1, markdown: htmlToMarkdown(html) });
  }
  return { pages, parser: "epub2" };
}

/**
 * @param {string} file
 * @returns {Promise<{pages: Array<{page_no:number, markdown:string}>, parser: string}>}
 */
export async function parseFile(file) {
  const ext = path.extname(file).toLowerCase();
  if (!fs.existsSync(file)) {
    const err = new Error(`文件不存在：${file}`);
    err.code = "not-found";
    throw err;
  }
  if (TEXT_EXT.has(ext)) {
    const raw = fs.readFileSync(file, "utf8");
    const markdown = ext === ".html" || ext === ".htm" ? htmlToMarkdown(raw) : asMarkdown(raw, ext);
    return { pages: [{ page_no: 1, markdown }], parser: "text" };
  }
  if (IMAGE_EXT.has(ext)) return { pages: [{ page_no: 1, markdown: "" }], parser: "image" };
  if (ext === ".pdf") return parsePdf(file);
  if (ext === ".docx") return parseDocx(file);
  if (ext === ".doc") return parseLegacyDoc(file);
  if (ext === ".xlsx" || ext === ".xls" || ext === ".xlsm") return parseXlsx(file);
  if ([".pptx", ".pptm", ".ppt", ".odp"].includes(ext)) {
    try {
      const deck = await parseDeckWithDeckcraft(file);
      if (deck) return deck;
    } catch { /* 没有 DeckCraft CLI 或打开失败 → 回退 officeparser */ }
    return parseOffice(file);
  }
  if ([".odt", ".ods", ".rtf"].includes(ext)) return parseOffice(file);
  if (ext === ".ppt") {
    const err = new Error("旧版 .ppt 无法本地解析：请另存为 .pptx，或改用 MinerU / PaddleOCR-VL 引擎导入");
    err.code = "unsupported";
    err.engine = "builtin";
    throw err;
  }
  if (ext === ".epub") return parseEpub(file);

  const err = new Error(`不支持的格式：${ext || "(无扩展名)"}`);
  err.code = "unsupported";
  throw err;
}

/**
 * 是否有页面几乎没有文本（扫描件 / 图片型 PDF），需要 VLM 兜底。
 * 只看文本密度，不判断格式；调用方只对 PDF / 图片启用。
 */
export function needsVlm(pages) {
  if (!Array.isArray(pages) || !pages.length) return false;
  const total = pages.reduce((n, p) => n + String(p.markdown || "").replace(/\s/g, "").length, 0);
  const avg = total / pages.length;
  const blankPage = pages.some((p) => String(p.markdown || "").replace(/\s/g, "").length < 20);
  return avg < 100 || blankPage;
}
