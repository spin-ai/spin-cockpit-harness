/** GraphicalTable 纯逻辑：值格式化 / Δ 文案（可测）。 */

const defaultFormat = (v: number): string => v.toLocaleString('zh-CN', { maximumFractionDigits: 2 })

/** 单元格文本：空值 → —；有 format 用 format；默认最多 2 位小数 + 单位。 */
export function formatGraphicalValue(
  v: number | null | undefined,
  opts: { format?: (v: number) => string; unit?: string } = {},
): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const text = opts.format ? opts.format(v) : defaultFormat(v)
  return `${text}${opts.unit ?? ''}`
}

/** Δ 文案：正数带 +，单位保留（如 +1.2pp）。 */
export function deltaText(v: number, unit = ''): string {
  if (!Number.isFinite(v)) return '—'
  return `${v > 0 ? '+' : ''}${Number(v.toPrecision(4))}${unit}`
}

/** Δ 语义：>0 up / <0 down / 0 flat。 */
export function deltaDirection(v: number): 'up' | 'down' | 'flat' {
  return v > 0 ? 'up' : v < 0 ? 'down' : 'flat'
}
