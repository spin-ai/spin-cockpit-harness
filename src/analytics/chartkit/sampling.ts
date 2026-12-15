/** 图表抽稀：LTTB（Largest-Triangle-Three-Buckets）。
 *
 *  用于散点/折线在 1 万+ 采样点时保持“形状与极值”，避免逐点渲染卡顿。
 *  返回**原始索引**，方便调用方继续用原数组做点击 / 刷选映射。
 */

export interface Point2D {
  x: number
  y: number
}

/**
 * @param points 原始点（不要求有序，内部会按 x 排序后分桶）
 * @param threshold 目标点数（>=3）；>= points.length 时返回全部索引
 * @returns 保留点的原始索引（按 x 升序）
 */
export function lttbIndices(points: Point2D[], threshold: number): number[] {
  const n = points.length
  if (threshold >= n || threshold < 3) return points.map((_, i) => i)

  // 按 x 排序（稳定：记录原始索引）
  const ordered = points
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.x - b.p.x || a.i - b.i)

  const sampled: number[] = [ordered[0].i]
  const every = (n - 2) / (threshold - 2)
  let a = 0

  for (let i = 0; i < threshold - 2; i++) {
    // 下一个桶的平均点
    let avgX = 0
    let avgY = 0
    let avgCount = 0
    const from = Math.floor((i + 1) * every) + 1
    const to = Math.min(Math.floor((i + 2) * every) + 1, n)
    for (let j = from; j < to; j++) {
      avgX += ordered[j].p.x
      avgY += ordered[j].p.y
      avgCount++
    }
    if (avgCount) {
      avgX /= avgCount
      avgY /= avgCount
    } else {
      avgX = ordered[Math.min(from, n - 1)].p.x
      avgY = ordered[Math.min(from, n - 1)].p.y
    }

    // 当前桶中与 (a, avg) 构成三角形面积最大的点
    const rangeFrom = Math.floor(i * every) + 1
    const rangeTo = Math.min(Math.floor((i + 1) * every) + 1, n - 1)
    const ax = ordered[a].p.x
    const ay = ordered[a].p.y
    let maxArea = -1
    let maxIdx = rangeFrom
    for (let j = rangeFrom; j < rangeTo; j++) {
      const p = ordered[j].p
      const area = Math.abs((ax - avgX) * (p.y - ay) - (ax - p.x) * (avgY - ay)) * 0.5
      if (area > maxArea) {
        maxArea = area
        maxIdx = j
      }
    }
    sampled.push(ordered[maxIdx].i)
    a = maxIdx
  }

  sampled.push(ordered[n - 1].i)
  // 去重（极值点可能重复选中同一索引）
  const seen = new Set<number>()
  const out: number[] = []
  for (const i of sampled) {
    if (seen.has(i)) continue
    seen.add(i)
    out.push(i)
  }
  return out
}


/**
 * 多序列折线取样：以第一条非空序列为 y，按 x=索引做 LTTB。
 * 返回**原始索引**（升序），调用方据此切片 labels / 各序列并映射交互索引。
 */
export function seriesSampleIndices(
  series: (number | null | undefined)[][],
  n: number,
  maxPoints: number,
): number[] {
  if (n <= maxPoints || maxPoints < 3) return Array.from({ length: n }, (_, i) => i)
  const first = series.find((s) => s && s.length) ?? []
  const pts = Array.from({ length: n }, (_, i) => {
    const raw = first[i]
    const v = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
    return { x: i, y: v }
  })
  return lttbIndices(pts, maxPoints)
}
