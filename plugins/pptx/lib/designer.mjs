/**
 * 确定性版式生成：大纲页 → 版面图元 → SVG 视觉稿。
 *
 * 三个用途：
 *  1. 没有模型 / 模型输出不合法时的兜底（极速模式也能出完整稿）；
 *  2. 给模型一个「可参照的栅格与字号」，LLM 生成的 SVG 走同一个翻译器；
 *  3. 门禁的输入：图元里带着字号、行数、容器，溢出 / 压字都是算出来的（见 lib/geometry.mjs）。
 *
 * 只用翻译器覆盖的元素：rect / circle / line / text / image，不用 foreignObject。
 * 数字全部来自 lib/tokens.mjs（字号阶梯 + 8pt 栅格 + 安全区），不在版式里写裸数字。
 */
import { CANVAS } from "./ooxml/units.mjs";
import { FRAME, LINE, SPACE, TYPE, contentBand, titleBlock } from "./tokens.mjs";
import {
  circleItem, fitText, imageItem, itemsToSvg, lineItem, rectItem, rowsHeight, textItem, wrapText, estimateTextWidth,
} from "./layout.mjs";

export const THEMES = {
  paper: {
    label: "纸白",
    bg: "#F7F7F5", panel: "#FFFFFF", fg: "#14161A", muted: "#5B6472",
    line: "#E2E4E8", accent: "#2A63D6", accent2: "#12A594", onAccent: "#FFFFFF",
  },
  graphite: {
    label: "石墨",
    bg: "#14161A", panel: "#1E222A", fg: "#F5F6F8", muted: "#9AA3B2",
    line: "#2C313B", accent: "#6E9BFF", accent2: "#3ED0BE", onAccent: "#0E1116",
  },
  clay: {
    label: "陶土",
    bg: "#FBF7F2", panel: "#FFFFFF", fg: "#241E1A", muted: "#6B5D52",
    line: "#E8DED3", accent: "#A9522A", accent2: "#2F6F6A", onAccent: "#FFFFFF",
  },
  ink: {
    label: "墨蓝",
    bg: "#0E1A24", panel: "#16242F", fg: "#EDF3F7", muted: "#93A6B4",
    line: "#253845", accent: "#4FB3D9", accent2: "#F0B36B", onAccent: "#0A1219",
  },
};

export const THEME_NAMES = Object.keys(THEMES);

export function resolveTheme(name) {
  return THEMES[String(name || "paper")] || THEMES.paper;
}

const W = CANVAS.width;
const H = CANVAS.height;
const M = FRAME.margin;

const SECTION_LABEL = {
  cover: "封面", agenda: "目录", section: "章节", bullets: "要点", "two-column": "对照",
  quote: "观点", metrics: "指标", timeline: "路径", image: "图示", table: "表格", closing: "收尾",
};

/** 背景块：整页大小，标成装饰，门禁不拿它当越界对象 */
const background = (theme) => rectItem({ x: 0, y: 0, width: W, height: H, fill: theme.bg, decor: true, role: "background" });

function decor(theme, index) {
  const cx = index % 2 === 0 ? W - 120 : 120;
  const cy = index % 2 === 0 ? H - 60 : 60;
  return [
    circleItem({ cx, cy, r: 300, fill: theme.accent, opacity: 0.07, decor: true }),
    circleItem({ cx, cy, r: 210, stroke: theme.accent, strokeWidth: 1, opacity: 0.16, decor: true }),
    lineItem({ x1: W - M, y1: SPACE.huge, x2: W - M, y2: SPACE.huge + 160, stroke: theme.line, width: 1, decor: true }),
  ];
}

function footer(theme, { deckTitle, index, total }) {
  return [
    lineItem({ x1: M, y1: FRAME.footerLine, x2: W - M, y2: FRAME.footerLine, stroke: theme.line, width: 1, opacity: 0.9 }),
    textItem({ id: "footer-title", role: "caption", x: M, y: FRAME.footerBaseline, size: TYPE.caption, fill: theme.muted, lines: [deckTitle] }),
    textItem({ id: "footer-page", role: "caption", x: W - M, y: FRAME.footerBaseline, size: TYPE.caption, fill: theme.muted, anchor: "end", lines: [`${String(index + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`] }),
  ];
}

