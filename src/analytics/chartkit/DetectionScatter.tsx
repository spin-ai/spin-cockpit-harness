import { useMemo, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize, useRafCallback } from './frame'
import type { TipState } from './frame'

export interface DetectionPoint {
  x: number
  y: number
  trapped: boolean
  label?: string
}

/**
 * 检出边界散点：静态限（外椭圆） / 自适应限（内椭圆） / 已拦截 / 放行。
 * Spotfire 对标点：悬停出原值 + 判定，点击可下钻 die/参数明细。
 */
export function DetectionScatter({
  points,
  width: widthProp,
  height = 196,
  inner = 0.62,
  outer = 0.88,
  onPick,
  onBoundaryChange,
  xLabel = 'Idsat',
  yLabel = 'Ion',
}: {
  points: DetectionPoint[]
  width?: number
  height?: number
  inner?: number
  outer?: number
  onPick?: (point: DetectionPoint, index: number) => void
  /** 拖拽椭圆边界手柄（inner/outer，0–1.2） */
  onBoundaryChange?: (b: { inner: number; outer: number }) => void
  xLabel?: string
  yLabel?: string
}) {
  const width = useChartSize(widthProp, 500)
  const [tip, setTip] = useState<TipState | null>(null)
  const [drag, setDrag] = useState<'inner' | 'outer' | null>(null)
  const [bounds, setBounds] = useState({ inner, outer })
  const moveTip = useRafCallback((x: number, y: number) => setTip((t) => (t ? { ...t, x, y } : t)))
  const padL = 40
  const padR = 12
  const padT = 12
  const padB = 26
  const iw = width - padL - padR
  const ih = height - padT - padB
  const cx = padL + iw / 2
  const cy = padT + ih / 2
  const rx = iw * 0.44 * bounds.outer
  const ry = ih * 0.42 * bounds.outer
  const { pts, trapped, released } = useMemo(() => {
    if (!points.length) return { pts: [] as (DetectionPoint & { px: number; py: number })[], trapped: 0, released: 0 }
    const xs = points.map((p) => p.x)
    const ys = points.map((p) => p.y)
    const x0 = Math.min(...xs)
    const x1 = Math.max(...xs)
    const y0 = Math.min(...ys)
    const y1 = Math.max(...ys)
    const mapped = points.map((p) => {
      const nx = ((p.x - x0) / (x1 - x0 || 1)) * 2 - 1
      const ny = ((p.y - y0) / (y1 - y0 || 1)) * 2 - 1
      return { ...p, px: cx + nx * rx * 0.94, py: cy + ny * ry * 0.94 }
    })
    const trapped = mapped.filter((p) => p.trapped).length
    return { pts: mapped, trapped, released: mapped.length - trapped }
  }, [points, cx, cy, rx, ry])

  if (!points.length) return <div className="cf-empty">暂无检出数据</div>
  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="检出边界"
        style={{ width: '100%', height, display: 'block', cursor: onBoundaryChange ? 'ew-resize' : 'default' }}
        onMouseMove={(e) => {
          if (!drag || !onBoundaryChange) return
          const p = svgLocal(e)
          const factor = Math.max(0.1, Math.min(1.2, Math.abs(p.x - cx) / (iw * 0.44)))
          setBounds((b) => ({ ...b, [drag]: Number(factor.toFixed(3)) }))
        }}
        onMouseUp={() => {
          if (drag && onBoundaryChange) onBoundaryChange(bounds)
          setDrag(null)
        }}
        onMouseLeave={() => setDrag(null)}
      >
        {[0.2, 0.4, 0.6, 0.8].map((t) => (
          <line key={t} x1={padL + iw * t} x2={padL + iw * t} y1={padT} y2={padT + ih} stroke={PALETTE.grid} strokeWidth="1" />
        ))}
        <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke={PALETTE.primary} strokeWidth="1" strokeDasharray="4 3" />
        <ellipse cx={cx} cy={cy} rx={rx * bounds.inner} ry={ry * bounds.inner} fill="none" stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
        {onBoundaryChange ? (
          <>
            <circle
              cx={cx + rx}
              cy={cy}
              r="4"
              fill="#fff"
              stroke={PALETTE.primary}
              strokeWidth="1.4"
              style={{ cursor: 'ew-resize' }}
              onMouseDown={(e) => { e.stopPropagation(); setDrag('outer') }}
            />
            <circle
              cx={cx + rx * bounds.inner}
              cy={cy}
              r="4"
              fill="#fff"
              stroke={PALETTE.amber}
              strokeWidth="1.4"
              style={{ cursor: 'ew-resize' }}
              onMouseDown={(e) => { e.stopPropagation(); setDrag('inner') }}
            />
          </>
        ) : null}
        {pts.map((p, i) => (
          <circle
            key={`${p.x}-${p.y}-${i}`}
            cx={p.px}
            cy={p.py}
            r={p.trapped ? 3 : 2.2}
            fill={p.trapped ? PALETTE.red : PALETTE.series}
            opacity={p.trapped ? 0.95 : 0.55}
            style={{ cursor: onPick ? 'pointer' : 'default' }}
            onMouseEnter={(e) => {
              const q = svgLocal(e)
              setTip({
                x: q.x,
                y: q.y,
                title: p.label ?? `(${p.x.toPrecision(4)}, ${p.y.toPrecision(4)})`,
                rows: [
                  { label: xLabel, value: p.x.toPrecision(4) },
                  { label: yLabel, value: p.y.toPrecision(4) },
                  { label: '判定', value: p.trapped ? '已拦截' : '放行', color: p.trapped ? PALETTE.red : PALETTE.series },
                ],
              })
            }}
            onMouseMove={(e) => {
              const q = svgLocal(e)
              moveTip(q.x, q.y)
            }}
            onMouseLeave={() => setTip(null)}
            onClick={onPick ? () => onPick(p, i) : undefined}
          />
        ))}
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
        <line x1={padL} x2={padL} y1={padT} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
        <text className="ax" x={padL + iw / 2} y={height - 6} textAnchor="middle">{xLabel}</text>
        <text className="ax" x={padL - 6} y={padT + 8} textAnchor="end">{yLabel}</text>
        <text className="ax-105" x={width - padR} y={padT + 10} textAnchor="end" fill={PALETTE.ink5}>拦截 {trapped} · 放行 {released}</text>
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
