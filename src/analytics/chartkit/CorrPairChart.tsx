import { useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export interface CorrPairRow {
  a: string
  b: string
  r: number
  pr?: number | null
}

/** 强相关对排名：横向 |r| 条形 + 正负色 + 0.8 冗余阈值。
 *  比在小卡片里画稀疏相关矩阵更易读，适合分析应用中的 correlation_top。 */
export function CorrPairChart({
  pairs,
  width: widthProp,
  height,
  maxRows = 10,
  selected,
  onPick,
  onHover,
}: {
  pairs: CorrPairRow[]
  width?: number
  height?: number
  maxRows?: number
  /** 受控选中对（a|b），高亮对应行 */
  selected?: string | null
  onPick?: (pair: CorrPairRow, index: number) => void
  onHover?: (pair: CorrPairRow | null) => void
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const width = useChartSize(widthProp, 480)
  const rows = [...pairs].filter((p) => Number.isFinite(p.r)).sort((a, b) => Math.abs(b.r) - Math.abs(a.r)).slice(0, maxRows)
  if (!rows.length) return <div className="cf-empty">暂未发现强相关对</div>

  const labelW = Math.min(190, Math.max(112, Math.round(width * 0.36)))
  const valueW = 52
  const padT = 20
  const rowH = 32
  const barX = labelW + 8
  const barW = Math.max(60, width - barX - valueW - 10)
  const h = height ?? Math.max(80, padT + rows.length * rowH + 12)
  const hasPr = rows.some((p) => p.pr != null)
  const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  const colorOf = (r: number) => (r >= 0 ? PALETTE.red : PALETTE.primary)

  return (
    <div className="chart" style={{ overflowX: 'auto' }}>
      <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h} style={{ display: 'block' }} role="img" aria-label="强相关参数对排名">
        <text x={padT + 2} y={10} fontSize="8" fill={PALETTE.ink4}>r 条形</text>
        {hasPr ? <text x={padT + 46} y={10} fontSize="8" fill={PALETTE.primary}>● 偏相关</text> : null}
        {[0, 0.5, 0.8, 1].map((t) => (
          <g key={t}>
            <line x1={barX + barW * t} y1={padT - 2} x2={barX + barW * t} y2={padT + rows.length * rowH} stroke={t === 0.8 ? PALETTE.amber : PALETTE.grid} strokeDasharray={t === 0.8 ? '3 3' : undefined} />
            <text x={barX + barW * t} y={10} fontSize="8" fill={t === 0.8 ? PALETTE.amber : PALETTE.ink4} textAnchor="middle">{t === 0.8 ? '0.8 冗余' : t.toFixed(1)}</text>
          </g>
        ))}
        {rows.map((p, i) => {
          const y = padT + i * rowH
          const w = Math.max(2, Math.min(1, Math.abs(p.r)) * barW)
          return (
            <g
              key={`${p.a}|${p.b}|${i}`}
              style={{ cursor: onPick ? 'pointer' : 'default' }}
              onClick={onPick ? () => onPick(p, i) : undefined}
              onMouseEnter={(e) => {
                onHover?.(p)
                const pt = svgLocal(e)
                setTip({
                  x: pt.x,
                  y: pt.y,
                  title: `${p.a} × ${p.b}`,
                  rows: [
                    { label: 'r', value: p.r.toFixed(3), color: colorOf(p.r) },
                    { label: 'R²', value: (p.r * p.r).toFixed(3) },
                    ...(p.pr != null ? [{ label: '偏相关', value: p.pr.toFixed(3) }] : []),
                    { label: '判定', value: Math.abs(p.r) >= 0.8 ? '冗余候选' : Math.abs(p.r) >= 0.6 ? '强相关' : '中等' },
                  ],
                })
              }}
              onMouseLeave={() => { setTip(null); onHover?.(null) }}
            >
              <rect
                x={0}
                y={y + 2}
                width={width}
                height={rowH - 2}
                rx={3}
                fill={selected === `${p.a}|${p.b}` ? 'var(--primary-weak)' : 'transparent'}
              />
              <text x={0} y={y + rowH / 2 + 3} fontSize="9.2" fill={PALETTE.ink} textAnchor="start">{truncate(`${p.a} × ${p.b}`, 26)}</text>
              <rect x={barX} y={y + 8} width={w} height={12} rx={3} fill={colorOf(p.r)} opacity={Math.abs(p.r) >= 0.8 ? 0.92 : 0.58} />
              {p.pr != null ? (
                <>
                  <line x1={barX} y1={y + 14} x2={barX + Math.min(1, Math.abs(p.pr)) * barW} y2={y + 14} stroke={PALETTE.primary} strokeWidth="1.4" strokeDasharray="2 2" />
                  <circle cx={barX + Math.min(1, Math.abs(p.pr)) * barW} cy={y + 14} r="3.2" fill={PALETTE.primary} stroke="#fff" strokeWidth=".8" />
                </>
              ) : null}
              <text x={barX + w + 6} y={y + rowH / 2 + 3} fontSize="9.4" fontWeight={Math.abs(p.r) >= 0.8 ? 700 : 500} fill={colorOf(p.r)}>{p.r.toFixed(3)}</text>
            </g>
          )
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
