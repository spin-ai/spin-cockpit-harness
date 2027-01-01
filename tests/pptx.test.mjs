/**
 * 演示文稿插件自检：单位换算、版式图元、几何门禁与修版、DeckCraft 校验接入。
 *
 *   npm test -- pptx
 *
 * 只测不依赖模型、不依赖 DeckCraft 二进制的部分：
 *   1) 单位：1920px ↔ 960pt，1px = 6350EMU（字号曾经按 0.75 折算，整体大 1.5 倍，这里锁死）；
 *   2) 门禁：越界 / 溢出 / 压字 / 最小字号 / 行高 / 安全区，装饰图元必须被放过；
 *   3) 修版：缩字号 + 重新断行要真的收敛，改不动就报 unresolved（调用方回落本地版式）；
 *   4) 版式：10 种版式在本地大纲下必须零几何错误；
 *   5) 校验层：DeckCraft 的 inspect / 渲染结果如何转成 issue（用假 verifier 与手搓 PNG）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { CANVAS, EMU_PER_PX, fontPt, lineEmu, px } from "../plugins/cockpit-pptx/lib/ooxml/units.mjs";
import { estimateTextWidth, wrapText } from "../plugins/cockpit-pptx/lib/svg/metrics.mjs";
import { fitText, itemBox, itemsToSvg, textBox, textItem, rectItem, circleItem } from "../plugins/cockpit-pptx/lib/layout.mjs";
import { checkItems, repairItems, checkSvgGeometry, shrinkSvgText, repairSvgGeometry, checkInspectShapes } from "../plugins/cockpit-pptx/lib/geometry.mjs";
import { renderPageLayout, renderPageSvg, resolveTheme, THEME_NAMES } from "../plugins/cockpit-pptx/lib/designer.mjs";
import { buildDeterministicOutline, LAYOUTS } from "../plugins/cockpit-pptx/lib/outline.mjs";
import { generateDeck, producePage, pageSignature } from "../plugins/cockpit-pptx/lib/runner.mjs";
import { translateSvg } from "../plugins/cockpit-pptx/lib/svg/translate.mjs";
import { decodePng, diffMask, maskBounds, maskOutsideBoxes } from "../plugins/cockpit-pptx/lib/png.mjs";
import { createDeckcraftVerifier, stripTextShapes } from "../plugins/cockpit-pptx/lib/verify.mjs";
import { buildPptx } from "../plugins/cockpit-pptx/lib/ooxml/deck.mjs";
import { checkThemeContrast, contrastRatio } from "../plugins/cockpit-pptx/lib/contrast.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  if (ok) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ""}`);
  else { failures += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`); }
};
const codes = (result) => (result.issues || []).map((issue) => issue.code);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pptx-selftest-"));
process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

/* ------------------------------ 1. 单位换算 ------------------------------ */
console.log("单位");
check("1px = 6350 EMU", px(1) === EMU_PER_PX, `${px(1)}`);
check("1920px = 12192000 EMU（16:9 画布宽）", px(CANVAS.width) === 12192000, `${px(CANVAS.width)}`);
check("60px = 30pt = 3000（1/100pt）", fontPt(60) === 3000, `${fontPt(60)}`);
check("1px 线宽 = 6350 EMU", lineEmu(1) === 6350, `${lineEmu(1)}`);
check("字号不小于真实字号（防止再放大 1.5 倍）", fontPt(60) < 60 * 75, `${fontPt(60)} < ${60 * 75}`);

/* ------------------------------ 2. 文本度量 ------------------------------ */
console.log("文本度量");
check("中文按 1em 估宽", estimateTextWidth("中", 60) === 60, `${estimateTextWidth("中", 60)}`);
check("大写 M 比小写 i 宽", estimateTextWidth("M", 60) > estimateTextWidth("i", 60));
check("标定后不窄于实渲染（0.9 倍以上）", (() => {
  // 实渲染比例来自 docs/arch/ARCH-pptx-generation.md 的标定（DeckCraft render 60px）
  const samples = [
    ["多 agent 工作台里，演示文稿是少数还需要「离开 IDE 才能做完」的产物", 1809],
    ["现有工具两条路：要么贴整页图（不可编辑），要么套模板（不专业）", 1816],
  ];
  return samples.every(([text, real]) => estimateTextWidth(text, 60) >= real * 0.98);
})());
check("wrapText 不产出超过宽度的行", (() => {
  const text = "多 agent 工作台里，演示文稿是少数还需要「离开 IDE 才能做完」的产物";
  return wrapText(text, 400, 30).every((line) => estimateTextWidth(line, 30) <= 400 + 0.5);
})());
check("fitText 在阶梯里退字号而不是硬撑", (() => {
  const fitted = fitText("这是一个很长的标题，需要退到下一档字号并且换行", { maxWidth: 420, maxLines: 2, preferred: 56 });
  return fitted.lines.length <= 2 && fitted.lines.every((line) => estimateTextWidth(line, fitted.size) <= 421);
})());

