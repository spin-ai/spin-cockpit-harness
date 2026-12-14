/* ==========================================================================
   chartkit · 标准图表组件基座
   统一契约：ChartFrame（标题 / 图例切换 / 导出 PNG / 放大还原 / 提示层 / 备注）
             + useChartWidth（宽度自适应）+ ChartTooltip + 共享色板与比例尺。
   所有 chartkit 图表都遵循：data · hidden（图例显隐）· marks（联动标记）
             · selected · onPick · onHover · onBrush · config。
   ========================================================================== */

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { openContextMenu } from '../ContextMenu'
import { copyText } from '../utils/clipboard'
import { downloadCsv } from '../utils/csv'

/** ChartFrame 实测宽度上下文：图表据此把 viewBox 宽度对齐容器像素（高度固定，不拉伸变形）。 */
export const FrameWidthCtx = createContext<number | undefined>(undefined)
export function useFrameWidth(): number | undefined {
  return useContext(FrameWidthCtx)
}

/** 将高频事件（mousemove / scroll）合并到每帧一次，避免每次指针移动都触发整图重绘。 */
export function useRafCallback<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  const fnRef = useRef(fn)
  fnRef.current = fn
  const raf = useRef<number | null>(null)
  const pending = useRef<A | null>(null)
  const schedule = useCallback((...args: A) => {
    pending.current = args
    if (raf.current != null) return
    raf.current = requestAnimationFrame(() => {
      raf.current = null
      const next = pending.current
      pending.current = null
      if (next) fnRef.current(...next)
    })
  }, [])
  useEffect(() => () => {
    if (raf.current != null) cancelAnimationFrame(raf.current)
  }, [])
  return schedule
}

/** 图表统一尺寸：优先显式 width → ChartFrame 实测宽度 → 回退值（下限 220px）。 */
export function useChartSize(widthProp: number | undefined, fallback: number): number {
  const ctx = useFrameWidth()
  return Math.max(220, Math.round(widthProp ?? ctx ?? fallback))
}

export const PALETTE = {
  primary: '#014DB2',
  red: '#EF4444',
  amber: '#F59E0B',
  violet: '#A78BFA',
  green: '#10B981',
  series: '#7EB3F5',
  axis: '#CBD5E1',
  grid: '#EEF2F7',
  ink: '#0F172A',
  ink4: '#64748B',
  ink5: '#94A3B8',
} as const

/** 容器宽度自适应：替代固定 width，让图表铺满卡片。 */
export function useChartWidth<T extends HTMLElement>(fallback = 420) {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w && w > 80) setWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { ref, width }
}

/** SVG → PNG 导出（2× 高清，白底）。 */
export function exportSvgPng(svg: SVGSVGElement | null, filename: string) {
  if (!svg) return
  const vb = svg.viewBox.baseVal
  const w = vb?.width || svg.clientWidth || 800
  const h = vb?.height || svg.clientHeight || 400
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', String(w))
  clone.setAttribute('height', String(h))
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
  bg.setAttribute('width', '100%')
  bg.setAttribute('height', '100%')
  bg.setAttribute('fill', '#FFFFFF')
  clone.insertBefore(bg, clone.firstChild)
  const xml = new XMLSerializer().serializeToString(clone)
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }))
  const img = new Image()
  img.onload = () => {
    const dpr = 2
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.scale(dpr, dpr)
      ctx.drawImage(img, 0, 0, w, h)
      const a = document.createElement('a')
      a.href = canvas.toDataURL('image/png')
      a.download = filename.endsWith('.png') ? filename : `${filename}.png`
      a.click()
    }
    URL.revokeObjectURL(url)
  }
  img.src = url
}

export interface TipRow {
  label: string
  value: string
  color?: string
}
export interface TipState {
  x: number
  y: number
  title: string
  rows: TipRow[]
}