/** 页标题：先在阶梯里挑一档能放下 2 行的字号，标题块高度用实测行数算 */
function header(theme, page, { deckTitle, index, total }) {
  const fitted = fitText(page.title, { maxWidth: FRAME.contentWidth - SPACE.huge, maxLines: 2, preferred: TYPE.title });
  const block = titleBlock(fitted.lines.length);
  return {
    fitted,
    block,
    items: [
      textItem({ id: "eyebrow", role: "caption", x: M, y: FRAME.eyebrowBaseline, size: TYPE.caption, fill: theme.accent, weight: 600, spacing: 2, lines: [`${String(index + 1).padStart(2, "0")} · ${SECTION_LABEL[page.layout_hint] || "要点"}`] }),
      textItem({ id: "title", role: "title", x: M, y: block.top, size: fitted.size, lineHeight: LINE.tight, weight: 700, fill: theme.fg, lines: fitted.lines, maxWidth: FRAME.contentWidth, container: { x: M, y: block.top, width: FRAME.contentWidth, height: block.height + SPACE.lg } }),
      rectItem({ x: M, y: block.underlineY, width: 72, height: 6, fill: theme.accent, rx: 3, role: "rule" }),
    ],
  };
}

/** 在一条竖向带里挑字号 + 断行：放得下才用，放不下退一档 */
function fitRows(bullets, { width, bandHeight, gap = SPACE.lg, preferred = TYPE.body, maxLines = 3, minSize = TYPE.label, lineHeight = LINE.normal }) {
  const ladder = [preferred, TYPE.body, TYPE.label, TYPE.caption].filter((size, i, all) => size <= preferred && all.indexOf(size) === i);
  let best = null;
  for (const size of ladder) {
    const rows = bullets.map((bullet) => wrapText(bullet, width, size));
    if (rows.some((lines) => lines.length > maxLines)) continue;
    const height = rowsHeight(rows, { size, lineHeight, gap });
    best = { size, rows, height };
    if (height <= bandHeight) return best;
  }
  const size = Math.max(minSize, TYPE.caption);
  const rows = bullets.map((bullet) => wrapText(bullet, width, size));
  return best || { size, rows, height: rowsHeight(rows, { size, lineHeight, gap }) };
}

function bulletRows(theme, bullets, { x, y, width, bandHeight, preferred = TYPE.body, gap = SPACE.xl, marker = "dot", maxLines = 3, container = null, idPrefix = "bullet", align = "top" }) {
  const fitted = fitRows(bullets, { width: width - SPACE.xl, bandHeight, gap, preferred, maxLines });
  const rows = fitted.rows.map((lines) => ({ lines, height: lines.length ? (lines.length - 1) * fitted.size * LINE.normal + fitted.size * 1.2 : 0 }));
  const total = rows.reduce((sum, row, index) => sum + row.height + (index === rows.length - 1 ? 0 : gap), 0);
  const start = align === "center" ? y + Math.max(0, (bandHeight - total) / 2) : y;
  const items = [];
  let cursor = start;
  rows.forEach((row, index) => {
    if (!row.lines.length) return;
    if (marker === "number") {
      items.push(textItem({ id: `${idPrefix}-no-${index + 1}`, role: "label", x, y: cursor + fitted.size * 0.92, size: TYPE.label, fill: theme.accent, weight: 700, lines: [String(index + 1).padStart(2, "0")] }));
    } else {
      items.push(circleItem({ cx: x + 6, cy: cursor + fitted.size * 0.62, r: 5, fill: theme.accent, role: "marker" }));
    }
    items.push(textItem({
      id: `${idPrefix}-${index + 1}`,
      role: "body",
      x: x + SPACE.xl,
      y: cursor + fitted.size * 0.92,
      size: fitted.size,
      lineHeight: LINE.normal,
      fill: theme.fg,
      lines: row.lines,
      maxWidth: width - SPACE.xl,
      container: container ? { x: x + SPACE.xl, y: container.y, width: width - SPACE.xl, height: container.height } : null,
    }));
    cursor += row.height + gap;
  });
  return { items, bottom: cursor, size: fitted.size, height: total };
}

