import { useEffect, useId, useRef, useState } from 'react'
import { waferBounds } from './wafer'
import type { WaferCell } from './wafer'

/** 差异位图：A/B 两套位图逐格比较，新增失效红 / 消失失效绿 / 共有灰（DE-FBM Compare Mode）。 */
export function WaferDiffMap({
  a,
  b,
  n = 27,
  size = 300,
  hover,
  onHover,
  onBrush,
  zoom,
  onZoom,
}: {
  a: WaferCell[]
  b: WaferCell[]
  /** 空数据时的回退网格（通常传后端返回的 n） */
  n?: number
  size?: number
  /** 外部悬停单元格（key: `cx,cy`），与主图/其它 Compare 视图联动 */
  hover?: string | null
  onHover?: (cell: { cx: number; cy: number; kind: 'both' | 'new' | 'gone' } | null) => void
  /** 框选差异单元格（矩形区域内的 cell） */
  onBrush?: (cells: { cx: number; cy: number; kind: 'both' | 'new' | 'gone' }[]) => void
  /** 受控缩放倍率（1=适配；与主图 Compare 同步时传同一个值） */
  zoom?: number
  onZoom?: (k: number) => void
}) {
  const uid = useId()
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const dragRef = useRef<{ x: number; y: number } | null>(null)
  const [innerZoom, setInnerZoom] = useState(1)
  const svgRef = useRef<SVGSVGElement>(null)
  const k = Math.max(1, Math.min(8, zoom ?? innerZoom))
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

  const applyZoom = (next: number) => {
    const v = Math.max(1, Math.min(8, next))
    if (zoom == null) setInnerZoom(v)
    onZoom?.(v)
  }
  const key = (c: WaferCell) => `${c.cx},${c.cy}`
  const A = new Set(a.map(key))
  const B = new Set(b.map(key))
  const grid = new Map<string, 'both' | 'new' | 'gone'>()
  for (const k of A) grid.set(k, B.has(k) ? 'both' : 'gone')
  for (const k of B) if (!A.has(k)) grid.set(k, 'new')

  const items = [...grid.entries()].map(([k, kind]) => {
    const [cx, cy] = k.split(',').map(Number)
    return { cx, cy, kind }
  })
  if (!items.length) return <div className="cf-empty">无差异数据</div>

  const bounds = waferBounds(items, n)
  const step = size / (2 * bounds.R)
  const cx0 = bounds.ccx * step
  const cy0 = bounds.ccy * step
  const rB = bounds.R * step
  const xOf = (i: number) => (i + 0.5) * step
  const yOf = (i: number) => (i + 0.5) * step
  const color = { both: 'var(--ink-5)', new: 'var(--state-up)', gone: 'var(--state-down)' } as const
  const counts = {
    new: items.filter((i) => i.kind === 'new').length,
    gone: items.filter((i) => i.kind === 'gone').length,
    both: items.filter((i) => i.kind === 'both').length,
  }
  const clipId = `${uid}-diff`

  return (
    <div>
      <div className="chart" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <svg
          ref={svgRef}
          viewBox={`${cx0 - rB / k - 1} ${cy0 - rB / k - 1} ${2 * (rB / k + 1)} ${2 * (rB / k + 1)}`}
          role="img"
          aria-label="Wafer Diff Map"
          style={{ width: '100%', maxWidth: size, cursor: onBrush ? 'crosshair' : 'default' }}
          onMouseDown={onBrush ? (e) => {
            const svg = e.currentTarget
            const r = svg.getBoundingClientRect()
            const vb = svg.viewBox.baseVal
            const p = { x: vb.x + ((e.clientX - r.left) / r.width) * vb.width, y: vb.y + ((e.clientY - r.top) / r.height) * vb.height }
            dragRef.current = p
            setBox({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
          } : undefined}
          onMouseMove={onBrush ? (e) => {
            const d = dragRef.current
            if (!d) return
            const svg = e.currentTarget
            const r = svg.getBoundingClientRect()
            const vb = svg.viewBox.baseVal
            const x = vb.x + ((e.clientX - r.left) / r.width) * vb.width
            const y = vb.y + ((e.clientY - r.top) / r.height) * vb.height
            setBox({ x0: d.x, y0: d.y, x1: x, y1: y })
          } : undefined}
          onMouseUp={onBrush ? () => {
            if (box) {
              const bx0 = Math.min(box.x0, box.x1)
              const bx1 = Math.max(box.x0, box.x1)
              const by0 = Math.min(box.y0, box.y1)
              const by1 = Math.max(box.y0, box.y1)
              const hit = items.filter((it) => {
                const px = xOf(it.cx)
                const py = yOf(it.cy)
                return px >= bx0 && px <= bx1 && py >= by0 && py <= by1
              })
              if (hit.length) onBrush?.(hit)
            }
            dragRef.current = null
            setBox(null)
          } : undefined}
          onMouseLeave={() => { dragRef.current = null; setBox(null) }}
          onDoubleClick={() => applyZoom(1)}
        >
          <defs>
            <clipPath id={clipId}><circle cx={cx0} cy={cy0} r={rB} /></clipPath>
          </defs>
          <circle cx={cx0} cy={cy0} r={rB} fill="#FFFFFF" stroke="var(--ink-5)" strokeWidth="1" />
          {box ? (
            <rect
              x={Math.min(box.x0, box.x1)}
              y={Math.min(box.y0, box.y1)}
              width={Math.max(0.5, Math.abs(box.x1 - box.x0))}
              height={Math.max(0.5, Math.abs(box.y1 - box.y0))}
              fill="var(--primary)"
              opacity="0.1"
              stroke="var(--primary)"
              strokeDasharray="1 1"
              pointerEvents="none"
            />
          ) : null}
          <g clipPath={`url(#${clipId})`}>
            {items.map((it) => (
              <rect
                key={`${it.cx}-${it.cy}`}
                x={xOf(it.cx) - step / 2}
                y={yOf(it.cy) - step / 2}
                width={Math.max(1, step - 0.5)}
                height={Math.max(1, step - 0.5)}
                fill={color[it.kind]}
                opacity={it.kind === 'both' ? 0.3 : 0.95}
                stroke={hover === `${it.cx},${it.cy}` ? 'var(--primary)' : 'none'}
                strokeWidth={hover === `${it.cx},${it.cy}` ? 1.4 : 0}
                onMouseEnter={() => onHover?.({ cx: it.cx, cy: it.cy, kind: it.kind })}
                onMouseLeave={() => onHover?.(null)}
              >
                <title>{`(${it.cx},${it.cy}) ${it.kind === 'new' ? '新增失效' : it.kind === 'gone' ? '消失失效' : '共有'}`}</title>
              </rect>
            ))}
          </g>
        </svg>
      </div>
      <div className="chart-note sm" style={{ marginTop: 6 }}>
        <span className="tag sm red">新增失效 {counts.new}</span>
        <span className="tag sm green" style={{ marginLeft: 6 }}>消失失效 {counts.gone}</span>
        <span className="tag sm gray" style={{ marginLeft: 6 }}>共有 {counts.both}</span>
      </div>
    </div>
  )
}
