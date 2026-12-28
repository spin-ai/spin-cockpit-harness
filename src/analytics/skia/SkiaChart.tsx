/**
 * Skia 图表画布：所有分析图表统一渲染到 2D canvas（Electron/Chromium 的 Skia 后端），
 * 不再拼 SVG DOM。
 *
 * 约束（对照 Spotfire Constraints 文档）：
 * - 屏显与导出共用同一份 draw 指令；导出固定 1600×900 逻辑尺寸，与窗口大小 / DPR 无关；
 * - 文字走显式字体栈，数字格式不依赖 locale / toLocaleString，避免跨机器差异；
 * - 导出强制 light 主题与白底，避免亮暗主题不同导致的两张图；
 * - 3D 图不支持导出（当前分析插件没有 3D 图，留约束说明）。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { ChartTooltip } from '../chartkit/frame'
import type { TipState } from '../chartkit/frame'
import { skiaTheme, SKIA_LIGHT_THEME } from './theme'
import { panChartView, zoomChartView, type ChartView } from './chartView'
import type { SkiaTheme } from './theme'

export const SKIA_EXPORT_WIDTH = 1600
export const SKIA_EXPORT_HEIGHT = 900

export interface SkiaFrame {
  width: number
  height: number
  theme: SkiaTheme
  /** true 表示当前在导出离屏画布上绘制 */
  export: boolean
  /** 当前悬停项（折线图用来画十字准星线；导出时恒为 null） */
  hover?: string | null
}

export interface SkiaHit {
  x: number
  y: number
  w?: number
  h?: number
  r?: number
  /** 点击后回传给 RecipeChart 的值（通常是对应的类目 / 标签） */
  value?: string
  /** 数据坐标（散点刷选缩放/框选联动用；其他图可只带 value） */
  data?: { x?: number; y?: number; value?: string }
  tip?: { title: string; rows: { label: string; value: string; color?: string }[] }
}

export interface SkiaBrushInfo {
  rect: { x: number; y: number; w: number; h: number }
  values: string[]
  points: { x: number; y: number; label?: string }[]
}

export type SkiaDraw = (ctx: CanvasRenderingContext2D, frame: SkiaFrame) => SkiaHit[] | void

interface CanvasEntry {
  draw: SkiaDraw
  width: number
  height: number
  label: string
}

const registry = new WeakMap<HTMLCanvasElement, CanvasEntry>()

/** chartImage.ts 用来取同一份 draw 指令，在固定尺寸画布上重放导出。 */
export function getSkiaChartEntry(canvas: HTMLCanvasElement | null | undefined): CanvasEntry | null {
  return canvas ? registry.get(canvas) ?? null : null
}

