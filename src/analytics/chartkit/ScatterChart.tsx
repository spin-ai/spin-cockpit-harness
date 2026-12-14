import { useMemo, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, fmtLogTick, logT, logTicks, svgLocal, useChartSize, useRafCallback } from './frame'
import { lttbIndices } from './sampling'
import { sequentialColor } from './colorScale'
import type { AxisScale, TipState } from './frame'

export interface ScatterPt {
  x: number
  y: number
  /** 可选视觉编码：点色（如按 Bin / 分组着色） */
  color?: string
  /** 可选视觉编码：点半径（如按样本量 / 重要度） */
  size?: number
  /** 可选视觉编码：形状 */
  shape?: 'circle' | 'square' | 'triangle'
  /** 标签文本（showLabels 时显示） */
  label?: string
  /** 误差线（±值，与坐标同单位） */
  error?: { x?: number; y?: number }
}

export interface ScatterFit {
  n: number
  slope: number | null
  intercept: number | null
  r: number | null
  r2: number | null
  p: number | null
  resid_sigma: number | null
  x_domain?: number[]
  y_domain?: number[]
}

/** 标准散点图：回归线 + 残差视图 + 悬停提示 + 框选刷选 + 离群（|残差|>2σ）高亮。 */
export function ScatterChart({
  points,
  fit,
  xLabel = 'X',
  yLabel = 'Y',
  residual = false,
  onBrush,
  onPick,
  onHover,
  height = 220,
  highlightSigma = 2,
  /** 渲染上限：超过时用 LTTB 抽稀（保持形状与极值），点击/刷选仍映射到原始索引 */
  maxPoints = 4000,
  showLabels = false,
  mode = 'points',
  xDomain = null,
  yDomain = null,
  xScale = 'linear',
  yScale = 'linear',
  refX = [],
  refY = [],
  width: widthProp,
}: {
  points: ScatterPt[]
  fit?: ScatterFit | null
  xLabel?: string
  yLabel?: string
  residual?: boolean
  onBrush?: (idx: number[]) => void
  onPick?: (idx: number) => void
  /** 悬停点变化（原始索引）；供跨图联动 */
  onHover?: (idx: number | null) => void
  height?: number
  highlightSigma?: number
  maxPoints?: number
  /** 显示点标签（需点在数据里带 label） */
  showLabels?: boolean
  /** points=逐点；density=二维分箱密度（点过密时用） */
  mode?: 'points' | 'density'
  /** 固定轴范围（单侧可填 null = 该侧自适应）；null = 完全自适应 */
  xDomain?: [number | null, number | null] | null
  yDomain?: [number | null, number | null] | null
  /** 轴刻度：linear / log（对数轴只画 >0 的点；手动域含 ≤0 时退回自适应） */
  xScale?: AxisScale
  yScale?: AxisScale
  /** 参考线（X 竖线 / Y 横线） */
  refX?: number[]
  refY?: number[]
  width?: number
}) {
  const width = useChartSize(widthProp, 460)
  const padL = 46
  const padR = 14
  const padT = 14
  const padB = 28
  const iw = width - padL - padR
  const ih = height - padT - padB
  const [tip, setTip] = useState<TipState | null>(null)
  const [brush, setBrush] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const lastHover = useRef<number | null>(null)

  /** 渲染用索引：超过 maxPoints 时 LTTB 抽稀（保留首尾与极值） */
  const renderIdx = useMemo(
    () => (points.length > maxPoints ? lttbIndices(points, maxPoints) : points.map((_, i) => i)),
    [points, maxPoints],
  )
  const sampled = renderIdx.length < points.length

  const slope = fit?.slope ?? null
  const intercept = fit?.intercept ?? null
  const resid = (p: ScatterPt) => (slope != null && intercept != null ? p.y - (slope * p.x + intercept) : 0)
  const ys = residual ? points.map(resid) : points.map((p) => p.y)
  const xs = points.map((p) => p.x)
  /* 对数轴：只有 >0 的值参与自适应域 */
  const xPos = xScale === 'log' ? xs.filter((v) => v > 0) : xs
  const yPos = yScale === 'log' ? ys.filter((v) => v > 0) : ys
  const xlo = xPos.length ? Math.min(...xPos) : 1
  const xhi = xPos.length ? Math.max(...xPos) : 10
  const ylo = yPos.length ? Math.min(...yPos) : 1
  const yhi = yPos.length ? Math.max(...yPos) : 10
  const xp = (xhi - xlo) * 0.05 || Math.abs(xhi) * 0.05 || 1
  const yp = (yhi - ylo) * 0.08 || Math.abs(yhi) * 0.08 || 1
  const padLog = (lo: number, hi: number, frac: number): [number, number] => {
    const a = Math.max(lo, 1e-9)
    const b = Math.max(hi, a * 1.000001)
    return [a / Math.pow(10, frac), b * Math.pow(10, frac)]
  }
  const pickDomain = (dom: [number | null, number | null] | null | undefined, auto: [number, number], scale: AxisScale): [number, number] => {
    if (!dom) return auto
    const okBound = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && (scale !== 'log' || v > 0)
    return [okBound(dom[0]) ? dom[0] : auto[0], okBound(dom[1]) ? dom[1] : auto[1]]
  }
  const [x0, x1] = pickDomain(xDomain, xScale === 'log' ? padLog(xlo, xhi, 0.04) : [xlo - xp, xhi + xp], xScale)
  const [y0, y1] = pickDomain(yDomain, yScale === 'log' ? padLog(ylo, yhi, 0.05) : [ylo - yp, yhi + yp], yScale)
  const tXv = (v: number) => (xScale === 'log' ? logT(v) : v)
  const tYv = (v: number) => (yScale === 'log' ? logT(v) : v)
  const tx0 = tXv(x0)
  const tx1 = tXv(x1)
  const ty0 = tYv(y0)
  const ty1 = tYv(y1)
  const X = (v: number) => padL + ((tXv(v) - tx0) / ((tx1 - tx0) || 1)) * iw
  const Y = (v: number) => padT + ih - ((tYv(v) - ty0) / ((ty1 - ty0) || 1)) * ih
  const invX = (px: number) => {
    const t = tx0 + ((px - padL) / iw) * (tx1 - tx0)
    return xScale === 'log' ? Math.pow(10, t) : t
  }
  const invY = (py: number) => {
    const t = ty0 + ((padT + ih - py) / ih) * (ty1 - ty0)
    return yScale === 'log' ? Math.pow(10, t) : t
  }
  /** 对数轴下 ≤0 的点不参与绘制 */
  const drawable = (x: number, y: number) => (xScale === 'log' ? x > 0 : true) && (yScale === 'log' ? y > 0 : true)
  const sd = fit?.resid_sigma ?? null
  const xTicks = xScale === 'log' ? logTicks(x0, x1) : [0, 0.25, 0.5, 0.75, 1].map((t) => x0 + (x1 - x0) * t)
  const yTicks = yScale === 'log' ? logTicks(y0, y1) : [y0, y0 + (y1 - y0) / 2, y1]
  /** 二维分箱（密度视图） */
  const density = useMemo(() => {
    if (mode !== 'density' || !points.length) return null
    const nx = 30
    const ny = 18
    const counts = Array.from({ length: ny }, () => new Array(nx).fill(0))
    for (const pt of points) {
      const v = residual ? resid(pt) : pt.y
      if (!drawable(pt.x, v)) continue
      const ix = Math.max(0, Math.min(nx - 1, Math.floor(((tXv(pt.x) - tx0) / ((tx1 - tx0) || 1)) * nx)))
      const iy = Math.max(0, Math.min(ny - 1, Math.floor(((tYv(v) - ty0) / ((ty1 - ty0) || 1)) * ny)))
      counts[iy][ix] += 1
    }
    const max = Math.max(1, ...counts.flat())
    return { nx, ny, counts, max }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, points, residual, slope, intercept, x0, x1, y0, y1])

  const scheduleMove = useRafCallback((e: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const p = svgLocal(e)
    if (drag.current) {
      setBrush({ x0: drag.current.x, y0: drag.current.y, x1: p.x, y1: p.y })
      return
    }
    // 最近点（只在渲染集里找；返回原始索引）
    let best = -1
    let bd = 14 * 14
    for (const i of renderIdx) {
      const pt = points[i]
      const dx = X(pt.x) - p.x
      const dy = Y(residual ? resid(pt) : pt.y) - p.y
      const d = dx * dx + dy * dy
      if (d < bd) {
        bd = d
        best = i
      }
    }
    if (lastHover.current !== (best < 0 ? null : best)) {
      lastHover.current = best < 0 ? null : best
      onHover?.(best < 0 ? null : best)
    }
    if (best < 0) {
      setTip(null)
      return
    }
    const pt = points[best]
    const r = resid(pt)
    setTip({
      x: p.x,
      y: p.y,
      title: pt.label ?? `#${best + 1}`,
      rows: [
        { label: xLabel, value: pt.x.toPrecision(5) },
        { label: yLabel, value: pt.y.toPrecision(5) },
        ...(slope != null ? [{ label: '残差', value: r.toPrecision(3), color: sd && Math.abs(r) > highlightSigma * sd ? PALETTE.red : undefined }] : []),
      ],
    })
  })

  const onMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    scheduleMove({ clientX: e.clientX, clientY: e.clientY, currentTarget: e.currentTarget })
  }

  /* 空态必须在所有 hooks 之后（hook 顺序稳定） */
  if (!points.length) return <div className="cf-empty">暂无散点数据（两颗参数需有共同 die）</div>

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="散点图"
        style={{ width: '100%', height, display: 'block', cursor: onBrush ? 'crosshair' : 'default' }}
        onMouseMove={onMouseMove}
        onMouseLeave={() => {
          setTip(null)
          drag.current = null
          setBrush(null)
          if (lastHover.current !== null) {
            lastHover.current = null
            onHover?.(null)
          }
        }}
        onMouseDown={(e) => {
          if (!onBrush) return
          const p = svgLocal(e)
          drag.current = { x: p.x, y: p.y }
        }}
        onMouseUp={() => {
          if (brush && onBrush) {
            const bx0 = Math.min(brush.x0, brush.x1)
            const bx1 = Math.max(brush.x0, brush.x1)
            const by0 = Math.min(brush.y0, brush.y1)
            const by1 = Math.max(brush.y0, brush.y1)
            const idx = points
              .map((pt, i) => ({ i, px: X(pt.x), py: Y(residual ? resid(pt) : pt.y) }))
              .filter((q) => q.px >= bx0 && q.px <= bx1 && q.py >= by0 && q.py <= by1)
              .map((q) => q.i)
            if (idx.length) onBrush(idx)
          }
          drag.current = null
          setBrush(null)
        }}
      >
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={padL} x2={width - padR} y1={Y(t)} y2={Y(t)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={Y(t) + 3} textAnchor="end">{yScale === 'log' ? fmtLogTick(t) : t.toPrecision(4)}</text>
          </g>
        ))}
        {refY.map((v) => (
          <g key={`refy-${v}`} pointerEvents="none">
            <line x1={padL} x2={width - padR} y1={Y(v)} y2={Y(v)} stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
            <text className="ax-105" x={width - padR - 2} y={Y(v) - 3} textAnchor="end" fill={PALETTE.amber}>{v}</text>
          </g>
        ))}
        {refX.map((v) => (
          <g key={`refx-${v}`} pointerEvents="none">
            <line x1={X(v)} x2={X(v)} y1={padT} y2={height - padB} stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
            <text className="ax-105" x={X(v) + 3} y={padT + 9} fill={PALETTE.amber}>{v}</text>
          </g>
        ))}
        {xTicks.map((t, i) => (
          <text key={`x${t}`} className="ax" x={X(t)} y={height - 8} textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}>
            {xScale === 'log' ? fmtLogTick(t) : t.toPrecision(4)}
          </text>
        ))}
        {residual && sd ? (
          <>
            <line x1={padL} x2={width - padR} y1={Y(highlightSigma * sd)} y2={Y(highlightSigma * sd)} stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
            <line x1={padL} x2={width - padR} y1={Y(-highlightSigma * sd)} y2={Y(-highlightSigma * sd)} stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
            {yScale !== 'log' ? <line x1={padL} x2={width - padR} y1={Y(0)} y2={Y(0)} stroke={PALETTE.axis} strokeWidth="1" /> : null}
          </>
        ) : null}
        {density ? (
          <g>
            {density.counts.map((row, iy) =>
              row.map((cnt, ix) => {
                if (!cnt) return null
                const cw = iw / density.nx
                const ch = ih / density.ny
                return (
                  <rect
                    key={`${iy}-${ix}`}
                    x={padL + ix * cw}
                    y={padT + ih - (iy + 1) * ch}
                    width={Math.max(1, cw - 0.6)}
                    height={Math.max(1, ch - 0.6)}
                    fill={sequentialColor(cnt / density.max)}
                    style={{ cursor: 'default' }}
                    onMouseEnter={(e) => {
                      const p = svgLocal(e)
                      const xLo = invX(padL + ix * cw)
                      const xHi = invX(padL + (ix + 1) * cw)
                      const yHi = invY(padT + ih - iy * ch)
                      const yLo = invY(padT + ih - (iy + 1) * ch)
                      setTip({
                        x: p.x,
                        y: p.y,
                        title: '密度单元格',
                        rows: [
                          { label: xLabel, value: `${xLo.toPrecision(4)} ~ ${xHi.toPrecision(4)}` },
                          { label: yLabel, value: `${yLo.toPrecision(4)} ~ ${yHi.toPrecision(4)}` },
                          { label: '点数', value: String(cnt) },
                        ],
                      })
                    }}
                    onMouseLeave={() => setTip(null)}
                  />
                )
              }),
            )}
          </g>
        ) : null}
        {!residual && slope != null && intercept != null && drawable(xlo, slope * xlo + intercept) && drawable(xhi, slope * xhi + intercept) ? (
          <line
            x1={X(xlo)} y1={Y(slope * xlo + intercept)} x2={X(xhi)} y2={Y(slope * xhi + intercept)}
            stroke={PALETTE.primary} strokeWidth="1.4" strokeDasharray="5 3"
          />
        ) : null}
        {brush ? (
          <rect
            x={Math.min(brush.x0, brush.x1)} y={Math.min(brush.y0, brush.y1)}
            width={Math.abs(brush.x1 - brush.x0)} height={Math.abs(brush.y1 - brush.y0)}
            fill={PALETTE.primary} opacity="0.08" stroke={PALETTE.primary} strokeWidth="0.8" strokeDasharray="3 3"
          />
        ) : null}
        {!density && renderIdx.map((i) => {
          const pt = points[i]
          const v = residual ? resid(pt) : pt.y
          if (!drawable(pt.x, v)) return null
          const oos = residual && sd ? Math.abs(v) > highlightSigma * sd : false
          const cx = X(pt.x)
          const cy = Y(v)
          const r = oos ? 3 : pt.size ?? (pt.shape === 'square' ? 2.6 : 2)
          const fill = oos ? PALETTE.red : pt.color ?? PALETTE.series
          const common = {
            fill,
            stroke: oos ? PALETTE.red : 'none',
            opacity: oos ? 0.95 : 0.7,
            style: { cursor: onPick ? 'pointer' : 'default' },
            onClick: onPick ? () => onPick(i) : undefined,
          }
          const shape = pt.shape ?? 'circle'
          return (
            <g key={i}>
              {pt.error?.x && xScale !== 'log' ? (
                <line x1={cx - pt.error.x * (iw / (x1 - x0 || 1))} x2={cx + pt.error.x * (iw / (x1 - x0 || 1))} y1={cy} y2={cy} stroke={fill} strokeWidth="1" opacity="0.55" />
              ) : null}
              {pt.error?.y && yScale !== 'log' ? (
                <line x1={cx} x2={cx} y1={cy - pt.error.y * (ih / (y1 - y0 || 1))} y2={cy + pt.error.y * (ih / (y1 - y0 || 1))} stroke={fill} strokeWidth="1" opacity="0.55" />
              ) : null}
              {shape === 'square' ? (
                <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} {...common} />
              ) : shape === 'triangle' ? (
                <polygon points={`${cx},${cy - r * 1.25} ${cx - r * 1.15},${cy + r} ${cx + r * 1.15},${cy + r}`} {...common} />
              ) : (
                <circle cx={cx} cy={cy} r={r} {...common} />
              )}
              {showLabels && pt.label ? (
                <text className="ax-105" x={cx + r + 3} y={cy - r - 1} fill={PALETTE.ink4} style={{ pointerEvents: 'none' }}>
                  {pt.label.length > 16 ? `${pt.label.slice(0, 15)}…` : pt.label}
                </text>
              ) : null}
            </g>
          )
        })}
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
      </svg>
      <ChartTooltip tip={tip} />
      <div className="chart-note sm">
        {residual
          ? `残差视图 · 虚线 ±${highlightSigma}σ（σ=${sd?.toPrecision(3) ?? '—'}）· 红点为离群`
          : `回归 Y = ${slope?.toPrecision(4) ?? '—'}·X + ${intercept?.toPrecision(4) ?? '—'} · R²=${fit?.r2 ?? '—'} · p=${fit?.p != null ? fit.p.toExponential(2) : '—'}`}
        {sampled ? ` · 抽稀 ${renderIdx.length.toLocaleString()}/${points.length.toLocaleString()}（LTTB，点击/刷选仍全量）` : ''}
      </div>
    </div>
  )
}
