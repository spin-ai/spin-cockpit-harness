import { useId, useMemo, useRef, useState } from 'react'
import { PALETTE } from './frame'
import { dedupeCells, seqColor, waferBounds } from './wafer'
import { binColor } from './theme'
import type { WaferCell } from './wafer'

export interface TrellisItem {
  label: string
  cells: WaferCell[]
  n: number
  note?: string
  /** 晶圆缺口方向（度，0°=+x）；有值时在边界画 V 形 notch */
  notch_deg?: number | null
}

/** Trellis 小倍数：多片并列对比，共享同一色阶（色阶可比）。 */
export function WaferTrellis({
  items,
  active,
  onPick,
  colorMode = 'bin',
  scale,
  size = 66,
  hidden,
  sortBy = 'label',
  onHover,
  hover,
  onBrush,
  zoom,
}: {
  items: TrellisItem[]
  active?: string
  onPick?: (label: string) => void
  colorMode?: 'bin' | 'param'
  scale?: { min: number; max: number }
  size?: number
  hidden?: Set<string>
  /** 排序：label（默认）/ yield（良率低的在前，便于先看差片） */
  sortBy?: 'label' | 'yield'
  onHover?: (label: string | null) => void
  /** 外部悬停 Bin（与主图联动）：其余 Bin 淡化 */
  hover?: string | null
  /** 在某个小图上框选 die（返回该片被选中的 cell） */
  onBrush?: (cells: WaferCell[], wafer: string) => void
  /** 受控缩放（与主图/ Diff 共享） */
  zoom?: number
}) {
  const uid = useId()
  const k = Math.max(1, Math.min(8, zoom ?? 1))
  const [sel, setSel] = useState<{ label: string; x0: number; y0: number; x1: number; y1: number } | null>(null)
  const dragRef = useRef<{ label: string; x: number; y: number } | null>(null)

  const localPoint = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = e.currentTarget
    const pt = svg.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const m = svg.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const p = pt.matrixTransform(m.inverse())
    return { x: p.x, y: p.y }
  }
  const { lo, span } = useMemo(() => {
    /* 一次遍历求极值；大 die 数组避免 Math.min(...arr) 的参数上限问题。 */
    let vLo = Infinity
    let vHi = -Infinity
    let counted = 0
    for (const it of items) {
      for (const c of it.cells) {
        const v = c.value
        if (typeof v !== 'number' || !Number.isFinite(v)) continue
        if (v < vLo) vLo = v
        if (v > vHi) vHi = v
        counted += 1
      }
    }
    const lo = scale?.min ?? (counted ? vLo : 0)
    const hi = scale?.max ?? (counted ? vHi : 1)
    return { lo, span: hi - lo || 1 }
  }, [items, scale])

  /* 几何/裁剪/去重只在 items 变化时计算一次；active/hover 不触发重算。 */
  const prepared = useMemo(() => items.map((it, idx) => {
    const pass = it.cells.filter((c) => c.bin === 1).length
    const y = it.cells.length ? (pass / it.cells.length) * 100 : 0
    const n = Math.max(1, it.n)
    const bounds = waferBounds(it.cells, n)
    const ccx = bounds.ccx
    const ccy = bounds.ccy
    const R = Math.max(1, bounds.R)
    const pad = 0.15
    const clipId = `${uid}-${idx}`
    const inWafer = (c: WaferCell) => {
      const dx = c.cx + 0.5 - ccx
      const dy = c.cy + 0.5 - ccy
      return dx * dx + dy * dy <= R * R + 1e-6
    }
    const cells = dedupeCells(it.cells.filter(inWafer))
    return { it, idx, pass, y, ccx, ccy, R, pad, clipId, cells }
  }), [items, uid])

  if (!items.length) return <div className="cf-empty">暂无晶圆</div>
  const ordered = sortBy === 'yield'
    ? [...prepared].sort((a, b) => a.y - b.y || a.it.label.localeCompare(b.it.label, 'zh-CN', { numeric: true }))
    : prepared

  return (
    <div className="wafer-trellis">
      {ordered.map(({ it, y, ccx, ccy, R, pad, clipId, cells }) => (
        <div
          key={it.label}
          className={`wt-item${active === it.label ? ' on' : ''}`}
          onClick={() => onPick?.(it.label)}
          onMouseEnter={() => onHover?.(it.label)}
          onMouseLeave={() => onHover?.(null)}
          title={`${it.label} · ${it.cells.length} die · 良率 ${y.toFixed(2)}%`}
        >
          <svg
            viewBox={`${ccx - (R + pad) / k} ${ccy - (R + pad) / k} ${2 * (R + pad) / k} ${2 * (R + pad) / k}`}
            width={size}
            height={size}
            role="img"
            aria-label={it.label}
            style={onBrush ? { cursor: 'crosshair' } : undefined}
            onMouseDown={onBrush ? (e) => {
              if (e.button !== 0) return
              const p = localPoint(e)
              dragRef.current = { label: it.label, x: p.x, y: p.y }
              setSel({ label: it.label, x0: p.x, y0: p.y, x1: p.x, y1: p.y })
            } : undefined}
            onMouseMove={onBrush ? (e) => {
              const d = dragRef.current
              if (!d || d.label !== it.label) return
              const p = localPoint(e)
              setSel({ label: it.label, x0: d.x, y0: d.y, x1: p.x, y1: p.y })
            } : undefined}
            onMouseUp={onBrush ? (e) => {
              const d = dragRef.current
              dragRef.current = null
              if (!d || !sel || sel.label !== it.label) { setSel(null); return }
              const p = localPoint(e)
              const x0 = Math.min(d.x, p.x)
              const x1 = Math.max(d.x, p.x)
              const y0 = Math.min(d.y, p.y)
              const y1 = Math.max(d.y, p.y)
              const picked = cells.filter((c) => c.cx + 0.5 >= x0 && c.cx + 0.5 <= x1 && c.cy + 0.5 >= y0 && c.cy + 0.5 <= y1)
              if (picked.length) onBrush?.(picked, it.label)
              setSel(null)
            } : undefined}
            onMouseLeave={() => { dragRef.current = null; setSel(null) }}
          >
            <defs>
              <clipPath id={clipId}>
                <circle cx={ccx} cy={ccy} r={R} />
              </clipPath>
            </defs>
            <circle cx={ccx} cy={ccy} r={R} fill="#FFFFFF" />
            <g clipPath={`url(#${clipId})`}>
              {cells.map((c) => {
                const hd = hidden?.has(`Bin${c.bin}`)
                const name = `Bin${c.bin}`
                const dimmed = hover != null && hover !== name
                const fill = hd
                  ? 'transparent'
                  : colorMode === 'param' && typeof c.value === 'number'
                    ? seqColor((c.value - lo) / span)
                    : binColor(c.bin)
                return (
                  <rect
                    key={`${c.cx}-${c.cy}`}
                    x={c.cx + 0.06}
                    y={c.cy + 0.06}
                    width={0.88}
                    height={0.88}
                    fill={fill}
                    opacity={dimmed ? 0.18 : 1}
                  />
                )
              })}
            </g>
            {sel && sel.label === it.label ? (
              <rect
                x={Math.min(sel.x0, sel.x1)}
                y={Math.min(sel.y0, sel.y1)}
                width={Math.max(0.5, Math.abs(sel.x1 - sel.x0))}
                height={Math.max(0.5, Math.abs(sel.y1 - sel.y0))}
                fill={PALETTE.primary}
                opacity="0.12"
                stroke={PALETTE.primary}
                strokeDasharray="1 1"
                pointerEvents="none"
              />
            ) : null}
            <circle cx={ccx} cy={ccy} r={R} fill="none" stroke={PALETTE.axis} strokeWidth="0.3" pointerEvents="none" />
            {it.notch_deg != null ? (() => {
              const rad = (it.notch_deg * Math.PI) / 180
              const ox = Math.cos(rad), oy = Math.sin(rad)
              const tx = -oy, ty = ox
              const px = ccx + R * ox, py = ccy + R * oy
              const half = Math.max(0.5, R * 0.12)
              const depth = Math.max(0.7, R * 0.17)
              return (
                <path
                  d={`M${px + tx * half} ${py + ty * half} L${px - ox * depth} ${py - oy * depth} L${px - tx * half} ${py - ty * half}`}
                  fill="none" stroke={PALETTE.ink4} strokeWidth="0.4" strokeLinejoin="round" strokeLinecap="round" pointerEvents="none"
                />
              )
            })() : null}
          </svg>
          <div className="wt-label">{it.label}</div>
          <div className={`wt-yield${y < 80 ? ' bad' : ''}`}>{y.toFixed(1)}%</div>
        </div>
      ))}
    </div>
  )
}