/* ------------------------------ 2.5 主题对比度 ------------------------------ */
console.log("主题对比度");
check("WCAG 对比度计算：黑白 21", Math.abs(contrastRatio("#000000", "#FFFFFF") - 21) < 0.01);
for (const name of THEME_NAMES) {
  const result = checkThemeContrast(resolveTheme(name));
  check(`主题 ${name} 文字对比度 ≥ 4.5`, result.ok, result.results.filter((item) => !item.ok).map((item) => `${item.label}=${item.ratio}`).join(" · "));
}

/* ------------------------------ 3. 几何门禁 ------------------------------ */
console.log("几何门禁");
const box = (item) => textBox(item);

const boundsCase = [textItem({ id: "far", lines: ["越界文字"], x: CANVAS.width - 20, y: 200, size: 30, maxWidth: 400 })];
check("越界 → GEOMETRY_BOUNDS", codes(checkItems(boundsCase)).includes("GEOMETRY_BOUNDS"));

const decorCase = [
  circleItem({ cx: CANVAS.width, cy: 0, r: 380, fill: "#2F6FED", decor: true }),
  rectItem({ x: 0, y: 0, width: CANVAS.width, height: CANVAS.height, fill: "#FFFFFF", decor: true }),
];
check("装饰出血不算越界", checkItems(decorCase).errors === 0, JSON.stringify(codes(checkItems(decorCase))));

const overflowCase = [textItem({ id: "wide", lines: ["这一行明显比容器宽很多很多很多很多很多"], x: 100, y: 200, size: 40, maxWidth: 200 })];
check("横向溢出 → TEXT_OVERFLOW_WIDTH", codes(checkItems(overflowCase)).includes("TEXT_OVERFLOW_WIDTH"));

const containerCase = [textItem({
  id: "panel", lines: ["第一行", "第二行", "第三行"], x: 100, y: 200, size: 30, lineHeight: 1.4,
  container: { x: 100, y: 160, width: 400, height: 40 },
})];
check("超出容器底部 → TEXT_OVERFLOW_HEIGHT", codes(checkItems(containerCase)).includes("TEXT_OVERFLOW_HEIGHT"));

const fontCase = [textItem({ id: "tiny", lines: ["太小了"], x: 100, y: 200, size: 12 })];
check("字号过小 → MIN_FONT", codes(checkItems(fontCase)).includes("MIN_FONT"));

const lineCase = [textItem({ id: "tight", lines: ["第一行", "第二行"], x: 100, y: 200, size: 20, lineHeight: 1.0 })];
check("行高过紧 → LINE_HEIGHT", codes(checkItems(lineCase)).includes("LINE_HEIGHT"));

const overlapCase = [
  textItem({ id: "a", lines: ["上半段文字"], x: 100, y: 300, size: 40 }),
  textItem({ id: "b", lines: ["压在它上面的文字"], x: 100, y: 310, size: 40 }),
];
check("两块文字压住 → TEXT_OVERLAP", codes(checkItems(overlapCase)).includes("TEXT_OVERLAP"));

const safeCase = [textItem({ id: "edge", lines: ["贴边"], x: 8, y: 200, size: 30 })];
const safeChecked = checkItems(safeCase);
check("安全区内缘 → SAFE_AREA（warning，不阻断）", codes(safeChecked).includes("SAFE_AREA") && safeChecked.errors === 0);

/* ------------------------------ 4. 自动修版 ------------------------------ */
console.log("自动修版");
const repairedOverflow = repairItems(overflowCase);
check("溢出可修：缩字号 + 重新断行", repairedOverflow.ok, JSON.stringify(repairedOverflow.fixes));
check("修版记录了动作", repairedOverflow.fixes.some((fix) => fix.action === "shrink-and-rewrap"), JSON.stringify(repairedOverflow.fixes.map((fix) => fix.action)));
check("修版后字号变小", repairedOverflow.items[0].size < 40, `${repairedOverflow.items[0].size}`);
check("修版后每行都在容器宽度内", repairedOverflow.items[0].lines.every((line) => estimateTextWidth(line, repairedOverflow.items[0].size) <= 200 + 2));

