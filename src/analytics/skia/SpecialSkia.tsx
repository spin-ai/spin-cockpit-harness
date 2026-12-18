/** 「更多组件」的 Skia 2D 版本：散点矩阵 / 平行坐标 / 仪表 / 构成条。 */
import { useMemo } from 'react'
import { useChartWidth } from '../chartkit/frame'
import { SkiaChart } from './SkiaChart'
import type { SkiaHit } from './SkiaChart'
import { clipText, fmtNum } from './theme'

export function SplomChart({
  names,
  labels,
  series,
  maxParams = 6,
}: {
  names: string[]
  labels?: string[]
  series: Record<string, number[]>
  maxParams?: number
}) {
  const keys = names.slice(0, maxParams)
  const n = keys.length
  const { ref, width } = useChartWidth<HTMLDivElement>(360)
  if (n < 2) return <div className="cf-empty">需 ≥ 2 个参数</div>
  const gap = 4
  const cell = Math.max(46, Math.min(110, Math.floor((width - gap * (n - 1)) / n)))
  const totalW = cell * n + gap * (n - 1)
  const totalH = totalW
  return (
    <div ref={ref} style={{ width: '100%', overflow: 'hidden' }}>
      <SkiaChart
        width={totalW}
        height={totalH}
        ariaLabel="散点矩阵"
        draw={(ctx, frame) => {
          const th = frame.theme
          const hits: SkiaHit[] = []
          const nameOf = (i: number) => (labels?.[i] ?? keys[i]).replace(/^T/, '')
          const ranges = keys.map((k) => {
            const vals = (series[k] ?? []).filter((v) => Number.isFinite(v))
            const lo = vals.length ? Math.min(...vals) : 0
            const hi = vals.length ? Math.max(...vals) : 1
            return { lo, hi: hi === lo ? lo + 1 : hi }
          })
          ctx.save()
          for (let i = 0; i < n; i += 1) {
            for (let j = 0; j < n; j += 1) {
              const x0 = j * (cell + gap)
              const y0 = i * (cell + gap)
              ctx.fillStyle = th.mode === 'dark' ? '#111111' : '#FFFFFF'
              ctx.fillRect(x0, y0, cell, cell)
              ctx.strokeStyle = th.grid
              ctx.lineWidth = 1
              ctx.strokeRect(x0 + 0.5, y0 + 0.5, cell - 1, cell - 1)
              if (i === j) {
                ctx.fillStyle = th.ink4
                ctx.font = `600 10px ${th.font}`
                ctx.textAlign = 'center'
                ctx.textBaseline = 'middle'
                ctx.fillText(clipText(ctx, nameOf(i), cell - 8), x0 + cell / 2, y0 + cell / 2)
                continue
              }
              const xs = (series[keys[j]] ?? []).filter(Number.isFinite)
              const ys = (series[keys[i]] ?? []).filter(Number.isFinite)
              const m = Math.min(xs.length, ys.length)
              if (!m) continue
              const step = Math.max(1, Math.floor(m / 220))
              for (let k = 0; k < m; k += step) {
                const px = x0 + 4 + ((xs[k] - ranges[j].lo) / (ranges[j].hi - ranges[j].lo)) * (cell - 8)
                const py = y0 + cell - 4 - ((ys[k] - ranges[i].lo) / (ranges[i].hi - ranges[i].lo)) * (cell - 8)
                ctx.beginPath()
                ctx.arc(px, py, 1.4, 0, Math.PI * 2)
                ctx.fillStyle = i < j ? `${th.primary}88` : `${th.violet}88`
                ctx.fill()
              }
              hits.push({
                x: x0, y: y0, w: cell, h: cell, value: `${nameOf(j)} × ${nameOf(i)}`,
                tip: { title: `${nameOf(j)} × ${nameOf(i)}`, rows: [{ label: '样本', value: String(m) }] },
              })
            }
          }
          ctx.restore()
          return hits
        }}
      />
    </div>
  )
}

