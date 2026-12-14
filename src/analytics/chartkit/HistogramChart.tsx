import { useMemo, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import { buildHistogram, countInRange } from './histogramModel'
import type { TipState } from './frame'

export interface HistogramData {
  counts: number[]
  edges: number[]
}

/** 取「整齐」刻度：1/2/5×10ⁿ */
function niceCeil(v: number): number {
  if (v <= 0) return 1
  const e = Math.pow(10, Math.floor(Math.log10(v)))
  const m = v / e
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * e
}

/** 标准直方图：悬停提示 · 点击区间 · 规格限可拖拽 · 正态曲线叠加 · DPAT 限。
 *  坐标域 = 数据 ∪ 规格限 ∪ DPAT 限（超距时钳制并在边缘标越界）。 */
export function HistogramChart({
  data,
  values,
  binCount = 30,
  height = 210,
  spec,
  dpat = [],
  hidden,
  stats,
  curve = null,
  onPick,
  onSpecChange,
  onBrush,
  overlays,
  digits = 4,
  width: widthProp,
}: {
  data?: HistogramData | null
  height?: number
  spec?: { from: number; to: number; label?: string }
  dpat?: { at: number; label: string }[]
  hidden?: Set<string>
  stats?: { mean: number; std: number }
  /** 最优拟合分布密度曲线（后端计算，前端按 total×step×pdf 缩放为期望计数） */
  curve?: { name: string; step: number; x: number[]; pdf: number[] } | null
  /** 原始样本：给出时自动分箱（优先于 data） */
  values?: number[]
  /** 分箱数（values 模式下生效，默认 30） */
  binCount?: number
  onPick?: (range: { from: number; to: number; count: number }) => void
  onSpecChange?: (spec: { from: number; to: number }) => void
  /** 拖拽刷选值域（返回区间与样本数） */
  onBrush?: (range: { from: number; to: number; count: number }) => void
  /** 多组叠加（如不同批次）：以台阶线叠加在同一坐标域 */
  overlays?: { label: string; color?: string; counts: number[]; edges: number[] }[]
  digits?: number
  width?: number
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const [drag, setDrag] = useState<'from' | 'to' | null>(null)
  const [brush, setBrush] = useState<{ x0: number; x1: number } | null>(null)
  const brushRef = useRef<number | null>(null)
  const raw = useMemo(() => (values?.length ? values : null), [values])
  const auto = useMemo(() => (raw ? buildHistogram(raw, binCount) : null), [raw, binCount])
  const dataResolved = auto ?? data
  const width = useChartSize(widthProp, 480)
  const padL = 48
  const padR = 18
  const padT = 22
  const padB = 34
  const iw = width - padL - padR
  const ih = height - padT - padB

  if (!dataResolved || !dataResolved.counts.length) return <div className="cf-empty">暂无分布数据</div>

  const { counts, edges } = dataResolved
  const dataMin = edges[0]
  const dataMax = edges[edges.length - 1]
  const dataSpan = dataMax - dataMin || Math.abs(dataMax) || 1

  /* ---- 坐标域：数据 ∪ 规格限 ∪ DPAT 限；超距 3× 则钳制 ---- */
  const specVals = [spec?.from, spec?.to].filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const dpatVals = dpat.map((d) => d.at).filter((v) => Number.isFinite(v))
  let dmin = Math.min(dataMin, ...specVals, ...dpatVals)
  let dmax = Math.max(dataMax, ...specVals, ...dpatVals)
  const maxSpan = dataSpan * 3
  let clamped = false
  if (dmax - dmin > maxSpan) {
    const mid = (dataMin + dataMax) / 2
    dmin = Math.max(dmin, mid - maxSpan / 2)
    dmax = Math.min(dmax, mid + maxSpan / 2)
    clamped = true
  }
  const spanPad = (dmax - dmin) * 0.04 || 1
  const min = dmin - spanPad
  const max = dmax + spanPad
  const xOfVal = (v: number) => padL + ((v - min) / (max - min || 1)) * iw
  const valOfX = (x: number) => min + ((x - padL) / iw) * (max - min)
  const inside = (v: number) => v >= min && v <= max

  /* ---- y 轴：整齐上限 + 3 档刻度 ---- */
  const yMax = niceCeil(Math.max(...counts) * 1.12)
  const yOf = (c: number) => padT + ih - (c / yMax) * ih
  const yTicks = [0, yMax / 2, yMax]
  const total = counts.reduce((a, b) => a + b, 0) || 1
  const showSpec = spec && !hidden?.has('spec')
  const showNormal = !!stats && !hidden?.has('normal')

  const normalPts = (() => {
    if (!showNormal || !stats || !stats.std) return ''
    const step = (max - min) / 80
    const peak = (total * step) / (stats.std * Math.sqrt(2 * Math.PI))
    const pts: string[] = []
    for (let v = min; v <= max; v += step) pts.push(`${xOfVal(v)},${yOf(peak * Math.exp(-0.5 * ((v - stats.mean) / stats.std) ** 2))}`)
    return pts.join(' ')
  })()
  const showFit = !!curve && !hidden?.has('fit')
  const fitPts = showFit && curve
    ? curve.x.map((v, i) => `${xOfVal(v)},${yOf(total * curve.step * (curve.pdf[i] ?? 0))}`).join(' ')
    : ''

  const specLine = (key: 'from' | 'to', label: string) => {
    const v = spec![key]
    if (!inside(v)) {
      // 越界：在边缘画标记 + 标签（标明方向）
      const atLow = v < min
      const x = atLow ? padL + 2 : width - padR - 2
      return (
        <g key={key}>
          <polygon
            points={atLow ? `${x},${padT + ih - 4} ${x},${padT + ih + 4} ${x - 7},${padT + ih}` : `${x},${padT + ih - 4} ${x},${padT + ih + 4} ${x + 7},${padT + ih}`}
            fill={PALETTE.red}
          />
          <text className="ax-105" x={x} y={padT + ih - 8} textAnchor={atLow ? 'start' : 'end'} fill={PALETTE.red}>
            {label} {v.toPrecision(digits)} {atLow ? '◀' : '▶'} 越界
          </text>
        </g>
      )
    }
    return (
      <g key={key} style={{ cursor: onSpecChange ? 'ew-resize' : 'default' }} onMouseDown={onSpecChange ? (e) => { e.stopPropagation(); setDrag(key) } : undefined}>
        <line x1={xOfVal(v)} x2={xOfVal(v)} y1={padT} y2={padT + ih} stroke={PALETTE.red} strokeWidth="1.2" strokeDasharray="4 3" />
        <rect x={xOfVal(v) - 3.5} y={padT - 9} width="7" height="9" fill={PALETTE.red} rx="1.5" />
        <text className="ax" x={xOfVal(v)} y={padT - 12} textAnchor="middle" fill={PALETTE.red}>{label} {v.toPrecision(digits)}</text>
      </g>
    )
  }

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="分布直方图"
        style={{ width: '100%', height, display: 'block' }}
        onMouseDown={onBrush ? (e) => {
          const p = svgLocal(e)
          if (p.x < padL || p.x > width - padR) return
          brushRef.current = p.x
          setBrush({ x0: p.x, x1: p.x })
        } : undefined}
        onMouseMove={(e) => {
          const p = svgLocal(e)
          if (brushRef.current != null) {
            setBrush({ x0: brushRef.current, x1: p.x })
            return
          }
          if (!drag || !onSpecChange || !spec) return
          const v = Number(valOfX(p.x).toFixed(digits))
          onSpecChange(drag === 'from' ? { from: v, to: spec.to } : { from: spec.from, to: v })
        }}
        onMouseUp={() => {
          setDrag(null)
          if (brushRef.current != null && brush) {
            const a = valOfX(Math.min(brush.x0, brush.x1))
            const b = valOfX(Math.max(brush.x0, brush.x1))
            if (Math.abs(brush.x1 - brush.x0) > 3) {
              onBrush?.({ from: Math.min(a, b), to: Math.max(a, b), count: raw ? countInRange(raw, a, b) : 0 })
            }
          }
          brushRef.current = null
          setBrush(null)
        }}
        onMouseLeave={() => { drag && setDrag(null); brushRef.current = null; setBrush(null); setTip(null) }}
      >
        {/* y 网格与刻度 */}
        {yTicks.map((c) => (
          <g key={`y${c}`}>
            <line x1={padL} x2={width - padR} y1={yOf(c)} y2={yOf(c)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={yOf(c) + 3} textAnchor="end">{Math.round(c).toLocaleString()}</text>
          </g>
        ))}
        {/* x 刻度（5 档，两端对齐避免溢出） */}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const v = min + (max - min) * t
          return (
            <text key={`x${t}`} className="ax" x={xOfVal(v)} y={height - 8} textAnchor={t === 0 ? 'start' : t === 1 ? 'end' : 'middle'}>
              {v.toPrecision(digits)}
            </text>
          )
        })}
        <text className="ax-105" x={padL} y={height - 20} fill={PALETTE.ink5}>{clamped ? '轴域已钳制（规格限越界）' : '值域含规格限'}</text>

        {brush ? (
          <rect
            x={Math.min(brush.x0, brush.x1)}
            y={padT}
            width={Math.max(1, Math.abs(brush.x1 - brush.x0))}
            height={ih}
            fill={PALETTE.primary}
            opacity="0.1"
            stroke={PALETTE.primary}
            strokeDasharray="3 3"
          />
        ) : null}
        {/* 柱（按轴域等比定位） */}
        {counts.map((c, i) => {
          const from = edges[i]
          const to = edges[i + 1]
          const x0 = xOfVal(from)
          const x1 = xOfVal(to)
          const inSpec = !spec || (from >= spec.from && to <= spec.to)
          return (
            <rect
              key={i}
              x={x0 + 0.4}
              y={yOf(c)}
              width={Math.max(0.6, x1 - x0 - 0.8)}
              height={padT + ih - yOf(c)}
              fill={inSpec ? PALETTE.primary : PALETTE.amber}
              opacity={spec && !inSpec ? 0.6 : 0.85}
              style={{ cursor: onPick ? 'pointer' : 'default' }}
              onClick={onPick ? () => onPick({ from, to, count: c }) : undefined}
              onMouseEnter={(e) => {
                const p = svgLocal(e)
                setTip({
                  x: p.x,
                  y: p.y,
                  title: `[${from.toPrecision(digits)} , ${to.toPrecision(digits)})`,
                  rows: [
                    { label: '数量', value: `${c}` },
                    { label: '占比', value: `${((c / total) * 100).toFixed(1)}%` },
                  ],
                })
              }}
              onMouseLeave={() => setTip(null)}
            />
          )
        })}

        {(overlays ?? []).map((ov) => {
          const pts: string[] = []
          ov.counts.forEach((c, i) => {
            const x0 = xOfVal(ov.edges[i])
            const x1 = xOfVal(ov.edges[i + 1])
            const y = yOf(c)
            pts.push(`${x0},${y}`, `${x1},${y}`)
          })
          return <polyline key={ov.label} points={pts.join(' ')} fill="none" stroke={ov.color ?? PALETTE.ink5} strokeWidth="1.2" opacity="0.9" />
        })}
        {showNormal && normalPts ? <polyline points={normalPts} fill="none" stroke={PALETTE.violet} strokeWidth="1.3" /> : null}
        {fitPts ? <polyline points={fitPts} fill="none" stroke="#0E7490" strokeWidth="1.4" /> : null}
        {showSpec ? <>{specLine('from', 'LSL')}{specLine('to', 'USL')}</> : null}

        {dpat.filter((d) => !hidden?.has(`dpat:${d.label}`)).map((d) =>
          inside(d.at) ? (
            <g key={d.label}>
              <line x1={xOfVal(d.at)} x2={xOfVal(d.at)} y1={padT} y2={padT + ih} stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="2 3" />
              <text className="ax" x={xOfVal(d.at)} y={padT + 10} textAnchor="middle" fill={PALETTE.amber}>{d.label}</text>
            </g>
          ) : null,
        )}

        {stats ? (
          <text className="ax-105" x={padL} y={padT + 11} fill={PALETTE.ink4}>
            μ {stats.mean.toPrecision(digits)} · σ {stats.std.toPrecision(digits)} · n {total.toLocaleString()}
          </text>
        ) : null}

        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
