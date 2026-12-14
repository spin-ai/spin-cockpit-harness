import { useMemo, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize, useRafCallback } from './frame'
import type { TipState } from './frame'

export interface TraceChannel {
  name: string
  values: number[]
  color: string
}

type ChannelStat = { mean: number; lo: number; hi: number }

/**
 * 多通道机台 trace（FDC）：
 * - 每个通道独立泳道 / 独立 Y 轴（μ ± 3σ），避免三种单位共用一根轴；
 * - 共享时间轴与漂移段高亮；
 * - 悬停十字线 + 各通道原值 tooltip；点击采样点。
 * 需要跨通道对比时，使用归一化 z-score 视图，而不是把原始值硬叠在一起。
 */
export function TraceChart({
  channels,
  driftRange = [0.65, 0.8],
  labels,
  width: widthProp,
  height = 260,
  onPick,
  onHover,
  onBrush,
  normalize = false,
}: {
  channels: TraceChannel[]
  driftRange?: [number, number]
  labels?: string[]
  width?: number
  height?: number
  onPick?: (index: number) => void
  onHover?: (index: number | null) => void
  /** 拖拽刷选时间区间（原始采样索引） */
  onBrush?: (range: [number, number]) => void
  /** 归一化 z 视图：各通道 (v-μ)/σ 叠加到同一 [-3,3] 轴 */
  normalize?: boolean
}) {
  const width = useChartSize(widthProp, 512)
  const [tip, setTip] = useState<TipState | null>(null)
  const [cross, setCross] = useState<number | null>(null)
  const [brush, setBrush] = useState<[number, number] | null>(null)
  const brushStart = useRef<number | null>(null)
  const lastHover = useRef<number | null>(null)
  const n = useMemo(() => Math.max(...channels.map((c) => c.values.length), 0), [channels])
  const padL = 66
  const padR = 48
  const padT = 10
  const padB = 24
  const iw = width - padL - padR
  const ih = height - padT - padB
  const laneH = ih / channels.length

  const stats: ChannelStat[] = useMemo(() => channels.map((c) => {
    const vals = c.values.filter((v) => Number.isFinite(v))
    const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0
    const sd = vals.length > 1 ? Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (vals.length - 1)) : 0
    const lo = sd > 0 ? mean - 3 * sd : Math.min(...vals)
    const hi = sd > 0 ? mean + 3 * sd : Math.max(...vals)
    return { mean, lo, hi: hi > lo ? hi : lo + 1 }
  }), [channels])

  const xOf = (i: number) => padL + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw)
  const yOf = (v: number, k: number) => {
    const s = stats[k]
    const t = (v - s.lo) / (s.hi - s.lo)
    return padT + k * laneH + laneH * 0.9 - Math.max(0, Math.min(1, t)) * laneH * 0.8
  }
  /** z 视图：各通道标准化后共用一根 [-3,3] 轴 */
  const zOf = (v: number, k: number) => {
    const s = stats[k]
    const z = s.hi > s.lo ? (v - s.mean) / ((s.hi - s.lo) / 6) : 0
    return padT + ih / 2 - (Math.max(-3, Math.min(3, z)) / 3) * (ih / 2)
  }
  const idxFromEvent = (e: { clientX: number; clientY: number; currentTarget: EventTarget & Element }) => {
    const p = svgLocal(e)
    return Math.max(0, Math.min(n - 1, Math.round(((p.x - padL) / iw) * (n - 1))))
  }
  const scheduleMove = useRafCallback((e: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const i = idxFromEvent(e)
    setCross(i)
    if (lastHover.current !== i) {
      lastHover.current = i
      onHover?.(i)
    }
    const p = svgLocal(e)
    setTip({
      x: p.x,
      y: p.y,
      title: labels?.[i] ?? `#${i + 1}`,
      rows: channels.map((c, k) => {
        const raw = c.values[i]
        if (raw == null) return { label: c.name, value: '—', color: c.color }
        if (!normalize) return { label: c.name, value: raw.toPrecision(5), color: c.color }
        const st = stats[k]
        const span = (st.hi - st.lo) / 6
        const z = span > 0 ? (raw - st.mean) / span : 0
        return { label: c.name, value: `${z.toFixed(2)}σ (${raw.toPrecision(4)})`, color: c.color }
      }),
    })
  })
  const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toPrecision(3))
  const [d0, d1] = driftRange

  if (!channels.length || !channels[0]?.values.length) return <div className="cf-empty">暂无 trace 数据</div>

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="FDC trace 曲线（每通道独立轴）"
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
        onMouseMove={(e) => {
          if (brushStart.current != null) {
            setBrush([brushStart.current, idxFromEvent(e)])
            return
          }
          scheduleMove({ clientX: e.clientX, clientY: e.clientY, currentTarget: e.currentTarget })
        }}
        onMouseLeave={() => { setTip(null); setCross(null); lastHover.current = null; brushStart.current = null; setBrush(null); onHover?.(null) }}
        onClick={(e) => onPick?.(idxFromEvent(e))}
      >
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
        {/* 漂移段：跨所有泳道 */}
        <rect x={padL + iw * d0} y={padT} width={iw * Math.max(0, d1 - d0)} height={ih} fill={PALETTE.red} opacity="0.06" />
        <text className="ax" x={padL + iw * ((d0 + d1) / 2)} y={padT + 9} textAnchor="middle" fill={PALETTE.red}>漂移段</text>

        {normalize ? (
          <>
            {[-3, 0, 3].map((z) => (
              <g key={`z${z}`}>
                <line x1={padL} x2={padL + iw} y1={padT + ih / 2 - (z / 3) * (ih / 2)} y2={padT + ih / 2 - (z / 3) * (ih / 2)} stroke={z === 0 ? PALETTE.axis : PALETTE.grid} strokeWidth="1" strokeDasharray={z === 0 ? '4 3' : undefined} />
                <text className="ax" x={padL - 6} y={padT + ih / 2 - (z / 3) * (ih / 2) + 3} textAnchor="end">{z > 0 ? `+${z}σ` : `${z}σ`}</text>
              </g>
            ))}
            {channels.map((c, k) => (
              <polyline
                key={`zline-${c.name}`}
                points={c.values.map((v, i) => `${xOf(i)},${zOf(v, k)}`).join(' ')}
                fill="none"
                stroke={c.color}
                strokeWidth="1.15"
                opacity="0.9"
              />
            ))}
            {channels.map((c, k) => (
              <text key={`zlabel-${c.name}`} className="ax-105" x={padL + 4} y={padT + 10 + k * 11} fill={c.color}>{c.name}</text>
            ))}
          </>
        ) : channels.map((c, k) => {
          const s = stats[k]
          const top = padT + k * laneH
          return (
            <g key={c.name}>
              <rect x={padL} y={top + laneH * 0.04} width={iw} height={laneH * 0.92} fill={k % 2 ? 'transparent' : 'rgba(241,245,249,.55)'} />
              <line x1={padL} x2={padL + iw} y1={padT + (k + 1) * laneH} y2={padT + (k + 1) * laneH} stroke={PALETTE.grid} strokeWidth="1" />
              <line x1={padL} x2={padL + iw} y1={yOf(s.mean, k)} y2={yOf(s.mean, k)} stroke={PALETTE.axis} strokeWidth="1" strokeDasharray="4 3" />
              <text className="ax-105" x={padL - 6} y={top + laneH / 2 + 3} textAnchor="end" fill={c.color}>{c.name}</text>
              <text className="ax" x={width - padR + 6} y={yOf(s.hi, k) + 3} fill={PALETTE.ink5}>{fmt(s.hi)}</text>
              <text className="ax" x={width - padR + 6} y={yOf(s.lo, k) + 3} fill={PALETTE.ink5}>{fmt(s.lo)}</text>
              <polyline
                points={c.values.map((v, i) => `${xOf(i)},${yOf(v, k)}`).join(' ')}
                fill="none"
                stroke={c.color}
                strokeWidth="1.15"
              />
            </g>
          )
        })}

        {cross != null ? <line x1={xOf(cross)} x2={xOf(cross)} y1={padT} y2={padT + ih} stroke={PALETTE.ink5} strokeWidth="1" strokeDasharray="3 3" /> : null}
        <line x1={padL} x2={padL} y1={padT} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
        <line x1={padL} x2={padL + iw} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
        {(labels ?? []).map((l, i) => {
          const step = Math.max(1, Math.ceil(labels!.length / 5))
          if (i % step !== 0 && i !== labels!.length - 1) return null
          return <text key={`${l}-${i}`} className="ax" x={xOf(i)} y={height - 6} textAnchor={i === 0 ? 'start' : i === labels!.length - 1 ? 'end' : 'middle'}>{l}</text>
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