export function ParallelSkiaChart({
  axes,
  rows,
  height = 260,
}: {
  axes: { key: string; label: string }[]
  rows: { id?: string; values: Record<string, number | null> }[]
  height?: number
}) {
  const { ref, width } = useChartWidth<HTMLDivElement>(480)
  const domains = useMemo(() => {
    const out: Record<string, { lo: number; hi: number }> = {}
    for (const a of axes) {
      const vals = rows.map((r) => r.values[a.key]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      const lo = vals.length ? Math.min(...vals) : 0
      const hi = vals.length ? Math.max(...vals) : 1
      out[a.key] = { lo, hi: hi === lo ? lo + 1 : hi }
    }
    return out
  }, [axes, rows])
  return (
    <div ref={ref} style={{ width: '100%' }}>
      <SkiaChart
        width={Math.max(220, width)}
        height={height}
        ariaLabel="平行坐标"
        draw={(ctx, frame) => {
          const th = frame.theme
          const hits: SkiaHit[] = []
          const W = frame.width
          const H = frame.height
          const padL = 30, padR = 30, padT = 14, padB = 34
          const plotW = W - padL - padR
          const plotH = H - padT - padB
          const xOf = (i: number) => padL + (axes.length <= 1 ? plotW / 2 : (i / (axes.length - 1)) * plotW)
          const yOf = (key: string, v: number) => {
            const d = domains[key]
            return padT + plotH - ((v - d.lo) / (d.hi - d.lo)) * plotH
          }
          ctx.save()
          axes.forEach((a, i) => {
            const x = xOf(i)
            ctx.beginPath()
            ctx.moveTo(x, padT)
            ctx.lineTo(x, padT + plotH)
            ctx.strokeStyle = th.axis
            ctx.lineWidth = 1
            ctx.stroke()
            ctx.fillStyle = th.ink4
            ctx.font = `10px ${th.font}`
            ctx.textAlign = 'center'
            ctx.textBaseline = 'top'
            ctx.fillText(clipText(ctx, a.label, Math.max(56, plotW / Math.max(1, axes.length) - 6)), x, padT + plotH + 6)
            ctx.textAlign = 'right'
            ctx.textBaseline = 'middle'
            ctx.fillStyle = th.ink5
            ctx.font = `9px ${th.font}`
            ctx.fillText(fmtNum(domains[a.key].hi), x - 4, padT + 4)
            ctx.fillText(fmtNum(domains[a.key].lo), x - 4, padT + plotH - 4)
          })
          const step = Math.max(1, Math.floor(rows.length / 180))
          for (let ri = 0; ri < rows.length; ri += step) {
            const row = rows[ri]
            ctx.beginPath()
            let started = false
            axes.forEach((a, i) => {
              const v = row.values[a.key]
              if (typeof v !== 'number' || !Number.isFinite(v)) return
              const x = xOf(i)
              const y = yOf(a.key, v)
              if (!started) { ctx.moveTo(x, y); started = true } else ctx.lineTo(x, y)
            })
            if (!started) continue
            ctx.strokeStyle = `${th.primary}55`
            ctx.lineWidth = 1
            ctx.stroke()
            hits.push({
              x: padL - 8, y: padT, w: plotW + 16, h: plotH, value: row.id ?? String(ri),
              tip: {
                title: row.id ? `#${row.id}` : `行 ${ri + 1}`,
                rows: axes.slice(0, 4).map((a) => ({ label: a.label, value: row.values[a.key] == null ? '—' : fmtNum(Number(row.values[a.key])) })),
              },
            })
          }
          ctx.restore()
          return hits
        }}
      />
    </div>
  )
}

export function GaugeSkia({
  value,
  max = 100,
  label,
  size = 160,
  valueFormat = (v: number) => String(v),
}: {
  value: number
  max?: number
  label: string
  size?: number
  valueFormat?: (v: number) => string
}) {
  const pct = Math.max(0, Math.min(1, value / (max || 1)))
  return (
    <div style={{ width: '100%', display: 'flex', justifyContent: 'center' }}>
      <SkiaChart
        width={size}
        height={size}
        ariaLabel={label}
        draw={(ctx, frame) => {
          const th = frame.theme
          const W = frame.width
          const H = frame.height
          const cx = W / 2
          const cy = H / 2
          const r = Math.min(W, H) / 2 - 10
          ctx.save()
          ctx.lineWidth = 8
          ctx.lineCap = 'round'
          ctx.strokeStyle = th.grid
          ctx.beginPath()
          ctx.arc(cx, cy, r, -Math.PI * 0.75, Math.PI * 0.75)
          ctx.stroke()
          ctx.strokeStyle = th.primary
          ctx.beginPath()
          ctx.arc(cx, cy, r, -Math.PI * 0.75, -Math.PI * 0.75 + Math.PI * 1.5 * pct)
          ctx.stroke()
          ctx.fillStyle = th.ink
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.font = `600 18px ${th.font}`
          ctx.fillText(valueFormat(value), cx, cy - 2)
          ctx.fillStyle = th.ink5
          ctx.font = `9px ${th.font}`
          ctx.fillText(`/ ${valueFormat(max)}`, cx, cy + 15)
          ctx.restore()
          return [{ x: cx, y: cy, r, value: label, tip: { title: label, rows: [{ label: '当前', value: valueFormat(value) }, { label: '上限', value: valueFormat(max) }] } }]
        }}
      />
    </div>
  )
}

export function StackedSkiaBar({
  segments,
  height = 26,
  showValues = true,
  valueFormat = (v: number) => String(v),
}: {
  segments: { name: string; value: number; color: string }[]
  height?: number
  showValues?: boolean
  valueFormat?: (v: number) => string
}) {
  const { ref, width } = useChartWidth<HTMLDivElement>(420)
  const total = segments.reduce((a, b) => a + b.value, 0)
  if (!segments.length || total <= 0) return <div className="cf-empty">暂无构成数据</div>
  return (
    <div ref={ref} style={{ width: '100%' }}>
      <SkiaChart
        width={Math.max(220, width)}
        height={height + 18}
        ariaLabel="构成条"
        draw={(ctx, frame) => {
          const th = frame.theme
          const W = frame.width
          const H = frame.height
          const barH = height
          let x = 0
          const hits: SkiaHit[] = []
          ctx.save()
          for (const s of segments) {
            const w = (s.value / total) * W
            ctx.fillStyle = s.color
            ctx.globalAlpha = 0.88
            ctx.fillRect(x, 0, w, barH)
            ctx.globalAlpha = 1
            ctx.fillStyle = '#FFFFFF'
            ctx.textBaseline = 'middle'
            if (w >= 44) {
              ctx.font = `10px ${th.font}`
              ctx.textAlign = 'left'
              ctx.fillText(clipText(ctx, s.name, w - 8), x + 5, barH / 2)
            }
            if (showValues && w >= 68) {
              ctx.font = `9.5px ${th.mono}`
              ctx.textAlign = 'right'
              ctx.fillText(valueFormat(s.value), x + w - 5, barH / 2)
            }
            hits.push({
              x, y: 0, w, h: barH, value: s.name,
              tip: { title: s.name, rows: [{ label: '值', value: valueFormat(s.value), color: s.color }, { label: '占比', value: `${((s.value / total) * 100).toFixed(1)}%` }] },
            })
            x += w
          }
          ctx.fillStyle = th.ink4
          ctx.font = `10px ${th.font}`
          ctx.textBaseline = 'alphabetic'
          ctx.textAlign = 'left'
          ctx.fillText('0', 0, H - 2)
          ctx.textAlign = 'center'
          ctx.fillText(valueFormat(total * 0.5), W / 2, H - 2)
          ctx.textAlign = 'right'
          ctx.fillText(valueFormat(total), W, H - 2)
          ctx.restore()
          return hits
        }}
      />
    </div>
  )
}

