import { useState } from 'react'
import { downloadCsv } from '../utils/csv'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export type ScoreTone = 'good' | 'warn' | 'bad' | 'neutral' | 'gray'

export interface ScorecardRow {
  name: string
  tone: ScoreTone[] | string[]
  cells: (string | number)[]
}

const TONE_BG: Record<string, string> = {
  good: '#E7F7F0', warn: '#FEF3E2', bad: '#FEF2F2', neutral: 'var(--bg)', gray: 'var(--bg)',
}
const TONE_FG: Record<string, string> = {
  good: '#0F8F63', warn: '#B45309', bad: '#DC2626', neutral: PALETTE.ink4, gray: PALETTE.ink4,
}

/**
 * 站点 × 指标 Scorecard 热力矩阵：
 * - 悬停显示行 / 列 / 值 / 相对判定；
 * - 点击单元格下钻；
 * - 颜色语义由调用方给定（good/warn/bad），不在组件内推断统计显著性。
 */
export function ScorecardChart({
  rows,
  cols,
  width: widthProp,
  onPick,
  onHover,
  exportName,
}: {
  rows: ScorecardRow[]
  cols: string[]
  width?: number
  onPick?: (row: ScorecardRow, rowIndex: number, col: string, value: string | number) => void
  onHover?: (row: ScorecardRow | null, col: string | null) => void
  /** 提供文件名时显示「导出 CSV」 */
  exportName?: string
}) {
  const width = useChartSize(widthProp, 520)
  const [tip, setTip] = useState<TipState | null>(null)
  const padL = 68
  const padT = 24
  const cw = (width - padL) / Math.max(1, cols.length)
  const rh = 34
  const height = padT + rh * rows.length + 8
  if (!rows.length || !cols.length) return <div className="cf-empty">暂无对标数据</div>
  return (
    <div className="chart">
      {exportName ? (
        <div className="rank-toolbar">
          <button
            type="button"
            className="card-link"
            onClick={() => downloadCsv(exportName, ['对象', ...cols], rows.map((r) => [r.name, ...r.cells]))}
          >
            导出 CSV
          </button>
        </div>
      ) : null}
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Scorecard 热力矩阵" style={{ width: '100%', height, display: 'block' }}>
        {cols.map((c, i) => (
          <text key={c} className="ax" x={padL + i * cw + cw / 2} y={13} textAnchor="middle">{c}</text>
        ))}
        {rows.map((r, j) => {
          const y = padT + j * rh
          return (
            <g key={r.name}>
              <text className="ax-105" x={0} y={y + rh / 2 + 3} fill={PALETTE.ink4}>{r.name}</text>
              {r.cells.map((v, i) => {
                const tone = String(r.tone[i] ?? 'neutral')
                const bg = TONE_BG[tone] ?? TONE_BG.neutral
                const fg = TONE_FG[tone] ?? TONE_FG.neutral
                return (
                  <g
                    key={`${r.name}-${cols[i]}-${i}`}
                    style={{ cursor: onPick ? 'pointer' : 'default' }}
                    onMouseEnter={(e) => {
                      const p = svgLocal(e)
                      setTip({
                        x: p.x,
                        y: p.y,
                        title: `${r.name} × ${cols[i]}`,
                        rows: [
                          { label: '值', value: String(v) },
                          { label: '判定', value: tone === 'good' ? '优于基准' : tone === 'warn' ? '无显著差异' : tone === 'bad' ? '劣于基准' : '无数据', color: fg },
                        ],
                      })
                    }}
                    onMouseMove={(e) => {
                      const p = svgLocal(e)
                      setTip((t) => (t ? { ...t, x: p.x, y: p.y } : t))
                    }}
                    onMouseLeave={() => { setTip(null); onHover?.(null, null) }}
                    onClick={onPick ? () => onPick(r, j, cols[i], v) : undefined}
                  >
                    <rect x={padL + i * cw + 3} y={y + 2} width={cw - 6} height={rh - 6} rx="5" fill={bg} />
                    <text x={padL + i * cw + cw / 2} y={y + rh / 2 + 4} textAnchor="middle" fontSize="12.5" fill={fg} style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {v}
                    </text>
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
