/**
 * 会话滚动锚定的纯函数（对齐 ZCode 的 `timelineScrollAnchor.ts` 语义）。
 *
 * 核心一条：**跟随（FOLLOWING）表达用户滚动意图，不是瞬时几何值。**
 *  - 用户滚动：落点在底部（≤48px）⇔ 跟随；上翻离底 ⇒ 立即解除；
 *  - 程序化贴底 / 补历史锚定 / 测高补偿产生的 scroll：只更新几何账目，不改意图；
 *  - 内容变化：跟随中且没有横向重排 → 贴底；已解除 → 保持阅读位置（绝不拉回）。
 */
export const BOTTOM_ANCHOR_EPSILON_PX = 48;

export interface ScrollMetrics {
  scrollTop: number;
  viewportHeight: number;
  contentHeight: number;
}

export type ScrollSource = "user" | "programmatic" | "layout";

export function distanceToBottom(m: ScrollMetrics): number {
  return Math.max(0, m.contentHeight - m.viewportHeight - m.scrollTop);
}

export function isScrollable(m: ScrollMetrics): boolean {
  return m.contentHeight > m.viewportHeight + 1;
}

export function isAtBottom(m: ScrollMetrics, epsilonPx: number = BOTTOM_ANCHOR_EPSILON_PX): boolean {
  return distanceToBottom(m) <= epsilonPx;
}

/**
 * 一次 scroll 事件之后的跟随态。
 * 只有真实用户输入能改变跟随权；程序化 / 布局造成的 scroll 原样返回。
 * 内容不足一屏时没有可保留的阅读位置，视为可跟随。
 */
export function resolveFollowingAfterScroll(input: {
  following: boolean;
  metrics: ScrollMetrics;
  source: ScrollSource;
  epsilonPx?: number;
}): boolean {
  const { following, metrics, source, epsilonPx = BOTTOM_ANCHOR_EPSILON_PX } = input;
  if (!isScrollable(metrics)) return true;
  if (source !== "user") return following;
  return isAtBottom(metrics, epsilonPx);
}

/** 内容变化（新行 / 流式 delta 撑高）之后：跟随中且没有横向重排 → 贴底；已解除 → 保持阅读位置 */
export function anchorActionAfterContentChange(input: { following: boolean; metrics: ScrollMetrics }): "stick" | "hold" {
  const { following, metrics } = input;
  if (!isScrollable(metrics)) return "stick"; // 没有滚动条：没有可保留的阅读位置，后续撑出滚动条仍可跟随
  return following ? "stick" : "hold";
}