function visualPanel(theme, { x, y, width, maxHeight, instruction, index }) {
  const pad = SPACE.lg;
  const rows = Math.min(4, Math.max(3, (instruction || "").length % 4 + 2));
  const caption = fitText(instruction || "图示", { maxWidth: width - pad * 2 - SPACE.xl, maxLines: 2, preferred: TYPE.label });
  const rowsBlock = rows * 72 + (rows - 1) * SPACE.sm;
  const captionHeight = caption.lines.length ? (caption.lines.length - 1) * caption.size * LINE.normal + caption.size * 1.2 : 0;
  const height = Math.min(maxHeight, pad + SPACE.sm + rowsBlock + SPACE.lg + captionHeight + pad);
  const panel = { x, y, width, height };
  const items = [
    rectItem({ ...panel, fill: theme.panel, stroke: theme.line, rx: 18, role: "panel" }),
    rectItem({ x: x + pad, y: y + pad, width: 6, height: height - pad * 2, fill: theme.accent, rx: 3, role: "rule" }),
    textItem({ id: "panel-index", role: "caption", x: x + width - pad, y: y + pad + TYPE.caption, size: TYPE.caption, fill: theme.muted, anchor: "end", lines: [String(index + 1).padStart(2, "0")] }),
  ];
  for (let i = 0; i < rows; i += 1) {
    const rowY = y + pad + SPACE.sm + i * (72 + SPACE.sm);
    const rowWidth = width - pad * 2 - SPACE.xl - i * 24;
    items.push(rectItem({ x: x + pad + SPACE.xl, y: rowY, width: rowWidth, height: 72, fill: i === 0 ? theme.accent : theme.line, opacity: i === 0 ? 0.16 : 0.7, rx: 10, role: "figure" }));
    items.push(lineItem({ x1: x + pad + SPACE.xl + SPACE.md, y1: rowY + 26, x2: x + pad + SPACE.xl + SPACE.md + Math.min(rowWidth - SPACE.xl, 120 + i * 32), y2: rowY + 26, stroke: i === 0 ? theme.accent : theme.muted, width: 3, opacity: 0.6, role: "figure" }));
  }
  if (caption.lines.length) {
    const captionTop = y + pad + SPACE.sm + rowsBlock + SPACE.lg;
    items.push(textItem({
      id: "panel-caption",
      role: "label",
      x: x + pad + SPACE.xl,
      y: captionTop + caption.size * 0.92,
      size: caption.size,
      lineHeight: LINE.normal,
      fill: theme.muted,
      lines: caption.lines,
      maxWidth: width - pad * 2 - SPACE.xl,
      container: { x: x, y, width, height: height - SPACE.sm },
    }));
  }
  return items;
}

/* ---------------------------------- 版式 ---------------------------------- */

function cover(theme, page, ctx) {
  const fitted = fitText(page.title, { maxWidth: FRAME.contentWidth - SPACE.huge, maxLines: 2, preferred: TYPE.display });
  const titleHeight = (fitted.lines.length - 1) * fitted.size * LINE.tight + fitted.size * 1.2;
  const kickerBaseline = FRAME.eyebrowBaseline + SPACE.xxl;
  const titleTop = kickerBaseline + TYPE.caption * 0.35 + SPACE.huge + SPACE.lg;
  const underlineY = titleTop + titleHeight + SPACE.lg;
  const subtitle = page.subtitle || page.visual_instruction || "";
  const subtitleFit = fitText(subtitle, { maxWidth: 900, maxLines: 2, preferred: TYPE.body });
  const subtitleTop = underlineY + SPACE.xxl;
  return [
    background(theme),
    circleItem({ cx: W - 40, cy: 170, r: 380, fill: theme.accent, opacity: 0.1, decor: true }),
    circleItem({ cx: W - 40, cy: 170, r: 260, stroke: theme.accent, strokeWidth: 1, opacity: 0.24, decor: true }),
    rectItem({ x: 0, y: 0, width: 12, height: H, fill: theme.accent, decor: true, role: "rule" }),
    textItem({ id: "kicker", role: "caption", x: M, y: kickerBaseline, size: TYPE.caption, fill: theme.accent, weight: 600, spacing: 4, lines: [page.kicker || "PRESENTATION"] }),
    textItem({ id: "title", role: "display", x: M, y: titleTop, size: fitted.size, lineHeight: LINE.tight, weight: 700, fill: theme.fg, lines: fitted.lines, maxWidth: FRAME.contentWidth, container: { x: M, y: titleTop, width: FRAME.contentWidth, height: titleHeight + SPACE.lg } }),
    rectItem({ x: M, y: underlineY, width: 96, height: 8, fill: theme.accent, rx: 4, role: "rule" }),
    ...(subtitleFit.lines.length ? [textItem({
      id: "subtitle", role: "body", x: M, y: subtitleTop + subtitleFit.size * 0.92, size: subtitleFit.size, lineHeight: LINE.normal, fill: theme.muted, lines: subtitleFit.lines, maxWidth: 900,
    })] : []),
    textItem({ id: "deck-title", role: "label", x: M, y: FRAME.footerBaseline, size: TYPE.label, fill: theme.muted, lines: [ctx.deckTitle] }),
    textItem({ id: "deck-date", role: "caption", x: W - M, y: FRAME.footerBaseline, size: TYPE.caption, fill: theme.muted, anchor: "end", lines: [new Date().toISOString().slice(0, 10)] }),
  ];
}

