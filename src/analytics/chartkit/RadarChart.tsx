/* ==========================================================================
   chartkit · RadarChart（多维画像雷达图）
   用于「好坏芯片画像」这类多维度对比：每条 series 是一个画像（好 / 坏 / 边界），
   每个 axis 是一个维度；值按 axis.max 归一化到 0–1。
   交互：悬停某轴高亮并显示所有画像在该维度的取值；图例可切换显隐。
   ========================================================================== */

import { useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export interface RadarAxis {
  key: string
  label: string
  /** 该维度满分（默认取数据最大值） */
  max?: number
  /** 轴权重（默认 1）：>1 放大该维度的视觉占比，用于强调关键指标 */
  weight?: number
}

export interface RadarSeries {
  key: string
  label: string
  color: string
  values: number[]
  dashed?: boolean
}

export function RadarChart({
  axes,
  series,
  height = 264,
  hidden,
  width: widthProp,
  unit = '',
  guardrail,
  onHover,
}: {
  axes: RadarAxis[]
  series: RadarSeries[]
  height?: number
  hidden?: Set<string>
  width?: number
  unit?: string
  /** 护栏环（0–1，按各轴满分比例）：低于该环视为不达标 */
  guardrail?: number
  onHover?: (axis: RadarAxis | null, index: number | null) => void
}) {
  const width = useChartSize(widthProp, 420)
  const [tip, setTip] = useState<TipState | null>(null)
  const [activeAxis, setActiveAxis] = useState<number | null>(null)

  const vis = series.filter((s) => !hidden?.has(s.key))
  if (!axes.length || !vis.length) return <div className="cf-empty">暂无画像数据</div>

  const pad = 58
  const cx = width / 2
  const cy = height / 2
  const R = Math.max(30, Math.min(width, height) / 2 - pad)
  const N = axes.length
  const maxOf = (i: number) => axes[i].max ?? Math.max(1, ...series.map((s) => s.values[i] ?? 0))
  const angle = (i: number) => (-90 + (i * 360) / N) * (Math.PI / 180)
  const pt = (i: number, v: number): [number, number] => {
    const a = angle(i)
    // 轴权重放大该维度的视觉占比（weight 默认 1）
    const w = Math.max(0.1, axes[i].weight ?? 1)
    const r = R * Math.max(0, Math.min(1, (v * w) / maxOf(i)))
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  }
  /** 护栏：各轴满分的固定比例（不随权重变化） */
  const guardPts = guardrail == null ? null : Array.from({ length: N }, (_, i) => {
    const a = angle(i)
    const r = R * Math.max(0, Math.min(1, guardrail))
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  })
  /** 网格环保持规则形状：先除回权重，避免环被“星形化” */
  const ring = (f: number) =>
    Array.from({ length: N }, (_, i) => pt(i, (maxOf(i) * f) / Math.max(0.1, axes[i].weight ?? 1)).join(',')).join(' ')
  const labelPos = (i: number): [number, number] => {
    const a = angle(i)
    const r = R + 16
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  }

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const p = svgLocal(e)
    const dx = p.x - cx
    const dy = p.y - cy
    let a = Math.atan2(dy, dx) * (180 / Math.PI) + 90 // 0 在正上方
    if (a < 0) a += 360
    const idx = Math.round(a / (360 / N)) % N
    setActiveAxis(idx)
    onHover?.(axes[idx], idx)
    setTip({
      x: p.x,
      y: p.y,
      title: axes[idx].label,
      rows: [
        ...vis.map((s) => ({ label: s.label, value: `${s.values[idx] ?? '—'}${unit}`, color: s.color })),
        ...(axes[idx].weight && axes[idx].weight !== 1 ? [{ label: '轴权重', value: `×${axes[idx].weight}` }] : []),
      ],
    })
  }

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="多维画像雷达图"
        style={{ width: '100%', height, display: 'block' }}
        onMouseMove={onMove}
        onMouseLeave={() => { setTip(null); setActiveAxis(null); onHover?.(null, null) }}
      >
        {/* 网格环 */}
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <polygon key={f} points={ring(f)} fill="none" stroke={f === 1 ? PALETTE.axis : PALETTE.grid} strokeWidth="1" />
        ))}
        {/* 轴 */}
        {axes.map((ax, i) => {
          const [x, y] = pt(i, maxOf(i) / Math.max(0.1, ax.weight ?? 1))
          const on = activeAxis === i
          return (
            <g key={ax.key}>
              <line x1={cx} y1={cy} x2={x} y2={y} stroke={on ? PALETTE.primary : PALETTE.grid} strokeWidth={on ? 1.4 : 1} />
              {(() => {
                const [lx, ly] = labelPos(i)
                const anchor = Math.abs(lx - cx) < 6 ? 'middle' : lx > cx ? 'start' : 'end'
                return (
                  <text className="ax-105" x={lx} y={ly + 3} textAnchor={anchor} fill={on ? PALETTE.primary : PALETTE.ink4}>
                    {ax.label}
                  </text>
                )
              })()}
            </g>
          )
        })}
        {guardPts ? (
          <polygon
            points={guardPts.map((p) => p.join(',')).join(' ')}
            fill="none"
            stroke={PALETTE.red}
            strokeWidth="1"
            strokeDasharray="4 3"
            opacity="0.85"
          />
        ) : null}
        {/* 画像多边形 */}
        {vis.map((s) => {
          const pts = axes.map((_, i) => pt(i, s.values[i] ?? 0).join(',')).join(' ')
          return (
            <g key={s.key}>
              <polygon points={pts} fill={s.color} opacity={0.13} />
              <polygon points={pts} fill="none" stroke={s.color} strokeWidth="1.7" strokeDasharray={s.dashed ? '5 3' : undefined} />
              {axes.map((_, i) => {
                const [x, y] = pt(i, s.values[i] ?? 0)
                return <circle key={i} cx={x} cy={y} r="2.6" fill={s.color} stroke="#fff" strokeWidth="1" />
              })}
            </g>
          )
        })}
      </svg>
      <ChartTooltip tip={tip} />
      <div className="radar-legend">
        {vis.map((s) => (
          <span className="radar-legend-i" key={s.key}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
        <span className="radar-legend-hint">归一化 0–100 · 悬停轴查看各画像取值</span>
      </div>
    </div>
  )
}
