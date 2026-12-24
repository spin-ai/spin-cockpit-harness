/** SheetTable 跨页编辑覆盖层的纯逻辑：按「行主键 + 列 key」记住当前会话修改，翻页/排序后仍可应用与撤销。 */

export type SheetEditValue = string | number | null

export interface SheetChange {
  key: string
  col: string
  before: SheetEditValue
  after: SheetEditValue
}

export function sheetCellKey(rowKey: string, colKey: string): string {
  return `${rowKey}\u0001${colKey}`
}

/**
 * 把覆盖层套到当前页的行上；只克隆被改过的行，未改的行保持原引用（大表不额外复制）。
 * 覆盖层按 rowKey 对齐，因此翻到第 N 页再翻回来、或 undo 改的是别的页时都能命中。
 */
export function applySheetOverlay<T extends Record<string, unknown>>(
  rows: T[],
  rowKeyOf: (row: T, index: number) => string,
  overrides: Map<string, SheetEditValue>,
): T[] {
  if (!overrides.size) return rows
  const byRow = new Map<string, Record<string, SheetEditValue>>()
  for (const [k, v] of overrides) {
    const at = k.indexOf('\u0001')
    if (at < 0) continue
    const rk = k.slice(0, at)
    const ck = k.slice(at + 1)
    const rec = byRow.get(rk) ?? {}
    rec[ck] = v
    byRow.set(rk, rec)
  }
  if (!byRow.size) return rows
  return rows.map((row, i) => {
    const rec = byRow.get(rowKeyOf(row, i))
    return rec ? ({ ...row, ...rec } as T) : row
  })
}

/** 撤销 / 重做用的逆批次。 */
export function invertSheetChanges(batch: SheetChange[]): SheetChange[] {
  return batch.map((ch) => ({ key: ch.key, col: ch.col, before: ch.after, after: ch.before }))
}
