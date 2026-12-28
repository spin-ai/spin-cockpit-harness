/**
 * 几何质量闸门：文本溢出、元素越界、最小字号、行高、边距、压字、对齐。
 *
 * 三个入口，判据完全一样，只是数据来源不同：
 *  - checkItems(items)           版式中间模型（本地版式，最准：知道字号、行数、容器）
 *  - checkSvgGeometry(svg, …)    模型出的 SVG（按 <text> 反推行与字号，修法是缩字号）
 *  - checkInspectShapes(inspect) DeckCraft `slide.inspect` 的 box（第三方复核，单位 960×540 点）
 *
 * 修版规则与检查分离：repairItems 只做「缩字号 / 换断行 / 内收 / 抬高行高」四类确定性动作，
 * 改不了就返回 unresolved，由调用方回落本地版式（绝不输出破页）。
 * 全部是纯函数，单测见 tests/pptx.test.mjs。
 */
import { CANVAS } from "./ooxml/units.mjs";
import { itemBox, textBox, wrapText } from "./layout.mjs";
import { FRAME, TYPE } from "./tokens.mjs";
import { parseSvg, styleOf, num } from "./svg/parse.mjs";
import { estimateTextWidth, textLineWidth } from "./svg/metrics.mjs";

export const GATE = {
  safeMargin: FRAME.safeMargin,
  minFont: 18,
  minBodyFont: 22,
  minLineHeight: 1.2,
  tolerance: 2,
  overlapRatio: 0.12,
  grid: 8,
  gridTolerance: 0.75,
  shrinkSteps: [0.96, 0.92, 0.88, 0.84, 0.8, 0.76],
};

const error = (code, message, detail = {}) => ({ level: "error", code, message, ...detail });
const warn = (code, message, detail = {}) => ({ level: "warn", code, message, ...detail });
const rect = (box) => ({ x: box.x, y: box.y, right: box.x + box.width, bottom: box.y + box.height });
const overlapArea = (a, b) => {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return 0;
  return (right - left) * (bottom - top);
};

function isContent(item) {
  return !item.decor;
}

/**
 * 检查一页图元。
 * @param {object[]} items 版面图元（lib/layout.mjs）
 * @param {object} options { canvas, safeMargin, minFont, minLineHeight, overlapRatio }
 */
