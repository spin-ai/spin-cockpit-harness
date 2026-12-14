import { useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize, useRafCallback } from './frame'
import type { TipState } from './frame'

export interface ComboPoint {
  label: string
  /** 柱（左轴） */
  bar: number
  /** 线（右轴）；null 断线 */
  line: number | null
}

/**
 * 组合图（柱 + 线，双 Y 轴）：
 * - 柱=计数/量（左轴），线=比率/指标（右轴）；
 * - 悬停十字线 + 双轴数值提示；点击取点；
 * - 图例显隐由 `hidden` 控制（key: 'bar' / 'line'）。
 */
export function CombinationChart({
  data,
  barLabel = '数量',
  lineLabel = '比率',
  barColor = PALETTE.primary,
  lineColor = PALETTE.red,
  lineSuffix = '%',
  height = 220,
  hidden,
  onPick,
  onHover,
  hover = null,
  lineDomain,
  lines,
  width: widthProp,
}: {
  data: ComboPoint[]
  barLabel?: string
  lineLabel?: string
  barColor?: string
  lineColor?: string
  lineSuffix?: string
  height?: number
  hidden?: Set<string>
  onPick?: (point: ComboPoint, index: number) => void
  onHover?: (label: string | null) => void
  /** 外部悬停（按 label） */
  hover?: string | null
  /** 右轴域；不传时按数据自适应（比率类建议 [0,100]） */
  lineDomain?: [number, number]
  /** 多条右轴线序列（优先于单条 line） */
  lines?: { key: string; label: string; color: string; values: (number | null)[] }[]
  width?: number
}) {
  const width = useChartSize(widthProp, 460)
  const [tip, setTip] = useState<TipState | null>(null)
  const [cross, setCross] = useState<number | null>(null)

  const padL = 44
  const padR = 44
  const padT = 16
  const padB = 30
  const iw = width - padL - padR
  const ih = height - padT - padB

  const showBar = !hidden?.has('bar')
  const showLine = !hidden?.has('line')
  const n = data.length
  const step = n > 0 ? iw / n : iw
  const bw = Math.max(1, step * 0.6)

  const barMax = data.reduce((m, d) => Math.max(m, Math.abs(d.bar)), 0) || 1
  const lineSeries = lines ?? [{ key: 'line', label: lineLabel, color: lineColor, values: data.map((d) => d.line) }]
  const lineVals = lineSeries.flatMap((s0) => s0.values).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const lLo = lineDomain ? lineDomain[0] : Math.min(...(lineVals.length ? lineVals : [0]))
  const lHi = lineDomain ? lineDomain[1] : Math.max(...(lineVals.length ? lineVals : [1]))
  const lSpan = lHi - lLo || 1

  const xOf = (i: number) => padL + step * i + step / 2
  const yBar = (v: number) => padT + ih - (v / barMax) * ih
  const yLine = (v: number) => padT + ih - ((v - lLo) / lSpan) * ih

  const activeCross = (hover != null ? data.findIndex((d) => d.label === hover) : cross) ?? -1

  const emitHover = (label: string | null) => onHover?.(label)

  const moveTip = useRafCallback((x: number, y: number) => setTip((t) => (t ? { ...t, x, y } : t)))

  if (!data.length) return <div className="cf-empty">暂无组合图数据</div>

  const barTicks = [0, 0.5, 1].map((t) => Math.round(barMax * t))
  const lineTicks = [0, 0.5, 1].map((t) => lLo + lSpan * t)

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="组合图（柱+线双轴）"
        onMouseMove={(e) => {
          const p = svgLocal(e)
          const i = Math.max(0, Math.min(n - 1, Math.floor((p.x - padL) / step)))
          if (i !== cross) {
            setCross(i)
            emitHover(data[i]?.label ?? null)
          }
          const d = data[i]
          if (d) {
            setTip({
              x: p.x,
              y: p.y,
              title: d.label,
              rows: [
                ...(showBar ? [{ label: barLabel, value: d.bar.toLocaleString('zh-CN'), color: barColor }] : []),
                ...(showLine ? lineSeries.map((s0) => ({
                  label: s0.label,
                  value: s0.values[i] == null ? '—' : `${s0.values[i]}${lineSuffix}`,
                  color: s0.color,
                })) : []),
              ],
            })
          }
          moveTip(p.x, p.y)
        }}
        onMouseLeave={() => {
          setTip(null)
          setCross(null)
          emitHover(null)
        }}
        onClick={() => {
          const i = cross
          if (i != null && data[i] && onPick) onPick(data[i], i)
        }}
        style={{ width: '100%', height, display: 'block', cursor: onPick ? 'pointer' : 'default' }}
      >
        {barTicks.map((t) => (
          <g key={`b${t}`}>
            <line x1={padL} x2={width - padR} y1={yBar(t)} y2={yBar(t)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={yBar(t) + 3} textAnchor="end">{t.toLocaleString()}</text>
          </g>
        ))}
        {lineTicks.map((t, ti) => (
          <text key={`l${ti}-${t.toFixed(2)}`} className="ax" x={width - padR + 6} y={yLine(t) + 3} textAnchor="start" fill={PALETTE.ink5}>
            {Number(t.toPrecision(4))}
            {lineSuffix}
          </text>
        ))}
        {showBar
          ? data.map((d, i) => {
              const y = yBar(d.bar)
              return (
                <rect
                  key={`bar-${d.label}`}
                  x={xOf(i) - bw / 2}
                  y={y}
                  width={bw}
                  height={Math.max(0, padT + ih - y)}
                  rx="1.5"
                  fill={barColor}
                  opacity={activeCross === i ? 0.95 : 0.7}
                />
              )
            })
          : null}
        {showLine ? lineSeries.map((s0) => {
          const pts = s0.values
            .map((v, i) => (v == null ? null : `${xOf(i)},${yLine(v)}`))
            .filter((p): p is string => !!p)
            .join(' ')
          return pts ? <polyline key={s0.key} points={pts} fill="none" stroke={s0.color} strokeWidth="1.5" /> : null
        }) : null}
        {showLine
          ? lineSeries.flatMap((s0) =>
              s0.values.map((v, i) =>
                v == null ? null : (
                  <circle
                    key={`pt-${s0.key}-${i}`}
                    cx={xOf(i)}
                    cy={yLine(v)}
                    r={activeCross === i ? 3.2 : 2}
                    fill="#fff"
                    stroke={s0.color}
                    strokeWidth="1.4"
                  />
                ),
              ),
            )
          : null}
        {activeCross != null && activeCross >= 0 && activeCross < n ? (
          <line x1={xOf(activeCross)} x2={xOf(activeCross)} y1={padT} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" strokeDasharray="3 3" />
        ) : null}
        {/* x 轴标签：按可用宽度抽稀 */}
        {data.map((d, i) => {
          const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 56))))
          if (i % labelEvery !== 0 && i !== n - 1) return null
          return (
            <text key={`x-${d.label}`} className="ax" x={xOf(i)} y={height - 8} textAnchor="middle">
              {String(d.label).length > 10 ? `${String(d.label).slice(0, 9)}…` : d.label}
            </text>
          )
        })}
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
