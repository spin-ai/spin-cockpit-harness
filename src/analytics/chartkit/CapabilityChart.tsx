import { useState } from 'react'
import type { MouseEvent } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export interface CapabilityData {
  mean: number
  std: number
  lsl: number | null
  usl: number | null
  cp?: number | null
  cpk?: number | null
  pp?: number | null
  ppk?: number | null
  /** 可选原始样本：有则画真实直方图，否则画正态近似 */
  values?: number[]
}

const f3 = (v: number | null | undefined) => (v == null ? '' : String(Number(v.toFixed(3))))

/**
 * 过程能力分布（Capability）：
 * - 直方图 / 正态近似 + LSL/USL + 均值；
 * - 超规格区域淡红；
 * - 悬停查看 x、z、规格判定。
 */
export function CapabilityChart({
  data,
  width: widthProp,
  height = 168,
  onPick,
  curve,
}: {
  data: CapabilityData | null
  width?: number
  height?: number
  onPick?: (info: { value: number; z: number; outOfSpec: boolean }) => void
  /** 非正态拟合曲线（后端计算）：与直方图同域显示 */
  curve?: { name?: string; x: number[]; pdf: number[] } | null
}) {
  const width = useChartSize(widthProp, 512)
  const [tip, setTip] = useState<TipState | null>(null)
  if (!data || data.mean == null || data.std == null || data.std <= 0) return <div className="cf-empty">暂无过程能力数据</div>
  const { mean, std, lsl, usl, values } = data
  const padL = 30
  const padR = 26
  const padT = 16
  const padB = 28
  const iw = width - padL - padR
  const ih = height - padT - padB
  const lo = Math.min(mean - 4 * std, lsl ?? Infinity)
  const hi = Math.max(mean + 4 * std, usl ?? -Infinity)
  const xOf = (v: number) => padL + ((v - lo) / (hi - lo || 1)) * iw
  const gauss = (v: number) => Math.exp(-((v - mean) ** 2) / (2 * std * std))
  const bins = values?.length ? 34 : 46
  const step = iw / bins
  const counts = values?.length
    ? (() => {
        const c = new Array(bins).fill(0)
        for (const v of values) {
          if (!Number.isFinite(v)) continue
          const i = Math.max(0, Math.min(bins - 1, Math.floor(((v - lo) / (hi - lo || 1)) * bins)))
          c[i] += 1
        }
        const peak = Math.max(1, ...c)
        return c.map((n) => n / peak)
      })()
    : Array.from({ length: bins }, (_, i) => gauss(lo + ((i + 0.5) / bins) * (hi - lo)))
  const pickAt = (e: MouseEvent<SVGRectElement>) => {
    const p = svgLocal(e)
    const v = lo + ((p.x - padL) / iw) * (hi - lo)
    const z = (v - mean) / std
    const out = (lsl != null && v < lsl) || (usl != null && v > usl)
    onPick?.({ value: v, z, outOfSpec: out })
  }
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="过程能力" style={{ width: '100%', height, display: 'block' }}>
        {lsl != null ? <rect x={padL} y={padT} width={Math.max(0, xOf(lsl) - padL)} height={ih} fill={PALETTE.red} opacity="0.05" /> : null}
        {usl != null ? <rect x={xOf(usl)} y={padT} width={Math.max(0, padL + iw - xOf(usl))} height={ih} fill={PALETTE.red} opacity="0.05" /> : null}
        {counts.map((v, i) => (
          <rect key={i} x={padL + i * step} y={padT + ih - v * ih * 0.94} width={Math.max(0.6, step - 0.6)} height={v * ih * 0.94} fill={PALETTE.series} opacity="0.88" />
        ))}
        {curve?.x?.length ? (() => {
          const maxPdf = Math.max(...curve.pdf) || 1
          const pts = curve.x.map((v, i) => `${xOf(v)},${padT + ih - ((curve.pdf[i] ?? 0) / maxPdf) * ih * 0.94}`).join(' ')
          return <polyline points={pts} fill="none" stroke="#0E7490" strokeWidth="1.4" />
        })() : null}
        {[{ v: lsl, l: lsl != null ? `LSL ${f3(lsl)}` : '' }, { v: usl, l: usl != null ? `USL ${f3(usl)}` : '' }].map((m) =>
          m.v != null ? (
            <g key={m.l}>
              <line x1={xOf(m.v)} x2={xOf(m.v)} y1={padT} y2={padT + ih} stroke={PALETTE.red} strokeWidth="1.2" />
              <text className="ax" x={xOf(m.v)} y={padT - 4} textAnchor="middle" fill={PALETTE.red}>{m.l}</text>
            </g>
          ) : null,
        )}
        <line x1={xOf(mean)} x2={xOf(mean)} y1={padT} y2={padT + ih + 4} stroke={PALETTE.primary} strokeWidth="1.2" strokeDasharray="3 3" />
        <text className="ax" x={xOf(mean) + 3} y={padT + 9} fill={PALETTE.primary}>均值 {f3(mean)}</text>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <line key={t} x1={padL} x2={width - padR} y1={padT + ih * t} y2={padT + ih * t} stroke={PALETTE.grid} strokeWidth="1" />
        ))}
        <rect
          x={padL} y={padT} width={iw} height={ih} fill="transparent" style={{ cursor: onPick ? 'crosshair' : 'default' }}
          onMouseMove={(e) => {
            const p = svgLocal(e)
            const v = lo + ((p.x - padL) / iw) * (hi - lo)
            const z = (v - mean) / std
            const out = (lsl != null && v < lsl) || (usl != null && v > usl)
            setTip({
              x: p.x, y: p.y, title: `x = ${v.toPrecision(5)}`,
              rows: [
                { label: 'z', value: z.toFixed(2) },
                { label: '规格', value: out ? '超规格' : '规格内', color: out ? PALETTE.red : PALETTE.green },
                { label: 'μ / σ', value: `${f3(mean)} / ${f3(std)}` },
              ],
            })
          }}
          onMouseLeave={() => setTip(null)}
          onClick={onPick ? pickAt : undefined}
        />
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
