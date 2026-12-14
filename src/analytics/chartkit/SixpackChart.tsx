import { exportSvgPng, useChartSize, PALETTE } from './frame'
import { fmtCapability, fmtMeasure } from '../utils/format'
import type { ReactNode } from 'react'

/** Sixpack 图形摘要：直方图 + 能力 + 运行图 + 移动极差 + 概率图 一屏。
 *  纯 SVG 组合，输入全部来自 /distribution（后端已算好）。 */
export function SixpackChart({
  histogram,
  spec,
  stats,
  capability,
  runChart,
  movingRange,
  probabilityPlot,
  digits = 4,
  width: widthProp,
  onPickPanel,
}: {
  histogram?: { counts: number[]; edges: number[] } | null
  spec?: { lsl?: number | null; usl?: number | null }
  stats?: { mean: number; std: number } | null
  capability?: { cp: number | null; cpk: number | null; pp: number | null; ppk: number | null } | null
  runChart?: { points: number[]; median: number | null; runs: number } | null
  movingRange?: { mr: number[]; mrbar: number | null; ucl: number | null } | null
  probabilityPlot?: { values: number[]; z: number[] } | null
  digits?: number
  width?: number
  /** 点击某个面板（用于放大/导出该单图） */
  onPickPanel?: (panel: 'hist' | 'run' | 'mr' | 'prob' | 'cap') => void
}) {
  const width = useChartSize(widthProp, 720)
  const gap = 10
  const panelW = (width - gap * 2) / 3
  const panelH = 150

  const frame = (
    title: string,
    sub: string,
    children: (w: number, h: number) => ReactNode,
    panel?: 'hist' | 'run' | 'mr' | 'prob' | 'cap',
  ) => (
    <div
      className={`sixpack-panel${onPickPanel && panel ? ' sixpack-pick' : ''}`}
      style={{ width: panelW }}
      title={`${title}${sub ? ` · ${sub}` : ''}${onPickPanel && panel ? ' · 点击放大' : ''}`}
      onClick={onPickPanel && panel ? () => onPickPanel(panel) : undefined}
      role={onPickPanel && panel ? 'button' : undefined}
      tabIndex={onPickPanel && panel ? 0 : undefined}
      onKeyDown={onPickPanel && panel ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPickPanel(panel) } } : undefined}
    >
      <div className="sixpack-title">
        {title}
        <span className="sixpack-sub">{sub}</span>
        <button
          type="button"
          className="sixpack-export"
          title="导出该面板 PNG"
          onClick={(e) => {
            e.stopPropagation()
            const svg = (e.currentTarget.parentElement?.parentElement as HTMLElement | null)?.querySelector('svg') ?? null
            exportSvgPng(svg as SVGSVGElement | null, `sixpack-${panel ?? 'panel'}`)
          }}
        >
          PNG
        </button>
      </div>
      <svg viewBox={`0 0 ${panelW} ${panelH}`} style={{ width: '100%', height: panelH }}>
        {children(panelW, panelH)}
      </svg>
    </div>
  )

  const line = (pts: number[], w: number, h: number, color: string, pad = 6) => {
    if (!pts.length) return null
    const lo = Math.min(...pts)
    const hi = Math.max(...pts)
    const span = hi - lo || 1
    const X = (i: number) => pad + (i / Math.max(1, pts.length - 1)) * (w - pad * 2)
    const Y = (v: number) => h - pad - ((v - lo) / span) * (h - pad * 2)
    return <polyline points={pts.map((v, i) => `${X(i)},${Y(v)}`).join(' ')} fill="none" stroke={color} strokeWidth="1.1" />
  }

  /* 直方图 + 正态曲线 + 规格线 */
  const histPanel = (w: number, h: number) => {
    if (!histogram || !histogram.counts.length) return null
    const { counts, edges } = histogram
    const lo = Math.min(edges[0], spec?.lsl ?? Infinity)
    const hi = Math.max(edges[edges.length - 1], spec?.usl ?? -Infinity)
    const span = hi - lo || 1
    const yMax = Math.max(...counts) || 1
    const X = (v: number) => 6 + ((v - lo) / span) * (w - 12)
    const Y = (c: number) => h - 6 - (c / yMax) * (h - 16)
    const total = counts.reduce((a, b) => a + b, 0)
    const curve = stats && stats.std
      ? (() => {
          const step = span / 60
          const peak = (total * step) / (stats.std * Math.sqrt(2 * Math.PI))
          const pts: string[] = []
          for (let v = lo; v <= hi; v += step) {
            pts.push(`${X(v)},${Y(peak * Math.exp(-0.5 * ((v - stats.mean) / stats.std) ** 2))}`)
          }
          return pts.join(' ')
        })()
      : ''
    return (
      <g>
        {counts.map((c, i) => (
          <rect key={i} x={X(edges[i])} y={Y(c)} width={Math.max(0.6, X(edges[i + 1]) - X(edges[i]) - 0.5)} height={h - 6 - Y(c)} fill={PALETTE.primary} opacity="0.8">
            <title>{`${Number(edges[i].toPrecision(4))} – ${Number(edges[i + 1].toPrecision(4))} · n=${c}`}</title>
          </rect>
        ))}
        {curve ? <polyline points={curve} fill="none" stroke={PALETTE.violet} strokeWidth="1.1" /> : null}
        {spec?.lsl != null ? <line x1={X(spec.lsl)} x2={X(spec.lsl)} y1={4} y2={h - 6} stroke={PALETTE.red} strokeDasharray="3 2" /> : null}
        {spec?.usl != null ? <line x1={X(spec.usl)} x2={X(spec.usl)} y1={4} y2={h - 6} stroke={PALETTE.red} strokeDasharray="3 2" /> : null}
      </g>
    )
  }

  return (
    <div>
      <div style={{ display: 'flex', gap, flexWrap: 'wrap' }}>
        {frame('直方图 + 能力', stats ? `Cp ${fmtCapability(capability?.cp)} · Cpk ${fmtCapability(capability?.cpk)}` : '', histPanel, 'hist')}
        {frame('运行图', runChart ? `中位数 ${fmtMeasure(runChart.median, digits)} · ${runChart.runs} 段` : '', (w, h) => (
          <g>
            {line(runChart?.points ?? [], w, h, PALETTE.primary)}
            {runChart?.median != null
              ? (() => {
                  const pts = runChart.points
                  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1
                  const Y = (v: number) => h - 6 - ((v - lo) / span) * (h - 12)
                  return <line x1={6} x2={w - 6} y1={Y(runChart.median)} y2={Y(runChart.median)} stroke={PALETTE.amber} strokeDasharray="3 2" />
                })()
              : null}
          </g>
        ), 'run')}
        {frame('移动极差', movingRange?.mrbar != null ? `MR̄ ${fmtMeasure(movingRange.mrbar, 3)}` : '', (w, h) => (
          <g>
            {line(movingRange?.mr ?? [], w, h, '#0E7490')}
            {movingRange?.ucl != null && movingRange.mr.length
              ? (() => {
                  const pts = movingRange.mr
                  const lo = Math.min(...pts, movingRange.ucl!), hi = Math.max(...pts, movingRange.ucl!), span = hi - lo || 1
                  const Y = (v: number) => h - 6 - ((v - lo) / span) * (h - 12)
                  return <line x1={6} x2={w - 6} y1={Y(movingRange.ucl)} y2={Y(movingRange.ucl)} stroke={PALETTE.red} strokeDasharray="3 2" />
                })()
              : null}
          </g>
        ), 'mr')}
        {frame('概率图', probabilityPlot ? `z [${probabilityPlot.z[0]?.toFixed(2)}, ${probabilityPlot.z[probabilityPlot.z.length - 1]?.toFixed(2)}]` : '', (w, h) => {
          const pp = probabilityPlot
          if (!pp || !pp.values.length) return null
          const vLo = Math.min(...pp.values), vHi = Math.max(...pp.values), vSpan = vHi - vLo || 1
          const zLo = Math.min(...pp.z), zHi = Math.max(...pp.z), zSpan = zHi - zLo || 1
          const X = (z: number) => 6 + ((z - zLo) / zSpan) * (w - 12)
          const Y = (v: number) => h - 6 - ((v - vLo) / vSpan) * (h - 12)
          // 参考直线：values ~ z 的最小二乘拟合
          const n = pp.z.length
          const mz = pp.z.reduce((a, b) => a + b, 0) / n
          const mv = pp.values.reduce((a, b) => a + b, 0) / n
          let num = 0, den = 0
          for (let i = 0; i < n; i += 1) { num += (pp.z[i] - mz) * (pp.values[i] - mv); den += (pp.z[i] - mz) ** 2 }
          const slope = den ? num / den : 0
          const intercept = mv - slope * mz
          return (
            <g>
              <line x1={X(zLo)} y1={Y(slope * zLo + intercept)} x2={X(zHi)} y2={Y(slope * zHi + intercept)} stroke={PALETTE.red} strokeDasharray="3 2" />
              {pp.values.map((v, i) => <circle key={i} cx={X(pp.z[i])} cy={Y(v)} r="1.2" fill={PALETTE.primary} />)}
            </g>
          )
        }, 'prob')}
        {frame('能力指数', '', () => (
          <g>
            <text x="8" y="26" className="ax">Cp  {fmtCapability(capability?.cp)}</text>
            <text x="8" y="48" className="ax">Cpk {fmtCapability(capability?.cpk)}</text>
            <text x="8" y="70" className="ax">Pp  {fmtCapability(capability?.pp)}</text>
            <text x="8" y="92" className="ax">Ppk {fmtCapability(capability?.ppk)}</text>
            <text x="8" y="114" className="ax-105" fill={PALETTE.ink5}>n {histogram?.counts.reduce((a, b) => a + b, 0) ?? '—'}</text>
          </g>
        ), 'cap')}
      </div>
    </div>
  )
}
