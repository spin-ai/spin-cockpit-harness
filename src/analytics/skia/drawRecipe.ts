/**
 * RecipeChart 的 Skia 2D 绘制实现（所有图共用 Canvas2D / Skia 后端）。
 * 只负责画和登记点击热区；标题 / 图例 / 导出工具栏仍在 React 外壳。
 */
import type { ChartRecipe, RecipeChartData } from '../chartkit/recipe.ts'
import type { SkiaFrame, SkiaHit } from './SkiaChart.ts'
import { fmtNum, fmtPct, fmtCompact, clipText } from './theme.ts'
import { binColor } from '../chartkit/theme.ts'
import { dedupeCells, seqColor } from '../chartkit/wafer.ts'

const FONT_SIZE = 10.5

function text(
  ctx: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  color: string,
  opts: { align?: CanvasTextAlign; size?: number; weight?: number; font?: string; baseline?: CanvasTextBaseline; maxWidth?: number; rotate?: number } = {},
) {
  ctx.save()
  ctx.fillStyle = color
  const size = opts.size ?? FONT_SIZE
  ctx.font = `${opts.weight ?? 400} ${size}px ${opts.font ?? skiaFont()}`
  ctx.textAlign = opts.align ?? 'left'
  ctx.textBaseline = opts.baseline ?? 'alphabetic'
  if (opts.rotate) {
    ctx.translate(x, y)
    ctx.rotate(opts.rotate)
    x = 0
    y = 0
  }
  const label = opts.maxWidth ? clipText(ctx, value, opts.maxWidth) : value
  ctx.fillText(label, x, y)
  ctx.restore()
}
function skiaFont(): string {
  // 与 SkiaChart 的主题字体栈保持一致；屏显走已加载的 CSS 字体，导出由同一浏览器光栅化
  return '"Geist Variable", Geist, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width = 1, dash?: number[]) {
  ctx.beginPath()
  ctx.strokeStyle = color
  ctx.lineWidth = width
  if (dash) {
    ctx.save()
    ctx.setLineDash(dash)
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.stroke()
    ctx.restore()
    return
  }
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string) {
  if (w <= 0 || h <= 0) return
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
}

function circle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, fill: string, stroke?: string, lw = 1) {
  ctx.beginPath()
  ctx.arc(cx, cy, Math.max(0.5, r), 0, Math.PI * 2)
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = lw
    ctx.stroke()
  }
}

function niceDomain(min: number, max: number): [number, number] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  if (min === max) {
    const pad = Math.abs(min) > 1 ? Math.abs(min) * 0.1 : 1
    return [min - pad, max + pad]
  }
  return [min, max]
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  if (min === max) return [min]
  const span = max - min
  const step0 = span / Math.max(1, count)
  const mag = 10 ** Math.floor(Math.log10(Math.abs(step0) || 1))
  const norm = step0 / mag
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag
  const start = Math.ceil(min / step) * step
  const out: number[] = []
  for (let v = start; v <= max + step * 1e-6; v += step) {
    out.push(Number(v.toPrecision(10)))
    if (out.length > 30) break
  }
  return out
}

interface Plot { x: number; y: number; w: number; h: number }

function drawYAxis(
  ctx: CanvasRenderingContext2D,
  frame: SkiaFrame,
  plot: Plot,
  min: number,
  max: number,
  opts: { log?: boolean; suffix?: string; ticks?: number } = {},
) {
  const th = frame.theme
  const yOf = (v: number) => {
    if (opts.log) {
      const lo = Math.log10(Math.max(1e-9, min))
      const hi = Math.log10(Math.max(1e-9, max))
      return plot.y + plot.h - ((Math.log10(Math.max(1e-9, v)) - lo) / (hi - lo || 1)) * plot.h
    }
    return plot.y + plot.h - ((v - min) / (max - min || 1)) * plot.h
  }
  let ticks: number[]
  if (opts.log && min > 0 && max > 0) {
    const lo = Math.floor(Math.log10(min))
    const hi = Math.ceil(Math.log10(max))
    ticks = []
    for (let p = lo; p <= hi; p += 1) ticks.push(10 ** p)
  } else {
    ticks = niceTicks(min, max, opts.ticks ?? 4)
  }
  for (const t of ticks) {
    const y = yOf(t)
    if (y < plot.y - 1 || y > plot.y + plot.h + 1) continue
    line(ctx, plot.x, y, plot.x + plot.w, y, th.grid)
    line(ctx, plot.x - 3, y, plot.x, y, th.axis)
    text(ctx, `${fmtCompact(t)}${opts.suffix ?? ''}`, plot.x - 6, y + 3.5, th.ink4, { align: 'right', size: 10 })
  }
  return yOf
}

function drawXLabels(
  ctx: CanvasRenderingContext2D,
  frame: SkiaFrame,
  labels: string[],
  xOf: (i: number) => number,
  y: number,
  maxWidth: number,
) {
  const th = frame.theme
  if (!labels.length) return
  const xs = labels.map((_, i) => xOf(i))
  const avgGap = labels.length > 1 ? Math.abs(xs[xs.length - 1] - xs[0]) / (labels.length - 1) : maxWidth
  const allowed = Math.max(28, Math.min(120, avgGap * 0.9))
  let lastRight = -Infinity
  ctx.save()
  ctx.font = `400 10px ${skiaFont()}`
  for (let i = 0; i < labels.length; i += 1) {
    const label = clipText(ctx, String(labels[i] ?? ''), allowed)
    const w = ctx.measureText(label).width
    const x = xs[i]
    if (x - w / 2 < lastRight + 6) continue
    if (x + w / 2 > frame.width - 2) continue
    text(ctx, label, x, y, th.ink4, { align: 'center', size: 10 })
    lastRight = x + w / 2
  }
  ctx.restore()
}

function drawTickLabels(
  ctx: CanvasRenderingContext2D,
  frame: SkiaFrame,
  ticks: { x: number; label: string }[],
  y: number,
) {
  const th = frame.theme
  ctx.save()
  ctx.font = `400 10px ${skiaFont()}`
  let lastRight = -Infinity
  for (const t of ticks) {
    const label = clipText(ctx, t.label, 96)
    const w = ctx.measureText(label).width
    if (t.x - w / 2 < lastRight + 6) continue
    if (t.x - w / 2 < 2 || t.x + w / 2 > frame.width - 2) continue
    text(ctx, label, t.x, y, th.ink4, { align: 'center', size: 10 })
    lastRight = t.x + w / 2
  }
  ctx.restore()
}

function addHit(hits: SkiaHit[], hit: SkiaHit) {
  hits.push(hit)
}

function drawEmpty(ctx: CanvasRenderingContext2D, frame: SkiaFrame, message = '暂无数据') {
  text(ctx, message, frame.width / 2, frame.height / 2, frame.theme.ink4, { align: 'center', size: 12 })
}

