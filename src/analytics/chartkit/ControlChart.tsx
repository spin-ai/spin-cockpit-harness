import { useRef, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export interface ControlRule {
  at: number
  label: string
}

const f3 = (v: number | null | undefined) => (v == null ? '' : String(Number(v.toFixed(3))))

/** 单层控制图：中心线 / UCL / LCL / 越界点 / 判异规则段 / 悬停 tooltip。 */
export function ControlChart({
  series,
  labels,
  center,
  ucl,
  lcl,
  rules = [],
  color = PALETTE.primary,
  height = 168,
  width: widthProp,
  valueFormat = (v: number) => f3(v),
  onPick,
  phases,
  onBrush,
}: {
  series: number[]
  labels?: string[]
  center: number
  ucl?: number | null
  lcl?: number | null
  rules?: ControlRule[]
  color?: string
  height?: number
  width?: number
  valueFormat?: (v: number) => string
  onPick?: (index: number, value: number) => void
  /** 阶段分层（按索引区间着色，如换料/换机台） */
  phases?: { from: number; to: number; label?: string; color?: string }[]
  /** 拖拽刷选索引区间 */
  onBrush?: (range: [number, number]) => void
}) {
  const width = useChartSize(widthProp, 520)
  const [tip, setTip] = useState<TipState | null>(null)
  const [cross, setCross] = useState<number | null>(null)
  const [brush, setBrush] = useState<[number, number] | null>(null)
  const brushStart = useRef<number | null>(null)
  if (!series.length) return <div className="cf-empty">暂无控制图数据</div>
  const n = series.length
  const lo = Math.min(...series, lcl ?? Infinity, center)
  const hi = Math.max(...series, ucl ?? -Infinity, center)
  const pad = (hi - lo) * 0.12 || 0.01
  const yMin = lo - pad
  const yMax = hi + pad
  const padL = 50
  const padR = 14
  const padT = 12
  const padB = 20
  const iw = width - padL - padR
  const ih = height - padT - padB
  const xOf = (i: number) => padL + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw)
  const yOf = (v: number) => padT + ih - ((v - yMin) / (yMax - yMin)) * ih
  const outOfControl = (v: number) => (ucl != null && v > ucl) || (lcl != null && v < lcl)
  const ruleAt = new Map(rules.map((r) => [r.at, r.label]))
  const ticks = [yMax, center, yMin]
  const idxFromEvent = (e: { clientX: number; clientY: number; currentTarget: EventTarget & Element }) => {
    const p = svgLocal(e)
    return Math.max(0, Math.min(n - 1, Math.round(((p.x - padL) / iw) * (n - 1))))
  }
  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="控制图"
        style={{ width: '100%', height, display: 'block', cursor: onPick ? 'crosshair' : 'default' }}
        onMouseDown={onBrush ? (e) => {
          brushStart.current = idxFromEvent(e)
          setBrush([brushStart.current, brushStart.current])
        } : undefined}
        onMouseUp={() => {
          if (brushStart.current != null && brush) {
            const [a, b] = brush
            if (Math.abs(a - b) >= 1) onBrush?.([Math.min(a, b), Math.max(a, b)])
          }
          brushStart.current = null
          setBrush(null)
        }}
        onMouseLeave={() => { setTip(null); setCross(null); brushStart.current = null; setBrush(null) }}
        onMouseMove={(e) => {
          const i = idxFromEvent(e)
          if (brushStart.current != null) {
            setBrush([brushStart.current, i])
            return
          }
          const p = svgLocal(e)
          const v = series[i]
          setCross(i)
          setTip({
            x: p.x, y: p.y, title: labels?.[i] ?? `#${i + 1}`,
            rows: [
              { label: '值', value: valueFormat(v), color: outOfControl(v) ? PALETTE.red : color },
              { label: 'CL', value: valueFormat(center) },
              ...(ucl != null ? [{ label: 'UCL', value: valueFormat(ucl), color: PALETTE.red }] : []),
              ...(lcl != null ? [{ label: 'LCL', value: valueFormat(lcl), color: PALETTE.red }] : []),
              ...(ruleAt.has(i) ? [{ label: '规则', value: ruleAt.get(i)!, color: PALETTE.amber }] : []),
            ],
          })
        }}
        onClick={(e) => onPick?.(idxFromEvent(e), series[idxFromEvent(e)])}
      >
        {ticks.map((t, i) => (
          <g key={`${t}-${i}`}>
            <line x1={padL} x2={width - padR} y1={yOf(t)} y2={yOf(t)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={yOf(t) + 3} textAnchor="end">{valueFormat(t)}</text>
          </g>
        ))}
        {ucl != null ? <line x1={padL} x2={width - padR} y1={yOf(ucl)} y2={yOf(ucl)} stroke={PALETTE.red} strokeWidth="1" strokeDasharray="4 3" /> : null}
        {lcl != null ? <line x1={padL} x2={width - padR} y1={yOf(lcl)} y2={yOf(lcl)} stroke={PALETTE.red} strokeWidth="1" strokeDasharray="4 3" /> : null}
        <line x1={padL} x2={width - padR} y1={yOf(center)} y2={yOf(center)} stroke={color} strokeWidth="1.2" />
        {rules.map((r) => (
          <g key={`${r.at}-${r.label}`}>
            <rect x={xOf(r.at) - 1.5} y={padT} width="3" height={ih} fill={PALETTE.amber} opacity="0.15" />
            <text className="ax" x={xOf(r.at) + 4} y={padT + 9} fill={PALETTE.amber}>{r.label}</text>
          </g>
        ))}
        <polyline points={series.map((v, i) => `${xOf(i)},${yOf(v)}`).join(' ')} fill="none" stroke={color} strokeWidth="1.35" />
        {(phases ?? []).map((ph) => (
          <rect
            key={`${ph.from}-${ph.to}-${ph.label ?? ''}`}
            x={xOf(Math.max(0, ph.from))}
            y={padT}
            width={Math.max(1, xOf(Math.min(n - 1, ph.to)) - xOf(Math.max(0, ph.from)))}
            height={ih}
            fill={ph.color ?? PALETTE.amber}
            opacity="0.08"
            pointerEvents="none"
          />
        ))}
        {brush ? (
          <rect
            x={xOf(Math.min(brush[0], brush[1]))}
            y={padT}
            width={Math.max(1, xOf(Math.max(brush[0], brush[1])) - xOf(Math.min(brush[0], brush[1])))}
            height={ih}
            fill={PALETTE.primary}
            opacity="0.1"
            pointerEvents="none"
          />
        ) : null}
        {series.map((v, i) => {
          const out = outOfControl(v)
          return <circle key={i} cx={xOf(i)} cy={yOf(v)} r={out ? 3.4 : 1.9} fill={out ? PALETTE.red : color} stroke={out ? '#7F1D1D' : 'none'} strokeWidth={out ? 0.8 : 0} />
        })}
        {cross != null ? <line x1={xOf(cross)} x2={xOf(cross)} y1={padT} y2={padT + ih} stroke={PALETTE.ink5} strokeWidth="1" strokeDasharray="3 3" /> : null}
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
        {(labels ?? []).map((l, i) => {
          if (n > 12 && i % Math.ceil(n / 6) !== 0 && i !== n - 1) return null
          return <text key={`${l}-${i}`} className="ax" x={xOf(i)} y={height - 5} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{l}</text>
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}

export interface XBarRData {
  points: number[]
  ranges: number[]
  /** 可选 T²（多变量 Hotelling）与 UCL */
  t2?: number[]
  t2_ucl?: number | null
  xbar: number
  rbar: number
  ucl: number | null
  lcl: number | null
  ucl_r: number | null
  lcl_r: number | null
  subgroupSize?: number
  rules: ControlRule[]
  labels?: string[]
}

/** XBar-R 双层控制图：子组均值 + 极差 R。 */
export function XBarRChart({ width, data }: { width?: number; data: XBarRData | null }) {
  if (!data || !data.points.length) return <div className="cf-empty">暂无 XBar-R 数据</div>
  return (
    <div className="ck-control-stack">
      <div className="ck-control-label">X̄ 子组均值</div>
      <ControlChart
        width={width}
        series={data.points}
        labels={data.labels}
        center={data.xbar}
        ucl={data.ucl}
        lcl={data.lcl}
        rules={data.rules}
        height={150}
      />
      {data.ranges.length ? (
        <>
          <div className="ck-control-label">R 极差</div>
          <ControlChart
            width={width}
            series={data.ranges}
            labels={data.labels}
            center={data.rbar}
            ucl={data.ucl_r}
            lcl={data.lcl_r}
            height={96}
          />
        </>
      ) : null}
      {data.t2?.length ? (
        <>
          <div className="ck-control-label">T² · Hotelling（多变量）</div>
          <ControlChart
            width={width}
            series={data.t2}
            labels={data.labels}
            center={data.t2.length ? data.t2.reduce((a, b) => a + b, 0) / data.t2.length : 0}
            ucl={data.t2_ucl ?? null}
            height={92}
            color={PALETTE.violet}
          />
        </>
      ) : null}
      <div className="legend-row">
        <span className="legend"><i className="sw line" style={{ background: PALETTE.red }} />UCL / LCL</span>
        <span className="legend"><i className="sw line" style={{ background: PALETTE.primary }} />中心线</span>
        <span className="legend" style={{ color: PALETTE.ink5 }}>子组 n={data.subgroupSize ?? data.points.length}</span>
      </div>
    </div>
  )
}