export function checkItems(items = [], options = {}) {
  const opts = { ...GATE, ...options };
  const canvas = opts.canvas || CANVAS;
  const issues = [];
  const list = (items || []).filter(Boolean);
  const identified = list.map((item, index) => ({ item, box: itemBox(item), id: item.id || `${item.kind}#${index}` }));

  for (const entry of identified) {
    const { item, box, id } = entry;
    if (!isContent(item)) continue;
    const r = rect(box);

    if (box.x < -opts.tolerance || box.y < -opts.tolerance || r.right > canvas.width + opts.tolerance || r.bottom > canvas.height + opts.tolerance) {
      issues.push(error("GEOMETRY_BOUNDS", `${id} 越出画布（x=${Math.round(box.x)}, y=${Math.round(box.y)}, w=${Math.round(box.width)}, h=${Math.round(box.height)}）`, { itemId: id, box }));
    } else if (box.x < opts.safeMargin.x || box.y < opts.safeMargin.y || r.right > canvas.width - opts.safeMargin.x || r.bottom > canvas.height - opts.safeMargin.y) {
      issues.push(warn("SAFE_AREA", `${id} 进入安全区外缘（边距 < ${opts.safeMargin.x}×${opts.safeMargin.y}）`, { itemId: id, box }));
    }

    if (item.kind !== "text") continue;

    if (!item.lines?.length) {
      issues.push(warn("EMPTY_TEXT", `${id} 是空文本框`, { itemId: id }));
      continue;
    }
    if (item.size < opts.minFont) {
      issues.push(error("MIN_FONT", `${id} 字号 ${item.size}px 小于下限 ${opts.minFont}px`, { itemId: id, size: item.size }));
    }
    // 大字（标题 / 封面）允许更紧的行距：48px 以上按 1.1 判，正文按 1.2 判
    const minLine = item.size >= 40 ? Math.min(opts.minLineHeight, 1.1) : opts.minLineHeight;
    if (item.lineHeight < minLine) {
      issues.push(error("LINE_HEIGHT", `${id} 行高 ${item.lineHeight} 小于下限 ${minLine}`, { itemId: id, lineHeight: item.lineHeight }));
    }

    const widest = item.lines.reduce((worst, line) => {
      const width = textLineWidth(line, item.size, item.spacing);
      return width > worst.width ? { line, width } : worst;
    }, { line: "", width: 0 });
    if (item.maxWidth && widest.width > item.maxWidth + opts.tolerance) {
      issues.push(error("TEXT_OVERFLOW_WIDTH", `${id} 有 ${Math.round(widest.width - item.maxWidth)}px 横向溢出（「${widest.line.slice(0, 18)}」）`, {
        itemId: id, overflow: Math.round(widest.width - item.maxWidth), maxWidth: item.maxWidth,
      }));
    }

    if (item.container) {
      const c = rect(item.container);
      if (r.right > c.right + opts.tolerance) {
        issues.push(error("TEXT_OVERFLOW_WIDTH", `${id} 超出容器右边 ${Math.round(r.right - c.right)}px`, { itemId: id, overflow: Math.round(r.right - c.right), container: item.container }));
      }
      if (r.bottom > c.bottom + opts.tolerance) {
        issues.push(error("TEXT_OVERFLOW_HEIGHT", `${id} 超出容器底部 ${Math.round(r.bottom - c.bottom)}px`, { itemId: id, overflow: Math.round(r.bottom - c.bottom), container: item.container }));
      }
    }
  }

  // 压字：两个文本块互相覆盖超过较小者面积的 overlapRatio
  const texts = identified.filter((entry) => entry.item.kind === "text" && entry.item.lines?.length && !entry.item.decor);
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length; j += 1) {
      const a = texts[i];
      const b = texts[j];
      const area = overlapArea(a.box, b.box);
      if (area <= 0) continue;
      const smaller = Math.min(a.box.width * a.box.height, b.box.width * b.box.height);
      const ratio = smaller > 0 ? area / smaller : 0;
      if (ratio <= opts.overlapRatio) continue;
      issues.push(error("TEXT_OVERLAP", `${a.id} 与 ${b.id} 压字（重叠 ${Math.round(ratio * 100)}%）`, {
        itemId: b.id, otherId: a.id, ratio: Number(ratio.toFixed(3)),
      }));
    }
  }

  // 栅格对齐：只查左对齐 / 右对齐文本，居中和装饰不管
  for (const entry of identified) {
    const { item, box, id } = entry;
    if (item.kind !== "text" || !isContent(item) || !["start", "end"].includes(item.anchor || "start")) continue;
    const edge = item.anchor === "end" ? box.x + box.width : box.x;
    const off = Math.abs(edge - Math.round(edge / opts.grid) * opts.grid);
    if (off > opts.gridTolerance) {
      issues.push(warn("ALIGN_OFF_GRID", `${id} 左边距不在 ${opts.grid}px 栅格上（偏 ${off.toFixed(1)}px）`, { itemId: id, off: Number(off.toFixed(1)) }));
    }
  }

  const errors = issues.filter((issue) => issue.level === "error");
  return { issues, ok: errors.length === 0, errors: errors.length, warnings: issues.length - errors.length };
}