export function ChartTooltip({ tip }: { tip: TipState | null }) {
  const ref = useRef<HTMLDivElement>(null)
  /** 贴近窗口右/下边缘时向内推，避免提示被裁掉（12px 间隙由 CSS transform 提供） */
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !tip) return
    el.style.marginLeft = '0px'
    el.style.marginTop = '0px'
    const r = el.getBoundingClientRect()
    const pad = 8
    const vw = window.innerWidth
    const vh = window.innerHeight
    let dx = 0
    let dy = 0
    if (r.right > vw - pad) dx = vw - pad - r.right
    if (r.left + dx < pad) dx = pad - r.left
    if (r.bottom > vh - pad) dy = vh - pad - r.bottom
    if (r.top + dy < pad) dy = pad - r.top
    if (dx) el.style.marginLeft = `${dx}px`
    if (dy) el.style.marginTop = `${dy}px`
  }, [tip])
  if (!tip) return null
  return (
    <div className="cf-tip" ref={ref} style={{ left: tip.x, top: tip.y }}>
      <div className="cf-tip-t">{tip.title}</div>
      {tip.rows.map((r, i) => (
        <div className="cf-tip-r" key={i}>
          {r.color ? <i className="sw" style={{ background: r.color }} /> : null}
          <span>{r.label}</span>
          <b>{r.value}</b>
        </div>
      ))}
    </div>
  )
}

export interface ChartDataExport {
  /** 列名 */
  head: string[]
  /** 行（与 head 对齐） */
  rows: (string | number | null | undefined)[][]
  /** CSV 文件名（不含扩展名）；默认取 exportName */
  filename?: string
}

export interface LegendItem {
  key: string
  label: string
  color: string
  shape?: 'rect' | 'line' | 'dot'
}

