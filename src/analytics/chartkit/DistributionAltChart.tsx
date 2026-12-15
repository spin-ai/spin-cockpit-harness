import { useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { ChartTooltip, PALETTE, domainWith, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'
import { fmtMeasure } from '../utils/format'

export type DistributionAltKind = 'probability' | 'run' | 'mr' | 'ecdf' | 'violin'

type Spec = { lsl?: number | null; usl?: number | null }

/** 分布卡片的替代视图：概率图 / 运行图 / 移动极差 / ECDF / 小提琴。
 *  全部由 /distribution 已返回的数据绘制，不额外取数。 */
export function DistributionAltChart({
  kind,
  probabilityPlot,
  runChart,
  movingRange,
  samples,
  spec,
  stats,
  height = 210,
  digits = 4,
  onBrush,
  width: widthProp,
}: {
  kind: DistributionAltKind
  probabilityPlot?: { values: number[]; z: number[]; fit: { mean: number; std: number } | null } | null
  runChart?: { points: number[]; median: number | null; runs: number } | null
  movingRange?: { mr: number[]; mrbar: number | null; ucl: number | null } | null
  histogram?: { counts: number[]; edges: number[] } | null
  samples?: number[]
  spec?: Spec
  stats?: { mean: number; std: number } | null
  height?: number
  digits?: number
  /** 区间刷选：ecdf/violin 返回参数值；probability 返回 z；run/mr 返回索引 */
  onBrush?: (range: { view: DistributionAltKind; from: number; to: number }) => void
  width?: number
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const [brush, setBrush] = useState<{ x0: number; x1: number } | null>(null)
  const brushStart = useRef<number | null>(null)

  const valueAtX = (px: number): number => {
    const f = Math.max(0, Math.min(1, (px - padL) / iw))
    if (kind === 'probability' && probabilityPlot?.z.length) {
      const zs = probabilityPlot.z
      const zMin = Math.min(...zs)
      const zMax = Math.max(...zs)
      return zMin + f * (zMax - zMin)
    }
    if ((kind === 'ecdf' || kind === 'violin') && samples?.length) {
      const vals = samples.filter((v) => Number.isFinite(v))
      const lo = Math.min(...vals)
      const hi = Math.max(...vals)
      return lo + f * (hi - lo)
    }
    const n = kind === 'run' ? runChart?.points.length ?? 1 : movingRange?.mr.length ?? 1
    return Math.round(f * Math.max(0, n - 1))
  }

  const brushHandlers = onBrush ? {
    onMouseDown: (e: ReactMouseEvent<SVGSVGElement>) => {
      const p = svgLocal(e)
      brushStart.current = p.x
      setBrush({ x0: p.x, x1: p.x })
    },
    onMouseMove: (e: ReactMouseEvent<SVGSVGElement>) => {
      if (brushStart.current == null) return
      const p = svgLocal(e)
      setBrush({ x0: brushStart.current, x1: p.x })
    },
    onMouseUp: () => {
      if (brushStart.current != null && brush && Math.abs(brush.x1 - brush.x0) > 3) {
        const a = valueAtX(Math.min(brush.x0, brush.x1))
        const b = valueAtX(Math.max(brush.x0, brush.x1))
        onBrush({ view: kind, from: Math.min(a, b), to: Math.max(a, b) })
      }
      brushStart.current = null
      setBrush(null)
    },
    onMouseLeave: () => { brushStart.current = null; setBrush(null) },
  } : {}

  const renderBrush = () => (brush ? (
    <rect
      x={Math.min(brush.x0, brush.x1)}
      y={padT}
      width={Math.max(1, Math.abs(brush.x1 - brush.x0))}
      height={ih}
      fill={PALETTE.primary}
      opacity="0.1"
      stroke={PALETTE.primary}
      strokeDasharray="3 2"
      pointerEvents="none"
    />
  ) : null)
  const width = useChartSize(widthProp, 480)
  const padL = 52
  const padR = 18
  const padT = 22
  const padB = 38
  const iw = width - padL - padR
  const ih = height - padT - padB

  const specVals = [spec?.lsl, spec?.usl].filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const empty = (text: string) => <div className="cf-empty">{text}</div>

  const showTip = (e: ReactMouseEvent<SVGElement>, title: string, rows: TipState['rows']) => {
    const p = svgLocal(e)
    setTip({ x: p.x, y: p.y, title, rows })
  }

  const grid = (
    xs: number[],
    ys: number[],
    X: (v: number) => number,
    Y: (v: number) => number,
    xFmt: (v: number) => string = (v) => fmtMeasure(v, digits),
    yFmt: (v: number) => string = (v) => fmtMeasure(v, digits),
  ) => (
    <>
      {ys.map((v) => (
        <g key={`y${v}`}>
          <line x1={padL} x2={width - padR} y1={Y(v)} y2={Y(v)} stroke={PALETTE.grid} strokeWidth="1" />
          <text className="ax" x={padL - 6} y={Y(v) + 3} textAnchor="end">{yFmt(v)}</text>
        </g>
      ))}
      {xs.map((v, i) => (
        <text
          key={`x${i}`}
          className="ax"
          x={X(v)}
          y={height - 8}
          textAnchor={i === 0 ? 'start' : i === xs.length - 1 ? 'end' : 'middle'}
        >
          {xFmt(v)}
        </text>
      ))}
    </>
  )

  const axisTitle = (text: string) => (
    <text className="ax" x={padL + iw / 2} y={height - 22} textAnchor="middle">{text}</text>
  )

  const specLineX = (X: (v: number) => number, inside: (v: number) => boolean, label = false) => (
    <>
      {spec?.lsl != null && inside(spec.lsl) ? (
        <g>
          <line x1={X(spec.lsl)} x2={X(spec.lsl)} y1={padT} y2={padT + ih} stroke={PALETTE.red} strokeDasharray="4 3" />
          {label ? <text className="ax-105" x={X(spec.lsl)} y={padT - 8} textAnchor="middle" fill={PALETTE.red}>LSL</text> : null}
        </g>
      ) : null}
      {spec?.usl != null && inside(spec.usl) ? (
        <g>
          <line x1={X(spec.usl)} x2={X(spec.usl)} y1={padT} y2={padT + ih} stroke={PALETTE.red} strokeDasharray="4 3" />
          {label ? <text className="ax-105" x={X(spec.usl)} y={padT - 8} textAnchor="middle" fill={PALETTE.red}>USL</text> : null}
        </g>
      ) : null}
    </>
  )

  const specLineY = (Y: (v: number) => number, inside: (v: number) => boolean) => (
    <>
      {spec?.lsl != null && inside(spec.lsl) ? <line x1={padL} x2={width - padR} y1={Y(spec.lsl)} y2={Y(spec.lsl)} stroke={PALETTE.red} strokeDasharray="4 3" /> : null}
      {spec?.usl != null && inside(spec.usl) ? <line x1={padL} x2={width - padR} y1={Y(spec.usl)} y2={Y(spec.usl)} stroke={PALETTE.red} strokeDasharray="4 3" /> : null}
    </>
  )

  let content: ReactNode = null

  if (kind === 'probability') {
    const pp = probabilityPlot
    if (!pp || !pp.values.length || pp.values.length !== pp.z.length) return empty('暂无概率图数据')
    const stride = Math.max(1, Math.ceil(pp.values.length / 600))
    const idx: number[] = []
    for (let i = 0; i < pp.values.length; i += stride) idx.push(i)
    if (idx[idx.length - 1] !== pp.values.length - 1) idx.push(pp.values.length - 1)
    const zs = idx.map((i) => pp.z[i])
    const vs = idx.map((i) => pp.values[i])
    const zMin = Math.min(...zs)
    const zMax = Math.max(...zs)
    const dom = domainWith(Math.min(...vs), Math.max(...vs), specVals)
    const X = (z: number) => padL + ((z - zMin) / (zMax - zMin || 1)) * iw
    const Y = (v: number) => padT + ih - ((v - dom.min) / (dom.max - dom.min || 1)) * ih
    const xs = [-3, -2, -1, 0, 1, 2, 3].filter((z) => z >= zMin && z <= zMax)
    const xt = xs.length ? xs : [zMin, (zMin + zMax) / 2, zMax]
    const ys = [0, 0.25, 0.5, 0.75, 1].map((t) => dom.min + (dom.max - dom.min) * t)
    const fit = pp.fit
    content = (
      <>
        {grid(xt, ys, X, Y, (z) => z.toFixed(1))}
        {specLineY(Y, dom.inside)}
        {fit && fit.std > 0 ? (
          <line
            x1={X(zMin)} y1={Y(fit.mean + fit.std * zMin)}
            x2={X(zMax)} y2={Y(fit.mean + fit.std * zMax)}
            stroke={PALETTE.red} strokeDasharray="4 3" strokeWidth="1.2"
          />
        ) : null}
        {idx.map((i) => (
          <circle
            key={i}
            cx={X(pp.z[i])}
            cy={Y(pp.values[i])}
            r="1.8"
            fill={PALETTE.primary}
            opacity="0.8"
            onMouseEnter={(e) => showTip(e, '概率点', [
              { label: '理论分位 z', value: pp.z[i].toFixed(2) },
              { label: '实测值', value: fmtMeasure(pp.values[i], digits) },
            ])}
          />
        ))}
        {axisTitle('理论分位 z')}
      </>
    )
  } else if (kind === 'run') {
    const rc = runChart
    const pts = rc?.points ?? []
    if (!pts.length) return empty('暂无运行图数据')
    const dom = domainWith(Math.min(...pts), Math.max(...pts), [...specVals, rc?.median ?? NaN])
    const X = (i: number) => padL + (i / Math.max(1, pts.length - 1)) * iw
    const Y = (v: number) => padT + ih - ((v - dom.min) / (dom.max - dom.min || 1)) * ih
    const ys = [0, 0.25, 0.5, 0.75, 1].map((t) => dom.min + (dom.max - dom.min) * t)
    const xs = [0, Math.floor((pts.length - 1) / 2), pts.length - 1].filter((v, i, a) => a.indexOf(v) === i)
    content = (
      <>
        {grid(xs, ys, X, Y, (i) => String(i + 1))}
        {specLineY(Y, dom.inside)}
        {rc?.median != null ? <line x1={padL} x2={width - padR} y1={Y(rc.median)} y2={Y(rc.median)} stroke={PALETTE.amber} strokeDasharray="4 3" /> : null}
        <polyline points={pts.map((v, i) => `${X(i)},${Y(v)}`).join(' ')} fill="none" stroke={PALETTE.primary} strokeWidth="1.2" />
        {pts.map((v, i) => (
          <circle
            key={i}
            cx={X(i)}
            cy={Y(v)}
            r="1.6"
            fill={PALETTE.primary}
            onMouseEnter={(e) => showTip(e, `观测 #${i + 1}`, [
              { label: '值', value: fmtMeasure(v, digits) },
              { label: '中位数', value: rc?.median != null ? fmtMeasure(rc.median, digits) : '—' },
            ])}
          />
        ))}
        {axisTitle('观测序号')}
      </>
    )
  } else if (kind === 'mr') {
    const mr = movingRange?.mr ?? []
    if (!mr.length) return empty('暂无移动极差数据')
    const extras = [0, movingRange?.mrbar ?? NaN, movingRange?.ucl ?? NaN]
    const dom = domainWith(Math.min(...mr), Math.max(...mr), extras)
    const X = (i: number) => padL + (i / Math.max(1, mr.length - 1)) * iw
    const Y = (v: number) => padT + ih - ((v - dom.min) / (dom.max - dom.min || 1)) * ih
    const ys = [0, 0.25, 0.5, 0.75, 1].map((t) => dom.min + (dom.max - dom.min) * t)
    const xs = [0, Math.floor((mr.length - 1) / 2), mr.length - 1].filter((v, i, a) => a.indexOf(v) === i)
    content = (
      <>
        {grid(xs, ys, X, Y, (i) => String(i + 2))}
        {movingRange?.ucl != null ? <line x1={padL} x2={width - padR} y1={Y(movingRange.ucl)} y2={Y(movingRange.ucl)} stroke={PALETTE.red} strokeDasharray="4 3" /> : null}
        {movingRange?.mrbar != null ? <line x1={padL} x2={width - padR} y1={Y(movingRange.mrbar)} y2={Y(movingRange.mrbar)} stroke={PALETTE.amber} strokeDasharray="4 3" /> : null}
        <polyline points={mr.map((v, i) => `${X(i)},${Y(v)}`).join(' ')} fill="none" stroke="#0E7490" strokeWidth="1.2" />
        {mr.map((v, i) => (
          <circle
            key={i}
            cx={X(i)}
            cy={Y(v)}
            r="1.6"
            fill="#0E7490"
            onMouseEnter={(e) => showTip(e, `MR #${i + 2}`, [
              { label: '移动极差', value: fmtMeasure(v, digits) },
              { label: 'UCL', value: movingRange?.ucl != null ? fmtMeasure(movingRange.ucl, digits) : '—' },
            ])}
          />
        ))}
        {axisTitle('观测序号')}
      </>
    )
  } else if (kind === 'ecdf') {
    const vals = (samples ?? []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
    if (!vals.length) return empty('暂无 ECDF 数据')
    const dom = domainWith(vals[0], vals[vals.length - 1], specVals)
    const X = (v: number) => padL + ((v - dom.min) / (dom.max - dom.min || 1)) * iw
    const Y = (p: number) => padT + ih - p * ih
    const n = vals.length
    const xs = [0, 0.25, 0.5, 0.75, 1].map((t) => dom.min + (dom.max - dom.min) * t)
    const ys = [0, 0.25, 0.5, 0.75, 1]
    let d = `M ${X(vals[0])} ${Y(0)}`
    vals.forEach((v, i) => { d += ` H ${X(v)} V ${Y((i + 1) / n)}` })
    const median = vals[Math.floor(n / 2)]
    const onMove = (e: ReactMouseEvent<SVGSVGElement>) => {
      const p = svgLocal(e)
      if (p.x < padL || p.x > width - padR) { setTip(null); return }
      const v = dom.min + ((p.x - padL) / iw) * (dom.max - dom.min)
      let lo = 0
      let hi = n
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (vals[mid] <= v) lo = mid + 1
        else hi = mid
      }
      setTip({
        x: p.x, y: p.y, title: 'ECDF',
        rows: [
          { label: '≤ 参数值', value: fmtMeasure(v, digits) },
          { label: '累计占比', value: `${((lo / n) * 100).toFixed(1)}%` },
        ],
      })
    }
    content = (
      <>
        {grid(xs, ys, X, Y, undefined, (p) => `${Math.round(p * 100)}%`)}
        {specLineX(X, dom.inside, true)}
        <line x1={X(median)} x2={X(median)} y1={padT} y2={padT + ih} stroke={PALETTE.green} strokeDasharray="4 3" />
        <path d={d} fill="none" stroke={PALETTE.primary} strokeWidth="1.6" />
        {axisTitle('参数值')}
      </>
    )
    return (
      <div className="chart" style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="经验累积分布 ECDF"
          style={{ width: '100%', height, display: 'block', cursor: onBrush ? 'crosshair' : 'default' }}
          {...brushHandlers}
          onMouseMove={(e) => { brushHandlers.onMouseMove?.(e); onMove(e) }}
          onMouseLeave={() => { brushHandlers.onMouseLeave?.(); setTip(null) }}
        >
          {content}
          {renderBrush()}
        </svg>
        <ChartTooltip tip={tip} />
      </div>
    )
  } else if (kind === 'violin') {
    const vals = (samples ?? []).filter((v) => Number.isFinite(v))
    if (vals.length < 2) return empty('样本不足以绘制小提琴')
    const sorted = [...vals].sort((a, b) => a - b)
    const n = sorted.length
    const mean = stats?.mean ?? vals.reduce((a, b) => a + b, 0) / n
    const sd = stats?.std ?? Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1))
    if (!(sd > 0)) return empty('样本无变异，无法绘制小提琴')
    const quantile = (p: number) => {
      const idx = (n - 1) * p
      const lo = Math.floor(idx)
      const hi = Math.ceil(idx)
      return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
    }
    const iqr = quantile(0.75) - quantile(0.25)
    /* Silverman 带宽：比直方图计数更平滑，避免小样本被画成尖刺 */
    const bw = Math.max(1e-9, 0.9 * Math.min(sd, iqr > 0 ? iqr / 1.34 : sd) * Math.pow(n, -0.2))
    const dom = domainWith(sorted[0], sorted[n - 1], specVals)
    const X = (v: number) => padL + ((v - dom.min) / (dom.max - dom.min || 1)) * iw
    const center = padT + ih / 2
    const steps = 80
    const xs = Array.from({ length: steps + 1 }, (_, i) => dom.min + (dom.max - dom.min) * i / steps)
    const dens = xs.map((x) => {
      let sum = 0
      for (const v of vals) sum += Math.exp(-0.5 * ((x - v) / bw) ** 2)
      return sum / (n * bw * Math.sqrt(2 * Math.PI))
    })
    const maxD = Math.max(...dens) || 1
    const half = (d: number) => (d / maxD) * (ih / 2 - 6)
    const top = xs.map((x, i) => `${X(x)},${center - half(dens[i])}`)
    const bottom = xs.map((x, i) => `${X(x)},${center + half(dens[i])}`).reverse()
    const xt = [0, 0.25, 0.5, 0.75, 1].map((t) => dom.min + (dom.max - dom.min) * t)
    const onMove = (e: ReactMouseEvent<SVGSVGElement>) => {
      const p = svgLocal(e)
      if (p.x < padL || p.x > width - padR) { setTip(null); return }
      const v = dom.min + ((p.x - padL) / iw) * (dom.max - dom.min)
      const i = Math.max(0, Math.min(steps, Math.round(((v - dom.min) / (dom.max - dom.min || 1)) * steps)))
      setTip({
        x: p.x, y: p.y, title: '核密度',
        rows: [
          { label: '参数值', value: fmtMeasure(v, digits) },
          { label: '相对密度', value: `${((dens[i] / maxD) * 100).toFixed(0)}%` },
        ],
      })
    }
    content = (
      <>
        {grid(xt, [], X, (v) => v)}
        {specLineX(X, dom.inside, true)}
        <line x1={padL} x2={width - padR} y1={center} y2={center} stroke={PALETTE.grid} />
        <polygon points={[...top, ...bottom].join(' ')} fill={PALETTE.primary} fillOpacity="0.22" stroke={PALETTE.primary} strokeWidth="1.1" />
        <circle cx={X(mean)} cy={center} r="2.6" fill={PALETTE.amber} />
        {axisTitle('参数值')}
        <text className="ax" x={padL - 6} y={padT + 8} textAnchor="end">密度</text>
      </>
    )
    return (
      <div className="chart" style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="核密度小提琴"
          style={{ width: '100%', height, display: 'block', cursor: onBrush ? 'crosshair' : 'default' }}
          {...brushHandlers}
          onMouseMove={(e) => { brushHandlers.onMouseMove?.(e); onMove(e) }}
          onMouseLeave={() => { brushHandlers.onMouseLeave?.(); setTip(null) }}
        >
          {content}
          {renderBrush()}
        </svg>
        <ChartTooltip tip={tip} />
      </div>
    )
  }

  return (
    <div className="chart" style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={kind}
        style={{ width: '100%', height, display: 'block', cursor: onBrush ? 'crosshair' : 'default' }}
        {...brushHandlers}
        onMouseLeave={() => { brushHandlers.onMouseLeave?.(); setTip(null) }}
      >
        {content}
        {renderBrush()}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