const repairedFont = repairItems(fontCase);
check("字号过小可修：抬回下限", repairedFont.ok && repairedFont.fixes.some((fix) => fix.action === "raise-font"), JSON.stringify(repairedFont.fixes));

const repairedLine = repairItems(lineCase);
check("行高过紧可修", repairedLine.ok && repairedLine.fixes.some((fix) => fix.action === "raise-line-height"));

const repairedOverlap = repairItems(overlapCase);
check("压字可修：下移或缩字号", repairedOverlap.ok && repairedOverlap.fixes.length > 0, JSON.stringify(repairedOverlap.fixes.map((fix) => fix.action)));

const hopeless = [textItem({
  id: "impossible", lines: ["这一行无论怎么缩都放不下，因为容器只有 40px 高"], x: 100, y: 200, size: 30,
  container: { x: 100, y: 100, width: 200, height: 40 }, maxWidth: 200,
})];
const hopelessResult = repairItems(hopeless);
check("修不动时返回 unresolved（由调用方回落本地版式）", !hopelessResult.ok && hopelessResult.unresolved.length > 0, JSON.stringify(hopelessResult.unresolved.map((issue) => issue.code)));

/* --------------------------- 5. SVG 反推与缩字号 --------------------------- */
console.log("模型 SVG 门禁");
const modelSvg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><text x="1900" y="300" font-size="48" fill="#111111">这一行伸到画布外面去了</text><text x="100" y="500" font-size="12" fill="#111111">太小</text></svg>`;
const modelChecked = checkSvgGeometry(modelSvg, { boxes: [] });
check("模型 SVG 越界被抓住", codes(modelChecked).includes("GEOMETRY_BOUNDS"), JSON.stringify(codes(modelChecked)));
check("模型 SVG 小字号被抓住", codes(modelChecked).includes("MIN_FONT"));
const shrunk = shrinkSvgText(modelSvg, 0.8);
check("shrinkSvgText 只改字号", /font-size="38.4"/.test(shrunk) && shrunk.includes("这一行伸到画布外面去了"), shrunk.match(/font-size="[^"]+"/g)?.join(","));
check("缩字号后墨迹变窄（单靠缩字号救不回贴边的文字，所以还有整页回落）", (() => {
  const before = checkSvgGeometry(modelSvg, { boxes: [] }).items[0];
  const after = checkSvgGeometry(shrunk, { boxes: [] }).items[0];
  return itemBox(after).width < itemBox(before).width && after.size < before.size;
})());

const repairedSvg = repairSvgGeometry(modelSvg, { maxPasses: 4 });
check("模型 SVG 定向修版：越界可修且保留正常文本", repairedSvg.ok && repairedSvg.fixes.some((fix) => ["nudge-svg-text", "shrink-svg-text"].includes(fix.action)), JSON.stringify(repairedSvg.fixes.map((fix) => fix.action)));
check("模型 SVG 定向修版：不动无关文本", /font-size="12"/.test(repairedSvg.svg) || /font-size="18"/.test(repairedSvg.svg), repairedSvg.svg.match(/font-size="[^"]+"/g)?.join(","));

// 模型稿可修时保留模型设计（不再一律回落本地模板）
const fakeLlm = {
  available: true,
  model: "fake-model",
  pageSvg: async () => ({ svg: modelSvg }),
};
const modelRun = await generateDeck({
  outline: buildDeterministicOutline({ topic: "修版实测", pageCount: 3 }),
  mode: "precise",
  engine: "model",
  concurrency: 2,
  llm: fakeLlm,
});
check("模型稿越界 → 定向修版保留模型设计", modelRun.pages.every((page) => page.engine === "model"), JSON.stringify(modelRun.pages.map((page) => page.engine)));
check("修版动作写进报告", modelRun.pages.every((page) => (page.fixes || []).some((fix) => ["nudge-svg-text", "shrink-svg-text"].includes(fix.action))));
check("修版页照样交付（不是失败页）", modelRun.report.failedPages.length === 0);

// 模型稿怎么修都放不下时，仍必须回落本地安全版式
const tinyCanvasOverflowSvg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><text x="960" y="540" text-anchor="middle" font-size="300" fill="#111111">${"无论如何都放不下的超长标题文字".repeat(12)}</text></svg>`;
const hopelessRun = await generateDeck({
  outline: buildDeterministicOutline({ topic: "回落实测", pageCount: 3 }),
  mode: "precise",
  engine: "model",
  concurrency: 2,
  llm: { available: true, model: "fake-model", pageSvg: async () => ({ svg: tinyCanvasOverflowSvg }) },
});
check("模型稿修不动 → 整页回落本地版式", hopelessRun.pages.every((page) => page.engine === "template"), JSON.stringify(hopelessRun.pages.map((page) => page.engine)));
check("回落页照样交付（不是失败页）", hopelessRun.report.failedPages.length === 0);