function agenda(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const bullets = page.bullets.length ? page.bullets : ["背景与机会", "问题与判断", "方案与架构", "落地路径", "指标与验收"];
  const band = contentBand(head.fitted.lines.length);
  const columns = bullets.length > 5 ? 2 : 1;
  const perColumn = Math.ceil(bullets.length / columns);
  const columnWidth = (FRAME.contentWidth - (columns - 1) * FRAME.gutter) / columns;
  const rowGap = Math.min(SPACE.huge + SPACE.sm, band.height / perColumn);
  const items = [...head.items];
  bullets.forEach((bullet, index) => {
    const column = Math.floor(index / perColumn);
    const row = index % perColumn;
    const x = M + column * (columnWidth + FRAME.gutter);
    const y = band.top + row * rowGap;
    const fitted = fitText(bullet, { maxWidth: columnWidth - SPACE.xxxl, maxLines: 2, preferred: TYPE.body });
    items.push(textItem({ id: `agenda-no-${index + 1}`, role: "subhead", x, y: y + fitted.size * 0.96, size: TYPE.subhead, fill: theme.accent, weight: 700, opacity: 0.5, lines: [String(index + 1).padStart(2, "0")] }));
    items.push(textItem({ id: `agenda-${index + 1}`, role: "body", x: x + SPACE.huge, y: y + fitted.size * 0.96, size: fitted.size, lineHeight: LINE.normal, fill: theme.fg, lines: fitted.lines, maxWidth: columnWidth - SPACE.huge, container: { x, y, width: columnWidth, height: rowGap - SPACE.sm } }));
    items.push(lineItem({ x1: x, y1: y + rowGap - SPACE.sm, x2: x + columnWidth - SPACE.md, y2: y + rowGap - SPACE.sm, stroke: theme.line, width: 1 }));
  });
  return [background(theme), ...items, ...footer(theme, ctx), ...decor(theme, ctx.index)];
}

function section(theme, page, ctx) {
  const fitted = fitText(page.title, { maxWidth: FRAME.contentWidth - SPACE.huge, maxLines: 2, preferred: TYPE.display });
  const numeralBaseline = 560;
  const titleTop = 640;
  const titleHeight = (fitted.lines.length - 1) * fitted.size * LINE.tight + fitted.size * 1.2;
  return [
    background(theme),
    ...decor(theme, ctx.index),
    textItem({ id: "section-no", role: "numeral", x: M, y: numeralBaseline, size: TYPE.numeral, fill: theme.accent, weight: 700, opacity: 0.14, lines: [String(ctx.index + 1).padStart(2, "0")], decor: true }),
    textItem({ id: "eyebrow", role: "caption", x: M, y: FRAME.eyebrowBaseline, size: TYPE.caption, fill: theme.accent, weight: 600, spacing: 2, lines: [`${String(ctx.index + 1).padStart(2, "0")} · ${SECTION_LABEL.section}`] }),
    textItem({ id: "title", role: "display", x: M, y: titleTop, size: fitted.size, lineHeight: LINE.tight, weight: 700, fill: theme.fg, lines: fitted.lines, maxWidth: FRAME.contentWidth, container: { x: M, y: titleTop, width: FRAME.contentWidth, height: titleHeight + SPACE.lg } }),
    lineItem({ x1: M, y1: titleTop + titleHeight + SPACE.lg, x2: M + 240, y2: titleTop + titleHeight + SPACE.lg, stroke: theme.accent, width: 6 }),
    ...footer(theme, ctx),
  ];
}