/** 单个图元的修版：缩字号 / 重新断行 / 内收到安全区 / 抬高行高。返回 { item, fixes } */
function repairTextItem(item, code, opts) {
  const fixes = [];
  const next = { ...item };
  if (code === "MIN_FONT" && next.size < opts.minFont) {
    fixes.push({ action: "raise-font", from: next.size, to: opts.minFont });
    next.size = opts.minFont;
    return { item: next, fixes };
  }
  if (code === "LINE_HEIGHT" && next.lineHeight < (next.size >= 40 ? 1.1 : opts.minLineHeight)) {
    fixes.push({ action: "raise-line-height", from: next.lineHeight, to: 1.3 });
    next.lineHeight = 1.3;
    return { item: next, fixes };
  }
  if (code === "TEXT_OVERFLOW_WIDTH" || code === "TEXT_OVERFLOW_HEIGHT" || code === "GEOMETRY_BOUNDS") {
    const source = (next.lines || []).join(" ");
    const maxWidth = next.maxWidth || (next.container ? next.container.width : 0) || FRAME.contentWidth;
    const maxLines = Math.max(1, next.lines.length);
    const lineCap = maxLines + 3; // 溢出时允许换到更多行（本来就已经出界了），但不能无限长
    const floor = Math.max(opts.minFont, next.role === "caption" ? TYPE.caption : opts.minBodyFont);
    let factor = null;
    let candidate = null;
    for (const step of opts.shrinkSteps) {
      const size = Math.max(floor, next.size * step);
      if (size >= next.size && step < 0.99) break;
      const lines = wrapText(source, maxWidth, size);
      if (lines.length > lineCap) continue;
      const box = textBox({ ...next, size, lines });
      const fitsWidth = !maxWidth || Math.max(...lines.map((line) => estimateTextWidth(line, size))) <= maxWidth + opts.tolerance;
      const fitsContainer = !next.container || (box.y + box.height <= next.container.y + next.container.height + opts.tolerance && box.x + box.width <= next.container.x + next.container.width + opts.tolerance);
      const fitsCanvas = box.y + box.height <= CANVAS.height + opts.tolerance && box.x + box.width <= CANVAS.width + opts.tolerance && box.x >= -opts.tolerance;
      if (fitsWidth && fitsContainer && fitsCanvas) {
        factor = step;
        candidate = { size, lines };
        break;
      }
    }
    if (candidate) {
      fixes.push({ action: "shrink-and-rewrap", from: next.size, to: candidate.size, lines: candidate.lines.length });
      next.size = candidate.size;
      next.lines = candidate.lines;
      return { item: next, fixes };
    }
    // 横向内收：右对齐文本贴边时把锚点拉回安全区
    const box = textBox(next);
    if (box.x + box.width > CANVAS.width - opts.safeMargin.x && next.anchor === "middle") {
      fixes.push({ action: "clamp-inside", from: Math.round(next.x), to: Math.round(CANVAS.width - opts.safeMargin.x - box.width / 2) });
      next.x = CANVAS.width - opts.safeMargin.x - box.width / 2;
      return { item: next, fixes };
    }
    if (box.x < opts.safeMargin.x && next.anchor === "middle") {
      fixes.push({ action: "clamp-inside", from: Math.round(next.x), to: Math.round(opts.safeMargin.x + box.width / 2) });
      next.x = opts.safeMargin.x + box.width / 2;
      return { item: next, fixes };
    }
  }
  return { item: next, fixes };
}

/**
 * 修一页：按 issue 逐条改，最多 maxPasses 轮；改不动的留在 unresolved。
 * @returns {{items: object[], fixes: object[], issues: object[], ok: boolean, unresolved: object[]}}
 */