/** 统一入口：按 data.kind 画图并返回点击热区。 */
export function drawRecipeChart(
  ctx: CanvasRenderingContext2D,
  frame: SkiaFrame,
  data: RecipeChartData,
  recipe: ChartRecipe,
  opts: { selected?: string | null; maxRows?: number } = {},
): SkiaHit[] {
  const hits: SkiaHit[] = []
  const th = frame.theme
  const W = frame.width
  const H = frame.height
  ctx.save()
  ctx.textRendering = 'geometricPrecision'

  switch (data.kind) {
    case 'bar': {
      const rows = data.rows.slice(0, Math.max(1, opts.maxRows ?? 20))
      if (!rows.length) { drawEmpty(ctx, frame); break }
      const totalOf = (r: (typeof rows)[number]) => (r.parts?.length ? r.parts.reduce((a, b) => a + b.value, 0) : r.value)
      const autoDiv = recipe.diverging ?? rows.some((r) => totalOf(r) < 0)
      const maxAbs = Math.max(...rows.map((r) => Math.abs(totalOf(r))), 1)
      const vertical = recipe.vertical ?? true
      if (vertical) {
        const plot: Plot = { x: 46, y: 18, w: W - 70, h: H - 52 }
        const yMin = autoDiv ? -maxAbs : 0
        const yMax = autoDiv ? maxAbs : maxAbs * 1.08
        const yOf = drawYAxis(ctx, frame, plot, yMin, yMax, { suffix: recipe.unitSuffix ?? '' })
        const zeroY = yOf(0)
        line(ctx, plot.x, zeroY, plot.x + plot.w, zeroY, th.axis)
        const step = plot.w / Math.max(1, rows.length)
        const bw = Math.max(4, Math.min(38, step * 0.58))
        const refY = Array.isArray(recipe.refY) ? recipe.refY : []
        for (const rv of refY) {
          const y = yOf(rv)
          line(ctx, plot.x, y, plot.x + plot.w, y, th.amber, 1, [4, 3])
          text(ctx, fmtNum(rv), plot.x + plot.w - 2, y - 3, th.amber, { align: 'right', size: 10 })
        }
        rows.forEach((r, i) => {
          const total = totalOf(r)
          const x = plot.x + step * i + (step - bw) / 2
          const y = Math.min(yOf(total), zeroY)
          const h = Math.max(1, Math.abs(zeroY - yOf(total)))
          const color = (r as { color?: string }).color || th.primary
          const dim = opts.selected != null && opts.selected !== r.label
          ctx.globalAlpha = dim ? 0.35 : 0.9
          if (r.parts?.length) {
            let acc = 0
            r.parts.forEach((part, pi) => {
              const py0 = yOf(acc + part.value)
              acc += part.value
              const py = Math.min(py0, zeroY)
              const ph = Math.max(1, Math.abs(part.value / maxAbs) * (autoDiv ? plot.h / 2 : plot.h))
              roundRect(ctx, x, py, bw, ph, 1.5, part.color || th.series[pi % th.series.length])
            })
          } else {
            roundRect(ctx, x, y, bw, h, 1.5, color)
          }
          ctx.globalAlpha = 1
          if (rows.length <= 12 && step >= 36) {
            const vy = total >= 0 ? Math.min(yOf(total) - 4, zeroY - 4) : Math.max(yOf(total) + 12, zeroY + 12)
            text(ctx, fmtCompact(total), x + bw / 2, vy, th.ink4, { align: 'center', size: 10, maxWidth: Math.max(24, step - 4) })
          }
          const labelStep = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(plot.w / 44))))
          if (i % labelStep === 0) {
            text(ctx, String(r.label), x + bw / 2 + (labelStep > 1 ? (labelStep - 1) * step / 2 : 0), H - 10, th.ink4, {
              align: 'center', size: 10, maxWidth: Math.max(32, Math.min(100, step * labelStep - 4)),
            })
          }
          addHit(hits, {
            x: x - 2, y: Math.min(y, zeroY) - 2, w: bw + 4, h: h + 4, value: r.label,
            tip: {
              title: r.label,
              rows: (r.parts?.length ? r.parts.map((pt, pi) => ({ label: pt.label, value: fmtNum(pt.value), color: pt.color || th.series[pi % th.series.length] })) : [{ label: '值', value: fmtNum(total), color }]),
            },
          })
        })
      } else {
        const labelWidth = Math.min(132, Math.max(56, Math.max(...rows.map((r) => String(r.label).length)) * 6.2))
        const rowH = Math.min(28, Math.max(10, (H - 18) / Math.max(1, rows.length)))
        const plot: Plot = { x: labelWidth, y: 8, w: W - labelWidth - 66, h: H - 16 }
        const zero = autoDiv ? plot.x + plot.w / 2 : plot.x
        const span = autoDiv ? plot.w / 2 : plot.w
        if (autoDiv) line(ctx, zero, plot.y, zero, plot.y + plot.h, th.axis)
        rows.forEach((r, i) => {
          const y = plot.y + i * rowH
          const total = totalOf(r)
          const bw = Math.max(1, (Math.abs(total) / maxAbs) * span)
          const x = total >= 0 ? zero : zero - bw
          const color = (r as { color?: string }).color || th.primary
          roundRect(ctx, x, y + rowH * 0.16, bw, Math.max(3, rowH * 0.68), 1.5, color)
          text(ctx, String(r.label), plot.x - 6, y + rowH * 0.66, th.ink4, { align: 'right', size: 10, maxWidth: plot.x - 8 })
          text(ctx, fmtCompact(total), W - 6, y + rowH * 0.66, th.ink4, { align: 'right', size: 10, maxWidth: 56 })
          addHit(hits, {
            x: plot.x, y, w: plot.w, h: rowH, value: r.label,
            tip: { title: r.label, rows: [{ label: '值', value: fmtNum(total), color }] },
          })
        })
      }
      break
    }

    case 'line': {
      const { labels, series } = data
      if (!labels.length || !series.length) { drawEmpty(ctx, frame); break }
      const missingMode = recipe.missingMode ?? 'break'
      const effValues = (s: (typeof series)[number]) => s.values.map((v) => (Number.isFinite(v) ? v : missingMode === 'zero' ? 0 : NaN))
      const all = series.flatMap((s) => effValues(s).filter(Number.isFinite))
      if (!all.length) { drawEmpty(ctx, frame); break }
      let lo = recipe.yMin != null ? Number(recipe.yMin) : Math.min(...all)
      let hi = recipe.yMax != null ? Number(recipe.yMax) : Math.max(...all)
      if (lo === hi) { lo -= 1; hi += 1 }
      const pad = (hi - lo) * 0.08
      if (recipe.yMin == null) lo -= pad
      if (recipe.yMax == null) hi += pad
      if (!(recipe.yScale === 'log')) {
        if (lo > 0 && lo < (hi - lo) * 0.5) lo = 0
      }
      const plot: Plot = { x: 48, y: 16, w: W - 72, h: H - 48 }
      const yOf = drawYAxis(ctx, frame, plot, lo, hi, { log: recipe.yScale === 'log', suffix: recipe.unitSuffix ?? '' })
      const xOf = (i: number) => plot.x + (labels.length <= 1 ? plot.w / 2 : (i / (labels.length - 1)) * plot.w)
      drawXLabels(ctx, frame, labels, xOf, H - 10, plot.w)
      const refY = Array.isArray(recipe.refY) ? recipe.refY : []
      for (const rv of refY) {
        const y = yOf(rv)
        line(ctx, plot.x, y, plot.x + plot.w, y, th.amber, 1, [4, 3])
      }
      series.forEach((s, si) => {
        const color = recipe.yColor || s.color || th.series[si % th.series.length]
        const vals = effValues(s)
        const pts = vals.map((v, i) => (Number.isFinite(v) ? { i, v, x: xOf(i), y: yOf(v) } : null)).filter(Boolean) as { i: number; v: number; x: number; y: number }[]
        if (!pts.length) return
        // break：缺失值处断开；skip：跳过缺失点直接连线；zero：缺失当 0
        const segments: { i: number; v: number; x: number; y: number }[][] = []
        let cur: { i: number; v: number; x: number; y: number }[] = []
        for (let i = 0; i < vals.length; i += 1) {
          const v = vals[i]
          if (Number.isFinite(v)) cur.push({ i, v, x: xOf(i), y: yOf(v) })
          else if (missingMode === 'break') { if (cur.length) segments.push(cur); cur = [] }
        }
        if (cur.length) segments.push(cur)
        const drawPts = segments.flat()
        if (recipe.lineStyle === 'area') {
          for (const seg of segments) {
            ctx.save()
            ctx.beginPath()
            ctx.moveTo(seg[0].x, plot.y + plot.h)
            for (const p of seg) ctx.lineTo(p.x, p.y)
            ctx.lineTo(seg[seg.length - 1].x, plot.y + plot.h)
            ctx.closePath()
            ctx.globalAlpha = 0.15
            ctx.fillStyle = color
            ctx.fill()
            ctx.restore()
          }
        }
        if (recipe.lineStyle === 'bar') {
          const bw = Math.max(2, plot.w / Math.max(1, labels.length) * 0.55)
          for (const p of drawPts) roundRect(ctx, p.x - bw / 2, p.y, bw, plot.y + plot.h - p.y, 1.5, color)
        } else {
          for (const seg of segments) {
            ctx.save()
            ctx.beginPath()
            ctx.strokeStyle = color
            ctx.lineWidth = 2
            seg.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
            ctx.stroke()
            ctx.restore()
          }
          if (drawPts.length <= 30 || opts.selected != null) {
            for (const p of drawPts) circle(ctx, p.x, p.y, 2.3, color)
          }
        }
      })
      // 每个 X 类目一条透明竖带命中：hover 时 tooltip 汇总所有系列，并画十字准星
      const bandW = labels.length > 1 ? plot.w / (labels.length - 1) : plot.w
      const maxBands = labels.length <= 400 ? labels.length : 0
      if (!maxBands) {
        // 类目很多时退回逐点命中，避免热区数量爆炸
        for (const s of series) {
          const color = recipe.yColor || s.color || th.primary
          const vals = effValues(s)
          vals.forEach((v, i) => {
            if (!Number.isFinite(v)) return
            addHit(hits, {
              x: xOf(i) - 8, y: yOf(v) - 8, w: 16, h: 16, value: labels[i],
              tip: { title: String(labels[i]), rows: [{ label: s.label, value: `${fmtNum(v)}${recipe.unitSuffix ?? ''}`, color }] },
            })
          })
        }
      }
      for (let i = 0; i < maxBands; i += 1) {
        const cx = xOf(i)
        const x = Math.max(plot.x, cx - bandW / 2)
        const w = Math.min(plot.x + plot.w - x, bandW)
        addHit(hits, {
          x, y: plot.y, w: Math.max(2, w), h: plot.h, value: labels[i],
          tip: {
            title: String(labels[i]),
            rows: series.map((s, si) => {
              const v = effValues(s)[i]
              const color = recipe.yColor || s.color || th.series[si % th.series.length]
              return { label: s.label, value: Number.isFinite(v) ? `${fmtNum(v)}${recipe.unitSuffix ?? ''}` : '—', color }
            }),
          },
        })
      }
      const marker = frame.hover ?? opts.selected ?? null
      if (marker != null) {
        const idx = labels.findIndex((l) => l === marker)
        if (idx >= 0) line(ctx, xOf(idx), plot.y, xOf(idx), plot.y + plot.h, th.ink4, 1, [3, 3])
      }
      break
    }

    case 'scatter': {
      const pts = data.points
      if (!pts.length) { drawEmpty(ctx, frame); break }
      const xs = pts.map((p) => p.x).filter((v) => Number.isFinite(v) && (recipe.xScale !== 'log' || v > 0))
      const ys = pts.map((p) => p.y).filter((v) => Number.isFinite(v) && (recipe.yScale !== 'log' || v > 0))
      if (!xs.length || !ys.length) { drawEmpty(ctx, frame); break }
      let xmin = recipe.xMin != null ? Number(recipe.xMin) : Math.min(...xs)
      let xmax = recipe.xMax != null ? Number(recipe.xMax) : Math.max(...xs)
      let ymin = recipe.yMin != null ? Number(recipe.yMin) : Math.min(...ys)
      let ymax = recipe.yMax != null ? Number(recipe.yMax) : Math.max(...ys)
      ;[xmin, xmax] = niceDomain(xmin, xmax)
      ;[ymin, ymax] = niceDomain(ymin, ymax)
      const plot: Plot = { x: 48, y: 16, w: W - 72, h: H - 46 }
      const xOf = (v: number) => recipe.xScale === 'log'
        ? plot.x + ((Math.log10(Math.max(1e-9, v)) - Math.log10(Math.max(1e-9, xmin))) / ((Math.log10(xmax) - Math.log10(xmin)) || 1)) * plot.w
        : plot.x + ((v - xmin) / (xmax - xmin || 1)) * plot.w
      const yOf = drawYAxis(ctx, frame, plot, ymin, ymax, { log: recipe.yScale === 'log', suffix: recipe.unitSuffix ?? '' })
      line(ctx, plot.x, plot.y + plot.h, plot.x + plot.w, plot.y + plot.h, th.axis)
      const xTicks = niceTicks(xmin, xmax, 4)
      for (const t of xTicks) {
        const x = xOf(t)
        if (x < plot.x - 1 || x > plot.x + plot.w + 1) continue
        line(ctx, x, plot.y, x, plot.y + plot.h, th.grid)
      }
      drawTickLabels(ctx, frame, xTicks.map((t) => ({ x: xOf(t), label: fmtCompact(t) })), H - 10)
      for (const rv of recipe.refX ?? []) line(ctx, xOf(rv), plot.y, xOf(rv), plot.y + plot.h, th.amber, 1, [4, 3])
      for (const rv of recipe.refY ?? []) line(ctx, plot.x, yOf(rv), plot.x + plot.w, yOf(rv), th.amber, 1, [4, 3])
      const jitterOf = (idx: number, axis: number) => {
        if (!recipe.jitter || recipe.scatterMode === 'density') return 0
        const v = Math.sin((idx + 1) * (axis ? 78.233 : 12.9898)) * 43758.5453
        return (v - Math.floor(v) - 0.5) * 5
      }
      const plotted = pts.map((p, idx) => {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null
        if (recipe.xScale === 'log' && p.x <= 0) return null
        if (recipe.yScale === 'log' && p.y <= 0) return null
        return { p, idx, x: xOf(p.x) + jitterOf(idx, 0), y: yOf(p.y) + jitterOf(idx, 1) }
      }).filter(Boolean) as { p: (typeof pts)[number]; idx: number; x: number; y: number }[]

      if (recipe.scatterMode === 'density') {
        const cols = 28, rows = 18
        const grid = new Float64Array(cols * rows)
        for (const item of plotted) {
          const cx = Math.min(cols - 1, Math.max(0, Math.floor(((item.x - plot.x) / plot.w) * cols)))
          const cy = Math.min(rows - 1, Math.max(0, Math.floor(((item.y - plot.y) / plot.h) * rows)))
          grid[cy * cols + cx] += 1
        }
        const max = Math.max(1, ...grid)
        for (let cy = 0; cy < rows; cy += 1) for (let cx = 0; cx < cols; cx += 1) {
          const count = grid[cy * cols + cx]
          if (!count) continue
          ctx.globalAlpha = Math.min(0.95, 0.15 + (count / max) * 0.8)
          roundRect(ctx, plot.x + (cx / cols) * plot.w, plot.y + (cy / rows) * plot.h, plot.w / cols + 0.5, plot.h / rows + 0.5, 1.5, th.primary)
          ctx.globalAlpha = 1
        }
      } else {
        // 误差棒（Error ±）
        for (const item of plotted) {
          const err = item.p.error?.y
          if (err == null || !Number.isFinite(err) || err <= 0) continue
          const ya = yOf(item.p.y + err)
          const yb = yOf(Math.max(0, item.p.y - err))
          if (!Number.isFinite(ya) || !Number.isFinite(yb)) continue
          line(ctx, item.x, ya, item.x, yb, th.ink4, 1)
          line(ctx, item.x - 3.5, ya, item.x + 3.5, ya, th.ink4, 1)
          line(ctx, item.x - 3.5, yb, item.x + 3.5, yb, th.ink4, 1)
        }
        // 批量按颜色画圆（单条 path + 一次 fill），4000 点比逐点 save/restore 快一个量级
        const byColor = new Map<string, { x: number; y: number; p: (typeof pts)[number] }[]>()
        for (const item of plotted) {
          const { p, x, y } = item
          const color = p.color || th.primary
          const arr = byColor.get(color) || []
          arr.push({ x, y, p })
          byColor.set(color, arr)
          addHit(hits, {
            x: x - 7, y: y - 7, w: 14, h: 14, value: p.label ?? fmtNum(p.x),
            data: { x: p.x, y: p.y, value: p.label ?? fmtNum(p.x) },
            tip: {
              title: p.label ?? '点',
              rows: [
                { label: data.xLabel || 'X', value: fmtNum(p.x) },
                { label: data.yLabel || 'Y', value: fmtNum(p.y) },
                ...(p.error?.y != null ? [{ label: '误差 ±', value: fmtNum(p.error.y) }] : []),
              ],
            },
          })
        }
        for (const [color, list] of byColor) {
          ctx.beginPath()
          for (const item of list) {
            ctx.moveTo(item.x + 3, item.y)
            ctx.arc(item.x, item.y, 3, 0, Math.PI * 2)
          }
          ctx.fillStyle = color
          ctx.fill()
          ctx.strokeStyle = th.surface
          ctx.lineWidth = 1
          ctx.stroke()
        }
      }
      // 回归趋势线（最小二乘 + R²）
      if (recipe.trendline) {
        const fitPts = pts.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && (recipe.xScale !== 'log' || p.x > 0) && (recipe.yScale !== 'log' || p.y > 0))
        if (fitPts.length >= 2) {
          const n = fitPts.length
          const mx = fitPts.reduce((a, p) => a + p.x, 0) / n
          const my = fitPts.reduce((a, p) => a + p.y, 0) / n
          let sxx = 0, sxy = 0, syy = 0
          for (const p of fitPts) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy }
          if (sxx > 0) {
            const slope = sxy / sxx
            const intercept = my - slope * mx
            const r2 = syy > 0 ? (sxy * sxy) / (sxx * syy) : 1
            const xlo = Math.min(...fitPts.map((p) => p.x)), xhi = Math.max(...fitPts.map((p) => p.x))
            const yA = intercept + slope * xlo, yB = intercept + slope * xhi
            if (Number.isFinite(yA) && Number.isFinite(yB)) {
              line(ctx, xOf(xlo), yOf(yA), xOf(xhi), yOf(yB), th.violet, 1.8, [6, 4])
              text(ctx, `趋势 y=${fmtNum(slope, 4)}x${intercept >= 0 ? '+' : ''}${fmtNum(intercept, 4)} · R²=${fmtNum(r2, 4)}`, plot.x + 4, plot.y + 12, th.violet, { size: 10 })
            }
          }
        }
      }
      break
    }

    case 'box':
    case 'box_stats': {
      const groups = data.groups
      if (!groups.length) { drawEmpty(ctx, frame); break }
      const lo = Math.min(...groups.map((g) => g.min))
      const hi = Math.max(...groups.map((g) => g.max))
      const [ymin, ymax] = niceDomain(lo, hi)
      const plot: Plot = { x: 48, y: 16, w: W - 72, h: H - 46 }
      const yOf = drawYAxis(ctx, frame, plot, ymin, ymax)
      const step = plot.w / Math.max(1, groups.length)
      const bw = Math.max(6, Math.min(36, step * 0.52))
      groups.forEach((g, i) => {
        const cx = plot.x + step * i + step / 2
        const x = cx - bw / 2
        const color = th.series[i % th.series.length]
        line(ctx, cx, yOf(g.max), cx, yOf(g.min), th.ink4, 1)
        line(ctx, cx - bw / 3, yOf(g.max), cx + bw / 3, yOf(g.max), th.ink4, 1)
        line(ctx, cx - bw / 3, yOf(g.min), cx + bw / 3, yOf(g.min), th.ink4, 1)
        const q3 = yOf(g.q3)
        const q1 = yOf(g.q1)
        roundRect(ctx, x, q3, bw, Math.max(1, q1 - q3), 1.5, color)
        ctx.globalAlpha = 0.28
        ctx.fillStyle = th.surface
        ctx.fill()
        ctx.globalAlpha = 1
        line(ctx, x, yOf(g.median), x + bw, yOf(g.median), th.ink, 2)
        circle(ctx, cx, yOf(g.mean), 2.5, th.surface, th.red, 1.4)
        if (recipe.showCI && g.count > 1 && g.std > 0) {
          const half = (1.96 * g.std) / Math.sqrt(g.count)
          const ya = yOf(g.mean + half), yb = yOf(g.mean - half)
          if (Number.isFinite(ya) && Number.isFinite(yb)) {
            line(ctx, cx, ya, cx, yb, th.green, 1.3)
            line(ctx, cx - 4, ya, cx + 4, ya, th.green, 1.3)
            line(ctx, cx - 4, yb, cx + 4, yb, th.green, 1.3)
          }
        }
        const ptsRaw = (g as { points?: number[] }).points
        if (recipe.showPoints && Array.isArray(ptsRaw) && ptsRaw.length) {
          const step = Math.max(1, Math.floor(ptsRaw.length / 240))
          ctx.save()
          ctx.globalAlpha = 0.35
          for (let k = 0; k < ptsRaw.length; k += step) {
            const j = (Math.sin((k + 1) * 12.9898) * 43758.5453)
            const jx = cx + ((j - Math.floor(j)) - 0.5) * Math.max(4, bw * 0.8)
            circle(ctx, jx, yOf(ptsRaw[k]), 1.7, color)
          }
          ctx.restore()
        }
        const boxStep = Math.max(1, Math.ceil(groups.length / Math.max(1, Math.floor(plot.w / 34))))
        if (i % boxStep === 0) text(ctx, String(g.label), cx, H - 10, th.ink4, { align: 'center', size: 10, maxWidth: Math.max(28, step * boxStep - 4) })
        addHit(hits, {
          x: cx - bw / 2 - 2, y: q3 - 2, w: bw + 4, h: Math.max(8, q1 - q3 + 4), value: g.label,
          tip: {
            title: g.label,
            rows: [
              { label: '中位数', value: fmtNum(g.median) },
              { label: 'Q1–Q3', value: `${fmtNum(g.q1)} – ${fmtNum(g.q3)}` },
              { label: '均值', value: fmtNum(g.mean) },
              { label: 'n', value: String(g.count) },
            ],
          },
        })
      })
      break
    }

    case 'histogram': {
      const { counts, edges, mean, std } = data
      if (!counts.length) { drawEmpty(ctx, frame); break }
      const xlo = edges[0], xhi = edges[counts.length]
      const ymax = Math.max(...counts) * 1.12 || 1
      const plot: Plot = { x: 48, y: 16, w: W - 72, h: H - 46 }
      drawYAxis(ctx, frame, plot, 0, ymax)
      const xOf = (v: number) => plot.x + ((v - xlo) / (xhi - xlo || 1)) * plot.w
      const step = plot.w / counts.length
      counts.forEach((c, i) => {
        const x = plot.x + i * step
        const h = Math.max(1, (c / ymax) * plot.h)
        roundRect(ctx, x + 0.5, plot.y + plot.h - h, Math.max(1, step - 1), h, 1.5, th.primary)
        addHit(hits, {
          x, y: plot.y, w: step, h: plot.h, value: fmtNum(edges[i]),
          tip: { title: `${fmtNum(edges[i])} – ${fmtNum(edges[i + 1])}`, rows: [{ label: '数量', value: String(c) }] },
        })
      })
      // 正态曲线
      if (std > 0) {
        ctx.save()
        ctx.beginPath()
        ctx.strokeStyle = th.red
        ctx.lineWidth = 1.5
        let started = false
        for (let k = 0; k <= 80; k += 1) {
          const xval = xlo + ((xhi - xlo) * k) / 80
          const density = Math.exp(-0.5 * ((xval - mean) / std) ** 2) / (std * Math.sqrt(2 * Math.PI))
          const binW = (xhi - xlo) / counts.length
          const yval = density * binW * (counts.length > 0 ? counts.reduce((a, b) => a + b, 0) : 1)
          const y = plot.y + plot.h - (Math.min(yval, ymax) / ymax) * plot.h
          const x = plot.x + ((xval - xlo) / (xhi - xlo || 1)) * plot.w
          if (!started) { ctx.moveTo(x, y); started = true } else ctx.lineTo(x, y)
        }
        ctx.stroke()
        ctx.restore()
      }
      for (const [val, label] of [[recipe.lsl, 'LSL'], [recipe.usl, 'USL']] as const) {
        if (val == null) continue
        const x = xOf(val)
        line(ctx, x, plot.y, x, plot.y + plot.h, th.red, 1, [4, 3])
        text(ctx, label, x + 3, plot.y + 10, th.red, { size: 10 })
      }
      drawTickLabels(ctx, frame, niceTicks(xlo, xhi, 4).map((t) => ({ x: xOf(t), label: fmtCompact(t) })), H - 10)
      break
    }

    case 'capability': {
      const { mean, std, lsl, usl } = data
      const plot: Plot = { x: 48, y: 20, w: W - 64, h: H - 64 }
      const lo = lsl != null ? Math.min(lsl, mean - 4.5 * std) : mean - 4.2 * std
      const hi = usl != null ? Math.max(usl, mean + 4.5 * std) : mean + 4.2 * std
      const [xmin, xmax] = niceDomain(lo, hi)
      const xOf = (v: number) => plot.x + ((v - xmin) / (xmax - xmin || 1)) * plot.w
      line(ctx, plot.x, plot.y + plot.h, plot.x + plot.w, plot.y + plot.h, th.axis)
      const maxDensity = std > 0 ? 1 / (std * Math.sqrt(2 * Math.PI)) : 1
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(plot.x, plot.y + plot.h)
      for (let k = 0; k <= 120; k += 1) {
        const xval = xmin + ((xmax - xmin) * k) / 120
        const density = std > 0 ? Math.exp(-0.5 * ((xval - mean) / std) ** 2) / (std * Math.sqrt(2 * Math.PI)) : 0
        ctx.lineTo(xOf(xval), plot.y + plot.h - (density / maxDensity) * plot.h * 0.9)
      }
      ctx.lineTo(plot.x + plot.w, plot.y + plot.h)
      ctx.closePath()
      ctx.fillStyle = `${th.primary}22`
      ctx.fill()
      ctx.strokeStyle = th.primary
      ctx.lineWidth = 1.6
      ctx.stroke()
      ctx.restore()
      for (const [val, label] of [[lsl, 'LSL'], [mean, 'Mean'], [usl, 'USL']] as const) {
        if (val == null) continue
        const x = xOf(val)
        line(ctx, x, plot.y, x, plot.y + plot.h, label === 'Mean' ? th.green : th.red, 1, [4, 3])
        text(ctx, label, x + 3, plot.y + 10, label === 'Mean' ? th.green : th.red, { size: 10 })
      }
      const cp = usl != null && lsl != null && std > 0 ? (usl - lsl) / (6 * std) : null
      const cpk = std > 0 ? Math.min(usl != null ? (usl - mean) / (3 * std) : Infinity, lsl != null ? (mean - lsl) / (3 * std) : Infinity) : null
      const summary = `mean ${fmtNum(mean)} · σ ${fmtNum(std)}${lsl != null ? ` · LSL ${fmtNum(lsl)}` : ''}${usl != null ? ` · USL ${fmtNum(usl)}` : ''}${cp != null ? ` · Cp ${fmtNum(cp, 3)}` : ''}${cpk != null && Number.isFinite(cpk) ? ` · Cpk ${fmtNum(cpk, 3)}` : ''}`
      text(ctx, summary, W / 2, H - 10, th.ink4, { align: 'center', size: 10, maxWidth: W - 20 })
      break
    }

    case 'heatmap': {
      const { rows, cols, values } = data
      if (!rows.length || !cols.length) { drawEmpty(ctx, frame); break }
      const vals = values.flat().filter((v): v is number => v != null && Number.isFinite(v))
      let min = Math.min(...vals)
      let max = Math.max(...vals)
      if (recipe.scaleMode === 'col') {
        min = 0; max = 0
      }
      const leftW = Math.min(110, Math.max(44, Math.max(...rows.map((r) => String(r).length)) * 6 + 8))
      const bottomH = 30
      const plot: Plot = { x: leftW, y: 8, w: W - leftW - 8, h: H - bottomH - 12 }
      const cw = plot.w / cols.length
      const ch = plot.h / rows.length
      const cellColor = (v: number | null, colIndex: number) => {
        if (v == null) return th.grid
        let lo = min, hi = max
        if (recipe.scaleMode === 'col') {
          const colVals = values.map((row) => row[colIndex]).filter((x): x is number => x != null && Number.isFinite(x))
          lo = Math.min(...colVals); hi = Math.max(...colVals)
        }
        const t = hi === lo ? 0.5 : (v - lo) / (hi - lo)
        return seqColor(Math.max(0, Math.min(1, t)))
      }
      rows.forEach((r, ri) => {
        text(ctx, String(r), plot.x - 6, plot.y + ri * ch + ch / 2 + 3.5, th.ink4, { align: 'right', size: 10, maxWidth: plot.x - 8 })
        cols.forEach((c, ci) => {
          const v = values[ri]?.[ci] ?? null
          const x = plot.x + ci * cw
          const y = plot.y + ri * ch
          ctx.fillStyle = cellColor(v, ci)
          ctx.fillRect(x + 0.5, y + 0.5, Math.max(1, cw - 1), Math.max(1, ch - 1))
          if (recipe.annotate !== false && cw >= 28 && ch >= 16 && v != null) {
            const tv = max === min ? 0.5 : (v - min) / (max - min)
            text(ctx, fmtCompact(v), x + cw / 2, y + ch / 2 + 3.5, tv > 0.62 ? '#10202A' : '#FFFFFF', { align: 'center', size: 9.5, maxWidth: cw - 4 })
          }
          if (v != null) {
            addHit(hits, {
              x, y, w: cw, h: ch, value: `${r} · ${c}`,
              tip: { title: `${r} × ${c}`, rows: [{ label: data.valueLabel || '值', value: fmtNum(v) }] },
            })
          }
        })
      })
      const colStep = Math.max(1, Math.ceil(cols.length / Math.max(1, Math.floor(plot.w / 34))))
      cols.forEach((c, ci) => {
        if (ci % colStep !== 0) return
        const x = plot.x + ci * cw + cw / 2
        text(ctx, String(c), x, H - 10, th.ink4, { align: 'center', size: 10, maxWidth: Math.max(26, cw * colStep - 4) })
      })
      break
    }

    case 'rank': {
      const rows = data.rows.slice(0, Math.max(1, opts.maxRows ?? 20))
      if (!rows.length) { drawEmpty(ctx, frame); break }
      const maxAbs = Math.max(...rows.map((r) => Math.abs(r.value)), 1)
      const diverging = recipe.diverging ?? rows.some((r) => r.value < 0)
      const showRank = recipe.showRank !== false
      const left = (showRank ? 26 : 4) + Math.min(110, Math.max(40, Math.max(...rows.map((r) => r.name.length)) * 6.2))
      const rowH = Math.min(26, Math.max(10, (H - 12) / rows.length))
      const plot: Plot = { x: left, y: 6, w: W - left - 70, h: H - 12 }
      const zero = diverging ? plot.x + plot.w / 2 : plot.x
      const span = diverging ? plot.w / 2 : plot.w
      if (diverging) line(ctx, zero, plot.y, zero, plot.y + plot.h, th.axis)
      rows.forEach((r, i) => {
        const y = plot.y + i * rowH
        const bw = Math.max(1, (Math.abs(r.value) / maxAbs) * span)
        const x = r.value >= 0 ? zero : zero - bw
        roundRect(ctx, x, y + rowH * 0.18, bw, rowH * 0.64, 1.5, r.color || (r.value < 0 ? th.red : th.primary))
        if (showRank) text(ctx, String(i + 1), 4, y + rowH * 0.68, th.ink5, { size: 10 })
        text(ctx, r.name, left - 6, y + rowH * 0.68, th.ink4, { align: 'right', size: 10, maxWidth: left - 10 })
        text(ctx, fmtCompact(r.value), W - 4, y + rowH * 0.68, th.ink4, { align: 'right', size: 10, maxWidth: 54 })
        addHit(hits, {
          x: plot.x, y, w: plot.w, h: rowH, value: r.name,
          tip: { title: r.name, rows: [{ label: '值', value: fmtNum(r.value), color: r.color || th.primary }] },
        })
      })
      break
    }

    case 'pareto': {
      const rows = data.rows.slice(0, Math.max(1, opts.maxRows ?? 20))
      if (!rows.length) { drawEmpty(ctx, frame); break }
      const maxCount = Math.max(...rows.map((r) => r.count), 1)
      const plot: Plot = { x: 48, y: 16, w: W - 92, h: H - 48 }
      const yOf = drawYAxis(ctx, frame, plot, 0, maxCount * 1.1, { suffix: recipe.unitSuffix ?? '' })
      const step = plot.w / rows.length
      const bw = Math.max(4, Math.min(34, step * 0.58))
      const points: { x: number; y: number; r: (typeof rows)[number] }[] = []
      rows.forEach((r, i) => {
        const cx = plot.x + step * i + step / 2
        const y = yOf(r.count)
        roundRect(ctx, cx - bw / 2, y, bw, Math.max(1, plot.y + plot.h - y), 1.5, th.primary)
        if (step >= 38) text(ctx, fmtCompact(r.count), cx, y - 4, th.ink4, { align: 'center', size: 10, maxWidth: Math.max(24, step - 4) })
        const labelStep = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(plot.w / 44))))
        if (i % labelStep === 0) text(ctx, String(r.name), cx + (labelStep > 1 ? (labelStep - 1) * step / 2 : 0), H - 10, th.ink4, { align: 'center', size: 10, maxWidth: Math.max(32, Math.min(100, step * labelStep - 4)) })
        points.push({ x: cx, y: plot.y + plot.h - (r.cum / 100) * plot.h, r })
        addHit(hits, {
          x: plot.x + step * i, y: plot.y, w: step, h: plot.h, value: r.name,
          tip: { title: r.name, rows: [{ label: '数量', value: fmtNum(r.count) }, { label: '占比', value: fmtPct(r.pct) }, { label: '累计', value: fmtPct(r.cum) }] },
        })
      })
      // 累计线
      ctx.save()
      ctx.beginPath()
      ctx.strokeStyle = th.amber
      ctx.lineWidth = 1.8
      points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
      ctx.stroke()
      ctx.restore()
      for (const p of points) circle(ctx, p.x, p.y, 2.5, th.amber)
      // 右轴累计刻度
      for (const pct of [0, 25, 50, 75, 100]) {
        const y = plot.y + plot.h - (pct / 100) * plot.h
        text(ctx, `${pct}%`, W - 4, y + 3.5, th.amber, { align: 'right', size: 9.5 })
      }
      break
    }

    case 'scorecard': {
      const { cols, rows } = data
      if (!cols.length || !rows.length) { drawEmpty(ctx, frame); break }
      const leftW = Math.min(110, Math.max(48, Math.max(...rows.map((r) => String(r.name).length)) * 6 + 8))
      const topH = 22
      const cw = (W - leftW - 4) / cols.length
      const ch = Math.min(44, (H - topH - 4) / rows.length)
      cols.forEach((c, ci) => text(ctx, String(c), leftW + ci * cw + cw / 2, 14, th.ink4, { align: 'center', size: 10, maxWidth: cw - 4 }))
      const tones: Record<string, string> = {
        good: `${th.green}33`,
        bad: `${th.red}33`,
        warn: `${th.amber}33`,
        neutral: `${th.primary}14`,
      }
      rows.forEach((r, ri) => {
        const y = topH + ri * ch
        text(ctx, String(r.name), leftW - 6, y + ch / 2 + 3.5, th.ink4, { align: 'right', size: 10, maxWidth: leftW - 8 })
        cols.forEach((c, ci) => {
          const x = leftW + ci * cw
          const tone = r.tone[ci] || 'neutral'
          ctx.fillStyle = tones[tone] || tones.neutral
          ctx.fillRect(x + 1, y + 1, Math.max(1, cw - 2), Math.max(1, ch - 2))
          const val = r.cells[ci]
          text(ctx, val == null ? '—' : String(val), x + cw / 2, y + ch / 2 + 3.5, th.ink, { align: 'center', size: 10, weight: 600, maxWidth: cw - 4 })
          addHit(hits, {
            x, y, w: cw, h: ch, value: String(r.name),
            tip: { title: `${r.name} × ${c}`, rows: [{ label: data.kind === 'scorecard' ? '值' : '值', value: val == null ? '—' : String(val) }] },
          })
        })
      })
      break
    }

    case 'radar': {
      const { axes, series } = data
      if (!axes.length || !series.length) { drawEmpty(ctx, frame); break }
      const cx = W / 2
      const cy = H / 2 + 2
      const radius = Math.max(20, Math.min(W / 2 - 50, H / 2 - 26))
      const maxes = axes.map((a, i) => {
        if (a.max != null) return Number(a.max) || 1
        const vals = series.flatMap((s) => [Math.abs(Number(s.values[i]) || 0)])
        const m = Math.max(...vals, 1e-9)
        return m * 1.1
      })
      const angle = (i: number) => -Math.PI / 2 + (i / axes.length) * Math.PI * 2
      const ring = (k: number, color: string) => {
        ctx.save()
        ctx.beginPath()
        ctx.strokeStyle = color
        ctx.lineWidth = 1
        for (let i = 0; i <= axes.length; i += 1) {
          const idx = i % axes.length
          const r = radius * k
          const x = cx + Math.cos(angle(idx)) * r
          const y = cy + Math.sin(angle(idx)) * r
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
        }
        ctx.closePath()
        ctx.stroke()
        ctx.restore()
      }
      ring(0.25, th.grid); ring(0.5, th.grid); ring(0.75, th.grid); ring(1, th.axis)
      axes.forEach((a, i) => {
        const x = cx + Math.cos(angle(i)) * radius
        const y = cy + Math.sin(angle(i)) * radius
        line(ctx, cx, cy, x, y, th.grid)
        const cos = Math.cos(angle(i))
        const sin = Math.sin(angle(i))
        const align: CanvasTextAlign = Math.abs(cos) < 0.2 ? 'center' : cos > 0 ? 'left' : 'right'
        const maxW = 96
        const lx = Math.max(align === 'right' ? maxW + 4 : 8, Math.min(align === 'left' ? W - maxW - 4 : W - 8, cx + cos * (radius + 12)))
        const ly = Math.max(12, Math.min(H - 6, cy + sin * (radius + 12) + 3.5))
        text(ctx, a.label, lx, ly, th.ink4, { align, size: 10, maxWidth: maxW })
      })
      if (recipe.guardrail != null) {
        const k = Math.max(0, Math.min(1, Number(recipe.guardrail)))
        ctx.save()
        ctx.beginPath()
        ctx.strokeStyle = th.red
        ctx.setLineDash([4, 3])
        ctx.arc(cx, cy, radius * k, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }
      series.forEach((s, si) => {
        const color = s.color || th.series[si % th.series.length]
        ctx.save()
        ctx.beginPath()
        ctx.strokeStyle = color
        ctx.fillStyle = `${color}22`
        ctx.lineWidth = 1.8
        s.values.forEach((v, i) => {
          const k = Math.max(0, Math.min(1, (Number(v) || 0) / maxes[i]))
          const x = cx + Math.cos(angle(i)) * radius * k
          const y = cy + Math.sin(angle(i)) * radius * k
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
        })
        ctx.closePath()
        ctx.fill()
        ctx.stroke()
        ctx.restore()
        s.values.forEach((v, i) => {
          const k = Math.max(0, Math.min(1, (Number(v) || 0) / maxes[i]))
          const x = cx + Math.cos(angle(i)) * radius * k
          const y = cy + Math.sin(angle(i)) * radius * k
          circle(ctx, x, y, 2.5, color)
          addHit(hits, {
            x: x - 7, y: y - 7, w: 14, h: 14, value: s.label,
            tip: { title: `${s.label} · ${axes[i].label}`, rows: [{ label: axes[i].label, value: fmtNum(Number(v) || 0), color }] },
          })
        })
      })
      break
    }

    case 'control': {
      const { series, labels, center, ucl, lcl, rules } = data
      if (!series.length) { drawEmpty(ctx, frame); break }
      const vals = [...series, center, ...(ucl != null ? [ucl] : []), ...(lcl != null ? [lcl] : [])]
      const [lo, hi] = niceDomain(Math.min(...vals), Math.max(...vals))
      const pad = (hi - lo) * 0.08
      const plot: Plot = { x: 48, y: 16, w: W - 72, h: H - 46 }
      const yOf = drawYAxis(ctx, frame, plot, lo - pad, hi + pad, { suffix: recipe.unitSuffix ?? '' })
      const xOf = (i: number) => plot.x + (series.length <= 1 ? plot.w / 2 : (i / (series.length - 1)) * plot.w)
      for (const [v, color, dash] of [[ucl, th.red, [4, 3]], [center, th.green, []], [lcl, th.red, [4, 3]]] as const) {
        if (v == null) continue
        line(ctx, plot.x, yOf(v), plot.x + plot.w, yOf(v), color, 1, Array.isArray(dash) && dash.length ? [...dash] : undefined)
      }
      ctx.save()
      ctx.beginPath()
      ctx.strokeStyle = th.primary
      ctx.lineWidth = 1.6
      series.forEach((v, i) => (i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v))))
      ctx.stroke()
      ctx.restore()
      const out = new Set(rules.map((r) => r.at))
      series.forEach((v, i) => {
        const outOf = out.has(i) || (ucl != null && v > ucl) || (lcl != null && v < lcl)
        circle(ctx, xOf(i), yOf(v), outOf ? 3.4 : 2.3, outOf ? th.red : th.primary)
        addHit(hits, {
          x: xOf(i) - 8, y: yOf(v) - 8, w: 16, h: 16, value: labels[i] ?? String(i),
          tip: {
            title: labels[i] ?? `#${i + 1}`,
            rows: [{ label: '值', value: `${fmtNum(v)}${recipe.unitSuffix ?? ''}`, color: outOf ? th.red : th.primary }],
          },
        })
      })
      drawXLabels(ctx, frame, labels, xOf, H - 10, plot.w)
      break
    }

    case 'combination': {
      const rows = data.data.slice(0, Math.max(1, opts.maxRows ?? 20))
      if (!rows.length) { drawEmpty(ctx, frame); break }
      const maxBar = Math.max(...rows.map((r) => r.bar), 1)
      const lineVals = rows.map((r) => r.line).filter((v): v is number => v != null && Number.isFinite(v))
      let lineMin = Math.min(...lineVals, 0)
      let lineMax = Math.max(...lineVals, 1)
      if (lineMax === lineMin) lineMax = lineMin + 1
      const plot: Plot = { x: 48, y: 16, w: W - 92, h: H - 48 }
      const yBar = drawYAxis(ctx, frame, plot, 0, maxBar * 1.1)
      const yLine = (v: number) => plot.y + plot.h - ((v - lineMin) / (lineMax - lineMin)) * plot.h
      const step = plot.w / rows.length
      const bw = Math.max(4, Math.min(34, step * 0.54))
      const pts: { x: number; y: number; r: (typeof rows)[number] }[] = []
      const labelStep = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(plot.w / 44))))
      rows.forEach((r, i) => {
        const cx = plot.x + step * i + step / 2
        const y = yBar(r.bar)
        roundRect(ctx, cx - bw / 2, y, bw, Math.max(1, plot.y + plot.h - y), 1.5, th.primary)
        if (i % labelStep === 0) text(ctx, String(r.label), cx + (labelStep > 1 ? (labelStep - 1) * step / 2 : 0), H - 10, th.ink4, { align: 'center', size: 10, maxWidth: Math.max(32, Math.min(100, step * labelStep - 4)) })
        if (r.line != null) pts.push({ x: cx, y: yLine(r.line), r })
        addHit(hits, {
          x: plot.x + step * i, y: plot.y, w: step, h: plot.h, value: r.label,
          tip: {
            title: r.label,
            rows: [
              { label: data.barLabel, value: fmtNum(r.bar), color: th.primary },
              ...(r.line != null ? [{ label: data.lineLabel, value: fmtNum(r.line), color: th.amber }] : []),
            ],
          },
        })
      })
      ctx.save()
      ctx.beginPath()
      ctx.strokeStyle = th.amber
      ctx.lineWidth = 1.8
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
      ctx.stroke()
      ctx.restore()
      for (const p of pts) circle(ctx, p.x, p.y, 2.6, th.amber)
      for (const pct of [0, 0.5, 1]) {
        const v = lineMin + (lineMax - lineMin) * pct
        text(ctx, fmtCompact(v), W - 4, yLine(v) + 3.5, th.amber, { align: 'right', size: 9.5 })
      }
      break
    }

    case 'distribution_alt': {
      const { view, samples } = data
      if (!samples.length) { drawEmpty(ctx, frame); break }
      const sorted = [...samples].sort((a, b) => a - b)
      const n = sorted.length
      const [lo, hi] = niceDomain(sorted[0], sorted[n - 1])
      const plot: Plot = { x: 48, y: 16, w: W - 72, h: H - 46 }
      const xOf = (v: number) => plot.x + ((v - lo) / (hi - lo || 1)) * plot.w
      if (view === 'violin') {
        const bins = Math.min(32, Math.max(8, Math.ceil(Math.sqrt(n))))
        const counts = new Array<number>(bins).fill(0)
        for (const v of samples) {
          const idx = Math.min(bins - 1, Math.max(0, Math.floor(((v - lo) / (hi - lo || 1)) * bins)))
          counts[idx] += 1
        }
        const maxC = Math.max(...counts, 1)
        const bw = plot.w / bins
        counts.forEach((c, i) => {
          const h = Math.max(4, (c / maxC) * plot.h)
          const x = plot.x + i * bw
          roundRect(ctx, x + 1, plot.y + plot.h - h, Math.max(1, bw - 2), h, 2, th.primary)
        })
        drawTickLabels(ctx, frame, niceTicks(lo, hi, 4).map((t) => ({ x: xOf(t), label: fmtCompact(t) })), H - 10)
      } else if (view === 'probability') {
        const fit = data.probabilityPlot?.fit
        const pts = data.probabilityPlot?.values?.map((v, i) => ({ v, z: data.probabilityPlot!.z[i] })).filter((p) => Number.isFinite(p.v) && Number.isFinite(p.z)) ?? []
        const zmin = Math.min(...pts.map((p) => p.z), -2.5)
        const zmax = Math.max(...pts.map((p) => p.z), 2.5)
        const yOf = drawYAxis(ctx, frame, plot, zmin, zmax, { ticks: 4 })
        pts.forEach((p) => {
          circle(ctx, xOf(p.v), yOf(p.z), 2.3, th.primary)
          addHit(hits, { x: xOf(p.v) - 6, y: yOf(p.z) - 6, w: 12, h: 12, value: fmtNum(p.v), tip: { title: fmtNum(p.v), rows: [{ label: 'z', value: fmtNum(p.z, 3) }] } })
        })
        if (fit && fit.std > 0) {
          line(ctx, xOf(fit.mean - 3 * fit.std), yOf(-3), xOf(fit.mean + 3 * fit.std), yOf(3), th.red, 1.4)
          text(ctx, `μ ${fmtNum(fit.mean)} · σ ${fmtNum(fit.std)}`, plot.x + 4, plot.y + 12, th.red, { size: 10 })
        }
        drawTickLabels(ctx, frame, niceTicks(lo, hi, 4).map((t) => ({ x: xOf(t), label: fmtCompact(t) })), H - 10)
      } else {
        // ecdf / run / mr 共用顺序折线
        const ys = view === 'ecdf'
          ? sorted.map((_, i) => (i + 1) / n)
          : (view === 'mr' ? (data.movingRange?.mr ?? []) : (data.runChart?.points ?? samples))
        let ymin = Math.min(...ys, 0)
        let ymax = Math.max(...ys, 1)
        if (view === 'ecdf') { ymin = 0; ymax = 1 }
        if (ymin === ymax) { ymin -= 1; ymax += 1 }
        const yOf = drawYAxis(ctx, frame, plot, ymin, ymax)
        const xvals = view === 'ecdf' ? sorted : samples.slice(0, ys.length)
        const pts = ys.map((y, i) => ({ x: plot.x + (xvals.length <= 1 ? plot.w / 2 : (i / (xvals.length - 1)) * plot.w), y: yOf(y), v: y, xv: xvals[i] }))
        if (view === 'ecdf') {
          ctx.save(); ctx.beginPath(); ctx.strokeStyle = th.primary; ctx.lineWidth = 1.8
          pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
          ctx.stroke(); ctx.restore()
          for (let k = 0; k <= 4; k += 1) text(ctx, fmtNum(lo + ((hi - lo) * k) / 4), plot.x + (plot.w * k) / 4, H - 10, th.ink4, { align: 'center', size: 10 })
        } else {
          ctx.save(); ctx.beginPath(); ctx.strokeStyle = th.primary; ctx.lineWidth = 1.5
          pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
          ctx.stroke(); ctx.restore()
          for (const p of pts) circle(ctx, p.x, p.y, 2, th.primary)
        }
        for (const p of pts) {
          addHit(hits, { x: p.x - 6, y: p.y - 6, w: 12, h: 12, value: String(p.xv), tip: { title: `#${pts.indexOf(p) + 1}`, rows: [{ label: '值', value: fmtNum(p.v) }] } })
        }
      }
      break
    }

    case 'trellis': {
      const all = data.items
      if (!all.length) { drawEmpty(ctx, frame); break }
      const cols = Math.min(all.length, Math.max(1, Math.floor(W / 96)))
      const maxRows = Math.max(1, Math.floor(H / 78))
      const shown = all.slice(0, cols * maxRows)
      const rows = Math.max(1, Math.ceil(shown.length / cols))
      const cw = W / cols
      const ch = H / rows
      const size = Math.max(18, Math.min(cw, ch) - 26)
      shown.forEach((it, idx) => {
        const cx = (idx % cols) * cw + cw / 2
        const cy = Math.floor(idx / cols) * ch + ch / 2
        drawWaferCells(ctx, frame, dedupeCells(it.cells.map((c) => ({ ...c, value: c.value ?? null }))), it.n, cx, cy - 6, size, data.colorMode, it.notch_deg, true, hits, shown.length > 1 ? null : it.label)
        text(ctx, `${it.label}${it.note ? ` · ${it.note}` : ""}`, cx, cy + size / 2 + 3, th.ink4, { align: 'center', size: 9, maxWidth: Math.max(28, cw - 4) })
        hits.push({ x: (idx % cols) * cw, y: Math.floor(idx / cols) * ch, w: cw, h: ch - 12, value: it.label })
      })
      if (all.length > shown.length) text(ctx, `+${all.length - shown.length}`, W - 4, H - 4, th.ink5, { align: "right", size: 9 })
      break
    }

    case 'wafermap': {
      const cells = dedupeCells(data.cells.map((c) => ({ ...c, value: c.value ?? null })))
      if (!cells.length) { drawEmpty(ctx, frame); break }
      const size = Math.min(W, H - 8, 460)
      const cy = Math.min(H / 2, size / 2 + 10)
      drawWaferCells(ctx, frame, cells, data.n, W / 2, cy, size, data.colorMode, recipe.notchDeg === undefined ? 90 : recipe.notchDeg, recipe.showGrid !== false, hits, null, recipe.lsl, recipe.usl)
      break
    }

    case 'corrmatrix': {
      const { names, matrix } = data
      if (!names.length) { drawEmpty(ctx, frame); break }
      const n = names.length
      const left = Math.min(110, Math.max(44, Math.max(...names.map((s) => s.length)) * 6.2))
      const top = 8
      const size = Math.max(40, Math.min(W - left - 8, H - top - 26))
      const cw = size / n
      names.forEach((name, i) => {
        text(ctx, name, left - 6, top + i * cw + cw / 2 + 3.5, th.ink4, { align: 'right', size: 10, maxWidth: left - 8 })
        text(ctx, name, left + i * cw + cw / 2, top + size + 16, th.ink4, { align: 'center', size: 9.5, maxWidth: Math.max(24, cw - 2) })
        for (let j = 0; j < n; j += 1) {
          const v = matrix[i]?.[j] ?? 0
          const t = Math.max(-1, Math.min(1, v))
          const color = t >= 0
            ? `rgba(1,77,178,${0.12 + Math.abs(t) * 0.75})`
            : `rgba(239,68,68,${0.12 + Math.abs(t) * 0.75})`
          const x = left + j * cw
          const y = top + i * cw
          ctx.fillStyle = color
          ctx.fillRect(x + 0.5, y + 0.5, Math.max(1, cw - 1), Math.max(1, cw - 1))
          if (cw >= 28) {
            text(ctx, fmtNum(v, 2), x + cw / 2, y + cw / 2 + 3.5, Math.abs(v) > 0.55 ? '#FFFFFF' : th.ink, { align: 'center', size: 9.5 })
          }
          addHit(hits, {
            x, y, w: cw, h: cw, value: `${names[i]} · ${names[j]}`,
            tip: { title: `${names[i]} × ${names[j]}`, rows: [{ label: 'r', value: fmtNum(v, 4) }] },
          })
        }
      })
      break
    }

    case 'genealogy': {
      const { trunk, lanes } = data
      if (!trunk.length && !lanes.length) { drawEmpty(ctx, frame); break }
      const left = 78
      const colW = Math.max(96, Math.min(190, (W - left - 8) / Math.max(1, lanes.length + 1)))
      const boxW = Math.max(68, Math.min(118, colW - 8))
      const boxH = 30
      const rowH = Math.min(46, Math.max(28, (H - 16) / Math.max(1, trunk.length + 1)))
      const drawNode = (label: string, sub: string | undefined, x: number, y: number, color: string, value: string) => {
        roundRect(ctx, x, y, boxW, boxH, 5, th.surface)
        ctx.save()
        ctx.strokeStyle = color
        ctx.lineWidth = 1
        ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1)
        ctx.restore()
        text(ctx, label, x + 7, y + 13, th.ink, { size: 10, weight: 600, maxWidth: boxW - 14 })
        if (sub) text(ctx, sub, x + 7, y + 24, th.ink5, { size: 9, maxWidth: boxW - 14 })
        addHit(hits, { x, y, w: boxW, h: boxH, value, tip: { title: label, rows: [{ label: '节点', value: sub || label }] } })
      }
      const trunkY = trunk.map((_, i) => 14 + i * rowH)
      trunk.forEach((node, i) => {
        const y = trunkY[i]
        text(ctx, '单元', left - 8, y + 18, th.ink4, { align: 'right', size: 10 })
        drawNode(node.title, node.sub, 6, y, th.primary, node.title)
        for (const lane of lanes) {
          const lx = left + lane.nodes.indexOf(lane.nodes[0]) * 0 // lane x below
          void lx
        }
        // 主干到每个 lane 第一列的连线在 lane 区域绘制
      })
      lanes.forEach((lane, li) => {
        const x = left + li * colW
        text(ctx, lane.label || lane.id, x + boxW / 2, 10, th.ink4, { align: 'center', size: 10, maxWidth: colW - 4 })
        lane.nodes.forEach((node, ni) => {
          const y = 15 + ni * rowH
          if (y + boxH > H) return
          drawNode(node.title, node.sub, x, y, node.status === 'fail' ? th.red : node.status === 'active' ? th.amber : th.primary, node.title)
          if (li === 0 && ni < trunk.length) line(ctx, 6 + boxW, trunkY[ni] + boxH / 2, x, y + boxH / 2, th.axis, 1)
          else if (ni > 0) line(ctx, x + boxW / 2, y - 10, x + boxW / 2, y, th.axis, 1)
        })
      })
      break
    }

    case 'xbar_r': {
      const panels: { title: string; data: number[]; center: number; ucl: number | null; lcl: number | null; color: string }[] = [
        { title: 'X̄ 均值', data: data.points, center: data.xbar, ucl: data.ucl, lcl: data.lcl, color: th.primary },
        { title: 'R 极差', data: data.ranges, center: data.rbar, ucl: data.uclR, lcl: data.lclR, color: th.violet },
      ]
      const ph = (H - 18) / 2
      panels.forEach((panel, pi) => {
        const top = 8 + pi * (ph + 6)
        text(ctx, panel.title, 4, top + 9, th.ink4, { size: 10, weight: 600 })
        const vals = [...panel.data, panel.center, ...(panel.ucl != null ? [panel.ucl] : []), ...(panel.lcl != null ? [panel.lcl] : [])].filter(Number.isFinite)
        if (!vals.length) return
        const [lo, hi] = niceDomain(Math.min(...vals), Math.max(...vals))
        const plot: Plot = { x: 48, y: top + 14, w: W - 72, h: ph - 18 }
        const yOf = drawYAxis(ctx, frame, plot, lo, hi, { ticks: 3 })
        const xOf = (i: number) => plot.x + (panel.data.length <= 1 ? plot.w / 2 : (i / (panel.data.length - 1)) * plot.w)
        for (const v of [panel.ucl, panel.center, panel.lcl]) {
          if (v == null) continue
          line(ctx, plot.x, yOf(v), plot.x + plot.w, yOf(v), v === panel.center ? th.green : th.red, 1, [4, 3])
        }
        ctx.save(); ctx.beginPath(); ctx.strokeStyle = panel.color; ctx.lineWidth = 1.5
        panel.data.forEach((v, i) => (i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v))))
        ctx.stroke(); ctx.restore()
        panel.data.forEach((v, i) => {
          const out = (panel.ucl != null && v > panel.ucl) || (panel.lcl != null && v < panel.lcl)
          circle(ctx, xOf(i), yOf(v), 2.3, out ? th.red : panel.color)
          addHit(hits, { x: xOf(i) - 6, y: yOf(v) - 6, w: 12, h: 12, value: String(i), tip: { title: `${panel.title} #${i + 1}`, rows: [{ label: '值', value: fmtNum(v), color: panel.color }] } })
        })
      })
      break
    }

    case 'imr': {
      const panels: { title: string; data: number[]; center: number; ucl: number | null; lcl: number | null; color: string }[] = [
        { title: 'I 单值', data: data.points, center: data.xbar, ucl: data.ucl, lcl: data.lcl, color: th.primary },
        { title: 'MR 移动极差', data: data.mr, center: data.mrbar, ucl: data.uclMr, lcl: 0, color: th.violet },
      ]
      const ph = (H - 18) / 2
      panels.forEach((panel, pi) => {
        const top = 8 + pi * (ph + 6)
        text(ctx, panel.title, 4, top + 9, th.ink4, { size: 10, weight: 600 })
        const vals = [...panel.data, panel.center, ...(panel.ucl != null ? [panel.ucl] : [])].filter(Number.isFinite)
        if (!vals.length) return
        const [lo, hi] = niceDomain(Math.min(...vals), Math.max(...vals))
        const plot: Plot = { x: 48, y: top + 14, w: W - 72, h: ph - 18 }
        const yOf = drawYAxis(ctx, frame, plot, lo, hi, { ticks: 3 })
        const xOf = (i: number) => plot.x + (panel.data.length <= 1 ? plot.w / 2 : (i / (panel.data.length - 1)) * plot.w)
        for (const v of [panel.ucl, panel.center, panel.lcl]) {
          if (v == null) continue
          line(ctx, plot.x, yOf(v), plot.x + plot.w, yOf(v), v === panel.center ? th.green : th.red, 1, [4, 3])
        }
        ctx.save(); ctx.beginPath(); ctx.strokeStyle = panel.color; ctx.lineWidth = 1.5
        panel.data.forEach((v, i) => (i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v))))
        ctx.stroke(); ctx.restore()
        panel.data.forEach((v, i) => {
          const out = panel.ucl != null && v > panel.ucl
          circle(ctx, xOf(i), yOf(v), 2.3, out ? th.red : panel.color)
          addHit(hits, { x: xOf(i) - 6, y: yOf(v) - 6, w: 12, h: 12, value: String(i), tip: { title: `${panel.title} #${i + 1}`, rows: [{ label: '值', value: fmtNum(v), color: panel.color }] } })
        })
      })
      break
    }

    default:
      drawEmpty(ctx, frame)
  }
  ctx.restore()
  return hits
}