function bullets(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const band = contentBand(head.fitted.lines.length);
  const hasVisual = Boolean(page.visual_instruction) && page.layout_hint !== "closing";
  const textWidth = hasVisual ? 1024 : FRAME.contentWidth;
  const container = { x: M, y: band.top, width: textWidth, height: band.height };
  const rows = bulletRows(theme, page.bullets, {
    x: M, y: band.top, width: textWidth, bandHeight: band.height, preferred: TYPE.body, gap: SPACE.lg, container, idPrefix: "bullet",
  });
  const panel = hasVisual
    ? visualPanel(theme, { x: M + textWidth + FRAME.gutter, y: band.top, width: W - M - (M + textWidth + FRAME.gutter), maxHeight: Math.min(band.height, 480), instruction: page.visual_instruction, index: ctx.index })
    : [];
  return [background(theme), ...decor(theme, ctx.index), ...head.items, ...rows.items, ...panel, ...footer(theme, ctx)];
}

function twoColumn(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const band = contentBand(head.fitted.lines.length);
  const items = page.bullets.length ? page.bullets : ["现状", "方案"];
  const half = Math.ceil(items.length / 2);
  const left = items.slice(0, half);
  const right = items.slice(half);
  const cardWidth = (FRAME.contentWidth - FRAME.gutter) / 2;
  const cardHeight = Math.min(band.height, 480);
  const card = (x, label, entries, prefix) => {
    const pad = SPACE.lg;
    const container = { x: x + pad, y: band.top + SPACE.huge, width: cardWidth - pad * 2, height: cardHeight - SPACE.huge - pad };
    return [
      rectItem({ x, y: band.top, width: cardWidth, height: cardHeight, fill: theme.panel, stroke: theme.line, rx: 18, role: "panel" }),
      textItem({ id: `${prefix}-label`, role: "label", x: x + pad, y: band.top + SPACE.lg + TYPE.label, size: TYPE.label, fill: theme.accent, weight: 600, spacing: 2, lines: [label] }),
      ...bulletRows(theme, entries, { x: x + pad, y: band.top + SPACE.huge, width: cardWidth - pad * 2, bandHeight: container.height, preferred: TYPE.body, gap: SPACE.md, container, idPrefix: prefix }).items,
    ];
  };
  return [
    background(theme),
    ...decor(theme, ctx.index),
    ...head.items,
    ...card(M, "现状 / 要点", left, "left"),
    ...card(W - M - cardWidth, "方案 / 对照", right.length ? right : left.slice(0, 2), "right"),
    ...footer(theme, ctx),
  ];
}

function quote(theme, page, ctx) {
  const fitted = fitText(page.title, { maxWidth: FRAME.contentWidth - SPACE.huge, maxLines: 3, preferred: TYPE.title });
  const attribution = page.bullets[0] || page.visual_instruction || "";
  const lines = fitted.lines;
  const textHeight = (lines.length - 1) * fitted.size * LINE.snug + fitted.size * 1.2;
  const top = Math.max(SPACE.huge * 3, (H - textHeight) / 2 - SPACE.xxl);
  const attributionFit = fitText(attribution, { maxWidth: 900, maxLines: 2, preferred: TYPE.label });
  return [
    background(theme),
    ...decor(theme, ctx.index),
    rectItem({ x: M, y: top, width: 8, height: Math.max(120, textHeight), fill: theme.accent, rx: 4, role: "rule" }),
    textItem({ id: "quote", role: "title", x: M + SPACE.huge, y: top + fitted.size * 0.92, size: fitted.size, lineHeight: LINE.snug, weight: 600, fill: theme.fg, lines, maxWidth: FRAME.contentWidth - SPACE.huge, container: { x: M, y: top, width: FRAME.contentWidth, height: textHeight + SPACE.lg } }),
    ...(attributionFit.lines.length ? [textItem({ id: "quote-by", role: "label", x: M + SPACE.huge, y: top + textHeight + SPACE.xxl, size: attributionFit.size, lineHeight: LINE.normal, fill: theme.muted, lines: attributionFit.lines, maxWidth: 900 })] : []),
    ...footer(theme, ctx),
  ];
}

