/* ==========================================================================
   晶圆图共享模型
   - WaferCell / WaferGeometry 是 WaferMap / Trellis / Diff / Inkless 的统一输入；
   - seqColor / dedupeCells / waferBounds 只在这里实现一次，避免各屏各写一套几何。
   ========================================================================== */

export interface WaferCell {
  cx: number
  cy: number
  bin: number
  /** 参数值（参数梯度图层用） */
  value?: number | null
  /** 真实 die 坐标（坐标保真 / 跨屏标记用） */
  x?: number
  y?: number
  /** 是否落在边缘排除区 */
  edge?: boolean
  /** 业务附加数据（如 Inkless 的逐 die 决策）；仅透传，不参与几何计算 */
  payload?: unknown
}

export interface WaferGeometry {
  cols: number
  rows: number
  aspect?: number
  notch_deg?: number | null
  edge_exclude?: number
  center?: number[]
  radius?: number
}

/** 连续色阶（viridis 简化版），t ∈ [0,1] */
const VIRIDIS = ['#440154', '#3B528B', '#21918C', '#5EC962', '#FDE725']

function hex2rgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function seqColor(t: number, ramp: string[] = VIRIDIS): string {
  const x = Math.max(0, Math.min(1, t))
  const seg = (ramp.length - 1) * x
  const i = Math.min(ramp.length - 2, Math.floor(seg))
  const f = seg - i
  const a = hex2rgb(ramp[i])
  const b = hex2rgb(ramp[i + 1])
  const c = a.map((v, k) => Math.round(v + (b[k] - v) * f))
  return `rgb(${c[0]},${c[1]},${c[2]})`
}

const FADE = '#EDF1F6'

/**
 * 同一显示格可能被多颗 die 命中（大晶圆降采样 / 坐标归一）——合并为一格，**Fail 优先**，
 * 避免 SVG 重复 key 与后画的 Pass 盖住 Fail 造成「图不对」。
 */
export function dedupeCells(cells: WaferCell[]): WaferCell[] {
  const byCell = new Map<string, WaferCell>()
  for (const c of cells) {
    const k = `${c.cx}-${c.cy}`
    const prev = byCell.get(k)
    if (!prev || (prev.bin === 1 && c.bin !== 1)) byCell.set(k, c)
  }
  return [...byCell.values()]
}

export type WaferBounds = {
  x0: number
  x1: number
  y0: number
  y1: number
  ccx: number
  ccy: number
  /** 包住所有 die 角点的外接圆半径（以 display cell 为单位） */
  R: number
  cols: number
  rows: number
}

/**
 * 计算 die 阵列的最小外接圆边界。WaferMap / Trellis / DiffMap 共用，
 * 保证同一批 cells 在不同组件中的圆心、半径、长宽完全一致。
 */
export function waferBounds(cells: { cx: number; cy: number }[], fallbackN = 1): WaferBounds {
  if (!cells.length) {
    const n = Math.max(1, fallbackN)
    return { x0: 0, x1: n - 1, y0: 0, y1: n - 1, ccx: n / 2, ccy: n / 2, R: 1, cols: n, rows: n }
  }
  /* 大数组不要用 Math.min(...arr)：10 万级 die 会触发参数个数上限 / 栈溢出。 */
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (const c of cells) {
    if (c.cx < x0) x0 = c.cx
    if (c.cx > x1) x1 = c.cx
    if (c.cy < y0) y0 = c.cy
    if (c.cy > y1) y1 = c.cy
  }
  const ccx = (x0 + x1 + 1) / 2
  const ccy = (y0 + y1 + 1) / 2
  let maxD = 0
  for (const c of cells) {
    const d = Math.hypot(c.cx + 0.5 - ccx, c.cy + 0.5 - ccy)
    if (d > maxD) maxD = d
  }
  return {
    x0,
    x1,
    y0,
    y1,
    ccx,
    ccy,
    R: maxD + Math.SQRT1_2 + 0.15,
    cols: x1 - x0 + 1,
    rows: y1 - y0 + 1,
  }
}

export { FADE }
