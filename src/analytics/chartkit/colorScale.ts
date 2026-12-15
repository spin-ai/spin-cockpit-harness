/** 连续色阶（热图 / 单元格规则共用，纯函数、可测）。 */

/** 顺序色：0 → 浅蓝，1 → 深蓝。 */
export function sequentialColor(t: number): string {
  const x = Math.max(0, Math.min(1, t))
  return `rgba(1,77,178,${(0.05 + x * 0.8).toFixed(3)})`
}

/** 发散色：0 → 红（负），0.5 → 白，1 → 蓝（正）。 */
export function divergingColor(t: number): string {
  const x = Math.max(0, Math.min(1, t))
  if (x < 0.5) {
    const k = (0.5 - x) * 2
    return `rgba(196,42,42,${(0.08 + k * 0.62).toFixed(3)})`
  }
  const k = (x - 0.5) * 2
  return `rgba(1,77,178,${(0.08 + k * 0.62).toFixed(3)})`
}

/** 把值映射到 [0,1]：顺序色按 min–max；发散色以 0 为中心（±maxAbs）。 */
export function normalizeValue(v: number, min: number, max: number, diverging = false): number {
  if (!Number.isFinite(v)) return 0.5
  if (diverging) {
    const abs = Math.max(Math.abs(min), Math.abs(max)) || 1
    return Math.max(0, Math.min(1, 0.5 + v / (2 * abs)))
  }
  const span = max - min || 1
  return Math.max(0, Math.min(1, (v - min) / span))
}

/** 便捷：值 → 颜色字符串。 */
export function valueColor(v: number, min: number, max: number, diverging = false): string {
  const t = normalizeValue(v, min, max, diverging)
  return diverging ? divergingColor(t) : sequentialColor(t)
}
