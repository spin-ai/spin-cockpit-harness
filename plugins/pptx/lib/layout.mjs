/**
 * 版面中间模型：一页 = 一串带几何的图元（text / rect / circle / line / image）。
 *
 * 为什么要有这一层：
 *  - 生成（designer.mjs）产出的不再是 SVG 字符串，而是可测量的图元；
 *  - 门禁（geometry.mjs）直接读图元的字体、行数、容器，溢出 / 越界 / 压字都是算出来的，不是猜的；
 *  - 修版（缩字号 / 换断行 / 内收）改的是同一份图元，改完再吐 SVG，改动可被报告记录；
 *  - 装饰图元带 `data-decor`，翻译器把它标出来，门禁就不再拿「出血的大圆」当越界。
 *
 * SVG 只是这一层的序列化结果，翻译器（svg/translate.mjs）仍然走同一条原生对象路线。
 */
import { estimateTextWidth, textLineWidth, wrapText } from "./svg/metrics.mjs";
import { FRAME, TYPE } from "./tokens.mjs";

const round = (n) => Math.round(Number(n) * 10) / 10;
const esc = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export const DEFAULT_FAMILY = "Helvetica Neue, PingFang SC";

/** 文本图元：按行存，行宽用同一个度量函数算，门禁与换行不会互相打架 */
export function textItem({
  lines = [], x = 0, y = 0, size = TYPE.body, lineHeight = 1.4, weight = 400, fill = "#14161A",
  anchor = "start", opacity = 1, spacing = 0, role = "body", maxWidth = 0, container = null, decor = false, id = "",
} = {}) {
  return {
    kind: "text", role, lines: lines.map((line) => String(line ?? "")).filter((line) => line.trim().length), x, y, size, lineHeight,
    weight, fill, anchor, opacity, spacing, maxWidth, container, decor, id,
  };
}

export function rectItem({ x, y, width, height, fill = "none", stroke = "none", rx = 0, opacity = 1, strokeWidth = 1, decor = false, role = "shape" } = {}) {
  return { kind: "rect", x, y, width, height, fill, stroke, rx, opacity, strokeWidth, decor, role };
}

export function circleItem({ cx, cy, r, fill = "none", stroke = "none", opacity = 1, strokeWidth = 1, decor = false } = {}) {
  return { kind: "circle", cx, cy, r, fill, stroke, opacity, strokeWidth, decor };
}

export function lineItem({ x1, y1, x2, y2, stroke, width = 1, opacity = 1, decor = false } = {}) {
  return { kind: "line", x1, y1, x2, y2, stroke, width, opacity, decor };
}

export function imageItem({ x, y, width, height, href, preserveAspectRatio = "xMidYMid slice", decor = false } = {}) {
  return { kind: "image", x, y, width, height, href, preserveAspectRatio, decor };
}

/** 文本图元的实际外框（与 translate.mjs 的折算一致：上边 -0.85em，底边 +0.35em） */
export function textBox(item) {
  const lines = item.lines || [];
  if (!lines.length) return { x: item.x, y: item.y, width: 0, height: 0 };
  const size = item.size;
  const width = Math.max(...lines.map((line) => textLineWidth(line, size, item.spacing)));
  const left = item.anchor === "middle" ? item.x - width / 2 : item.anchor === "end" ? item.x - width : item.x;
  const lastBaseline = item.y + (lines.length - 1) * size * item.lineHeight;
  return { x: left, y: item.y - size * 0.85, width, height: lastBaseline + size * 0.35 - (item.y - size * 0.85) };
}

/** 任意图元的外框（统一给门禁用） */
export function itemBox(item) {
  switch (item.kind) {
    case "text": return textBox(item);
    case "circle": return { x: item.cx - item.r, y: item.cy - item.r, width: item.r * 2, height: item.r * 2 };
    case "line": return {
      x: Math.min(item.x1, item.x2), y: Math.min(item.y1, item.y2),
      width: Math.abs(item.x2 - item.x1), height: Math.abs(item.y2 - item.y1),
    };
    default: return { x: item.x, y: item.y, width: item.width, height: item.height };
  }
}

/**
 * 按可用宽度找一条能放下的字号：从 preferred 往阶梯下一档走，直到行数 ≤ maxLines。
 * 返回 { size, lines }；一档都放不下时返回最小字号 + 硬换行（交给门禁判溢出）。
 */