function metricItems(bullets) {
  return bullets.slice(0, 4).map((bullet) => {
    const match = /^([^\s：:]{1,10}?)\s*(?:[：:]\s*)?(.+)$/.exec(bullet);
    const head = match ? match[1] : bullet;
    const tail = match ? match[2] : "";
    const numeric = /(\d+(?:\.\d+)?)\s*([^\d\s]{0,4})/.exec(head);
    if (numeric) return { value: `${numeric[1]}${numeric[2] || ""}`, label: `${head.replace(numeric[0], "").trim()} ${tail}`.trim() || head };
    return { value: head.slice(0, 8), label: tail || bullet };
  });
}

function metrics(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const band = contentBand(head.fitted.lines.length);
  const items = metricItems(page.bullets.length ? page.bullets : ["12 页", "2 分钟", "100% 原生"]);
  const count = items.length;
  const gap = SPACE.md;
  const cardWidth = Math.floor((FRAME.contentWidth - gap * (count - 1)) / count / SPACE.sm) * SPACE.sm;
  const cardHeight = Math.min(band.height, 360);
  const valueSize = count <= 3 ? TYPE.display : TYPE.title;
  return [
    background(theme),
    ...decor(theme, ctx.index),
    ...head.items,
    ...items.flatMap((item, index) => {
      const x = M + index * (cardWidth + gap);
      const labelFit = fitText(item.label, { maxWidth: cardWidth - SPACE.xxl, maxLines: 3, preferred: TYPE.label });
      const valueBaseline = band.top + SPACE.lg + 5 + SPACE.lg + valueSize;
      const labelTop = valueBaseline + valueSize * 0.35 + SPACE.lg;
      return [
        rectItem({ x, y: band.top, width: cardWidth, height: cardHeight, fill: theme.panel, stroke: theme.line, rx: 18, role: "panel" }),
        rectItem({ x: x + SPACE.lg, y: band.top + SPACE.lg, width: 44, height: 5, fill: index === 0 ? theme.accent : theme.accent2, rx: 2.5, role: "rule" }),
        textItem({ id: `metric-value-${index + 1}`, role: "display", x: x + SPACE.lg, y: valueBaseline, size: valueSize, fill: theme.fg, weight: 700, lines: [item.value], maxWidth: cardWidth - SPACE.xxl, container: { x, y: band.top, width: cardWidth, height: cardHeight } }),
        textItem({ id: `metric-label-${index + 1}`, role: "label", x: x + SPACE.lg, y: labelTop + labelFit.size * 0.92, size: labelFit.size, lineHeight: LINE.normal, fill: theme.muted, lines: labelFit.lines, maxWidth: cardWidth - SPACE.xxl, container: { x, y: band.top, width: cardWidth, height: cardHeight } }),
      ];
    }),
    ...footer(theme, ctx),
  ];
}

function timeline(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const band = contentBand(head.fitted.lines.length);
  const bullets = page.bullets.length ? page.bullets : ["阶段一", "阶段二", "阶段三"];
  const count = bullets.length;
  const step = count > 1 ? FRAME.contentWidth / (count - 1) : 0;
  const axisY = band.top + band.height * 0.42;
  const labelWidth = Math.max(180, Math.min(360, step - SPACE.lg));
  const items = [background(theme), ...decor(theme, ctx.index), ...head.items];
  items.push(lineItem({ x1: M, y1: axisY, x2: W - M, y2: axisY, stroke: theme.line, width: 2 }));
  bullets.forEach((bullet, index) => {
    const x = M + index * step;
    const fitted = fitText(bullet, { maxWidth: labelWidth, maxLines: 3, preferred: TYPE.body });
    const boxWidth = Math.max(...fitted.lines.map((line) => estimateTextWidth(line, fitted.size)));
    const center = Math.min(W - M - boxWidth / 2, Math.max(M + boxWidth / 2, x));
    items.push(circleItem({ cx: x, cy: axisY, r: 14, fill: theme.bg, stroke: theme.accent, strokeWidth: 3 }));
    items.push(circleItem({ cx: x, cy: axisY, r: 5, fill: theme.accent }));
    items.push(textItem({ id: `timeline-no-${index + 1}`, role: "label", x: center, y: axisY - SPACE.xl - TYPE.caption, size: TYPE.caption, fill: theme.accent, weight: 700, anchor: "middle", lines: [String(index + 1).padStart(2, "0")] }));
    items.push(textItem({
      id: `timeline-${index + 1}`, role: "body", x: center, y: axisY + SPACE.xxxl + TYPE.body * 0.4, size: fitted.size, lineHeight: LINE.normal, fill: theme.fg, anchor: "middle", lines: fitted.lines,
      maxWidth: labelWidth, container: { x: M, y: band.top, width: FRAME.contentWidth, height: band.height },
    }));
  });
  return [...items, ...footer(theme, ctx)];
}

