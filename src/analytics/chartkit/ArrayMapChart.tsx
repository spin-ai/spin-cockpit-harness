import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useRafCallback } from './frame'
import type { TipState } from './frame'
import { binColor } from './theme'
import { seqColor } from './wafer'
import { simulateBira } from './biraModel'

export interface ArrayCell {
  cx: number
  cy: number
  bin: number
  /** 密度/参数值（`mode='heat'` 用） */
  value?: number | null
}

/**
 * Memory 阵列位图（**矩形**，区别于晶圆图的圆形）。
 *
 * BitMap Viewer 的 Die / Block / Bank / Instance / Bit 五级都是**行列阵列**，不是圆形晶圆；
 * 本组件按 `gridRows × gridCols` 渲染矩形，支持：
 *   · 分型着色（`mode='bin'`）或密度热力（`mode='heat'`）；
 *   · 修复行 / 列叠加（BIRA 的 must-repair，横向/纵向虚线）；
 *   · 悬停看真实 bit 坐标（`r0/c0` 窗口原点 + `trueRows/trueCols` 窗口尺寸）；
 *   · 点击取格（Bank → Instance → Bit 下钻）。
 *
 * 极端长条阵列（如 16384×1024）会把显示比例收敛到 3:1，避免不可读；真实尺寸在提示与轴标注里给出。
 */