export function ChartFrame({
  title,
  sub,
  legend,
  hidden,
  onToggleLegend,
  actions,
  headAction,
  exportName = 'chart',
  note,
  guide,
  children,
  zoomable = true,
  exportData,
  loading = false,
  error,
  shareable = false,
  shareState,
}: {
  title?: string
  sub?: string
  legend?: LegendItem[]
  hidden?: Set<string>
  onToggleLegend?: (key: string) => void
  actions?: ReactNode
  /** 常驻标题行的动作（不随悬停隐藏，如配方「配置」入口） */
  headAction?: ReactNode
  exportName?: string
  note?: ReactNode
  /** 图示说明：一枚示意图 + 「怎么看这张图」的说明（ChartGuide） */
  guide?: ReactNode
  children: (ctx: { width: number }) => ReactNode
  zoomable?: boolean
  /** 底层数据导出（CSV / 复制 TSV）；不传时只导出 PNG */
  exportData?: ChartDataExport
  /** 首次加载中（替代「暂无数据」） */
  loading?: boolean
  /** 请求失败提示 */
  error?: string
  /** 显示「分享」按钮（复制带图表状态的链接） */
  shareable?: boolean
  /** 生成可分享的图表状态（写入链接 ?chart=…，页面可自行回放） */
  shareState?: () => Record<string, unknown>
}) {
  const { ref, width } = useChartWidth<HTMLDivElement>()
  const inlineBody = useRef<HTMLDivElement>(null)
  const zoomBody = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const [zoom, setZoom] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [shared, setShared] = useState(false)
  const exportMenuRef = useRef<HTMLDetailsElement>(null)
  /* 连续缩放视图：k 倍 + 平移 (x,y)，单位 px（作用于 body 内层） */
  const [view, setView] = useState({ k: 1, x: 0, y: 0 })
  const resetZoom = () => setView({ k: 1, x: 0, y: 0 })
  const activeBody = () => (zoom ? zoomBody.current : inlineBody.current)

  /* 滚轮缩放（以光标为锚点）；用原生监听以禁用 passive 默认行为 */
  useEffect(() => {
    const el = activeBody()
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const rect = el.getBoundingClientRect()
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
      setView((v) => {
        const k = Math.min(8, Math.max(1, v.k * factor))
        if (k === 1) return { k: 1, x: 0, y: 0 }
        const s = k / v.k
        return { k, x: cx - (cx - v.x) * s, y: cy - (cy - v.y) * s }
      })
      e.preventDefault()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom])

  const zoomBy = (factor: number) =>
    setView((v) => {
      const k = Math.min(8, Math.max(1, v.k * factor))
      if (k === 1) return { k: 1, x: 0, y: 0 }
      const rect = activeBody()?.getBoundingClientRect()
      const cx = (rect?.width ?? 0) / 2
      const cy = (rect?.height ?? 0) / 2
      const s = k / v.k
      return { k, x: cx - (cx - v.x) * s, y: cy - (cy - v.y) * s }
    })

  /* 缩放态下拖拽平移：捕获阶段拦截，避免与图表自身的点击/刷选冲突 */
  const onDownCapture = (e: ReactMouseEvent) => {
    if (view.k <= 1) return
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
  }
  const onMoveCapture = (e: ReactMouseEvent) => {
    const d = dragRef.current
    if (!d) return
    e.stopPropagation()
    setView((v) => ({ ...v, x: d.vx + (e.clientX - d.x), y: d.vy + (e.clientY - d.y) }))
  }
  const onUpCapture = () => {
    dragRef.current = null
  }

  const closeExportMenu = () => exportMenuRef.current?.removeAttribute('open')

  const doExport = () => {
    const host = activeBody()
    exportSvgPng(host?.querySelector('svg') ?? null, exportName)
    closeExportMenu()
  }

  const doExportCsv = () => {
    if (!exportData) return
    downloadCsv(exportData.filename ?? exportName ?? 'chart', exportData.head, exportData.rows)
    closeExportMenu()
  }

  const doCopyData = async () => {
    if (!exportData) return
    const lines = [
      exportData.head.join('\t'),
      ...exportData.rows.map((r) => r.map((v) => (v == null ? '' : String(v))).join('\t')),
    ]
    await copyText(lines.join('\n'))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1200)
    closeExportMenu()
  }

  const doShare = async () => {
    const url = new URL(window.location.href)
    if (shareState) {
      try {
        url.searchParams.set('chart', encodeURIComponent(JSON.stringify(shareState())))
      } catch {
        /* 状态不可序列化时只分享当前页面 */
      }
    }
    await copyText(url.toString())
    setShared(true)
    window.setTimeout(() => setShared(false), 1400)
  }

  const openChartMenu = (e: ReactMouseEvent) => {
    openContextMenu(e, [
      { id: 'export-png', section: '导出', icon: '⤓', label: '导出 PNG', hint: '2× 高清', onClick: doExport },
      ...(exportData ? [
        { id: 'export-csv', icon: '⤓', label: '导出数据 CSV', onClick: doExportCsv },
        { id: 'copy-data', icon: '⧉', label: '复制数据（TSV）', onClick: () => void doCopyData() },
      ] : []),
      { id: 'chart-sep', separator: true },
      { id: 'report', section: '图表', icon: '＋', label: '加入报告', onClick: () => { window.dispatchEvent(new CustomEvent('ym:report', { detail: { name: title ?? exportName } })) } },
      ...(shareable || shareState ? [{ id: 'share', icon: '↗', label: '复制图表分享链接', onClick: () => void doShare() }] : []),
      ...(guide ? [{ id: 'guide', icon: '?', label: '查看图示说明', onClick: () => setGuideOpen(true) }] : []),
      ...(zoomable ? [
        { id: 'zoom', icon: '⤢', label: '放大查看', onClick: () => setZoom(true) },
        ...(view.k > 1 ? [{ id: 'reset-zoom', icon: '↺', label: '重置缩放', onClick: resetZoom }] : []),
      ] : []),
    ], title ?? exportName, sub)
  }

  /* 全屏可用 Esc 关闭 */
  useEffect(() => {
    if (!zoom) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setZoom(false)
        resetZoom()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom])

  const renderBody = (bodyRef: React.RefObject<HTMLDivElement | null>, w: number) => (
    <div
      className={`cf-body${view.k > 1 ? ' zoomed' : ''}`}
      ref={bodyRef}
      onMouseDownCapture={onDownCapture}
      onMouseMoveCapture={onMoveCapture}
      onMouseUpCapture={onUpCapture}
      onMouseLeave={onUpCapture}
      onDoubleClick={view.k > 1 ? resetZoom : undefined}
      title={view.k > 1 ? '拖拽平移 · 双击复原' : '滚轮缩放'}
    >
      <div
        className="cf-zoomable"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: '0 0' }}
      >
        <FrameWidthCtx.Provider value={w}>
          {error ? (
            <div className="cf-empty cf-error">{error}</div>
          ) : loading ? (
            <div className="cf-skeleton" role="status" aria-live="polite">
              加载中…
            </div>
          ) : (
            children({ width: w })
          )}
        </FrameWidthCtx.Provider>
      </div>
    </div>
  )

  return (
    <div className="cf" ref={ref} onContextMenu={openChartMenu}>
      {title || sub || actions || zoomable ? (
        <div className="cf-head">
          <div className="cf-title">
            {title ? <span className="cf-t">{title}</span> : null}
            {sub ? <span className="cf-s">{sub}</span> : null}
          </div>
          {headAction ? <div className="cf-head-action">{headAction}</div> : null}
          <div className="cf-tools">
            {actions}
            {guide ? (
              <button className={`cf-btn${guideOpen ? ' on' : ''}`} onClick={() => setGuideOpen((v) => !v)} title="查看图示说明">
                ?
              </button>
            ) : null}
            <button
              className="cf-btn"
              title="加入报告"
              onClick={() =>
                window.dispatchEvent(new CustomEvent('ym:report', { detail: { name: title ?? exportName } }))
              }
            >
              报告
            </button>
            {zoomable ? (
              <span className="cf-zoombar">
                <button className="cf-btn" onClick={() => zoomBy(0.8)} title="缩小">－</button>
                <span className="cf-zoom-pct">{Math.round(view.k * 100)}%</span>
                <button className="cf-btn" onClick={() => zoomBy(1.25)} title="放大">＋</button>
                {view.k > 1 ? <button className="cf-btn" onClick={resetZoom} title="复原">复原</button> : null}
              </span>
            ) : null}
            {shareable || shareState ? (
              <button className={`cf-btn${shared ? ' on' : ''}`} onClick={doShare} title="复制带图表状态的链接">
                {shared ? '已复制 ✓' : '分享'}
              </button>
            ) : null}
            {exportData ? (
              <details className="cf-col-picker cf-export-picker" ref={exportMenuRef}>
                <summary className="cf-btn" title="导出图表或数据">导出</summary>
                <div className="cf-col-menu cf-export-menu">
                  <button type="button" className="cf-export-i" onClick={doExport}>
                    导出 PNG
                    <span className="cf-export-hint">2× 高清 · 白底</span>
                  </button>
                  <button type="button" className="cf-export-i" onClick={doExportCsv}>
                    导出数据 CSV
                    <span className="cf-export-hint">{exportData.rows.length.toLocaleString()} 行 · UTF-8 BOM</span>
                  </button>
                  <button type="button" className="cf-export-i" onClick={doCopyData}>
                    {copied ? '已复制 ✓' : '复制数据'}
                    <span className="cf-export-hint">TSV，可直接粘贴到 Excel</span>
                  </button>
                </div>
              </details>
            ) : (
              <button className="cf-btn" onClick={doExport} title="导出 PNG">导出</button>
            )}
            {zoomable ? (
              <button className="cf-btn" onClick={() => setZoom((z) => !z)} title="全屏放大 / 还原">
                {zoom ? '还原' : '全屏'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {legend && legend.length ? (
        <div className="cf-legend">
          {legend.map((l) => {
            const off = hidden?.has(l.key)
            return (
              <button
                key={l.key}
                type="button"
                className={`cf-legend-i${off ? ' off' : ''}`}
                aria-pressed={!off}
                onClick={() => onToggleLegend?.(l.key)}
                title="点击切换显隐"
              >
                <i className={`sw${l.shape === 'line' ? ' line' : l.shape === 'dot' ? ' dot' : ''}`} style={{ background: l.color }} />
                {l.label}
              </button>
            )
          })}
        </div>
      ) : null}

      {guide && guideOpen ? <div className="cf-guide-slot">{guide}</div> : null}

      {renderBody(inlineBody, width)}

      {note ? <div className="chart-note">{note}</div> : null}

      {zoom ? (
        <div className="cf-zoom-mask" onClick={() => setZoom(false)}>
          <div className="cf-zoom" onClick={(e) => e.stopPropagation()}>
            <div className="cf-zoom-head">
              <span>{title ?? '图表'}</span>
              <span className="card-link" onClick={() => setZoom(false)}>关闭</span>
            </div>
            {renderBody(zoomBody, Math.min(1120, Math.max(640, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 120)))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export interface ChartDomain {
  min: number
  max: number
  /** 是否因超距而钐制（被排除的参考线应画在边缘并标越界） */
  clamped: boolean
  inside: (v: number) => boolean
}

/**
 * 计算图表轴域：基础域（数据）∪ 参考值（规格限 / 基线等）。
 * 若参考值距数据区过远（> maxFactor × 基础跨度），则钐制到数据区，
 * 让参考值以「越界标记」形式画在边缘——避免数据被压成一团（比例异常）。
 */
export function domainWith(baseLo: number, baseHi: number, extras: number[] = [], maxFactor = 3): ChartDomain {
  if (!Number.isFinite(baseLo) || !Number.isFinite(baseHi)) {
    return { min: 0, max: 1, clamped: false, inside: () => false }
  }
  const baseSpan = baseHi - baseLo || Math.abs(baseHi) || 1
  const fin = extras.filter((v) => typeof v === 'number' && Number.isFinite(v))
  let lo = Math.min(baseLo, ...fin)
  let hi = Math.max(baseHi, ...fin)
  const maxSpan = baseSpan * maxFactor
  let clamped = false
  if (hi - lo > maxSpan) {
    const mid = (baseLo + baseHi) / 2
    lo = Math.max(lo, mid - maxSpan / 2)
    hi = Math.min(hi, mid + maxSpan / 2)
    clamped = true
  }
  const pad = (hi - lo) * 0.05 || baseSpan * 0.05
  const min = lo - pad
  const max = hi + pad
  return { min, max, clamped, inside: (v: number) => v >= min && v <= max }
}

/** 从鼠标事件取相对 SVG 的像素坐标（用于 tooltip 定位）。 */
export function svgLocal(e: { clientX: number; clientY: number; currentTarget: EventTarget & Element }) {
  const el = e.currentTarget as SVGElement
  const svg = el.ownerSVGElement ?? (el as unknown as SVGSVGElement)
  const r = svg.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height }
}


/** 指针 → tooltip 实际定位容器（最近的非 static 祖先）的局部坐标。
 *
 * `ChartTooltip` 是 `position:absolute`，它的基准是最近的非 static 祖先；而 `svgLocal`
 * 给的是相对 SVG 的坐标。当 SVG 比容器窄并居中（如相关矩阵按格子尺寸收紧宽度）时，
 * 两者会差一个居中偏移。需要 tooltip 跟手时用这个函数，不要直接用 svgLocal。
 */
export function frameLocal(e: { clientX: number; clientY: number; currentTarget: EventTarget & Element }) {
  const el = e.currentTarget
  const svg = (el as SVGElement).ownerSVGElement ?? (el as unknown as SVGSVGElement)
  let host: Element = svg
  let node: Element | null = el
  while (node) {
    if (getComputedStyle(node).position !== 'static') {
      host = node
      break
    }
    node = node.parentElement
  }
  const r = host.getBoundingClientRect()
  return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height }
}


/** 读取分享链接里的图表状态（ChartFrame `shareState` 写入的 `?chart=`）。
 *
 *  const shared = readSharedChartState<{ overlay?: boolean }>()
 *  const [overlay, setOverlay] = useState(!!shared?.overlay)
 */
export function readSharedChartState<T = Record<string, unknown>>(): T | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = new URLSearchParams(window.location.search).get('chart')
    if (!raw) return null
    return JSON.parse(decodeURIComponent(raw)) as T
  } catch {
    return null
  }
}

/* ---------- 轴刻度：线性 / 对数 ---------- */
export type AxisScale = 'linear' | 'log'

const LOG_EPS = 1e-9

/** 对数变换（≤0 的值夹到下限，调用方应先判断：对数轴忽略 ≤0 的点） */
export function logT(v: number): number {
  return Math.log10(Math.max(v, LOG_EPS))
}

/** 对数轴刻度标签：小/大数用科学计数，其余保留 3 位有效数字 */
export function fmtLogTick(v: number): string {
  const a = Math.abs(v)
  if (!a) return '0'
  if (a >= 1e4 || a < 1e-3) return v.toExponential(0).replace('e+', 'e')
  return String(Number(v.toPrecision(3)))
}

/** 对数轴刻度：取 [lo, hi] 内的 10^k（过多时抽稀，过少时补几何中点） */
export function logTicks(lo: number, hi: number): number[] {
  const a = Math.max(Math.min(lo, hi), LOG_EPS)
  const b = Math.max(Math.max(lo, hi), a * 1.000001)
  const e0 = Math.floor(Math.log10(a))
  const e1 = Math.ceil(Math.log10(b))
  const out: number[] = []
  for (let e = e0; e <= e1; e++) {
    const v = Number(Math.pow(10, e).toPrecision(3))
    if (v >= a * 0.999 && v <= b * 1.001) out.push(v)
  }
  if (out.length >= 2) {
    if (out.length <= 6) return out
    const step = Math.ceil(out.length / 5)
    return out.filter((_, i) => i % step === 0 || i === out.length - 1)
  }
  return [b, Math.sqrt(a * b), a]
}
