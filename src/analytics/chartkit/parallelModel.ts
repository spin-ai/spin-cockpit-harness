/** 平行坐标纯逻辑：轴域与归一化（可测、不依赖 React）。 */

export interface ParallelAxisLike {
  key: string
  label: string
  min?: number
  max?: number
}

export interface ParallelRowLike {
  values: Record<string, number | null | undefined>
}

/** 每个轴的取值域：显式 min/max 优先，否则按行数据；常数轴扩成 ±1 避免除零。 */
export function axisDomains(rows: ParallelRowLike[], axes: ParallelAxisLike[]): Record<string, { min: number; max: number }> {
  const out: Record<string, { min: number; max: number }> = {}
  for (const a of axes) {
    if (a.min != null && a.max != null) {
      out[a.key] = { min: a.min, max: a.min === a.max ? a.max + 1 : a.max }
      continue
    }
    let lo = Infinity
    let hi = -Infinity
    for (const r of rows) {
      const v = r.values[a.key]
      if (typeof v !== 'number' || !Number.isFinite(v)) continue
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      out[a.key] = { min: 0, max: 1 }
    } else if (lo === hi) {
      out[a.key] = { min: lo - 1, max: hi + 1 }
    } else {
      out[a.key] = { min: lo, max: hi }
    }
  }
  return out
}

/** 归一化到 [0,1]（0=轴底，1=轴顶）；越界夹取，空值返回 null。 */
export function normalizeOnAxis(v: number | null | undefined, domain: { min: number; max: number }): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const span = domain.max - domain.min || 1
  return Math.max(0, Math.min(1, (v - domain.min) / span))
}

/** 行太大时等距抽样（保留首尾），避免一次画上万条线。 */
export function sampleRows<T>(rows: T[], maxRows: number): T[] {
  if (rows.length <= maxRows || maxRows < 2) return rows
  const step = (rows.length - 1) / (maxRows - 1)
  const out: T[] = []
  for (let i = 0; i < maxRows; i++) out.push(rows[Math.round(i * step)])
  return out
}
