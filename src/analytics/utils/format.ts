/** 全站统一的数值展示格式（避免组件直接插值后端浮点）。 */

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 固定小数位；大数自动用科学计数，空值用 —。 */
export function fmtFixed(v: unknown, digits = 2): string {
  if (!isNum(v)) return '—'
  if (Math.abs(v) >= 1e6) return v.toExponential(2)
  return v.toFixed(digits)
}

/** 能力指数（Cp/Cpk/Pp/Ppk）：2 位小数。 */
export const fmtCapability = (v: unknown): string => fmtFixed(v, 2)

/** 过程参数 / 测量值：默认 4 位有效数字，避免 0.18020 这类过度精度。 */
export function fmtMeasure(v: unknown, digits = 4): string {
  if (!isNum(v)) return '—'
  if (v !== 0 && (Math.abs(v) >= 1e6 || Math.abs(v) < 1e-3)) return v.toExponential(2)
  return Number(v.toPrecision(digits)).toString()
}

/** p 值：极小值统一 <0.001，避免 0.00 / 6.5e-58 混用。 */
export function fmtP(v: unknown): string {
  if (!isNum(v)) return '—'
  if (v < 0.001) return '<0.001'
  if (v < 0.01) return v.toFixed(4)
  return v.toFixed(3)
}

/** 规格限：至少 3 位小数，按量级自动收敛。 */
export function fmtSpec(v: unknown): string {
  if (!isNum(v)) return '—'
  const abs = Math.abs(v)
  const digits = abs >= 100 ? 2 : abs >= 1 ? 3 : 4
  return v.toFixed(digits)
}

/** 百分点 / 百分比。 */
export function fmtPct(v: unknown, digits = 2): string {
  if (!isNum(v)) return '—'
  return `${v.toFixed(digits)}%`
}