/* ------------------------------ 5.5 增量复用 ------------------------------ */
console.log("增量生成");
const baseOutline = buildDeterministicOutline({ topic: "增量测试", pageCount: 5 });
const baseRun = await generateDeck({ outline: baseOutline, mode: "quick", engine: "template", concurrency: 2 });
const reuseArtifacts = baseOutline.pages.map((page, index) => ({
  signature: pageSignature(page), slide: baseRun.rendered[index].slide, page: baseRun.report.pages[index],
})).filter((item) => item.slide);
const revisedOutline = JSON.parse(JSON.stringify(baseOutline));
revisedOutline.pages[1].title = "只改这一页";
const revisedRun = await generateDeck({ outline: revisedOutline, mode: "quick", engine: "template", concurrency: 2, reuse: reuseArtifacts });
check("改一页只重生成 1 页，其余复用", revisedRun.report.reusedPages.length === baseOutline.pages.length - 1 && revisedRun.pages[1].title === "只改这一页" && !revisedRun.pages[1].reused, `reused=${revisedRun.report.reusedPages.length}/${baseOutline.pages.length}`);
check("复用的页面仍打包进新文件", revisedRun.buffer.length > 1000 && revisedRun.slides.length === baseOutline.pages.length);

/* ------------------------------ 6. 十种版式 ------------------------------ */
console.log("版式");
const outline = buildDeterministicOutline({ topic: "版式自检", pageCount: 12 });
check("大纲覆盖到多种版式", new Set(outline.pages.map((page) => page.layout_hint)).size >= 5);
let layoutErrors = 0;
for (const name of THEME_NAMES) {
  const theme = resolveTheme(name);
  for (const [index, page] of outline.pages.entries()) {
    const { items, svg } = renderPageLayout(page, { theme, index, total: outline.pages.length, deckTitle: outline.title });
    const checked = checkItems(items);
    if (checked.errors) { layoutErrors += 1; console.log(`    ! ${name}/${page.layout_hint}: ${checked.issues.filter((i) => i.level === "error").map((i) => `${i.code}:${i.message}`).join("；")}`); }
    if (!items.length || !svg.includes("<svg")) layoutErrors += 1;
  }
}
check(`4 套主题 × ${outline.pages.length} 页：零几何错误`, layoutErrors === 0, `errors=${layoutErrors}`);
check("版式表里的每个版式都能渲染", LAYOUTS.every((hint) => {
  const page = { page_id: "p", layout_hint: hint, title: "标题", bullets: ["一", "二", "三"], visual_instruction: "示意" };
  const { items } = renderPageLayout(page, { theme: resolveTheme("paper"), index: 0, total: 10, deckTitle: "演示" });
  return items.some((item) => item.kind === "text");
}));
check("长标题会退字号且不出画布", (() => {
  const page = { page_id: "p", layout_hint: "bullets", title: "特别长的标题".repeat(12), bullets: ["要点"] };
  const { items } = renderPageLayout(page, { theme: resolveTheme("paper"), index: 0, total: 10, deckTitle: "演示" });
  const checked = checkItems(items);
  return checked.errors === 0;
})());
check("Markdown 表格 → 表格页（保留表头 / 行）", (() => {
  const parsed = buildDeterministicOutline({ topic: "报表", markdown: "# 报表\n\n## 收入\n\n| 季度 | 收入 |\n| --- | --- |\n| Q1 | 120 |\n| Q2 | 150 |" });
  const table = parsed.pages.find((page) => page.layout_hint === "table");
  return Boolean(table?.table) && table.table.headers.join(",") === "季度,收入" && table.table.rows.length === 2;
})());
check("表格版式四套主题零几何错误", THEME_NAMES.every((name) => {
  const page = { page_id: "p", layout_hint: "table", title: "收入", table: { headers: ["季度", "收入", "备注"], rows: [["Q1", "120", "增长"], ["Q2", "150", "稳定"]] } };
  const { items } = renderPageLayout(page, { theme: resolveTheme(name), index: 0, total: 10, deckTitle: "演示" });
  return checkItems(items).errors === 0;
}));
check("SVG 带 data-decor，翻译器能标出装饰", (() => {
  const page = { page_id: "p", layout_hint: "cover", title: "封面", bullets: [] };
  const svg = renderPageSvg(page, { theme: resolveTheme("paper"), index: 0, total: 10, deckTitle: "演示" });
  const translated = translateSvg(svg, {});
  return svg.includes('data-decor="1"') && translated.boxes.some((box) => box.decor) && translated.boxes.some((box) => !box.decor);
})());
check("itemsToSvg 输出可被翻译器解析", (() => {
  const svg = itemsToSvg([textItem({ lines: ["你好"], x: 10, y: 20, size: 30 })]);
  const translated = translateSvg(svg, {});
  return translated.stats.texts === 1 && translated.warnings.length === 0;
})());