export function fitText(text, {
  maxWidth = FRAME.contentWidth, maxLines = 3, preferred = TYPE.body, minSize = TYPE.caption, sizes = null,
} = {}) {
  const ladder = sizes || Object.values(TYPE).filter((size) => size <= TYPE.display).sort((a, b) => b - a);
  const candidates = ladder.filter((size) => size <= preferred && size >= minSize);
  const source = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!source) return { size: preferred, lines: [] };
  for (const size of candidates) {
    const lines = wrapText(source, maxWidth, size);
    if (lines.length <= maxLines && lines.every((line) => estimateTextWidth(line, size) <= maxWidth + 0.5)) {
      return { size, lines };
    }
  }
  const size = Math.min(preferred, minSize);
  const lines = wrapText(source, maxWidth, size);
  return { size, lines };
}

/** 一组要点的整体高度（bulletRows 用） */
export function rowsHeight(rows, { size, lineHeight, gap }) {
  return rows.reduce((sum, lines, index) => sum + (lines.length ? (lines.length - 1) * size * lineHeight + size * 1.2 : 0) + (index === rows.length - 1 ? 0 : gap), 0);
}

/** 图元 → SVG。data-decor 由翻译器读出来标进 boxes，门禁据此放过出血装饰。 */
export function itemsToSvg(items, { width = FRAME.width, height = FRAME.height, background = "" } = {}) {
  const body = items.map((item) => itemToSvg(item)).join("");
  const bg = background ? `<rect x="0" y="0" width="${width}" height="${height}" fill="${esc(background)}"/>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bg}${body}</svg>`;
}

function itemToSvg(item) {
  const decor = item.decor ? ' data-decor="1"' : "";
  switch (item.kind) {
    case "text": {
      if (!item.lines.length) return "";
      const lines = item.lines.map((line, index) => `<tspan x="${round(item.x)}" y="${round(item.y + index * item.size * item.lineHeight)}">${esc(line)}</tspan>`).join("");
      return `<text${decor} font-family="${esc(DEFAULT_FAMILY)}" font-size="${item.size}" font-weight="${item.weight}" fill="${esc(item.fill)}"${item.anchor !== "start" ? ` text-anchor="${item.anchor}"` : ""}${item.opacity < 1 ? ` opacity="${item.opacity}"` : ""}${item.spacing ? ` letter-spacing="${item.spacing}"` : ""}>${lines}</text>`;
    }
    case "rect":
      return `<rect${decor} x="${round(item.x)}" y="${round(item.y)}" width="${round(item.width)}" height="${round(item.height)}" fill="${esc(item.fill)}"${item.stroke !== "none" ? ` stroke="${esc(item.stroke)}" stroke-width="${round(item.strokeWidth)}"` : ""}${item.rx ? ` rx="${round(item.rx)}"` : ""}${item.opacity < 1 ? ` opacity="${item.opacity}"` : ""}/>`;
    case "circle":
      return `<circle${decor} cx="${round(item.cx)}" cy="${round(item.cy)}" r="${round(item.r)}" fill="${esc(item.fill)}"${item.stroke !== "none" ? ` stroke="${esc(item.stroke)}" stroke-width="${round(item.strokeWidth)}"` : ""}${item.opacity < 1 ? ` opacity="${item.opacity}"` : ""}/>`;
    case "line":
      return `<line${decor} x1="${round(item.x1)}" y1="${round(item.y1)}" x2="${round(item.x2)}" y2="${round(item.y2)}" stroke="${esc(item.stroke)}" stroke-width="${round(item.width)}"${item.opacity < 1 ? ` opacity="${item.opacity}"` : ""}/>`;
    case "image":
      return `<image${decor} href="${esc(item.href)}" x="${round(item.x)}" y="${round(item.y)}" width="${round(item.width)}" height="${round(item.height)}" preserveAspectRatio="${esc(item.preserveAspectRatio)}"/>`;
    default:
      return "";
  }
}

/** 文本图元按比例缩字号（修版规则用），行数不变 */
export function scaleTextItem(item, factor) {
  const size = Math.round(item.size * factor * 10) / 10;
  return { ...item, size, maxWidth: item.maxWidth ? item.maxWidth : item.maxWidth };
}

export { estimateTextWidth, textLineWidth, wrapText };
