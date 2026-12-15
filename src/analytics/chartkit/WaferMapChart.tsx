import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, useFrameWidth, useRafCallback } from './frame'
import type { TipState } from './frame'
import { binColor } from './theme'
import { dedupeCells, FADE, seqColor, waferBounds } from './wafer'
import type { WaferCell, WaferGeometry } from './wafer'

/** path 坐标保留 3 位小数，兼顾精度与超大 die 数下的 path 体积。 */
const fmtCoord = (v: number) => Math.round(v * 1000) / 1000

/** 标准晶圆图：多图层着色（Bin / 参数梯度）· 悬停提示 · 点击 die · 标记联动 · 网格 · 超规格描边 · 统计。
 *  晶圆边界 = 当前 die 阵列的最小外接圆（永远包住全部真实 die）；传入 `geometry` 时额外绘制
 *  notch / 边缘排除环，并展示真实行列数。 */
export function WaferMapChart({
  cells,
  n = 27,
  size = 200,
  /** 随 ChartFrame 容器宽度自适应（卡片缩放 / 侧栏展开时自动放大/缩小） */
  adaptive = false,
  /** 自适应时的最大边长，避免宽卡片里晶圆过大 */
  maxSize,
  colorMode = 'bin',
  scale,
  spec,
  marks = [],
  markedCells,
  selectedCells,
  overlays = [],
  fieldGrid = null,
  geometry = null,
  extent = null,
  defects = [],
  showEdge = false,
  hidden,
  /** 自定义单格颜色（如 Inkless 逐 die 决策）；返回 null 时回落到 Bin / 参数色阶 */
  cellColor,
  hover = null,
  selected,
  onPick,
  onSelectCells,
  selectionMode = 'rect',
  onHover,
  showGrid = false,
  showStats = true,
  clipCells = false,
  tooltipExtra,
  regions,
  zoom,
  onZoom,
}: {
  cells: WaferCell[]
  n?: number
  size?: number
  adaptive?: boolean
  maxSize?: number
  colorMode?: 'bin' | 'param'
  scale?: { min: number; max: number }
  spec?: { lsl?: number | null; usl?: number | null }
  /** 标记：按 Bin 标记（Bin 名列表，命中则该 Bin 下所有 die 视为已标记） */
  marks?: string[]
  /** 标记：按单颗 die 标记（key = `${cx}-${cy}` 或真实 `${x}-${y}`） */
  markedCells?: Set<string>
  /** 临时选中（如框选）；与 markedCells 一起参与描边 */
  selectedCells?: Set<string>
  /** 叠加图层（在半透明层上按序绘制）：参数热力 / Bin / 批次叠加热力 */
  overlays?: { cells: WaferCell[]; mode: 'bin' | 'param' | 'heat'; scale?: { min: number; max: number }; opacity: number }[]
  /** 曝光场（reticle field）网格：每 w×h 个 die 一个场，画虚线框 */
  fieldGrid?: { w: number; h: number } | null
  /** 真实几何：行列 / notch / 边缘排除 */
  geometry?: WaferGeometry | null
  /** 稀疏数据时的完整晶圆范围（0-based die 索引）；不传则按实际 die 外接圆 */
  extent?: { x0: number; x1: number; y0: number; y1: number } | null
  /** 缺陷点（已转换为显示格坐标） */
  defects?: { cx: number; cy: number; cls?: string }[]
  /** 是否高亮边缘排除环 */
  showEdge?: boolean
  hidden?: Set<string>
  /** 自定义单格颜色（如 Inkless 逐 die 决策）；返回 null 时回落到 Bin / 参数色阶 */
  cellColor?: (cell: WaferCell) => string | null
  hover?: string | null
  selected?: { cx: number; cy: number }
  onPick?: (cell: WaferCell) => void
  /** 框选多个 die：返回矩形内的 die 列表（用于批量打标/追问/开单） */
  onSelectCells?: (cells: WaferCell[]) => void
  /** 框选方式：rect 矩形（默认）/ lasso 自由套索 */
  selectionMode?: 'rect' | 'lasso'
  onHover?: (name: string | null) => void
  showGrid?: boolean
  showStats?: boolean
  /** 将 die 图层裁剪到外接圆（外接圆已包住全部 die，通常不裁掉真实 die；仅作越界防御） */
  clipCells?: boolean
  tooltipExtra?: (cell: WaferCell) => { label: string; value: string }[]
  /** 区域注释（die 网格坐标，含端点）：矩形 + 文本 */
  regions?: { x0: number; y0: number; x1: number; y1: number; label?: string; color?: string }[]
  /** 受控缩放（1=适配）：与 Trellis / Diff 共享时传同一个值 */
  zoom?: number
  onZoom?: (k: number) => void
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [innerZoom, setInnerZoom] = useState(1)
  const k = Math.max(1, Math.min(8, zoom ?? innerZoom))
  const svgRef = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      // 阻止冒泡：ChartFrame 的 .cf-body 也挂了滚轮缩放；否则晶圆图会被
      // viewBox 缩放 + CSS transform 缩放叠加两次，且 .cf-body.zoomed 会把 tooltip 隐藏。
      e.preventDefault()
      e.stopPropagation()
      const next = Math.max(1, Math.min(8, k * (e.deltaY < 0 ? 1.2 : 1 / 1.2)))
      if (zoom == null) setInnerZoom(next)
      onZoom?.(next)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // cells 从 0 → N 时组件先渲染空态（svgRef=null），数据到达后 SVG 才挂载；
    // 不把 cells.length 放进依赖会导致滚轮监听永远没绑上，从而落到 ChartFrame 的 CSS 缩放。
  }, [k, zoom, onZoom, cells.length])
  const [lasso, setLasso] = useState<{ x: number; y: number }[] | null>(null)
  const moveTip = useRafCallback((x: number, y: number) => setTip((t) => (t ? { ...t, x, y } : t)))
  const boxStart = useRef<{ x: number; y: number } | null>(null)
  const boxMoved = useRef(false)
  const suppressClick = useRef(false)
  const hoverCell = useRef<WaferCell | null>(null)
  const clipId = useId()
  const frameWidth = useFrameWidth()
  /* 自适应：优先 ChartFrame 实测宽度，上限 maxSize；未开启时保持原固定尺寸。 */
  const dim = adaptive
    ? Math.max(220, Math.min(maxSize ?? size, frameWidth ?? size))
    : size
  /* 真实行列（仅用于统计口径/长宽提示；画面尺寸以 die 阵列的外接圆为准） */
  const cols = geometry && geometry.cols > 0 ? geometry.cols : n
  const rows = geometry && geometry.rows > 0 ? geometry.rows : n
  const markset = useMemo(() => new Set(marks), [marks])
  const hl = useMemo(
    () => (hover && !markset.has(hover) ? new Set([...marks, hover]) : markset),
    [hover, marks, markset],
  )
  const hasMarks = hl.size > 0 || !!markedCells?.size
  /* 单元格是否被标记：单 die 标记优先（显示格或真实坐标），其次 Bin 标记 */
  const isMarked = useCallback((c: WaferCell): boolean =>
    !!markedCells?.has(`${c.cx}-${c.cy}`) ||
    !!selectedCells?.has(`${c.cx}-${c.cy}`) ||
    (c.x != null && c.y != null && (!!markedCells?.has(`${c.x}-${c.y}`) || !!selectedCells?.has(`${c.x}-${c.y}`))) ||
    hl.has(`Bin${c.bin}`), [markedCells, selectedCells, hl])

  /* 晶圆边界 = 当前 die 阵列的最小外接圆：圆心为阵列几何中心，半径包住最远 die 的角点。
     真实圆片角落无 die → 外接圆正好落在晶圆边缘（穿过最外圈 die 外沿）；
     方形 / 矩形布局（多 die 合封、载具条带等）→ 外接圆包住整个阵列，
     边界不会穿过、也不会裁掉任何真实 die。 */
  const bounds = useMemo(() => {
    if (extent) {
      const { x0, x1, y0, y1 } = extent
      const ccx = (x0 + x1 + 1) / 2
      const ccy = (y0 + y1 + 1) / 2
      const R = Math.hypot((x1 - x0 + 1) / 2, (y1 - y0 + 1) / 2) + 0.15
      return { x0, x1, y0, y1, ccx, ccy, R, cols: x1 - x0 + 1, rows: y1 - y0 + 1 }
    }
    return waferBounds(cells)
  }, [cells, extent])
  const ccx = bounds.ccx // die 中心索引 = i + 0.5
  const ccy = bounds.ccy
  const R = bounds.R
  const step = dim / (2 * R)
  const cx0 = ccx * step
  const cy0 = ccy * step
  const rB = R * step
  const xOf = (i: number) => (i + 0.5) * step
  const yOf = (i: number) => (i + 0.5) * step
  /* clipCells：外接圆已包住全部 die，不再裁掉真实 die；保留仅作越界防御 */
  const inWafer = useCallback((c: WaferCell) => {
    const dx = c.cx + 0.5 - ccx
    const dy = c.cy + 0.5 - ccy
    return dx * dx + dy * dy <= R * R + 1e-6
  }, [ccx, ccy, R])
  const scoped = useMemo(() => (clipCells ? cells.filter(inWafer) : cells), [cells, clipCells, inWafer])
  const clippedOut = cells.length - scoped.length

  /* 统计与色阶一次遍历完成；不要用 Math.min(...vals)，大 die 数会超出函数参数上限。 */
  const cellStats = useMemo(() => {
    let vLo = Infinity
    let vHi = -Infinity
    let sum = 0
    let counted = 0
    let pass = 0
    for (const c of cells) {
      if (c.bin === 1) pass += 1
      const v = c.value
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < vLo) vLo = v
        if (v > vHi) vHi = v
        sum += v
        counted += 1
      }
    }
    return {
      lo: scale?.min ?? (counted ? vLo : 0),
      hi: scale?.max ?? (counted ? vHi : 1),
      mean: counted ? sum / counted : null,
      pass,
      total: cells.length,
    }
  }, [cells, scale])
  const { lo, hi, mean, pass, total } = cellStats
  const span = hi - lo || 1
  const yieldPct = total ? (pass / total) * 100 : 0
  // 渲染前合并碰撞格（仅可视层裁圆；统计口径保持全量 die）
  const drawCells = useMemo(() => dedupeCells(scoped), [scoped])

  const colorOf = useCallback((c: WaferCell) => {
    const name = `Bin${c.bin}`
    if (hidden?.has(name)) return 'transparent'
    const custom = cellColor?.(c)
    if (custom) return custom
    if (hasMarks) return isMarked(c) ? binColor(c.bin) : FADE
    if (colorMode === 'param') {
      return typeof c.value === 'number' ? seqColor((c.value - lo) / span) : '#E2E8F0'
    }
    return binColor(c.bin)
  }, [hidden, cellColor, hasMarks, isMarked, colorMode, lo, span])
  const isOOS = useCallback((c: WaferCell) =>
    !!spec && typeof c.value === 'number' && ((spec.lsl != null && c.value < spec.lsl) || (spec.usl != null && c.value > spec.usl)), [spec])
  const overlayFill = useCallback((ov: { mode: 'bin' | 'param' | 'heat'; scale?: { min: number; max: number } }, c: WaferCell) => {
    if (ov.mode === 'bin') return hidden?.has(`Bin${c.bin}`) ? 'transparent' : binColor(c.bin)
    const s = ov.scale ?? { min: 0, max: 1 }
    const sp = s.max - s.min || 1
    return typeof c.value === 'number' ? seqColor((c.value - s.min) / sp) : 'transparent'
  }, [hidden])
  /* 网格关闭时 die 实心相连（不留白缝），仅开「网格」时才留缝显示格线 */
  const cellGap = showGrid ? 0.8 : 0
  const cellRect = useCallback((c: WaferCell) => ({
    x: xOf(c.cx) - step / 2 + cellGap,
    y: yOf(c.cy) - step / 2 + cellGap,
    w: step - 2 * cellGap,
    h: step - 2 * cellGap,
  }), [step, cellGap])
  /* 指针命中：整张 SVG 只挂一个事件处理器，避免每颗 die 一个 onMouseEnter/onClick 监听。 */
  const cellMap = useMemo(() => {
    const m = new Map<string, WaferCell>()
    for (const c of drawCells) m.set(`${c.cx}-${c.cy}`, c)
    return m
  }, [drawCells])
  const cellAt = useCallback((p: { x: number; y: number }) => {
    const cxi = Math.floor(p.x / step)
    const cyi = Math.floor(p.y / step)
    return cellMap.get(`${cxi}-${cyi}`)
  }, [cellMap, step])

  /* notch 方向（度，0°=+x，逆时针）→ 圆周上的点 */
  const notchMark = useMemo(() => {
    const notch = geometry?.notch_deg
    if (notch == null) return null
    const rad = (notch * Math.PI) / 180
    const ox = Math.cos(rad), oy = Math.sin(rad) // 从圆心指向缺口（向外）
    const tx = -oy, ty = ox // 切向
    const half = Math.max(4, step * 0.8)
    const depth = Math.max(4, step * 1.0)
    const px = cx0 + rB * ox, py = cy0 + rB * oy
    const a = { x: px + tx * half, y: py + ty * half }
    const b = { x: px - ox * depth, y: py - oy * depth }
    const c = { x: px - tx * half, y: py - ty * half }
    return `M${a.x} ${a.y} L${b.x} ${b.y} L${c.x} ${c.y}`
  }, [geometry?.notch_deg, step, cx0, cy0, rB])

  /** 指针 → SVG viewBox 用户坐标（命中 die / 画框选层用）。 */
  const svgPoint = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = e.currentTarget
    const pt = svg.createSVGPoint()
    pt.x = e.clientX
    pt.y = e.clientY
    const m = svg.getScreenCTM()
    if (!m) return { x: 0, y: 0 }
    const p = pt.matrixTransform(m.inverse())
    return { x: p.x, y: p.y }
  }
  /** 指针 → 相对 SVG 的 CSS 像素（tooltip 定位用；必须与 viewBox 缩放解耦）。 */
  const svgLocalPoint = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  /** 点是否在多边形内（射线法） */
  const inPolygon = (pt: { x: number; y: number }, poly: { x: number; y: number }[]) => {
    let inside = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i]
      const b = poly[j]
      if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y || 1e-9) + a.x) {
        inside = !inside
      }
    }
    return inside
  }

  const finishBox = (p: { x: number; y: number }) => {
    const start = boxStart.current
    boxStart.current = null
    if (!start || !onSelectCells || !boxMoved.current) {
      setBox(null)
      setLasso(null)
      return
    }
    boxMoved.current = false
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    if (selectionMode === 'lasso') {
      const poly = [...(lasso ?? []), p]
      setLasso(null)
      setBox(null)
      const picked = scoped.filter((c) => inPolygon({ x: xOf(c.cx), y: yOf(c.cy) }, poly))
      if (picked.length) onSelectCells(picked)
      return
    }
    setBox(null)
    const x0 = Math.min(start.x, p.x)
    const x1 = Math.max(start.x, p.x)
    const y0 = Math.min(start.y, p.y)
    const y1 = Math.max(start.y, p.y)
    const picked = scoped.filter((c) => {
      const cx = xOf(c.cx)
      const cy = yOf(c.cy)
      return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1
    })
    if (picked.length) onSelectCells(picked)
  }

  const clearCellTip = () => {
    if (!hoverCell.current) return
    hoverCell.current = null
    setTip(null)
    onHover?.(null)
  }

  /* 大图性能：整张 SVG 只挂一个指针处理器；tip 位置更新（mousemove）不重建 die 元素，
     只有数据 / 标记 / 选中变化才重建 path。 */
  /* 大图性能：按颜色合并成少量 <path>；参数连续色阶量化到 40 档，
     避免 4 万颗 die 生成 4 万个 DOM 节点。指针行为统一由 SVG 根节点处理。 */
  const fastFill = drawCells.length >= 1500
  const fillEls = useMemo(() => {
    const groups = new Map<string, string[]>()
    for (const c of drawCells) {
      let fill = colorOf(c)
      if (fill === 'transparent') continue
      if (fastFill && colorMode === 'param' && !hasMarks && !cellColor && typeof c.value === 'number') {
        const t = Math.max(0, Math.min(1, (c.value - lo) / span))
        fill = seqColor(Math.round(t * 39) / 39)
      }
      const r = cellRect(c)
      const d = `M${fmtCoord(r.x)} ${fmtCoord(r.y)}h${fmtCoord(r.w)}v${fmtCoord(r.h)}h${fmtCoord(-r.w)}z`
      const parts = groups.get(fill)
      if (parts) parts.push(d)
      else groups.set(fill, [d])
    }
    return [...groups.entries()].map(([fill, parts]) => (
      <path key={fill} d={parts.join('')} fill={fill} shapeRendering="crispEdges" pointerEvents="none" />
    ))
  }, [drawCells, colorOf, fastFill, colorMode, hasMarks, cellColor, lo, span, cellRect])

  const strokeEls = useMemo(() => {
    const markParts: string[] = []
    const oosParts: string[] = []
    for (const c of drawCells) {
      const sel = !!selected && selected.cx === c.cx && selected.cy === c.cy
      const mk = hasMarks && isMarked(c)
      const oos = !sel && !mk && isOOS(c)
      if (!sel && !mk && !oos) continue
      const r = cellRect(c)
      const d = `M${fmtCoord(r.x)} ${fmtCoord(r.y)}h${fmtCoord(r.w)}v${fmtCoord(r.h)}h${fmtCoord(-r.w)}z`
      if (sel || mk) markParts.push(d)
      else if (oos) oosParts.push(d)
    }
    return (
      <>
        {oosParts.length ? <path d={oosParts.join('')} fill="none" stroke="#7F1D1D" strokeWidth={1.2} pointerEvents="none" /> : null}
        {markParts.length ? <path d={markParts.join('')} fill="none" stroke={PALETTE.primary} strokeWidth={1.8} pointerEvents="none" /> : null}
      </>
    )
  }, [drawCells, selected, hasMarks, isMarked, isOOS, cellRect])

  const overlayEls = useMemo(() => (
    <g clipPath={`url(#${clipId})`} pointerEvents="none">
      {overlays.map((ov, oi) => {
        const groups = new Map<string, string[]>()
        const quantize = ov.mode === 'param' && ov.cells.length >= 1500
        const s0 = ov.scale ?? { min: 0, max: 1 }
        const sp = s0.max - s0.min || 1
        for (const c of ov.cells) {
          let fill = overlayFill(ov, c)
          if (fill === 'transparent') continue
          if (quantize && typeof c.value === 'number') {
            const t = Math.max(0, Math.min(1, (c.value - s0.min) / sp))
            fill = seqColor(Math.round(t * 39) / 39)
          }
          const r = cellRect(c)
          const d = `M${fmtCoord(r.x)} ${fmtCoord(r.y)}h${fmtCoord(r.w)}v${fmtCoord(r.h)}h${fmtCoord(-r.w)}z`
          const parts = groups.get(fill)
          if (parts) parts.push(d)
          else groups.set(fill, [d])
        }
        return (
          <g key={`ov${oi}`} opacity={ov.opacity}>
            {[...groups.entries()].map(([fill, parts]) => (
              <path key={`ov${oi}-${fill}`} d={parts.join('')} fill={fill} shapeRendering="crispEdges" />
            ))}
          </g>
        )
      })}
      {fieldGrid
        ? Array.from({ length: Math.ceil(rows / fieldGrid.h) }).map((_, gy) =>
            Array.from({ length: Math.ceil(cols / fieldGrid.w) }).map((__, gx) => {
              const x = xOf(gx * fieldGrid.w) - step / 2
              const y = yOf(gy * fieldGrid.h) - step / 2
              return (
                <rect key={`fg${gx}-${gy}`} x={x} y={y} width={fieldGrid.w * step} height={fieldGrid.h * step}
                  fill="none" stroke="#0E7490" strokeWidth="0.9" strokeDasharray="3 2" opacity="0.7" />
              )
            }),
          )
        : null}
      {defects.map((d, i) => (
        <circle key={`df${i}`} cx={xOf(d.cx)} cy={yOf(d.cy)} r={Math.max(1.2, step * 0.18)}
          fill="#DC2626" stroke="#7F1D1D" strokeWidth="0.4" opacity="0.9" />
      ))}
    </g>
  ), [overlays, fieldGrid, defects, rows, cols, step, cellRect, overlayFill, clipId])

  if (!cells.length) return <div className="cf-empty">暂无晶圆数据</div>

  return (
    <div
      className="chart"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        /* 关键：让 .chart 宽度 = 实际 SVG 宽度。否则 SVG 在宽容器里居中时，
           svgLocal 返回的坐标相对 SVG，而 tooltip 相对 .chart，会出现水平偏移。 */
        width: dim,
        maxWidth: '100%',
        margin: '0 auto',
        /* tooltip 的绝对定位基准必须是 .chart（= SVG 实际宽度），不能落到更宽的 .cf-body。 */
        position: 'relative',
      }}
    >
      <svg
        ref={svgRef}
        viewBox={`${cx0 - rB / k - 1} ${cy0 - rB / k - 1} ${2 * (rB / k + 1)} ${2 * (rB / k + 1)}`}
        role="img"
        aria-label="Wafer Map"
        onDoubleClick={() => {
          if (zoom == null) setInnerZoom(1)
          onZoom?.(1)
        }}
        style={{ width: '100%', maxWidth: dim, height: 'auto', cursor: onSelectCells ? 'crosshair' : onPick ? 'pointer' : undefined }}
        onMouseDown={onSelectCells ? (e) => {
          if (e.button !== 0) return
          clearCellTip()
          const p = svgPoint(e)
          boxStart.current = p
          boxMoved.current = false
          if (selectionMode === 'lasso') setLasso([p])
          else setBox({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
        } : undefined}
        onMouseMove={(e) => {
          const p = svgPoint(e)
          const local = svgLocalPoint(e)
          const start = boxStart.current
          if (start) {
            if (Math.abs(p.x - start.x) > 1.5 || Math.abs(p.y - start.y) > 1.5) boxMoved.current = true
            if (selectionMode === 'lasso') {
              setLasso((prev) => {
                const arr = prev ?? [start]
                const last = arr[arr.length - 1]
                if (Math.hypot(p.x - last.x, p.y - last.y) < 1.2) return arr
                return [...arr, p]
              })
            } else {
              setBox({ x0: start.x, y0: start.y, x1: p.x, y1: p.y })
            }
            return
          }
          const c = cellAt(p)
          if (!c) {
            clearCellTip()
            return
          }
          if (hoverCell.current !== c) {
            hoverCell.current = c
            setTip({
              x: local.x,
              y: local.y,
              title: `Die (${c.x ?? c.cx}, ${c.y ?? c.cy})`,
              rows: [
                { label: 'Bin', value: `Bin${c.bin}`, color: binColor(c.bin) },
                { label: '判定', value: c.bin === 1 ? 'Pass' : 'Fail' },
                ...(typeof c.value === 'number' ? [{ label: '值', value: c.value.toPrecision(5) }] : []),
                ...(c.edge ? [{ label: '位置', value: '边缘排除区', color: PALETTE.amber }] : []),
                ...(tooltipExtra ? tooltipExtra(c) : []),
                ...(isOOS(c) ? [{ label: '规格', value: '超规格', color: PALETTE.red }] : []),
              ],
            })
            onHover?.(`Bin${c.bin}`)
          } else {
            moveTip(local.x, local.y)
          }
        }}
        onMouseUp={onSelectCells ? (e) => finishBox(svgPoint(e)) : undefined}
        onClick={(e) => {
          if (suppressClick.current || !onPick) return
          const c = cellAt(svgPoint(e))
          if (c) onPick(c)
        }}
        onMouseLeave={() => {
          if (onSelectCells) {
            boxStart.current = null
            setBox(null)
            setLasso(null)
          }
          clearCellTip()
        }}
      >
        <defs>
          <clipPath id={clipId}>
            <ellipse cx={cx0} cy={cy0} rx={rB} ry={rB} />
          </clipPath>
        </defs>
        <ellipse cx={cx0} cy={cy0} rx={rB} ry={rB} fill="#FFFFFF" stroke={PALETTE.axis} strokeWidth="1" />
        {fillEls}
      {(regions ?? []).map((r: { x0: number; y0: number; x1: number; y1: number; label?: string; color?: string }, i: number) => {
        const rx = xOf(Math.min(r.x0, r.x1)) - step / 2
        const ry = yOf(Math.min(r.y0, r.y1)) - step / 2
        const rw = (Math.abs(r.x1 - r.x0) + 1) * step
        const rh = (Math.abs(r.y1 - r.y0) + 1) * step
        const color = r.color ?? PALETTE.amber
        return (
          <g key={`region-${i}`} pointerEvents="none">
            <rect x={rx} y={ry} width={rw} height={rh} fill={color} opacity="0.08" stroke={color} strokeWidth="1" strokeDasharray="3 2" />
            {r.label ? (
              <text className="ax-105" x={rx + 3} y={ry + 10} fill={color}>{r.label}</text>
            ) : null}
          </g>
        )
      })}

        {/* 叠加图层（参数热力 / Bin / 批次叠加）+ 曝光场网格：裁剪到圆内，不拦截指针事件 */}
        {overlayEls}

        {/* 描边层（标记 / 选中 / 超规格）：在叠加层之上，保证可见 */}
        {strokeEls}

        {/* 框选反馈：原实现维护了 box / lasso 状态但没有绘制，拖拽时看不到选择范围 */}
        {box ? (
          <rect
            x={Math.min(box.x0, box.x1)}
            y={Math.min(box.y0, box.y1)}
            width={Math.abs(box.x1 - box.x0)}
            height={Math.abs(box.y1 - box.y0)}
            fill="rgba(1,77,178,.08)"
            stroke={PALETTE.primary}
            strokeWidth={1.5}
            strokeDasharray="4 2"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
        ) : null}
        {lasso && lasso.length > 1 ? (
          <polyline
            points={lasso.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="rgba(1,77,178,.08)"
            stroke={PALETTE.primary}
            strokeWidth={1.5}
            strokeDasharray="4 2"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
        ) : null}

        {/* 圆片边界：置于 die / 叠加图层之上重描一次，避免 die 把圆周描边盖住 */}
        <ellipse cx={cx0} cy={cy0} rx={rB} ry={rB} fill="none" stroke={PALETTE.axis} strokeWidth="1" pointerEvents="none" />

        {/* 边缘排除环 */}
        {showEdge ? (
          <ellipse cx={cx0} cy={cy0} rx={rB * (1 - (geometry?.edge_exclude ?? 0.03))} ry={rB * (1 - (geometry?.edge_exclude ?? 0.03))}
            fill="none" stroke="#0E7490" strokeWidth="0.9" strokeDasharray="4 3" pointerEvents="none" />
        ) : null}

        {/* notch / flat 标记：只有真实识别到缺口时才画，不凭空造一个 fake flat */}
        {notchMark ? (
          <path d={notchMark} fill="none" stroke={PALETTE.ink4} strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round" pointerEvents="none" />
        ) : null}
      </svg>
      {showStats ? (
        <div className="chart-note sm" style={{ alignSelf: 'stretch' }}>
          总 {total} die · Pass {pass} · Fail {total - pass} · 良率 {yieldPct.toFixed(2)}%
          {mean != null && colorMode === 'param' ? ` · μ ${mean.toPrecision(4)} · [${lo.toPrecision(4)}, ${hi.toPrecision(4)}]` : ''}
          {geometry ? ` · ${cols}×${rows} die` : ''}
          {clippedOut > 0 ? ` · 圆外 ${clippedOut} 颗已按圆片边界裁去` : ''}
          {hasMarks ? ` · 标记 ${marks.join(' / ')}` : ''}
        </div>
      ) : null}
      <ChartTooltip tip={tip} />
    </div>
  )
}
