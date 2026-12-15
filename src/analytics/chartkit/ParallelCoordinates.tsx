import { useMemo, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize, useRafCallback } from './frame'
import { axisDomains, normalizeOnAxis, sampleRows } from './parallelModel'
import { sequentialColor } from './colorScale'
import type { ParallelAxisLike } from './parallelModel'
import type { TipState } from './frame'

export interface ParallelRow {
  id?: string
  values: Record<string, number | null | undefined>
  /** 线色（按组着色时由调用方给） */
  color?: string
  /** 组名（图例/提示用） */
  group?: string
}

export interface ParallelAxis extends ParallelAxisLike {}

/**
 * 平行坐标（多参数剖面）：
 * - 每列=一个参数（轴），每条折线=一个样本（如一颗 die / 一片 wafer）；
 * - 轴按自身 min–max 归一，便于不同量纲并列比较；
 * - 悬停高亮折线 + 各轴原值提示；点击取样本；行数超限等距抽样。
 */
export function ParallelCoordinatesChart({
  axes,
  rows,
  height = 240,
  maxRows = 400,
  color = PALETTE.primary,
  width: widthProp,
  onPick,
  onHover,
  onAxisOrderChange,
  onBrush,
  colorBy,
  colorDomain,
  colorLabel,
}: {
  axes: ParallelAxis[]
  rows: ParallelRow[]
  height?: number
  /** 抽样上限（保留首尾） */
  maxRows?: number
  /** 默认线色（行上带 color 时优先） */
  color?: string
  width?: number
  onPick?: (row: ParallelRow, index: number) => void
  onHover?: (row: ParallelRow | null, index: number | null) => void
  /** 轴顺序变化（拖拽轴标签换序） */
  onAxisOrderChange?: (order: number[]) => void
  /** 单轴区间刷选（双击轴清除） */
  onBrush?: (brush: { key: string; range: [number, number] } | null) => void
  /** 按数值着色（如良率/风险分）；给出时忽略 row.color */
  colorBy?: (row: ParallelRow) => number | null
  colorDomain?: [number, number]
  /** 色阶图例标题 */
  colorLabel?: string
}) {
  const width = useChartSize(widthProp, 560)
  const [tip, setTip] = useState<TipState | null>(null)
  const [active, setActive] = useState<number | null>(null)
  const [order, setOrder] = useState<number[]>(() => axes.map((_, i) => i))
  const [dragAxis, setDragAxis] = useState<number | null>(null)
  const [dropAxis, setDropAxis] = useState<number | null>(null)
  const [ranges, setRanges] = useState<Record<string, [number, number]>>({})
  const [brushing, setBrushing] = useState<{ key: string; y0: number; y1: number } | null>(null)
  const brushRef = useRef<{ key: string; y0: number } | null>(null)
  /** 有效顺序（轴增减后自动补齐） */
  const colorRange = useMemo(() => {
    if (!colorBy) return null
    if (colorDomain) return { min: colorDomain[0], max: colorDomain[1] }
    const vals = rows.map(colorBy).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    if (!vals.length) return null
    return { min: Math.min(...vals), max: Math.max(...vals) }
  }, [colorBy, colorDomain, rows])

  const viewOrder = useMemo(() => {
    const valid = order.filter((i) => i < axes.length)
    for (let i = 0; i < axes.length; i++) if (!valid.includes(i)) valid.push(i)
    return valid
  }, [order, axes.length])
  const viewAxes = viewOrder.map((i) => axes[i])
  const moveAxis = (fromRaw: number, toRaw: number) => {
    const from = viewOrder.indexOf(fromRaw)
    const to = viewOrder.indexOf(toRaw)
    if (from < 0 || to < 0 || from === to) return
    const next = [...viewOrder]
    next.splice(to, 0, next.splice(from, 1)[0])
    setOrder(next)
    onAxisOrderChange?.(next)
  }
  const moveTip = useRafCallback((x: number, y: number) => setTip((t) => (t ? { ...t, x, y } : t)))

  const domains = useMemo(() => axisDomains(rows, viewAxes), [rows, viewAxes])
  const shown = useMemo(() => sampleRows(rows, maxRows), [rows, maxRows])
  const sampled = shown.length < rows.length

  const padL = 46
  const padR = 46
  const padT = 18
  const padB = 34
  if (!axes.length || !rows.length) return <div className="cf-empty">暂无可绘制的平行坐标数据</div>

  const iw = width - padL - padR
  const ih = height - padT - padB
  const step = viewAxes.length > 1 ? iw / (viewAxes.length - 1) : 0
  const xOf = (i: number) => padL + (viewAxes.length > 1 ? step * i : iw / 2)
  const yOfAxis = (key: string, v: number) => {
    const t = normalizeOnAxis(v, domains[key])
    return t == null ? null : padT + ih - t * ih
  }
  const valueOfY = (key: string, y: number) => {
    const d = domains[key]
    const t = Math.max(0, Math.min(1, 1 - (y - padT) / ih))
    return d.min + t * (d.max - d.min)
  }
  const inRanges = (row: ParallelRow) =>
    viewAxes.every((a) => {
      const r = ranges[a.key]
      if (!r) return true
      const v = row.values[a.key]
      return typeof v === 'number' && v >= r[0] && v <= r[1]
    })
  const yOf = (key: string, v: number | null | undefined) => {
    const t = normalizeOnAxis(v, domains[key])
    return t == null ? null : padT + ih - t * ih
  }

  const strokeOf = (row: ParallelRow): string => {
    if (colorBy && colorRange) {
      const v = colorBy(row)
      if (typeof v === 'number' && Number.isFinite(v)) {
        const span = colorRange.max - colorRange.min || 1
        return sequentialColor((v - colorRange.min) / span)
      }
    }
    return row.color ?? color
  }

  const pathOf = (row: ParallelRow): string | null => {
    const pts = viewAxes
      .map((a, i) => {
        const y = yOf(a.key, row.values[a.key])
        return y == null ? null : `${xOf(i)},${y}`
      })
      .filter((p): p is string => !!p)
    return pts.length >= 2 ? `M${pts.join(' L')}` : null
  }

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="平行坐标图"
        style={{ width: '100%', height, display: 'block' }}
        onMouseLeave={() => {
          setTip(null)
          setActive(null)
          onHover?.(null, null)
        }}
      >
        {/* 轴 */}
        {viewAxes.map((a, i) => {
          const d = domains[a.key]
          const rawIdx = viewOrder[i]
          return (
            <g key={a.key}>
              <line
                x1={xOf(i)} x2={xOf(i)} y1={padT} y2={padT + ih}
                stroke={dropAxis === rawIdx ? PALETTE.primary : PALETTE.axis}
                strokeWidth={dropAxis === rawIdx ? 2 : 1}
              />
              <rect
                x={xOf(i) - 7}
                y={padT}
                width={14}
                height={ih}
                fill="transparent"
                style={{ cursor: onBrush ? 'crosshair' : 'default' }}
                onPointerDown={onBrush ? (e) => {
                  const y = e.clientY - (e.currentTarget.ownerSVGElement?.getBoundingClientRect().top ?? 0)
                  brushRef.current = { key: a.key, y0: y }
                  setBrushing({ key: a.key, y0: y, y1: y })
                } : undefined}
                onPointerMove={onBrush ? (e) => {
                  const b = brushRef.current
                  if (!b) return
                  const y = e.clientY - (e.currentTarget.ownerSVGElement?.getBoundingClientRect().top ?? 0)
                  setBrushing({ key: b.key, y0: b.y0, y1: y })
                } : undefined}
                onPointerUp={onBrush ? () => {
                  const b = brushRef.current
                  brushRef.current = null
                  if (b && brushing && Math.abs(brushing.y1 - brushing.y0) > 4) {
                    const v0 = valueOfY(b.key, brushing.y0)
                    const v1 = valueOfY(b.key, brushing.y1)
                    const range: [number, number] = [Math.min(v0, v1), Math.max(v0, v1)]
                    setRanges((prev) => ({ ...prev, [b.key]: range }))
                    onBrush?.({ key: b.key, range })
                  }
                  setBrushing(null)
                } : undefined}
                onDoubleClick={onBrush ? () => {
                  setRanges((prev) => {
                    const next = { ...prev }
                    delete next[a.key]
                    return next
                  })
                  onBrush?.(null)
                } : undefined}
              />
              {ranges[a.key] ? (() => {
                const y0 = yOfAxis(a.key, ranges[a.key][1])
                const y1 = yOfAxis(a.key, ranges[a.key][0])
                if (y0 == null || y1 == null) return null
                return <rect x={xOf(i) - 3} y={y0} width={6} height={Math.max(1, y1 - y0)} fill={PALETTE.primary} opacity="0.18" />
              })() : null}
              {brushing?.key === a.key ? (() => {
                const y0 = Math.min(brushing.y0, brushing.y1)
                const h = Math.abs(brushing.y1 - brushing.y0)
                return <rect x={xOf(i) - 3} y={y0} width={6} height={Math.max(1, h)} fill={PALETTE.primary} opacity="0.28" />
              })() : null}
              <text
                className="ax-105"
                x={xOf(i)}
                y={padT - 6}
                textAnchor="middle"
                fill={PALETTE.ink4}
                style={{ cursor: 'grab' }}
                onPointerDown={() => setDragAxis(rawIdx)}
                onPointerEnter={() => { if (dragAxis != null && dragAxis !== rawIdx) setDropAxis(rawIdx) }}
                onPointerUp={() => {
                  if (dragAxis != null && dropAxis != null) moveAxis(dragAxis, dropAxis)
                  setDragAxis(null)
                  setDropAxis(null)
                }}
                onPointerLeave={() => setDropAxis((v) => (v === rawIdx ? null : v))}
              >
                {a.label.length > 12 ? `${a.label.slice(0, 11)}…` : a.label}
              </text>
              <text className="ax" x={xOf(i)} y={padT + ih + 12} textAnchor="middle" fill={PALETTE.ink5}>
                {Number(d.min.toPrecision(3)).toLocaleString()}
              </text>
              <text className="ax" x={xOf(i)} y={padT + 9} textAnchor="middle" fill={PALETTE.ink5}>
                {Number(d.max.toPrecision(3)).toLocaleString()}
              </text>
            </g>
          )
        })}

        {/* 折线 */}
        {shown.map((row, i) => {
          const d = pathOf(row)
          if (!d) return null
          const isActive = active === i
          const visible = inRanges(row)
          return (
            <path
              key={row.id ?? i}
              d={d}
              fill="none"
              stroke={strokeOf(row)}
              strokeWidth={isActive ? 2.2 : 1}
              opacity={!visible ? 0.05 : active == null ? 0.42 : isActive ? 0.95 : 0.08}
              style={{ cursor: onPick ? 'pointer' : 'default' }}
              onMouseEnter={(e) => {
                const p = svgLocal(e)
                setActive(i)
                onHover?.(row, i)
                setTip({
                  x: p.x,
                  y: p.y,
                  title: row.group ?? row.id ?? `#${i + 1}`,
                  rows: viewAxes.slice(0, 6).map((a) => ({
                    label: a.label.length > 14 ? `${a.label.slice(0, 13)}…` : a.label,
                    value: row.values[a.key] == null ? '—' : String(Number(Number(row.values[a.key]).toPrecision(5))),
                  })),
                })
              }}
              onMouseMove={(e) => {
                const p = svgLocal(e)
                moveTip(p.x, p.y)
              }}
              onClick={() => onPick?.(row, i)}
            />
          )
        })}
      </svg>
      <ChartTooltip tip={tip} />
      {colorBy && colorRange ? (
        <div className="pcs-legend">
          <span className="pcs-legend-label">{colorLabel ?? '色阶'}</span>
          <span className="pcs-gradient" />
          <span className="ax-105">{Number(colorRange.min.toPrecision(3)).toLocaleString()}</span>
          <span className="ax-105">→</span>
          <span className="ax-105">{Number(colorRange.max.toPrecision(3)).toLocaleString()}</span>
        </div>
      ) : null}
      <div className="chart-note sm">
        每条线=一个样本 · 轴按自身 min–max 归一 · 悬停高亮 · 拖拽轴标签换序
        {onBrush ? ' · 在轴上拖拽区间筛选（双击轴清除）' : ''}{onPick ? ' · 点击取样本' : ''}
        {sampled ? ` · 抽样 ${shown.length}/${rows.length}` : ''}
      </div>
    </div>
  )
}