export function repairItems(items = [], options = {}) {
  const opts = { ...GATE, ...options };
  const fixes = [];
  let working = items.map((item) => ({ ...item }));

  for (let pass = 0; pass < (opts.maxPasses || 4); pass += 1) {
    const checked = checkItems(working, opts);
    const errors = checked.issues.filter((issue) => issue.level === "error");
    if (!errors.length) return { items: working, fixes, issues: checked.issues, ok: true, unresolved: [] };

    let changed = false;
    const seen = new Set();
    for (const issue of errors) {
      if (!issue.itemId || seen.has(issue.itemId)) continue;
      seen.add(issue.itemId);
      const index = working.findIndex((item, i) => (item.id || `${item.kind}#${i}`) === issue.itemId);
      if (index < 0) continue;
      const original = working[index];
      if (original.kind !== "text") {
        // 非文本越界：整体内收（装饰不动，装饰本来就允许出血）
        if (issue.code === "GEOMETRY_BOUNDS" && !original.decor) {
          const box = itemBox(original);
          const dx = box.x < 0 ? -box.x : box.x + box.width > CANVAS.width ? CANVAS.width - (box.x + box.width) : 0;
          const dy = box.y < 0 ? -box.y : box.y + box.height > CANVAS.height ? CANVAS.height - (box.y + box.height) : 0;
          if (dx || dy) {
            fixes.push({ action: "nudge-inside", item: issue.itemId, dx: Math.round(dx), dy: Math.round(dy) });
            working[index] = original.kind === "circle"
              ? { ...original, cx: original.cx + dx, cy: original.cy + dy }
              : original.kind === "line"
                ? { ...original, x1: original.x1 + dx, y1: original.y1 + dy, x2: original.x2 + dx, y2: original.y2 + dy }
                : { ...original, x: original.x + dx, y: original.y + dy };
            changed = true;
          }
        }
        continue;
      }
      const repaired = repairTextItem(original, issue.code, opts);
      if (repaired.fixes.length) {
        fixes.push({ ...repaired.fixes[0], code: issue.code, item: issue.itemId, pass });
        working[index] = repaired.item;
        changed = true;
        continue;
      }
      if (issue.code === "TEXT_OVERLAP") {
        // 压字：把下面那个块整体下移（只在容器还有余量时），否则缩字号
        const other = working.find((item, i) => (item.id || `${item.kind}#${i}`) === issue.otherId);
        const box = itemBox(original);
        const otherBox = other ? itemBox(other) : null;
        const shift = otherBox ? otherBox.y + otherBox.height - box.y + opts.grid : 0;
        const bottomLimit = original.container ? original.container.y + original.container.height : CANVAS.height - opts.safeMargin.y;
        if (shift > 0 && box.y + box.height + shift <= bottomLimit) {
          fixes.push({ action: "shift-down", item: issue.itemId, dy: Math.round(shift), code: issue.code, pass });
          working[index] = { ...original, y: original.y + shift };
          changed = true;
        }
      }
    }
    if (!changed) {
      return { items: working, fixes, issues: checked.issues, ok: false, unresolved: errors };
    }
  }
  const finalCheck = checkItems(working, opts);
  return {
    items: working,
    fixes,
    issues: finalCheck.issues,
    ok: finalCheck.ok,
    unresolved: finalCheck.issues.filter((issue) => issue.level === "error"),
  };
}

/** 便捷：检查 + 修，直到收敛 */
export function fitItems(items = [], options = {}) {
  return repairItems(items, options);
}

/** 从 SVG 反推文本行（模型手写 SVG 走这条路：没有容器信息，只有字号与基线） */
export function readSvgTextItems(svg) {
  let root;
  try { root = parseSvg(svg); } catch { return []; }
  if (!root) return [];
  const items = [];
  let index = 0;
  const visit = (node, inherited) => {
    if (node.tag !== "text") {
      const style = { ...inherited, ...styleOf(node) };
      for (const child of node.children || []) visit(child, style);
      return;
    }
    const style = { ...inherited, ...styleOf(node) };
    const size = num(style["font-size"], TYPE.body);
    const anchor = String(style["text-anchor"] || "start");
    const x = num(style.x, 0);
    const y = num(style.y, 0);
    const ts = (node.children || []).filter((child) => child.tag === "tspan" && (child.attrs?.x !== undefined || child.attrs?.y !== undefined));
    const lines = [];
    if (ts.length) {
      ts.forEach((tspan, i) => lines.push({ text: String(tspan.text || ""), x: num(tspan.attrs.x, x), y: num(tspan.attrs.y, y + i * size * 1.35) }));
    } else {
      lines.push({ text: String(node.text || ""), x, y });
    }
    index += 1;
    items.push({
      kind: "text",
      role: "svg",
      id: `svg-text#${index}`,
      size,
      anchor,
      lines: lines.map((line) => line.text),
      x: lines[0].x,
      y: lines[0].y,
      lineHeight: lines.length > 1 ? Math.max(0.8, (lines[1].y - lines[0].y) / size) : 1.35,
      weight: /bold|[6-9]00/.test(String(style["font-weight"] || "")) ? 700 : 400,
      fill: style.fill || "#111111",
      opacity: num(style.opacity, 1),
      maxWidth: 0,
      container: null,
      decor: String(style["data-decor"] || "") === "1",
    });
  };
  visit(root, {});
  return items;
}