export function ArrayMapChart({
  cells,
  gridRows,
  gridCols,
  trueRows,
  trueCols,
  r0 = 0,
  c0 = 0,
  mode = 'bin',
  scale,
  maxWidth = 460,
  maxHeight = 380,
  showGrid = true,
  rotate = false,
  rowLines = [],
  colLines = [],
  highlight,
  onPick,
  tooltipExtra,
  zoom,
  onZoom,
  onSelectCells,
  bira,
}: {
  cells: ArrayCell[]
  gridRows: number
  gridCols: number
  trueRows?: number
  trueCols?: number
  r0?: number
  c0?: number
  mode?: 'bin' | 'heat'
  scale?: { min: number; max: number }
  maxWidth?: number
  maxHeight?: number
  showGrid?: boolean
  /** 长条阵列（如 4096×1024 bank）旋转 90°，避免窄条不可读 */
  rotate?: boolean
  rowLines?: number[]
  colLines?: number[]
  /** 高亮 bin 集合；非空时其余 bin 淡化（Fail Mode 高亮联动） */
  highlight?: Set<number>
  onPick?: (cell: ArrayCell) => void
  tooltipExtra?: (cell: ArrayCell) => { label: string; value: string }[]
  /** 受控缩放（1=适配） */
  zoom?: number
  onZoom?: (k: number) => void
  /** 框选多个 cell */
  onSelectCells?: (cells: ArrayCell[]) => void
  /** BIRA 修复模拟：备用行/列数量 */
  bira?: { spareRows: number; spareCols: number }
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const [innerZoom, setInnerZoom] = useState(1)
  const svgRef = useRef<SVGSVGElement>(null)
  const [sel, setSel] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const selStart = useRef<{ x: number; y: number } | null>(null)
  const suppressClick = useRef(false)
  const k = Math.max(1, Math.min(8, zoom ?? innerZoom))
  const biraResult = useMemo(() => (bira ? simulateBira(cells, bira.spareRows, bira.spareCols) : null), [bira, cells])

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

  // 显示框：保持显示网格比例，长条收敛到 3:1；rotate 后把长边放到水平方向
  const dispCols = rotate ? gridRows : gridCols
  const dispRows = rotate ? gridCols : gridRows
  const aspect = Math.min(3, Math.max(1 / 3, dispCols / dispRows))
  let h = maxHeight
  let w = Math.round(h * aspect)
  if (w > maxWidth) { w = maxWidth; h = Math.round(w / aspect) }
  const cw = w / dispCols
  const ch = h / dispRows
  const cellXY = (c: ArrayCell) => rotate
    ? { x: c.cy * cw, y: c.cx * ch }
    : { x: c.cx * cw, y: c.cy * ch }
  const cellFromLocal = (px: number, py: number) => {
    const dx = Math.min(dispCols - 1, Math.max(0, Math.floor(px / cw)))
    const dy = Math.min(dispRows - 1, Math.max(0, Math.floor(py / ch)))
    return rotate ? { cx: dy, cy: dx } : { cx: dx, cy: dy }
  }
  const tr = trueRows ?? gridRows
  const tc = trueCols ?? gridCols

  const vals = useMemo(
    () => cells.map((c) => c.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    [cells],
  )
  const [lo, span] = useMemo(() => {
    const lo = scale?.min ?? (vals.length ? Math.min(...vals) : 0)
    const hi = scale?.max ?? (vals.length ? Math.max(...vals) : 1)
    return [lo, hi - lo || 1] as const
  }, [scale, vals])
  const cellMap = useMemo(() => new Map(cells.map((c) => [`${c.cx}-${c.cy}`, c])), [cells])
  const colorOf = useCallback((c: ArrayCell) => {
    if (highlight?.size && !highlight.has(c.bin)) return '#E8EDF5'
    return mode === 'heat' && typeof c.value === 'number' ? seqColor((c.value - lo) / span) : binColor(c.bin)
  }, [highlight, mode, lo, span])

  const bitRange = (cy: number, cx: number) => {
    const y0 = r0 + Math.floor((cy / gridRows) * tr)
    const y1 = r0 + Math.max(y0 - r0, Math.floor(((cy + 1) / gridRows) * tr) - 1)
    const x0 = c0 + Math.floor((cx / gridCols) * tc)
    const x1 = c0 + Math.max(x0 - c0, Math.floor(((cx + 1) / gridCols) * tc) - 1)
    return { y0, y1, x0, x1 }
  }

  const scheduleMove = useRafCallback((e: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const p = svgLocal(e)
    const { cx, cy } = cellFromLocal((p.x / p.w) * w, (p.y / p.h) * h)
    const c = cellMap.get(`${cx}-${cy}`)
    const r = bitRange(cy, cx)
    setTip({
      x: p.x,
      y: p.y,
      title: `Row ${r.y0 === r.y1 ? r.y0 : `${r.y0}–${r.y1}`} · Col ${r.x0 === r.x1 ? r.x0 : `${r.x0}–${r.x1}`}`,
      rows: [
        { label: '状态', value: c ? 'Fail' : 'Pass', color: c ? binColor(c.bin) : undefined },
        ...(c ? [{ label: '分型 Bin', value: `Bin${c.bin}`, color: binColor(c.bin) }] : []),
        ...(c && tooltipExtra ? tooltipExtra(c) : []),
      ],
    })
  })

  if (!gridRows || !gridCols) return <div className="cf-empty">暂无位图数据</div>

  return (
    <div className="chart" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <svg
        ref={svgRef}
        viewBox={`${(w - w / k) / 2} ${(h - h / k) / 2} ${w / k} ${h / k}`}
        role="img"
        aria-label="Memory 阵列位图"
        style={{ width: w, maxWidth: '100%', height: 'auto', display: 'block', cursor: onSelectCells ? 'crosshair' : onPick ? 'pointer' : 'default' }}
        onDoubleClick={() => {
          if (zoom == null) setInnerZoom(1)
          onZoom?.(1)
        }}
        onMouseDown={onSelectCells ? (e) => {
          if (e.button !== 0) return
          const p = svgLocal(e)
          const x = (p.x / p.w) * (w / k) + (w - w / k) / 2
          const y = (p.y / p.h) * (h / k) + (h - h / k) / 2
          selStart.current = { x, y }
          setSel({ x0: x, y0: y, x1: x, y1: y })
        } : undefined}
        onMouseMove={(e) => {
          if (selStart.current) {
            const p = svgLocal(e)
            const x = (p.x / p.w) * (w / k) + (w - w / k) / 2
            const y = (p.y / p.h) * (h / k) + (h - h / k) / 2
            setSel({ x0: selStart.current.x, y0: selStart.current.y, x1: x, y1: y })
            return
          }
          scheduleMove({ clientX: e.clientX, clientY: e.clientY, currentTarget: e.currentTarget })
        }}
        onMouseUp={onSelectCells ? () => {
          const start = selStart.current
          selStart.current = null
          if (!start || !sel) { setSel(null); return }
          const x0 = Math.min(sel.x0, sel.x1)
          const x1 = Math.max(sel.x0, sel.x1)
          const y0 = Math.min(sel.y0, sel.y1)
          const y1 = Math.max(sel.y0, sel.y1)
          if (Math.abs(x1 - x0) < 2 && Math.abs(y1 - y0) < 2) { setSel(null); return }
          suppressClick.current = true
          window.setTimeout(() => { suppressClick.current = false }, 0)
          const picked = cells.filter((c) => {
            const pos = cellXY(c)
            const mx = pos.x + cw / 2
            const my = pos.y + ch / 2
            return mx >= x0 && mx <= x1 && my >= y0 && my <= y1
          })
          if (picked.length) onSelectCells?.(picked)
          setSel(null)
        } : undefined}
        onMouseLeave={() => { setTip(null); selStart.current = null; setSel(null) }}
        onClick={(e) => {
          if (suppressClick.current || !onPick) return
          const p = svgLocal(e)
          const { cx, cy } = cellFromLocal((p.x / p.w) * w, (p.y / p.h) * h)
          onPick(cellMap.get(`${cx}-${cy}`) ?? { cx, cy, bin: 1 })
        }}
      >
        <rect x="0" y="0" width={w} height={h} fill="#F4F7FC" stroke={PALETTE.axis} strokeWidth="1" />
        {showGrid && cw >= 3
          ? Array.from({ length: dispCols + 1 }).map((_, i) => (
              <line key={`v${i}`} x1={i * cw} x2={i * cw} y1="0" y2={h} stroke={PALETTE.grid} strokeWidth="0.6" />
            ))
          : null}
        {showGrid && ch >= 3
          ? Array.from({ length: dispRows + 1 }).map((_, i) => (
              <line key={`h${i}`} x1="0" x2={w} y1={i * ch} y2={i * ch} stroke={PALETTE.grid} strokeWidth="0.6" />
            ))
          : null}
        {cells.map((c) => {
          const pos = cellXY(c)
          const rk = `${c.cx}-${c.cy}`
          const rep = biraResult?.repaired.has(rk)
          const rem = biraResult?.remaining.some((x) => x.cx === c.cx && x.cy === c.cy)
          return (
          <rect
            key={rk}
            x={pos.x}
            y={pos.y}
            width={Math.max(0.6, cw - (cw > 4 ? 0.4 : 0))}
            height={Math.max(0.6, ch - (ch > 4 ? 0.4 : 0))}
            fill={colorOf(c)}
            stroke={rem ? PALETTE.red : rep ? PALETTE.green : 'none'}
            strokeWidth={rem || rep ? Math.max(1, Math.min(2, cw / 3)) : 0}
          />
          )
        })}
        {biraResult?.usedRows.map((r) => {
          const y = rotate ? r * ch : r * ch
          return <line key={`br${r}`} x1={0} x2={w} y1={y} y2={y} stroke={PALETTE.green} strokeWidth="1.2" strokeDasharray="3 2" pointerEvents="none" />
        })}
        {biraResult?.usedCols.map((c) => {
          const x = rotate ? c * cw : c * cw
          return <line key={`bc${c}`} x1={x} x2={x} y1={0} y2={h} stroke={PALETTE.green} strokeWidth="1.2" strokeDasharray="3 2" pointerEvents="none" />
        })}
        {sel ? (
          <rect
            x={Math.min(sel.x0, sel.x1)}
            y={Math.min(sel.y0, sel.y1)}
            width={Math.abs(sel.x1 - sel.x0)}
            height={Math.abs(sel.y1 - sel.y0)}
            fill={PALETTE.primary}
            opacity="0.12"
            stroke={PALETTE.primary}
            strokeDasharray="2 2"
            pointerEvents="none"
          />
        ) : null}
        {/* BIRA must-repair 行 / 列（横向 / 纵向虚线） */}
        {rowLines.map((r) => (
          <line key={`rr${r}`} x1="0" x2={w} y1={(r + 0.5) / gridRows * h} y2={(r + 0.5) / gridRows * h}
            stroke={PALETTE.primary} strokeWidth="1.2" strokeDasharray="4 3" />
        ))}
        {colLines.map((c) => (
          <line key={`cc${c}`} x1={(c + 0.5) / gridCols * w} x2={(c + 0.5) / gridCols * w} y1="0" y2={h}
            stroke="#B45309" strokeWidth="1.2" strokeDasharray="4 3" />
        ))}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