export function renderSkiaToDataUrl(draw: SkiaDraw, opts: { width?: number; height?: number; theme?: SkiaTheme } = {}): string | null {
  if (typeof document === 'undefined') return null
  const width = opts.width ?? SKIA_EXPORT_WIDTH
  const height = opts.height ?? SKIA_EXPORT_HEIGHT
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const theme = opts.theme ?? SKIA_LIGHT_THEME
  ctx.save()
  ctx.fillStyle = theme.bg
  ctx.fillRect(0, 0, width, height)
  try {
    draw(ctx, { width, height, theme, export: true })
  } finally {
    ctx.restore()
  }
  try {
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

function pointInHit(x: number, y: number, hit: SkiaHit): boolean {
  if (hit.r != null) return Math.hypot(x - hit.x, y - hit.y) <= hit.r + 2
  const w = hit.w ?? 0
  const h = hit.h ?? 0
  return x >= hit.x && x <= hit.x + w && y >= hit.y && y <= hit.y + h
}

interface HitIndex {
  cell: number
  map: Map<number, number[]>
  always: number[]
}

/** 命中热区空间索引：把大图（trellis / wafer / scatter）的 O(N) 悬停扫描降到 O(邻居)。 */
function buildHitIndex(hits: SkiaHit[], width: number, height: number): HitIndex {
  const cell = 36
  const map = new Map<number, number[]>()
  const always: number[] = []
  const keyOf = (cx: number, cy: number) => cy * 10000 + cx
  const maxCx = Math.max(0, Math.ceil(width / cell))
  const maxCy = Math.max(0, Math.ceil(height / cell))
  for (let i = 0; i < hits.length; i += 1) {
    const h = hits[i]
    const x0 = h.r != null ? h.x - h.r - 2 : h.x
    const x1 = h.r != null ? h.x + h.r + 2 : h.x + (h.w ?? 0)
    const y0 = h.r != null ? h.y - h.r - 2 : h.y
    const y1 = h.r != null ? h.y + h.r + 2 : h.y + (h.h ?? 0)
    const cx0 = Math.max(0, Math.min(maxCx, Math.floor(x0 / cell)))
    const cx1 = Math.max(0, Math.min(maxCx, Math.floor(x1 / cell)))
    const cy0 = Math.max(0, Math.min(maxCy, Math.floor(y0 / cell)))
    const cy1 = Math.max(0, Math.min(maxCy, Math.floor(y1 / cell)))
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 400) {
      always.push(i)
      continue
    }
    for (let cy = cy0; cy <= cy1; cy += 1) {
      for (let cx = cx0; cx <= cx1; cx += 1) {
        const key = keyOf(cx, cy)
        const list = map.get(key)
        if (list) list.push(i)
        else map.set(key, [i])
      }
    }
  }
  return { cell, map, always }
}

function findHit(index: HitIndex | null, hits: SkiaHit[], x: number, y: number): SkiaHit | null {
  if (!index) {
    for (let i = hits.length - 1; i >= 0; i -= 1) if (pointInHit(x, y, hits[i])) return hits[i]
    return null
  }
  const cx = Math.floor(x / index.cell)
  const cy = Math.floor(y / index.cell)
  const list = index.map.get(cy * 10000 + cx) || []
  let best = -1
  for (let k = list.length - 1; k >= 0; k -= 1) {
    const i = list[k]
    if (i <= best) break
    if (pointInHit(x, y, hits[i])) { best = i; break }
  }
  for (let k = index.always.length - 1; k >= 0; k -= 1) {
    const i = index.always[k]
    if (i > best && pointInHit(x, y, hits[i])) { best = i; break }
  }
  return best >= 0 ? hits[best] : null
}

export function SkiaChart({
  draw,
  width,
  height,
  ariaLabel,
  className,
  onPick,
  onHover,
  onBrush,
  zoomable = false,
  selected,
}: {
  draw: SkiaDraw
  width: number
  height: number
  ariaLabel?: string
  className?: string
  onPick?: (value: string) => void
  onHover?: (value: string | null) => void
  /** 拖拽框选：返回框内的类目值 / 数据点（缩放联动） */
  onBrush?: (info: SkiaBrushInfo) => void
  /** 画布缩放/平移：滚轮缩放、Shift+拖拽或中键拖拽平移、双击复位 */
  zoomable?: boolean
  selected?: string | null
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const hitsRef = useRef<SkiaHit[]>([])
  const hitIndexRef = useRef<HitIndex | null>(null)
  const lastDrawRef = useRef<{
    draw: SkiaDraw; width: number; height: number; ariaLabel: string; theme: SkiaTheme; themeTick: number; selected?: string | null; dpr: number; viewTx: number; viewTy: number; viewScale: number; hover?: string | null
  } | null>(null)
  const pendingMoveRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const moveRafRef = useRef<number | null>(null)
  const lastHoverRef = useRef<string | null>(null)
  const onHoverRef = useRef(onHover)
  onHoverRef.current = onHover
  const onBrushRef = useRef(onBrush)
  onBrushRef.current = onBrush
  const dragRef = useRef<{ x: number; y: number } | null>(null)
  const panRef = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)
  const brushRectRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const suppressClickRef = useRef(false)
  const [brushRect, setBrushRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [view, setView] = useState<ChartView>({ scale: 1, tx: 0, ty: 0 })
  const viewRef = useRef(view)
  viewRef.current = view
  const [panning, setPanning] = useState(false)
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const [tip, setTip] = useState<TipState | null>(null)
  const activeHitRef = useRef<SkiaHit | null>(null)
  const activeHitIndexRef = useRef(-1)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const drawRef = useRef(draw)
  drawRef.current = draw
  const [themeTick, setThemeTick] = useState(0)

  useEffect(() => {
    const root = document.documentElement
    const obs = new MutationObserver(() => setThemeTick((n) => n + 1))
    obs.observe(root, { attributes: true, attributeFilter: ['data-mode', 'data-theme', 'class', 'style'] })
    const fonts = (document as unknown as { fonts?: FontFaceSet }).fonts
    let alive = true
    fonts?.ready?.then(() => { if (alive) setThemeTick((n) => n + 1) }).catch(() => {})
    return () => { alive = false; obs.disconnect() }
  }, [])

  /* 概览有 20+ 张卡片：视口外的画布先不绘制，滚到附近再画（IntersectionObserver） */
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const el = wrapRef.current
    if (!el) return
    const io = new IntersectionObserver((entries) => {
      const hit = entries.some((entry) => entry.isIntersecting)
      if (hit) setVisible(true)
      else setVisible((prev) => (prev ? false : prev))
    }, { rootMargin: '240px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || width <= 0 || height <= 0) return
    registry.set(canvas, { draw: drawRef.current, width, height, label: ariaLabel || 'chart' })
    // 滚出视口时保留已画内容，不 resize / 不 clear；滚回来数据没变直接复用画布
    if (!visible) return
    const baseDpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
    // 缩略图（≤190px）限 1.5x，减少 20+ 张卡片的像素填充量；主图仍 2x
    const dpr = height <= 190 ? Math.min(baseDpr, 1.5) : baseDpr
    const targetW = Math.max(1, Math.round(width * dpr))
    const targetH = Math.max(1, Math.round(height * dpr))
    const theme = skiaTheme()
    const last = lastDrawRef.current
    if (
      last && last.draw === draw && last.width === width && last.height === height
      && last.ariaLabel === (ariaLabel || '') && last.theme === theme && last.themeTick === themeTick && last.selected === selected
      && last.dpr === dpr && canvas.width === targetW && canvas.height === targetH
      && last.viewTx === view.tx && last.viewTy === view.ty && last.viewScale === view.scale
      && last.hover === (hoverKey ?? null)
    ) {
      return
    }
    if (canvas.width !== targetW) canvas.width = targetW
    if (canvas.height !== targetH) canvas.height = targetH
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.save()
    ctx.translate(view.tx, view.ty)
    ctx.scale(view.scale, view.scale)
    try {
      const hits = drawRef.current(ctx, { width, height, theme, export: false, hover: hoverKey })
      hitsRef.current = Array.isArray(hits) ? hits : []
    } catch {
      hitsRef.current = []
    } finally {
      ctx.restore()
    }
    hitIndexRef.current = buildHitIndex(hitsRef.current, width, height)
    lastDrawRef.current = { draw, width, height, ariaLabel: ariaLabel || '', theme, themeTick, selected, dpr, viewTx: view.tx, viewTy: view.ty, viewScale: view.scale, hover: hoverKey ?? null }
  }, [draw, width, height, ariaLabel, themeTick, selected, visible, view, hoverKey])

  const resetView = () => setView({ scale: 1, tx: 0, ty: 0 })

  const locateCoords = (clientX: number, clientY: number): { x: number; y: number; hit: SkiaHit | null } => {
    const canvas = canvasRef.current
    if (!canvas) return { x: 0, y: 0, hit: null }
    const rect = canvas.getBoundingClientRect()
    const v = viewRef.current
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * width
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * height
    const x = (sx - v.tx) / v.scale
    const y = (sy - v.ty) / v.scale
    return { x, y, hit: findHit(hitIndexRef.current, hitsRef.current, x, y) }
  }

  useEffect(() => {
    if (!zoomable) return
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey === false && e.metaKey === false && Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      e.preventDefault()
      const canvas = canvasRef.current
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      const mx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * width
      const my = ((e.clientY - rect.top) / Math.max(1, rect.height)) * height
      const factor = Math.exp(-e.deltaY * 0.0015)
      setView(zoomChartView(viewRef.current, { mx, my, factor, width, height }))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomable, width, height])

  useEffect(() => {
    setView({ scale: 1, tx: 0, ty: 0 })
  }, [width, height])

  const processMove = (clientX: number, clientY: number) => {
    const { hit } = locateCoords(clientX, clientY)
    const wrap = wrapRef.current
    if (!hit?.tip || !wrap) {
      if (lastHoverRef.current != null) { lastHoverRef.current = null; setHoverKey(null); onHoverRef.current?.(null) }
      setTip((prev) => (prev ? null : prev))
      return
    }
    const rect = wrap.getBoundingClientRect()
    setTip({
      x: Math.max(8, Math.min(width - 8, clientX - rect.left)),
      y: Math.max(8, Math.min(height - 8, clientY - rect.top)),
      title: hit.tip.title,
      rows: hit.tip.rows,
    })
    const key = hit.value ?? hit.tip.title
    if (lastHoverRef.current !== key) {
      lastHoverRef.current = key
      setHoverKey(key)
      onHoverRef.current?.(key)
    }
  }

  const handleMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (panRef.current) {
      const canvas = canvasRef.current
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      const dx = ((e.clientX - panRef.current.x) / Math.max(1, rect.width)) * width
      const dy = ((e.clientY - panRef.current.y) / Math.max(1, rect.height)) * height
      setView(panChartView({ scale: viewRef.current.scale, tx: panRef.current.tx, ty: panRef.current.ty }, { dx, dy, width, height }))
      return
    }
    if (dragRef.current && onBrushRef.current) {
      const p = locateCoords(e.clientX, e.clientY)
      const start = dragRef.current
      if (Math.hypot(p.x - start.x, p.y - start.y) > 3) {
        suppressClickRef.current = true
        const nextRect = { x0: start.x, y0: start.y, x1: p.x, y1: p.y }
        brushRectRef.current = nextRect
        setBrushRect(nextRect)
        setTip((prev) => (prev ? null : prev))
      }
      return
    }
    // 指针事件合到一帧一次，避免高频 mousemove 触发 React 连续重渲染
    pendingMoveRef.current = { clientX: e.clientX, clientY: e.clientY }
    if (moveRafRef.current != null) return
    moveRafRef.current = window.requestAnimationFrame(() => {
      moveRafRef.current = null
      const p = pendingMoveRef.current
      pendingMoveRef.current = null
      if (p) processMove(p.clientX, p.clientY)
    })
  }

  const handleLeave = () => {
    if (dragRef.current || panRef.current) return
    if (moveRafRef.current != null) { window.cancelAnimationFrame(moveRafRef.current); moveRafRef.current = null }
    pendingMoveRef.current = null
    lastHoverRef.current = null
    setHoverKey(null)
    setTip((prev) => (prev ? null : prev))
    onHoverRef.current?.(null)
  }

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (zoomable && (e.button === 1 || (e.button === 0 && e.shiftKey))) {
      e.preventDefault()
      const cur = viewRef.current
      panRef.current = { x: e.clientX, y: e.clientY, tx: cur.tx, ty: cur.ty }
      setPanning(true)
      setTip((prev) => (prev ? null : prev))
      try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
      return
    }
    if (!onBrush || e.button !== 0) return
    const p = locateCoords(e.clientX, e.clientY)
    dragRef.current = { x: p.x, y: p.y }
    brushRectRef.current = null
    suppressClickRef.current = false
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
  }

  const finishPan = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!panRef.current) return false
    panRef.current = null
    setPanning(false)
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    suppressClickRef.current = true
    return true
  }

  const finishBrush = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (finishPan(e)) return
    const start = dragRef.current
    dragRef.current = null
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
    const current = brushRectRef.current
    brushRectRef.current = null
    setBrushRect(null)
    if (!start || !current) return
    const p = locateCoords(e.clientX, e.clientY)
    const bx0 = Math.min(start.x, p.x), bx1 = Math.max(start.x, p.x)
    const by0 = Math.min(start.y, p.y), by1 = Math.max(start.y, p.y)
    if (bx1 - bx0 < 5 && by1 - by0 < 5) return
    const values = new Set<string>()
    const points: { x: number; y: number; label?: string }[] = []
    for (const h of hitsRef.current) {
      const hw = h.w ?? 0
      const hh = h.h ?? 0
      const cx = h.x + hw / 2
      const cy = h.y + hh / 2
      const inBox = h.r != null
        ? cx >= bx0 - h.r && cx <= bx1 + h.r && cy >= by0 - h.r && cy <= by1 + h.r
        : hw > 0 && hh > 0
          ? h.x <= bx1 && h.x + hw >= bx0 && h.y <= by1 && h.y + hh >= by0
          : cx >= bx0 && cx <= bx1 && cy >= by0 && cy <= by1
      if (!inBox) continue
      if (h.value != null && h.value !== '') values.add(String(h.value))
      if (h.data && Number.isFinite(h.data.x) && Number.isFinite(h.data.y)) {
        points.push({ x: Number(h.data.x), y: Number(h.data.y), label: h.data.value ?? h.value })
      }
    }
    if (values.size || points.length) {
      onBrushRef.current?.({
        rect: { x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 },
        values: [...values],
        points,
      })
    }
  }

  const handleKeyDown = (e: { key: string; preventDefault: () => void }) => {
    if (!['ArrowRight', 'ArrowLeft', 'Enter', 'Escape'].includes(e.key)) return
    const canvas = canvasRef.current
    if (!canvas) return
    const selectable = hitsRef.current.filter((h) => h.tip && (h.value != null || h.tip.title))
    if (!selectable.length) return
    e.preventDefault()
    if (e.key === 'Escape') {
      activeHitRef.current = null
      activeHitIndexRef.current = -1
      setTip(null)
      setHoverKey(null)
      return
    }
    if (e.key === 'Enter') {
      const cur = activeHitRef.current
      if (cur?.value != null) onPick?.(cur.value)
      return
    }
    const dir = e.key === 'ArrowRight' ? 1 : -1
    let idx = activeHitIndexRef.current
    if (idx < 0 || idx >= selectable.length) idx = dir > 0 ? 0 : selectable.length - 1
    else idx = (idx + dir + selectable.length) % selectable.length
    activeHitIndexRef.current = idx
    const hit = selectable[idx]
    activeHitRef.current = hit
    const rect = canvas.getBoundingClientRect()
    const cx = ((hit.x + (hit.w ?? 0) / 2) / Math.max(1, width)) * rect.width
    const cy = ((hit.y + (hit.h ?? 0) / 2) / Math.max(1, height)) * rect.height
    setTip({
      x: Math.max(8, Math.min(width - 8, cx)),
      y: Math.max(8, Math.min(height - 8, cy)),
      title: hit.tip!.title,
      rows: hit.tip!.rows,
    })
    const key = hit.value ?? hit.tip!.title
    setHoverKey(key)
    onHoverRef.current?.(key)
  }

  const handleClick = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (suppressClickRef.current) { suppressClickRef.current = false; return }
    const { hit } = locateCoords(e.clientX, e.clientY)
    if (hit?.value != null) onPick?.(hit.value)
  }

  useEffect(() => () => {
    if (moveRafRef.current != null) window.cancelAnimationFrame(moveRafRef.current)
  }, [])

  return (
    <div ref={wrapRef} className={`skia-chart${className ? ` ${className}` : ''}`} style={{ width: '100%', height, position: 'relative' }}>
      <canvas
        ref={canvasRef}
        data-skia-chart="1"
        role="img"
        tabIndex={onPick || onBrush ? 0 : undefined}
        aria-label={`${ariaLabel || 'chart'}${onPick || onBrush ? '（可聚焦：方向键浏览数据点，回车选择，Esc 关闭提示）' : ''}`}
        title={zoomable ? '滚轮缩放 · Shift+拖拽 / 中键拖拽平移 · 双击复位 · 拖拽框选联动' : undefined}
        style={{ width: '100%', height, display: 'block', cursor: panning ? 'grabbing' : onBrush ? 'crosshair' : zoomable ? 'zoom-in' : onPick ? 'pointer' : 'default' }}
        onPointerMove={handleMove}
        onPointerLeave={handleLeave}
        onPointerDown={handlePointerDown}
        onPointerUp={finishBrush}
        onPointerCancel={finishBrush}
        onClick={handleClick}
        onDoubleClick={zoomable ? (e) => { e.preventDefault(); resetView() } : undefined}
        onKeyDown={handleKeyDown}
      />
      {brushRect ? (
        <div
          className="skia-brush"
          aria-hidden
          style={{
            left: `${((Math.min(brushRect.x0, brushRect.x1) * view.scale + view.tx) / Math.max(1, width)) * 100}%`,
            top: `${((Math.min(brushRect.y0, brushRect.y1) * view.scale + view.ty) / Math.max(1, height)) * 100}%`,
            width: `${((Math.abs(brushRect.x1 - brushRect.x0) * view.scale) / Math.max(1, width)) * 100}%`,
            height: `${((Math.abs(brushRect.y1 - brushRect.y0) * view.scale) / Math.max(1, height)) * 100}%`,
          }}
        />
      ) : null}
      <ChartTooltip tip={tip} />
    </div>
  )
}