/** 模型 SVG 的检查：文本按反推出来的行查，非文本盒子直接用翻译器给的 boxes */
export function checkSvgGeometry(svg, { boxes = [], ...options } = {}) {
  const opts = { ...GATE, ...options };
  const textItems = readSvgTextItems(svg);
  const checked = checkItems(textItems, opts);
  const issues = [...checked.issues];
  for (const box of boxes || []) {
    if (box.decor) continue;
    if (box.kind === "text") continue;
    if (box.x < -opts.tolerance || box.y < -opts.tolerance || box.x + box.width > CANVAS.width + opts.tolerance || box.y + box.height > CANVAS.height + opts.tolerance) {
      issues.push(error("GEOMETRY_BOUNDS", `${box.kind} 越出画布（x=${Math.round(box.x)}, y=${Math.round(box.y)}）`, { box }));
    }
  }
  const errors = issues.filter((issue) => issue.level === "error");
  return { items: textItems, issues, ok: errors.length === 0, errors: errors.length, warnings: issues.length - errors.length };
}

/** 模型 SVG 的修法：整体缩字号（基线与断行不动，缩小不会制造新溢出） */
export function shrinkSvgText(svg, factor) {
  const scale = (value) => Math.max(1, Math.round(Number(value) * factor * 10) / 10);
  return String(svg || "")
    .replace(/font-size="(\d+(?:\.\d+)?)"/g, (_, size) => `font-size="${scale(size)}"`)
    .replace(/font-size:\s*(\d+(?:\.\d+)?)px/g, (_, size) => `font-size:${scale(size)}px`);
}

function editSvgTextNode(svg, ordinal, fn) {
  let index = 0;
  return String(svg || "").replace(/<text\b[^>]*>[\s\S]*?<\/text>/gi, (block) => {
    if (index !== ordinal) { index += 1; return block; }
    index += 1;
    return fn(block);
  });
}