/* --------------------------- 7. 端到端（本地版式） --------------------------- */
console.log("端到端");
const deck = await generateDeck({ outline, mode: "precise", engine: "template", concurrency: 5 });
check("精细模式不再因为装饰出血丢掉整份", deck.pages.length === outline.pages.length && deck.report.failedPages.length === 0, `failed=${deck.report.failedPages.join(",")}`);
check("成品是合法 zip（PK 头）", deck.buffer.slice(0, 2).toString() === "PK", `${deck.buffer.length} bytes`);
check("每页都有原生文字对象", deck.pages.every((page) => page.texts > 0));
check("报告带 fixes / unrepaired 计数", typeof deck.report.totals.fixes === "number" && typeof deck.report.totals.unrepaired === "number");
check("页记录带 textBoxes（供 DeckCraft 复核）", deck.pages.every((page) => Array.isArray(page.textBoxes) && page.textBoxes.length > 0));

const fakeVerifier = async ({ slides, pages }) => {
  const calls = fakeVerifier.calls += 1;
  return {
    available: true,
    tool: { cli: "fake", version: "test" },
    previews: [],
    pages: pages.map((page, index) => ({
      index,
      page_id: page.page_id,
      issues: index === 1 && calls === 1
        ? [{ level: "error", code: "RENDER_TEXT_OVERFLOW", message: "假的实渲染溢出" }]
        : [{ level: "warn", code: "DECK_SAFE_AREA", message: "假的边缘提醒" }],
      render: { width: 1920, height: 1080 },
    })),
    stats: { inspected: slides.length, issues: 1, errors: 1, warnings: 0 },
  };
};
fakeVerifier.calls = 0;

const verified = await generateDeck({ outline, mode: "precise", engine: "template", concurrency: 5, verifier: fakeVerifier });
check("接了校验器会复核两次（首轮 + 修完再核）", fakeVerifier.calls === 2, `calls=${fakeVerifier.calls}`);
check("实渲染溢出的页回落本地安全版式", (verified.report.verify?.repairedPages || []).includes(1), JSON.stringify(verified.report.verify?.repairedPages));
check("回落的动作写进报告", verified.pages[1].fixes.some((fix) => fix.action === "fallback-safe-layout"), JSON.stringify(verified.pages[1].fixes));
check("报告有 verify 段", Boolean(verified.report.verify?.available) && verified.report.verify.pages.length === outline.pages.length);
check("totals 里有 renderChecks", verified.report.totals.renderChecks === outline.pages.length);

const noVerify = await generateDeck({ outline, mode: "quick", engine: "template", concurrency: 5 });
check("没有校验器时 report.verify 为空", noVerify.report.verify === null);