function image(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const band = contentBand(head.fitted.lines.length);
  const frameWidth = 1024;
  const frameHeight = Math.min(band.height, 520);
  const captionX = M + frameWidth + FRAME.gutter;
  const captionWidth = W - M - captionX;
  const href = page.image_href || page.image || "";
  const fitted = fitText(page.visual_instruction || page.title, { maxWidth: captionWidth, maxLines: 4, preferred: TYPE.body });
  const frame = href
    ? [imageItem({ x: M, y: band.top, width: frameWidth, height: frameHeight, href })]
    : [
        rectItem({ x: M, y: band.top, width: frameWidth, height: frameHeight, fill: theme.panel, stroke: theme.line, rx: 18, role: "panel" }),
        circleItem({ cx: M + 88, cy: band.top + 88, r: 30, stroke: theme.accent, strokeWidth: 2 }),
        lineItem({ x1: M + SPACE.xl, y1: band.top + frameHeight - 120, x2: M + frameWidth - SPACE.xxxl, y2: band.top + frameHeight - 230, stroke: theme.line, width: 3 }),
        lineItem({ x1: M + SPACE.xl, y1: band.top + frameHeight - 60, x2: M + frameWidth - SPACE.xxxl, y2: band.top + frameHeight - 170, stroke: theme.accent, width: 3, opacity: 0.4 }),
        textItem({ id: "image-label", role: "caption", x: M + SPACE.xl, y: band.top + SPACE.xl + TYPE.caption, size: TYPE.caption, fill: theme.muted, lines: ["IMAGE / DIAGRAM"] }),
      ];
  return [
    background(theme),
    ...decor(theme, ctx.index),
    ...head.items,
    ...frame,
    textItem({ id: "image-caption-title", role: "label", x: captionX, y: band.top + TYPE.label, size: TYPE.label, fill: theme.accent, weight: 600, lines: ["视觉意图"] }),
    textItem({
      id: "image-caption", role: "body", x: captionX, y: band.top + TYPE.label + SPACE.xxl, size: fitted.size, lineHeight: LINE.normal, fill: theme.fg, lines: fitted.lines,
      maxWidth: captionWidth, container: { x: captionX, y: band.top, width: captionWidth, height: band.height },
    }),
    ...footer(theme, ctx),
  ];
}

