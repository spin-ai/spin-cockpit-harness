import { useState } from 'react'
import { downloadCsv } from '../utils/csv'
import { ChartTooltip } from './frame'
import type { TipState } from './frame'
export interface RankRow {
  name: string
  value: number
  note?: string
  color?: string
}

/**
 * 横向排名条（HTML 版本，适合侧栏 / 小卡片）：
 * - 名次 + 名称 + 条 + 值 + 备注；
 * - 可点击行（Spotfire 式选中 / 过滤入口）；
 * - 自动按最大值定标，也可固定 max。
 */
export function RankBars({
  rows,
  max,
  format = (v: number) => String(v),
  onPick,
  showRank = true,
  onHover,
  diverging = false,
  selected = null,
  exportName,
}: {
  rows: RankRow[]
  max?: number
  format?: (v: number) => string
  onPick?: (row: RankRow, index: number) => void
  showRank?: boolean
  onHover?: (row: RankRow | null, index: number | null) => void
  /** 正负双向：以中心为零点，负值向左（红） */
  diverging?: boolean
  selected?: string | null
  /** 提供文件名时显示「导出 CSV」 */
  exportName?: string
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  if (!rows.length) return <div className="cf-empty">暂无排名数据</div>
  const top = Math.max(1, max ?? Math.max(...rows.map((r) => Math.abs(r.value))))
  return (
    <div className="rank-bars" style={{ position: 'relative' }}>
      {exportName ? (
        <div className="rank-toolbar">
          <button
            type="button"
            className="card-link"
            onClick={() => downloadCsv(exportName, ['名称', '值', '备注'], rows.map((r) => [r.name, r.value, r.note ?? '']))}
          >
            导出 CSV
          </button>
        </div>
      ) : null}
      {rows.map((r, i) => (
        <div
          key={`${r.name}-${i}`}
          className={`rank-row${onPick ? ' clickable' : ''}`}
          style={{ opacity: selected && r.name !== selected ? 0.35 : 1 }}
          onClick={onPick ? () => onPick(r, i) : undefined}
          onMouseEnter={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            onHover?.(r, i)
            setTip({
              x: e.clientX - box.left,
              y: e.clientY - box.top,
              title: r.name,
              rows: [
                { label: '值', value: format(r.value), color: r.color },
                { label: '占比', value: `${Math.min(100, (Math.abs(r.value) / top) * 100).toFixed(1)}%` },
                ...(r.note ? [{ label: '备注', value: r.note }] : []),
              ],
            })
          }}
          onMouseLeave={() => { setTip(null); onHover?.(null, null) }}
          role={onPick ? 'button' : undefined}
          tabIndex={onPick ? 0 : undefined}
          onKeyDown={onPick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(r, i) } } : undefined}
          title={`${r.name} · ${format(r.value)}${r.note ? ` · ${r.note}` : ''}`}
        >
          {showRank ? <span className={`rank-no${i === 0 ? ' top' : ''}`}>{i + 1}</span> : null}
          <span className="rank-name">{r.name}</span>
          <span className={`rank-track${diverging ? ' diverging' : ''}`}>
            {diverging ? <i className="rank-zero" /> : null}
            <i
              style={(() => {
                const raw = Math.max(0, Math.min(100, (Math.abs(r.value) / top) * 100))
                const pct = diverging ? raw / 2 : raw
                const neg = diverging && r.value < 0
                return {
                  marginLeft: diverging ? (neg ? `${50 - pct}%` : '50%') : undefined,
                  width: `${pct}%`,
                  background: r.color ?? (neg ? 'var(--red, #EF4444)' : i === rows.length - 1 && rows.length > 1 ? 'var(--amber)' : 'var(--primary)'),
                }
              })()}
            />
          </span>
          <span className="rank-value">{format(r.value)}</span>
          {r.note ? <span className="tag sm gray">{r.note}</span> : null}
        </div>
      ))}
      <ChartTooltip tip={tip} />
    </div>
  )
}
