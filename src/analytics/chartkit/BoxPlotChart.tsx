import { useState } from 'react'
import { ChartTooltip, PALETTE, domainWith, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export interface BoxGroup {
  label: string
  count: number
  min: number
  q1: number
  median: number
  q3: number
  max: number
  mean: number
  std: number
  /** 原始样本（可选）：给出时叠加抖动散点，便于看分布形态与离群 */
  points?: number[]
}

/** 标准箱线图（多批次/多片对比）：1.5×IQR 须线 + 离群点 + 规格/控制限（超距转边缘标记）；悬停看统计；点击取组。 */
export function BoxPlotChart({
  groups,
  lsl,
  usl,
  limits = [],
  onPick,
  highlight,
  height = 244,
  digits = 4,
  showPoints = true,
  comparisons,
  showCI = true,
  width: widthProp,
}: {
  groups: BoxGroup[]
  lsl?: number | null
  usl?: number | null
  limits?: { value: number; label: string; color?: string }[]
  onPick?: (label: string) => void
  highlight?: string
  height?: number
  digits?: number
  /** 有 points 时是否叠加抖动散点（默认 true） */
  showPoints?: boolean
  /** 组间显著性括号（如 W1 vs W2, p=0.01） */
  comparisons?: { a: string; b: string; p?: number | null; label?: string }[]
  /** 均值 95% CI（比较环）：mean ± 1.96σ/√n */
  showCI?: boolean
  width?: number
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const width = useChartSize(widthProp, 480)
  const padL = 58
  const padR = 18
  const towerH = (comparisons?.length ?? 0) * 16
  const padT = 24 + towerH
  /* 标签排版：预估标签宽 > 每组可用宽时旋转 45°，否则水平 */
  const short = (s: string) => (s.length > 14 ? `${s.slice(0, 13)}…` : s)
  const iw = width - padL - padR
  const labelW = groups.length ? Math.max(...groups.map((g) => short(g.label).length)) * 5.6 : 0
  const labelRot = groups.length > 0 && labelW > iw / groups.length - 6
  const padB = labelRot ? 76 : 46
  const ih = height - padT - padB
  if (!groups.length) return <div className="cf-empty">暂无箱线数据</div>

  /* 须线取 1.5×IQR；超出者作为离群点 —— 避免极端值把箱体压扁 */
  const stats = groups.map((g) => {
    const iqr = g.q3 - g.q1
    const wLo = Math.max(g.min, g.q1 - 1.5 * iqr)
    const wHi = Math.min(g.max, g.q3 + 1.5 * iqr)
    return { g, iqr, wLo, wHi, outLo: g.min < wLo - 1e-12 ? g.min : null, outHi: g.max > wHi + 1e-12 ? g.max : null }
  })

  const baseLo = Math.min(...stats.map((s) => s.wLo))
  const baseHi = Math.max(...stats.map((s) => s.wHi))
  const extras = [...(lsl != null ? [lsl] : []), ...(usl != null ? [usl] : []), ...limits.map((l) => l.value)]
  const dom = domainWith(baseLo, baseHi, extras, 4)
  const y0 = dom.min
  const y1 = dom.max
  const Y = (v: number) => padT + ih - ((v - y0) / (y1 - y0 || 1)) * ih
  const step = iw / groups.length
  const bw = Math.min(46, step * 0.55)
  const ticks = [y0, y0 + (y1 - y0) / 2, y1]

  const edgeMarker = (v: number, label: string, color: string) => {
    const atLow = v < y0
    const x = atLow ? padL + 3 : width - padR - 3
    const y = atLow ? padT + ih - 3 : padT + 3
    return (
      <g key={label}>
        <polygon points={atLow ? `${x},${y} ${x + 10},${y} ${x + 5},${y - 7}` : `${x},${y} ${x - 10},${y} ${x - 5},${y + 7}`} fill={color} />
        <text className="ax-105" x={atLow ? x + 14 : x - 14} y={y + 3} textAnchor={atLow ? 'start' : 'end'} fill={color}>
          {label} {v.toPrecision(digits)} {atLow ? '↓ 越界' : '↑ 越界'}
        </text>
      </g>
    )
  }

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="箱线图" style={{ width: '100%', height, display: 'block' }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={width - padR} y1={Y(t)} y2={Y(t)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={Y(t) + 3} textAnchor="end">{t.toPrecision(digits)}</text>
          </g>
        ))}
        {lsl != null ? (dom.inside(lsl) ? (
          <g>
            <line x1={padL} x2={width - padR} y1={Y(lsl)} y2={Y(lsl)} stroke={PALETTE.red} strokeWidth="1" strokeDasharray="4 3" />
            <text className="ax" x={width - padR - 3} y={Math.max(padT + 9, Y(lsl) - 4)} textAnchor="end" fill={PALETTE.red}>LSL {lsl.toPrecision(digits)}</text>
          </g>
        ) : edgeMarker(lsl, 'LSL', PALETTE.red)) : null}
        {usl != null ? (dom.inside(usl) ? (
          <g>
            <line x1={padL} x2={width - padR} y1={Y(usl)} y2={Y(usl)} stroke={PALETTE.red} strokeWidth="1" strokeDasharray="4 3" />
            <text className="ax" x={width - padR - 3} y={Math.max(padT + 9, Y(usl) - 4)} textAnchor="end" fill={PALETTE.red}>USL {usl.toPrecision(digits)}</text>
          </g>
        ) : edgeMarker(usl, 'USL', PALETTE.red)) : null}
        {limits.map((l) =>
          dom.inside(l.value) ? (
            <g key={l.label}>
              <line x1={padL} x2={width - padR} y1={Y(l.value)} y2={Y(l.value)} stroke={l.color ?? PALETTE.amber} strokeWidth="1" strokeDasharray="3 3" />
              <text className="ax" x={padL + 2} y={Y(l.value) - 4} fill={l.color ?? PALETTE.amber}>{l.label}</text>
            </g>
          ) : (
            edgeMarker(l.value, l.label, l.color ?? PALETTE.amber)
          ),
        )}

        {stats.map((s, i) => {
          const g = s.g
          const cx = padL + step * i + step / 2
          const ci = showCI && g.count > 1 && g.std > 0 ? (1.96 * g.std) / Math.sqrt(g.count) : null
          const on = highlight === g.label
          const stroke = on ? PALETTE.primary : PALETTE.ink5
          return (
            <g
              key={g.label}
              style={{ cursor: onPick ? 'pointer' : 'default' }}
              onClick={onPick ? () => onPick(g.label) : undefined}
              onMouseEnter={(e) => {
                const p = svgLocal(e)
                setTip({
                  x: p.x, y: p.y,
                  title: `${g.label} · n=${g.count}`,
                  rows: [
                    { label: '中位数', value: g.median.toPrecision(digits) },
                    { label: '均值', value: `${g.mean.toPrecision(digits)} ±${g.std.toPrecision(3)}` },
                    ...(ci != null ? [{ label: '均值 95% CI', value: `±${ci.toPrecision(3)}` }] : []),
                    { label: 'Q1 / Q3', value: `${g.q1.toPrecision(digits)} / ${g.q3.toPrecision(digits)}` },
                    { label: 'IQR', value: s.iqr.toPrecision(3) },
                    { label: '须线', value: `${s.wLo.toPrecision(digits)} – ${s.wHi.toPrecision(digits)}` },
                    ...(s.outLo != null || s.outHi != null
                      ? [{ label: '离群', value: `${s.outLo != null ? s.outLo.toPrecision(digits) : ''}${s.outLo != null && s.outHi != null ? ' / ' : ''}${s.outHi != null ? s.outHi.toPrecision(digits) : ''}` }]
                      : []),
                  ],
                })
              }}
              onMouseMove={(e) => {
                const p = svgLocal(e)
                setTip((t) => (t ? { ...t, x: p.x, y: p.y } : t))
              }}
              onMouseLeave={() => setTip(null)}
            >
              <line x1={cx} x2={cx} y1={Y(s.wHi)} y2={Y(s.wLo)} stroke={stroke} strokeWidth={on ? 1.6 : 1} />
              <line x1={cx - bw / 4} x2={cx + bw / 4} y1={Y(s.wHi)} y2={Y(s.wHi)} stroke={PALETTE.ink5} strokeWidth="1" />
              <line x1={cx - bw / 4} x2={cx + bw / 4} y1={Y(s.wLo)} y2={Y(s.wLo)} stroke={PALETTE.ink5} strokeWidth="1" />
              <rect
                x={cx - bw / 2} y={Y(g.q3)} width={bw} height={Math.max(1, Y(g.q1) - Y(g.q3))}
                fill={on ? PALETTE.primary : '#BFD3EE'} opacity="0.85"
                stroke={on ? PALETTE.primary : PALETTE.axis} strokeWidth="1"
              />
              <line x1={cx - bw / 2} x2={cx + bw / 2} y1={Y(g.median)} y2={Y(g.median)} stroke={PALETTE.ink} strokeWidth="1.6" />
              {showPoints && g.points?.length ? (
                <g pointerEvents="none">
                  {g.points.map((v, pi) => {
                    // 确定性抖动（不随渲染变化）：按索引在箱宽内散开
                    const jitter = (((pi * 2654435761) % 1000) / 1000 - 0.5) * bw * 0.7
                    const out = v < s.wLo || v > s.wHi
                    return (
                      <circle
                        key={`pt-${pi}`}
                        cx={cx + jitter}
                        cy={Y(v)}
                        r={1.5}
                        fill={out ? PALETTE.red : PALETTE.primary}
                        opacity={out ? 0.75 : 0.38}
                      />
                    )
                  })}
                </g>
              ) : null}
              <circle cx={cx} cy={Y(g.mean)} r="2.2" fill={PALETTE.amber} />
              {ci != null ? (
                <g pointerEvents="none">
                  <line x1={cx} x2={cx} y1={Y(g.mean - ci)} y2={Y(g.mean + ci)} stroke={PALETTE.primary} strokeWidth="1.6" opacity="0.6" />
                  <circle cx={cx} cy={Y(g.mean)} r={Math.max(2.6, Math.min(bw / 2, 4.2))} fill="none" stroke={PALETTE.primary} strokeWidth="1" opacity="0.55" />
                </g>
              ) : null}
              {s.outHi != null ? <circle cx={cx} cy={Y(s.outHi)} r="2.4" fill="none" stroke={PALETTE.red} strokeWidth="1.2" /> : null}
              {s.outLo != null ? <circle cx={cx} cy={Y(s.outLo)} r="2.4" fill="none" stroke={PALETTE.red} strokeWidth="1.2" /> : null}
              {labelRot ? (
                <text
                  className="ax"
                  x={cx}
                  y={padT + ih + 13}
                  textAnchor="end"
                  transform={`rotate(-45 ${cx} ${padT + ih + 13})`}
                >
                  {short(g.label)}
                </text>
              ) : (
                <text className="ax" x={cx} y={padT + ih + 16} textAnchor="middle">{short(g.label)}</text>
              )}
              <text className="ax-105" x={cx} y={height - 8} textAnchor="middle" fill={PALETTE.ink5}>n={g.count}</text>
            </g>
          )
        })}
        {(comparisons ?? []).map((cmp, ci) => {
          const ia = groups.findIndex((g) => g.label === cmp.a)
          const ib = groups.findIndex((g) => g.label === cmp.b)
          if (ia < 0 || ib < 0) return null
          const x1 = padL + step * ia + step / 2
          const x2 = padL + step * ib + step / 2
          const y = padT - 10 - ci * 16
          const label = cmp.label ?? (cmp.p != null ? `p=${cmp.p < 0.001 ? '<0.001' : cmp.p.toFixed(3)}` : '')
          return (
            <g key={`${cmp.a}-${cmp.b}`} pointerEvents="none">
              <line x1={x1} x2={x1} y1={y} y2={y + 5} stroke={PALETTE.ink4} strokeWidth="1" />
              <line x1={x2} x2={x2} y1={y} y2={y + 5} stroke={PALETTE.ink4} strokeWidth="1" />
              <line x1={x1} x2={x2} y1={y} y2={y} stroke={PALETTE.ink4} strokeWidth="1" />
              <text className="ax-105" x={(x1 + x2) / 2} y={y - 2} textAnchor="middle" fill={PALETTE.ink4}>{label}</text>
            </g>
          )
        })}
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
