import { useEffect, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

/** Shmoo 图（Vdd × Freq）：0=通过 1=临界 2=失效；悬停看工作点；点击取栅格。 */
export function ShmooChart({
  grid,
  vdd,
  freq,
  onPick,
  onHover,
  zoom,
  onZoom,
  height = 210,
  width: widthProp,
}: {
  /** grid[row][col]：row 对应 freq（自上而下由高到低），col 对应 vdd（自左向右由低到高） */
  grid: number[][]
  vdd: number[]
  freq: number[]
  onPick?: (i: number, j: number, v: number) => void
  /** 悬停工作点：{ vdd, freq, state }；离开为 null */
  onHover?: (cell: { vdd: number; freq: number; state: number } | null) => void
  /** 拖拽框选工作区：返回 Vdd / Freq 区间（含端点） */
  onBrush?: (range: { vdd: [number, number]; freq: [number, number] }) => void
  /** 受控缩放（1=适配） */
  zoom?: number
  onZoom?: (k: number) => void
  height?: number
  width?: number
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const [box] = useState<{ c0: number; r0: number; c1: number; r1: number } | null>(null)
  const [innerZoom, setInnerZoom] = useState(1)
  const k = Math.max(1, Math.min(8, zoom ?? innerZoom))
  const svgRef = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const next = Math.max(1, Math.min(8, k * (e.deltaY < 0 ? 1.2 : 1 / 1.2)))
      if (zoom == null) setInnerZoom(next)
      onZoom?.(next)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [k, zoom, onZoom])
  const width = useChartSize(widthProp, 460)
  if (!grid.length || !grid[0]?.length) return <div className="cf-empty">暂无 Shmoo 数据</div>
  const rows = grid.length
  const cols = grid[0].length
  const padL = 46
  const padR = 12
  const padT = 12
  const padB = 28
  const iw = width - padL - padR
  const ih = height - padT - padB
  const cw = iw / cols
  const ch = ih / rows
  const COLORS = [PALETTE.green, PALETTE.amber, PALETTE.red]
  const LABEL = ['通过', '临界', '失效']
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Shmoo" style={{ width: '100%', height, display: 'block' }}>
        {box ? (
          <rect
            x={padL + Math.min(box.c0, box.c1) * cw}
            y={padT + Math.min(box.r0, box.r1) * ch}
            width={Math.max(1, (Math.abs(box.c1 - box.c0) + 1) * cw)}
            height={Math.max(1, (Math.abs(box.r1 - box.r0) + 1) * ch)}
            fill={PALETTE.primary}
            opacity="0.12"
            stroke={PALETTE.primary}
            strokeDasharray="3 2"
            pointerEvents="none"
          />
        ) : null}
        {grid.map((row, i) =>
          row.map((v, j) => (
            <rect
              key={`${i}-${j}`}
              x={padL + j * cw} y={padT + i * ch}
              width={cw - 0.6} height={ch - 0.6}
              fill={COLORS[v] ?? PALETTE.axis}
              opacity="0.82"
              style={{ cursor: onPick ? 'pointer' : 'default' }}
              onClick={onPick ? () => onPick(i, j, v) : undefined}
              onMouseEnter={(e) => {
                onHover?.({ vdd: vdd[j], freq: freq[i], state: v })
                const p = svgLocal(e)
                setTip({
                  x: p.x, y: p.y,
                  title: `Vdd ${vdd[j]?.toFixed(3)}V · ${freq[i]}MHz`,
                  rows: [{ label: '结果', value: LABEL[v] ?? '—', color: COLORS[v] }],
                })
              }}
              onMouseLeave={() => { setTip(null); onHover?.(null) }}
            />
          )),
        )}
        {freq.map((f, i) =>
          i % Math.ceil(rows / 6) === 0 ? (
            <text key={`f${f}`} className="ax" x={padL - 4} y={padT + i * ch + ch / 2 + 3} textAnchor="end">{f}</text>
          ) : null,
        )}
        {vdd.map((v, j) =>
          j % Math.ceil(cols / 8) === 0 ? (
            <text key={`v${v}`} className="ax" x={padL + j * cw + cw / 2} y={padT + ih + 14} textAnchor="middle">{v.toFixed(2)}</text>
          ) : null,
        )}
        <text className="ax-105" x={padL} y={padT + ih + 26} fill={PALETTE.ink4}>Vdd (V) →</text>
        <text className="ax-105" x={2} y={padT + ih / 2} fill={PALETTE.ink4} transform={`rotate(-90 10 ${padT + ih / 2})`}>Freq (MHz)</text>
      </svg>
      <ChartTooltip tip={tip} />
      <div className="legend-row">
        {LABEL.map((l, i) => (
          <span className="legend" key={l}><i className="sw" style={{ background: COLORS[i] }} />{l}</span>
        ))}
      </div>
    </div>
  )
}