function tableLayout(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const band = contentBand(head.fitted.lines.length);
  const raw = page.table && (page.table.headers?.length || page.table.rows?.length) ? page.table : null;
  const fallbackRows = (page.bullets || []).slice(0, 8).map((bullet, index) => [String(index + 1), bullet]);
  const headers = raw?.headers?.length ? raw.headers.slice(0, 6) : ["#", "要点"];
  const bodyRows = (raw?.rows?.length ? raw.rows : fallbackRows.length ? fallbackRows : [["", "暂无表格数据"]]).slice(0, 8);
  const cols = Math.max(headers.length, ...bodyRows.map((row) => row.length), 1);
  const headersNorm = Array.from({ length: cols }, (_, i) => String(headers[i] ?? ""));
  const rowsNorm = bodyRows.map((row) => Array.from({ length: cols }, (_, i) => String(row[i] ?? "")));
  const width = FRAME.contentWidth;
  const totalRows = rowsNorm.length + 1;
  const rowHeight = Math.max(44, Math.min(72, Math.floor((band.height - SPACE.xs) / Math.max(1, totalRows))));
  const tableHeight = rowHeight * totalRows;
  const colWidth = width / cols;
  const padX = SPACE.sm;
  const items = [
    background(theme),
    ...decor(theme, ctx.index),
    ...head.items,
    rectItem({ x: M, y: band.top, width, height: tableHeight, fill: theme.panel, stroke: theme.line, rx: 12, role: "panel" }),
    rectItem({ x: M, y: band.top, width, height: rowHeight, fill: theme.accent, rx: 12, role: "panel" }),
  ];
  for (let r = 1; r < totalRows; r += 1) {
    if (r % 2 === 0) {
      items.push(rectItem({ x: M + 1, y: band.top + r * rowHeight, width: width - 2, height: rowHeight, fill: theme.bg, opacity: 0.35, role: "panel" }));
    }
    items.push(lineItem({ x1: M, y1: band.top + r * rowHeight, x2: M + width, y2: band.top + r * rowHeight, stroke: theme.line, width: 1, opacity: 0.9 }));
  }
  for (let c = 1; c < cols; c += 1) {
    items.push(lineItem({ x1: M + c * colWidth, y1: band.top, x2: M + c * colWidth, y2: band.top + tableHeight, stroke: theme.line, width: 1, opacity: 0.7 }));
  }
  const allRows = [headersNorm, ...rowsNorm];
  allRows.forEach((row, rowIndex) => {
    const isHeader = rowIndex === 0;
    row.forEach((cell, colIndex) => {
      const cellX = M + colIndex * colWidth + padX;
      const cellY = band.top + rowIndex * rowHeight;
      const cellWidth = colWidth - padX * 2;
      const fitted = fitText(cell, { maxWidth: cellWidth, maxLines: 2, preferred: TYPE.label, minSize: TYPE.caption });
      if (!fitted.lines.length) return;
      const textHeight = (fitted.lines.length - 1) * fitted.size * LINE.normal + fitted.size * 1.2;
      const top = cellY + Math.max(SPACE.xxs, (rowHeight - textHeight) / 2);
      items.push(textItem({
        id: `table-${rowIndex}-${colIndex}`,
        role: isHeader ? "label" : "body",
        x: cellX,
        y: top + fitted.size * 0.85,
        size: fitted.size,
        lineHeight: LINE.normal,
        weight: isHeader ? 600 : 400,
        fill: isHeader ? theme.onAccent : theme.fg,
        lines: fitted.lines,
        maxWidth: cellWidth,
        container: { x: cellX, y: cellY, width: cellWidth, height: rowHeight },
      }));
    });
  });
  return [...items, ...footer(theme, ctx)];
}

function closing(theme, page, ctx) {
  const head = header(theme, page, ctx);
  const band = contentBand(head.fitted.lines.length);
  const rows = bulletRows(theme, page.bullets, {
    x: M, y: band.top, width: 1200, bandHeight: band.height, preferred: TYPE.body, gap: SPACE.xl, marker: "number", align: "center", container: { x: M, y: band.top, width: 1200, height: band.height }, idPrefix: "closing",
  });
  return [
    background(theme),
    circleItem({ cx: W - 260, cy: H - 260, r: 340, fill: theme.accent, opacity: 0.08, decor: true }),
    ...head.items,
    ...rows.items,
    ...footer(theme, ctx),
  ];
}

const LAYOUTS = { cover, agenda, section, bullets, "two-column": twoColumn, quote, metrics, timeline, image, table: tableLayout, closing };

const SAFE_LAYOUTS = new Set(["bullets", "agenda", "closing"]);

/**
 * 一页 → { items, svg }。
 * safe=true 时只用最稳的版式（回落用）：任何版式都收敛到「标题 + 要点」，不出破页。
 */
export function renderPageLayout(page, { theme: themeOption = "paper", index = 0, total = 1, deckTitle = "", safe = false } = {}) {
  const theme = typeof themeOption === "string" ? resolveTheme(themeOption) : themeOption;
  const hint = safe && !SAFE_LAYOUTS.has(page.layout_hint) ? "bullets" : page.layout_hint;
  const layout = LAYOUTS[hint] || bullets;
  const context = { index, total, deckTitle: deckTitle || page.title };
  const items = layout(theme, { ...page, layout_hint: hint }, context).filter(Boolean);
  return { items, svg: itemsToSvg(items, { background: "" }) };
}

/** 兼容旧调用：只要 SVG 字符串 */
export function renderPageSvg(page, options = {}) {
  return renderPageLayout(page, options).svg;
}

export { estimateTextWidth };
