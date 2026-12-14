/** 直方图纯逻辑：原始值 → 分箱（counts / edges）。 */

export interface HistogramBins {
  counts: number[]
  edges: number[]
}

/**
 * 等宽分箱。
 * - 空数组 → `{ counts: [], edges: [] }`
 * - 常数数据（min==max）→ 以该值为中心扩 ±0.5，避免除零
 */
export function buildHistogram(values: number[], binCount = 30): HistogramBins {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v))
  if (!nums.length) return { counts: [], edges: [] }
  const bins = Math.max(1, Math.min(200, Math.trunc(binCount) || 30))
  let lo = Math.min(...nums)
  let hi = Math.max(...nums)
  if (lo === hi) {
    lo -= 0.5
    hi += 0.5
  }
  const span = hi - lo
  const edges: number[] = Array.from({ length: bins + 1 }, (_, i) => lo + (span * i) / bins)
  const counts = new Array(bins).fill(0)
  for (const v of nums) {
    let k = Math.floor(((v - lo) / span) * bins)
    if (k < 0) k = 0
    if (k >= bins) k = bins - 1
    counts[k] += 1
  }
  return { counts, edges }
}

/** 区间计数（刷选用）：[from, to) 内的样本数。 */
export function countInRange(values: number[], from: number, to: number): number {
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  let n = 0
  for (const v of values) if (typeof v === 'number' && v >= lo && v < hi) n += 1
  return n
}