/* ------------------------------ 8. inspect 复核 ------------------------------ */
console.log("DeckCraft 复核");
const inspectCase = {
  shapes: [
    { id: 1, kind: "textBox", box: [60, 80, 400, 40], text: "正常一行" },
    { id: 2, kind: "textBox", box: [930, 300, 120, 40], text: "贴到右边缘" },
    { id: 3, kind: "textBox", box: [60, 82, 400, 40], text: "压在上一块上" },
  ],
};
const inspectChecked = checkInspectShapes(inspectCase);
check("文本盒越界 → DECK_TEXT_BOUNDS", codes(inspectChecked).includes("DECK_TEXT_BOUNDS"), JSON.stringify(codes(inspectChecked)));
check("文本盒压字 → DECK_TEXT_OVERLAP", codes(inspectChecked).includes("DECK_TEXT_OVERLAP"));
check("960×540 点换算到 1920×1080", inspectChecked.ok === false);

/* ------------------------------ 9. PNG 与渲染自检 ------------------------------ */
console.log("PNG / 渲染自检");
/** 手搓一张 8bit RGBA PNG（只为测解码，不进产品代码） */
function makePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const at = y * (width * 4 + 1) + 1 + x * 4;
      raw[at] = r; raw[at + 1] = g; raw[at + 2] = b; raw[at + 3] = a;
    }
  }
  const chunk = (type, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typeBuffer = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, body])) >>> 0);
    return Buffer.concat([length, typeBuffer, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return crc ^ 0xffffffff;
}

const white = makePng(20, 10, () => [255, 255, 255, 255]);
const decoded = decodePng(white);
check("PNG 解码尺寸与像素", decoded.width === 20 && decoded.height === 10 && decoded.data.length === 20 * 10 * 4 && decoded.data[0] === 255);
check("PNG 支持逐行 filter=0 的纯色图", decoded.data[3] === 255);

const inked = makePng(20, 10, (x, y) => (x >= 5 && x < 10 && y >= 2 && y < 6 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
const masked = diffMask(decodePng(inked), decoded);
check("diffMask 数出墨迹像素", masked.count === 20, `${masked.count}`);
check("maskBounds 给出外接框", (() => { const bounds = maskBounds(masked); return bounds && bounds.x === 5 && bounds.y === 2 && bounds.width === 5 && bounds.height === 4; })());
const outside = maskOutsideBoxes(masked, [{ x: 6, y: 3, width: 2, height: 2 }], { tolerance: 0 });
check("maskOutsideBoxes 报出落在框外的墨迹", outside.count === 11 && outside.bounds !== null, `${outside.count}`);
check("stripTextShapes 只去掉文字形状", (() => {
  const slides = [{ shapes: ["<p:sp><a:t>字</a:t></p:sp>", "<p:sp><a:prstGeom prst=\"rect\"/></p:sp>"], notes: "备注" }];
  const stripped = stripTextShapes(slides);
  return stripped[0].shapes.length === 1 && stripped[0].notes === "备注" && slides[0].shapes.length === 2;
})());

/* ------------------------------ 10. 打包 ------------------------------ */
console.log("打包");
const translatedCover = translateSvg(renderPageSvg(outline.pages[0], { theme: resolveTheme("paper"), index: 0, total: 12, deckTitle: "自检" }), {});
const packed = buildPptx({ slides: [{ shapes: translatedCover.shapes, media: translatedCover.media, notes: "备注" }], title: "自检", background: "#F7F7F5" });
fs.writeFileSync(path.join(tmp, "one.pptx"), packed);
check("单页打包成功", packed.length > 5000 && fs.statSync(path.join(tmp, "one.pptx")).size === packed.length);
check("文字以 <a:t> 落盘（不是位图）", translatedCover.shapes.join("").includes("<a:t>"));

/* --------------------------- 11. 单页重试与降级 --------------------------- */
console.log("单页重试 / 降级");
const single = await producePage({
  page: outline.pages[2], index: 2, total: outline.pages.length, outline, mode: "precise", llm: null,
  theme: resolveTheme("paper"), signal: undefined, imageLoader: {}, styleHint: "", allowModel: false,
});
check("producePage 成功时返回 ok:true（单页重试依赖它）", single.ok === true && single.translated.shapes.length > 0, JSON.stringify(Object.keys(single)));
check("单页结果带 fixes 数组", Array.isArray(single.fixes));

const noCli = createDeckcraftVerifier({ cli: "" });
const noCliResult = await noCli({ buffer: packed, slides: [], pages: [] });
check("没装 DeckCraft 时校验层自动关闭", noCliResult.available === false && /deckcraft-cli/.test(noCliResult.reason), noCliResult.reason);

console.log(failures ? `\npptx 自检失败：${failures} 项` : "\npptx 自检通过");
process.exit(failures ? 1 : 0);
