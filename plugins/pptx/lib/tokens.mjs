/**
 * 版式 token：字号阶梯、行高、留白栅格、安全区。
 *
 * 为什么单独一层：版面曾经是散落在 designer.mjs 里的裸数字（18/20/21/22/24/26/27/28/29/30/32/34/52/60/64/68/84/96/240 共 19 级），
 * 结果同一份稿子里「小字」有 5 种、「大标题」有 4 种，层级讲不清楚，也没法被门禁统一判定。
 * 现在只有一条 1.4–1.5 的调式阶梯，所有文字按角色取号，所有间距取 8 的倍数。
 *
 * 门禁（lib/geometry.mjs）读的就是这里的最小字号与安全区，改版式不用再改门禁。
 */
import { CANVAS } from "./ooxml/units.mjs";

/** 字号阶梯：18 · 22 · 30 · 40 · 56 · 84（相邻约 ×1.4），另加 200 只给章节序号 */
export const TYPE = {
  caption: 18, // 页脚、页码、eyebrow
  label: 22, // 卡片 / 分栏标题
  body: 30, // 正文要点
  subhead: 40, // 目录条目、指标说明
  title: 56, // 页标题
  display: 84, // 封面 / 章节大字
  numeral: 200, // 章节序号（纯装饰，透明度很低）
};

/** 行高：只用四档，正文 1.4 保证中文不挤 */
export const LINE = { tight: 1.16, snug: 1.28, normal: 1.4, loose: 1.55 };

/** 8pt 栅格：间距只能取这些值 */
export const SPACE = {
  xxs: 4,
  xs: 8,
  sm: 16,
  md: 24,
  lg: 32,
  xl: 40,
  xxl: 56,
  xxxl: 72,
  huge: 96,
};

/** 页面：左右页边距、内容宽度、页脚位置 */
export const FRAME = {
  width: CANVAS.width,
  height: CANVAS.height,
  margin: 96,
  gutter: 80,
  contentWidth: CANVAS.width - 192,
  safeMargin: { x: 64, y: 56 },
  footerLine: CANVAS.height - 88,
  footerBaseline: CANVAS.height - 64,
  eyebrowBaseline: 88,
  titleTop: 160,
  minFont: { text: 18, body: 22 },
};

/** 页标题块的垂直度量：给正文区算起点 */
export function titleBlock(titleLines = 1) {
  const lineHeight = TYPE.title * LINE.tight;
  const lines = Math.max(1, titleLines);
  const height = (lines - 1) * lineHeight + TYPE.title * 1.2;
  return {
    top: FRAME.titleTop,
    lineHeight,
    height,
    underlineY: FRAME.titleTop + height + SPACE.md,
    bodyTop: FRAME.titleTop + height + SPACE.md + SPACE.xxl,
    bodyBottom: FRAME.footerLine - SPACE.lg,
  };
}

export function contentBand(titleLines = 1) {
  const block = titleBlock(titleLines);
  return { top: block.bodyTop, bottom: block.bodyBottom, height: Math.max(80, block.bodyBottom - block.bodyTop) };
}
