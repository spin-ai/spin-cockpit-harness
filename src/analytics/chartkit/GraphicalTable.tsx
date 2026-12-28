/** GraphicalTable：Spotfire 风格的小卡片矩阵（行 = 实体，列 = 指标，单元格带数值 + 相对条 + 语义色）。 */
import type { ReactNode } from 'react'

export type GraphicalTone = 'ok' | 'warn' | 'bad' | 'neutral'

export interface GraphicalColumn {
  key: string
  label: string
  format?: (v: number) => string
  tone?: (v: number) => GraphicalTone
  hint?: string
}

export interface GraphicalTableProps {
  rows: Record<string, string | number | null>[]
  columns: GraphicalColumn[]
  /** 行标签字段 */
  rowKey?: string
  rowLabel?: string
  maxRows?: number
  empty?: string
  onRowClick?: (row: Record<string, string | number | null>) => void
}

function fmtDefault(v: number): string {
  if (!Number.isFinite(v)) return '—'
  if (Number.isInteger(v)) return v.toLocaleString('zh-CN')
  return Number(v.toPrecision(5)).toLocaleString('zh-CN', { maximumFractionDigits: 4 })
}

export function GraphicalTable({
  rows,
  columns,
  rowKey = '__row',
  rowLabel = '行',
  maxRows = 24,
  empty = '无数据',
  onRowClick,
}: GraphicalTableProps): ReactNode {
  if (!rows.length || !columns.length) return <div className="cf-empty">{empty}</div>
  const shown = rows.slice(0, maxRows)
  const ranges = new Map<string, { min: number; max: number }>()
  for (const c of columns) {
    let min = Infinity, max = -Infinity
    for (const r of shown) {
      const v = r[c.key]
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < min) min = v
        if (v > max) max = v
      }
    }
    ranges.set(c.key, { min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 1 })
  }
  return (
    <div className="cf-gtable-wrap">
      <div className="cf-gtable" style={{ gridTemplateColumns: `minmax(88px, 1.25fr) repeat(${columns.length}, minmax(92px, 1fr))` }}>
        <div className="cf-gtable-head cf-gtable-label">{rowLabel}</div>
        {columns.map((c) => (
          <div key={c.key} className="cf-gtable-head" title={c.hint}>{c.label}</div>
        ))}
        {shown.map((r, ri) => {
          const rk = String(r[rowKey] ?? ri)
          return (
            <div key={`${rk}-${ri}`} className="cf-gtable-row-fragment" style={{ display: 'contents' }}>
              <button
                type="button"
                className="cf-gtable-label cf-gtable-row-label"
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                title={onRowClick ? '点击带入对话' : undefined}
              >
                {rk}
              </button>
              {columns.map((c) => {
                const v = r[c.key]
                const n = typeof v === 'number' && Number.isFinite(v) ? v : null
                const range = ranges.get(c.key)
                const pct = n == null || !range || range.max === range.min
                  ? 0
                  : Math.max(0, Math.min(100, ((n - range.min) / (range.max - range.min)) * 100))
                const tone = n != null && c.tone ? c.tone(n) : 'neutral'
                return (
                  <div key={c.key} className={`cf-gtable-cell cf-gt-${tone}`} title={c.hint}>
                    <b>{n == null ? '—' : (c.format ? c.format(n) : fmtDefault(n))}</b>
                    <span className="cf-gtable-bar" aria-hidden><i style={{ width: `${pct}%` }} /></span>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}
