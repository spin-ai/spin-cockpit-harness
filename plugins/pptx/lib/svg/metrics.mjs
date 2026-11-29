/**
 * 文本宽度估算：SVG 没有排版引擎，门禁和自动换行都要一个稳定的近似值。
 *
 * 系数按 DeckCraft `render` 的实渲染标定（Helvetica Neue / PingFang SC，60px，`third-part/deckcraft` 的 CLI）：
 * 中文 0.98em、数字 0.55em、小写 0.53em、大写 0.72–0.92em、i / 标点 0.21em。
 * 这里每个系数都取「实测不窄于真实」的那一侧：宁可多留白，也不让文字顶出画布。
 * 标定脚本与 before/after 数据见 docs/arch/ARCH-pptx-generation.md。
 */
export function estimateCharWidth(ch, size) {
  const code = ch.codePointAt(0) || 0;
  if (code >= 0x2e80) return size; // CJK / 全角
  if (ch === " ") return size * 0.32;
  // 与中文混排的数学 / 箭头符号在中文字体里接近全角
  if (/[≤≥≈≠×÷→←↑↓⇒⇔±·‰]/u.test(ch)) return size * 0.8;
  if (/[0-9]/.test(ch)) return size * 0.56;
  if (/[mwMW]/.test(ch)) return size * 0.9;
  if (/[A-Z]/.test(ch)) return size * 0.72;
  if (/[ilI.,:;'!|]/.test(ch)) return size * 0.28;
  return size * 0.55;
}

export function estimateTextWidth(text, size) {
  let width = 0;
  for (const ch of String(text || "")) width += estimateCharWidth(ch, size);
  return width;
}

/** 一行文字的实际宽度（含字距：letter-spacing 会按字符数加宽，估算时必须算进去） */
export function textLineWidth(text, size, spacing = 0) {
  const base = estimateTextWidth(text, size);
  const gap = Number(spacing) || 0;
  if (!gap) return base;
  return base + gap * String(text || "").length;
}

/** 按宽度硬换行（中文按字、英文按词），返回行数组 */
export function wrapText(text, maxWidth, size) {
  const source = String(text || "").trim();
  if (!source) return [];
  const lines = [];
  let current = "";
  const flush = () => { if (current.trim()) lines.push(current.trim()); current = ""; };
  const tokens = source.match(/[\u2e80-\u9fff\uac00-\ud7ff\uf900-\ufaff]|[^\s\u2e80-\u9fff]+|\s+/g) || [];
  for (const token of tokens) {
    if (token === "\n") { flush(); continue; }
    if (!current && /^\s+$/.test(token)) continue;
    if (estimateTextWidth(current + token, size) > maxWidth && current.trim()) {
      flush();
      if (/^\s+$/.test(token)) continue;
    }
    current += token;
  }
  flush();
  return lines;
}