function setSvgTextSize(block, size) {
  const rounded = Math.round(Math.max(1, Number(size) || 18) * 10) / 10;
  let out = block
    .replace(/(font-size\s*=\s*["'])([0-9.]+)(["'])/gi, (_m, a, _v, c) => `${a}${rounded}${c}`)
    .replace(/(font-size\s*:\s*)([0-9.]+)px/gi, (_m, a) => `${a}${rounded}px`);
  if (!/font-size\s*=/i.test(out) && !/font-size\s*:/i.test(out)) {
    out = out.replace(/^<text\b/i, `<text font-size="${rounded}"`);
  }
  return out;
}

function shiftSvgTextBlock(block, dx, dy) {
  const shiftAttr = (text, name, delta) => {
    if (!delta) return text;
    return text.replace(new RegExp(`(\\b${name}\\s*=\\s*["'])(-?[0-9.]+)(["'])`, "g"), (_m, a, value, c) => `${a}${Math.round((Number(value) + delta) * 10) / 10}${c}`);
  };
  return shiftAttr(shiftAttr(block, "x", dx), "y", dy);
}

/**
 * 模型 SVG 的定向修版：只动出问题的那一个 <text> 节点，尽量保留其余设计。
 * 能修的先缩字号（最小 18px）或抬字号；修不动的留给调用方回落。
 */
export function repairSvgGeometry(svg, { maxPasses = 3, minFont = GATE.minFont } = {}) {
  let working = String(svg || "");
  const fixes = [];
  let check = checkSvgGeometry(working, { boxes: [] });
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const errors = check.issues.filter((issue) => issue.level === "error");
    if (!errors.length) break;
    let changed = false;
    const seen = new Set();
    for (const issue of errors) {
      const match = /^svg-text#(\d+)$/.exec(String(issue.itemId || ""));
      if (!match || seen.has(issue.itemId)) continue;
      seen.add(issue.itemId);
      const ordinal = Number(match[1]) - 1;
      const item = check.items[ordinal];
      if (!item) continue;
      if (issue.code === "MIN_FONT" && item.size < minFont) {
        working = editSvgTextNode(working, ordinal, (block) => setSvgTextSize(block, minFont));
        fixes.push({ action: "raise-font", item: issue.itemId, from: item.size, to: minFont, pass });
        changed = true;
        continue;
      }
      if (issue.code === "GEOMETRY_BOUNDS" && issue.box) {
        // 先尝试把出界文本推回安全区（保留字号和设计），推完下一轮再检查是否仍超宽
        const margin = FRAME.safeMargin || { x: 64, y: 56 };
        const box = issue.box;
        let dx = 0;
        let dy = 0;
        if (box.x + box.width > CANVAS.width - margin.x) dx = CANVAS.width - margin.x - (box.x + box.width);
        else if (box.x < margin.x) dx = margin.x - box.x;
        if (box.y + box.height > CANVAS.height - margin.y) dy = CANVAS.height - margin.y - (box.y + box.height);
        else if (box.y < margin.y) dy = margin.y - box.y;
        if (dx || dy) {
          working = editSvgTextNode(working, ordinal, (block) => shiftSvgTextBlock(block, dx, dy));
          fixes.push({ action: "nudge-svg-text", item: issue.itemId, dx: Math.round(dx), dy: Math.round(dy), code: issue.code, pass });
          changed = true;
          continue;
        }
      }
      if (["GEOMETRY_BOUNDS", "TEXT_OVERLAP", "TEXT_OVERFLOW_WIDTH", "TEXT_OVERFLOW_HEIGHT"].includes(issue.code)) {
        const nextSize = Math.max(minFont, item.size * 0.9);
        if (nextSize < item.size) {
          working = editSvgTextNode(working, ordinal, (block) => setSvgTextSize(block, nextSize));
          fixes.push({ action: "shrink-svg-text", item: issue.itemId, from: item.size, to: Number(nextSize.toFixed(1)), code: issue.code, pass });
          changed = true;
        }
      }
    }
    if (!changed) break;
    check = checkSvgGeometry(working, { boxes: [] });
  }
  return { svg: working, fixes, check, ok: check.ok, errors: check.errors, issues: check.issues };
}

/**
 * DeckCraft `slide.inspect` 复核：box 单位是 960×540 点，换算到 1920×1080 画布。
 * 只做第三方能独立判断的事：文本盒越界 / 文本盒互相压住 / 文本框为空。
 */
export function checkInspectShapes(inspect, options = {}) {
  const opts = { ...GATE, ...options };
  const canvas = opts.canvas || CANVAS;
  const scale = canvas.width / 960;
  const shapes = (inspect?.shapes || []).map((shape) => ({
    id: shape.id,
    kind: shape.kind,
    text: String(shape.text || ""),
    box: { x: shape.box[0] * scale, y: shape.box[1] * scale, width: shape.box[2] * scale, height: shape.box[3] * scale },
  }));
  const issues = [];
  const texts = shapes.filter((shape) => shape.kind === "textBox" && shape.text.trim());
  for (const shape of texts) {
    const r = rect(shape.box);
    if (shape.box.x < -opts.tolerance || r.right > canvas.width + opts.tolerance) {
      issues.push(error("DECK_TEXT_BOUNDS", `DeckCraft 复核：#${shape.id} 文本盒横向越界（x=${Math.round(shape.box.x)}, w=${Math.round(shape.box.width)}）`, { shapeId: shape.id }));
    } else if (shape.box.x < opts.safeMargin.x || r.right > canvas.width - opts.safeMargin.x) {
      issues.push(warn("DECK_SAFE_AREA", `DeckCraft 复核：#${shape.id} 文本盒进入边缘（x=${Math.round(shape.box.x)}）`, { shapeId: shape.id }));
    }
  }
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length; j += 1) {
      const a = texts[i].box;
      const b = texts[j].box;
      const area = overlapArea(a, b);
      if (area <= 0) continue;
      const smaller = Math.min(a.width * a.height, b.width * b.height);
      const ratio = smaller > 0 ? area / smaller : 0;
      if (ratio > opts.overlapRatio) {
        issues.push(error("DECK_TEXT_OVERLAP", `DeckCraft 复核：#${texts[i].id} 与 #${texts[j].id} 压字（${Math.round(ratio * 100)}%）`, { shapeId: texts[j].id, ratio: Number(ratio.toFixed(3)) }));
      }
    }
  }
  const errors = issues.filter((issue) => issue.level === "error");
  return { issues, ok: errors.length === 0, errors: errors.length, warnings: issues.length - errors.length };
}
