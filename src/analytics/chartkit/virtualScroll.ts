/**
 * DataTable 虚拟滚动的纯几何计算。
 *
 * 浏览器对单个元素的可滚动高度有上限（Chromium 约 33.5M px，Safari/Firefox 更低），
 * 1000 万行 × 28px = 280M px 会直接被截断/滚不到底。行数超过安全高度时改用
 * 「压缩滚动条」：DOM 高度封顶在 MAX_VIRTUAL_PX，原生滚动位置按比例映射到虚拟行，
 * 滚轮由组件拦截后按真实像素逐行滚动（见 DataTable 的 wheel 监听）。
 */

/** 安全的最大内容高度（远低于各浏览器上限，给表头/边框留余量） */
export const MAX_VIRTUAL_PX = 8_000_000

export interface VirtualWindowInput {
  total: number
  rowHeight: number
  viewportH: number
  /** 虚拟滚动位置（px）：未压缩时等于原生 scrollTop；压缩时是「虚拟内容」的像素位置 */
  virtualTop: number
  overscan?: number
}

export interface VirtualWindowMetrics {
  /** 是否启用压缩滚动条 */
  scaled: boolean
  /** 首个渲染行（含上方 overscan） */
  vStart: number
  /** 渲染结束行（不含） */
  vEnd: number
  /** 顶部 spacer 高度（px，DOM 坐标） */
  topPad: number
  /** 底部 spacer 高度（px，DOM 坐标） */
  bottomPad: number
  /** 原生滚动条应处的 scrollTop（DOM 坐标） */
  nativeTop: number
  /** 原生滚动条最大 scrollTop（DOM 坐标） */
  maxNative: number
  /** 虚拟滚动位置的最大值（px） */
  maxVirtualTop: number
  /** 当前视口第一行的行号 */
  firstRow: number
  /** 视口能容纳的行数 */
  visibleCount: number
}

export function maxNativeScrollTop(viewportH: number): number {
  return Math.max(1, MAX_VIRTUAL_PX - Math.max(1, viewportH))
}

/** 原生 scrollTop → 虚拟滚动位置（px） */
export function virtualTopFromNative({
  total,
  rowHeight,
  viewportH,
  nativeTop,
}: {
  total: number
  rowHeight: number
  viewportH: number
  nativeTop: number
}): number {
  const totalHeight = Math.max(0, total * rowHeight)
  if (totalHeight <= MAX_VIRTUAL_PX) return Math.max(0, nativeTop)
  const visibleCount = Math.max(1, Math.ceil(viewportH / rowHeight))
  const maxFirstRow = Math.max(0, total - visibleCount)
  const maxVirtualTop = maxFirstRow * rowHeight
  const maxNative = maxNativeScrollTop(viewportH)
  return Math.max(0, Math.min(maxVirtualTop, (Math.max(0, nativeTop) / maxNative) * maxVirtualTop))
}

/** 虚拟滚动位置 → 原生 scrollTop（DOM 坐标） */
export function nativeTopFromVirtual({
  total,
  rowHeight,
  viewportH,
  virtualTop,
}: {
  total: number
  rowHeight: number
  viewportH: number
  virtualTop: number
}): number {
  const totalHeight = Math.max(0, total * rowHeight)
  if (totalHeight <= MAX_VIRTUAL_PX) return Math.max(0, virtualTop)
  const visibleCount = Math.max(1, Math.ceil(viewportH / rowHeight))
  const maxFirstRow = Math.max(0, total - visibleCount)
  const maxVirtualTop = maxFirstRow * rowHeight
  if (maxVirtualTop <= 0) return 0
  const maxNative = maxNativeScrollTop(viewportH)
  return Math.max(0, Math.min(maxNative, (Math.max(0, virtualTop) / maxVirtualTop) * maxNative))
}

export function computeVirtualWindow({
  total,
  rowHeight,
  viewportH,
  virtualTop,
  overscan = 6,
}: VirtualWindowInput): VirtualWindowMetrics {
  const safeTotal = Math.max(0, Math.floor(total))
  const safeRowH = Math.max(1, rowHeight)
  const safeViewport = Math.max(1, viewportH)
  const visibleCount = Math.max(1, Math.ceil(safeViewport / safeRowH))
  const totalHeight = safeTotal * safeRowH
  const scaled = totalHeight > MAX_VIRTUAL_PX
  const safeOverscan = Math.max(0, Math.floor(overscan))

  if (!scaled) {
    const maxVirtualTop = Math.max(0, totalHeight - safeViewport)
    const top = Math.max(0, Math.min(maxVirtualTop, virtualTop))
    const firstRow = Math.max(0, Math.min(safeTotal, Math.floor(top / safeRowH)))
    const vStart = Math.max(0, firstRow - safeOverscan)
    const vEnd = Math.min(safeTotal, Math.ceil((top + safeViewport) / safeRowH) + safeOverscan)
    const topPad = vStart * safeRowH
    const bottomPad = Math.max(0, (safeTotal - vEnd) * safeRowH)
    return {
      scaled: false,
      vStart,
      vEnd,
      topPad,
      bottomPad,
      nativeTop: top,
      maxNative: maxVirtualTop,
      maxVirtualTop,
      firstRow,
      visibleCount,
    }
  }

  const maxFirstRow = Math.max(0, safeTotal - visibleCount)
  const maxVirtualTop = maxFirstRow * safeRowH
  const top = Math.max(0, Math.min(maxVirtualTop, virtualTop))
  const firstRow = Math.min(maxFirstRow, Math.floor(top / safeRowH + 1e-9))
  const vStart = Math.max(0, firstRow - safeOverscan)
  const vEnd = Math.min(safeTotal, firstRow + visibleCount + safeOverscan)
  const maxNative = maxNativeScrollTop(safeViewport)
  const nativeTop = maxVirtualTop > 0 ? (top / maxVirtualTop) * maxNative : 0
  const topPad = Math.max(0, nativeTop - (firstRow - vStart) * safeRowH)
  const bottomPad = Math.max(0, MAX_VIRTUAL_PX - topPad - (vEnd - vStart) * safeRowH)
  return {
    scaled: true,
    vStart,
    vEnd,
    topPad,
    bottomPad,
    nativeTop,
    maxNative,
    maxVirtualTop,
    firstRow,
    visibleCount,
  }
}