/** 晶圆 / Trellis 共用的 die 网格绘制。 */
function drawWaferCells(
  ctx: CanvasRenderingContext2D,
  frame: SkiaFrame,
  cells: { cx: number; cy: number; bin: number; value?: number | null }[],
  n: number,
  centerX: number,
  centerY: number,
  size: number,
  colorMode: 'bin' | 'param',
  notchDeg: number | null | undefined,
  showGrid: boolean,
  hits: SkiaHit[],
  forcedLabel: string | null,
  lsl?: number | null,
  usl?: number | null,
) {
  const th = frame.theme
  void n
  if (!cells.length) return
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const c of cells) {
    if (c.cx < x0) x0 = c.cx; if (c.cx > x1) x1 = c.cx
    if (c.cy < y0) y0 = c.cy; if (c.cy > y1) y1 = c.cy
  }
  const cols = Math.max(1, x1 - x0 + 1)
  const rows = Math.max(1, y1 - y0 + 1)
  const cell = Math.max(1, Math.min(size / cols, size / rows))
  const gridW = cell * cols
  const gridH = cell * rows
  const gx = centerX - gridW / 2
  const gy = centerY - gridH / 2
  const vals = cells.map((c) => c.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const lo = vals.length ? Math.min(...vals) : 0
  const hi = vals.length ? Math.max(...vals) : 1
  // 晶圆底盘
  const R = Math.max(gridW, gridH) / 2 + 2
  ctx.save()
  ctx.beginPath()
  ctx.arc(centerX, centerY, R, 0, Math.PI * 2)
  ctx.fillStyle = th.mode === 'dark' ? '#111111' : '#F8FAFC'
  ctx.fill()
  ctx.strokeStyle = th.axis
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.restore()
  const gap = showGrid && cell >= 4 ? Math.min(1.2, cell * 0.12) : 0
  for (const c of cells) {
    const x = gx + (c.cx - x0) * cell
    const y = gy + (c.cy - y0) * cell
    const t = hi === lo ? 0.5 : ((c.value ?? lo) - lo) / (hi - lo)
    const fill = colorMode === 'bin'
      ? binColor(c.bin)
      : seqColor(Math.max(0, Math.min(1, t)))
    roundRect(ctx, x + gap / 2, y + gap / 2, Math.max(1, cell - gap), Math.max(1, cell - gap), cell > 6 ? 1.2 : 0, fill)
    if (colorMode === 'param' && c.value != null && ((lsl != null && c.value < lsl) || (usl != null && c.value > usl))) {
      ctx.save()
      ctx.strokeStyle = th.red
      ctx.lineWidth = 1
      ctx.strokeRect(x + 1, y + 1, Math.max(1, cell - 2), Math.max(1, cell - 2))
      ctx.restore()
    }
    if (cell >= 5) {
      addHit(hits, {
        x, y, w: cell, h: cell, value: forcedLabel ?? `(${c.cx},${c.cy})`,
        tip: {
          title: forcedLabel ? `${forcedLabel} · (${c.cx},${c.cy})` : `die (${c.cx}, ${c.cy})`,
          rows: [
            { label: 'Bin', value: `Bin${c.bin}`, color: binColor(c.bin) },
            ...(c.value != null ? [{ label: '值', value: fmtNum(c.value) }] : []),
          ],
        },
      })
    }
  }
  // notch 方向标记（只画 V 形，不裁 die）
  if (notchDeg != null && Number.isFinite(Number(notchDeg))) {
    const deg = Number(notchDeg)
    const rad = (deg * Math.PI) / 180
    const x = centerX + Math.cos(rad) * R
    const y = centerY + Math.sin(rad) * R
    const tx = -Math.sin(rad) * 4
    const ty = Math.cos(rad) * 4
    const nx = -Math.cos(rad) * 6
    const ny = -Math.sin(rad) * 6
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(x + tx, y + ty)
    ctx.lineTo(x + nx, y + ny)
    ctx.lineTo(x - tx, y - ty)
    ctx.closePath()
    ctx.fillStyle = th.ink4
    ctx.fill()
    ctx.restore()
  }
}
