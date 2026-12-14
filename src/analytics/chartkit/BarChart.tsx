import { ChartTooltip, PALETTE, useChartSize } from './frame'
import { useState } from 'react'
import type { TipState } from './frame'

export interface BarRow {
  label: string
  value: number
  note?: string
  color?: string
  /** 可选误差条（如 95% CI），与 value 同单位。 */
  ciLow?: number | null
  ciHigh?: number | null
  /** 堆叠分段（给出时按分段渲染，value 可留 0；total 自动求和） */
  parts?: { label: string; value: number; color?: string }[]
}

/** 标准条形图（横向）：支持正负双向（如点二列相关 r、Δ from Target）；悬停看值；点击取行。 */
export function BarChart({
  rows,
  rowHeight = 20,
  labelWidth = 132,
  valueFormat = (v: number) => String(v),
  onPick,
  diverging,
  width: widthProp,
  stacked = true,
  vertical = false,
  refValues = [],
  highlight,
  onHover,
  height: heightProp,
}: {
  rows: BarRow[]
  rowHeight?: number
  labelWidth?: number
  valueFormat?: (v: number) => string
  onPick?: (row: BarRow) => void
  diverging?: boolean
  width?: number
  /** 有 parts 时是否堆叠（false = 分组细条） */
  stacked?: boolean
  /** 纵向柱（类目在 X 轴） */
  vertical?: boolean
  /** 参考线（值轴）：横向柱为竖线，纵向柱为横线 */
  refValues?: number[]
  /** 选中 / 标记高亮：其他行淡化 */
  highlight?: string | null
  onHover?: (row: BarRow | null) => void
  /** 纵向模式画布高度 */
  height?: number
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const width = useChartSize(widthProp, 460)
  if (!rows.length) return <div className="cf-empty">暂无数据</div>
  const totalOf = (r: BarRow) => (r.parts?.length ? r.parts.reduce((a, b) => a + b.value, 0) : r.value)
  const autoDiv = diverging ?? rows.some((r) => totalOf(r) < 0)
  const padR = 58
  const padT = 6
  const height = padT + rows.length * rowHeight + 8
  const maxAbs = Math.max(
    ...rows.map((r) => Math.max(Math.abs(totalOf(r)), Math.abs(r.ciLow ?? 0), Math.abs(r.ciHigh ?? 0))),
  ) || 1
  const zero = autoDiv ? labelWidth + (width - labelWidth - padR) / 2 : labelWidth
  const span = (width - labelWidth - padR) / (autoDiv ? 2 : 1)
  const barW = (v: number) => (Math.abs(v) / maxAbs) * span
  const valX = (v: number) => zero + (v / maxAbs) * span

  if (vertical) {
    const H = heightProp ?? 240
    const vPadL = 46
    const vPadR = 12
    const vPadT = 14
    const maxLabel = Math.max(...rows.map((r) => String(r.label).length))
    const vPadB = Math.min(92, 30 + maxLabel * 4.6)
    const vIw = width - vPadL - vPadR
    const vIh = H - vPadT - vPadB
    const stepV = vIw / Math.max(1, rows.length)
    const bwV = Math.max(4, stepV * 0.56)
    const zeroY = autoDiv ? vPadT + vIh / 2 : vPadT + vIh
    const spanV = autoDiv ? vIh / 2 : vIh
    const yOfV = (v: number) => zeroY - (v / maxAbs) * spanV
    const rotLabel = maxLabel * 5.6 > stepV - 4
    return (
      <div className="chart">
        <svg viewBox={`0 0 ${width} ${H}`} role="img" aria-label="柱状图" style={{ width: '100%', height: H, display: 'block' }}>
          <line x1={vPadL} x2={width - vPadR} y1={zeroY} y2={zeroY} stroke={PALETTE.axis} strokeWidth="1" />
          {refValues.map((v) => (
            <g key={`ref-${v}`} pointerEvents="none">
              <line x1={vPadL} x2={width - vPadR} y1={yOfV(v)} y2={yOfV(v)} stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
              <text className="ax-105" x={width - vPadR - 2} y={yOfV(v) - 3} textAnchor="end" fill={PALETTE.amber}>{v}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const total = totalOf(r)
            const x = vPadL + stepV * i + (stepV - bwV) / 2
            const y = Math.min(yOfV(total), zeroY)
            const parts = stacked && r.parts?.length
              ? r.parts.map((part, pi) => ({
                  label: part.label,
                  value: part.value,
                  color: part.color ?? [PALETTE.primary, PALETTE.series, PALETTE.violet, PALETTE.amber][pi % 4],
                }))
              : null
            let acc = 0
            return (
              <g
                key={r.label + i}
                style={{ cursor: onPick ? 'pointer' : 'default' }}
                onClick={onPick ? () => onPick(r) : undefined}
                onMouseEnter={(e) => {
                  const rect = (e.currentTarget as SVGGElement).ownerSVGElement!.getBoundingClientRect()
                  setTip({
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top,
                    title: r.label,
                    rows: (parts ?? [{ label: '值', value: total, color: r.color ?? PALETTE.primary }]).map((pt) => ({
                      label: pt.label,
                      value: valueFormat(pt.value),
                      color: 'color' in pt ? pt.color : undefined,
                    })),
                  })
                }}
                onMouseMove={(e) => {
                  const rect = (e.currentTarget as SVGGElement).ownerSVGElement!.getBoundingClientRect()
                  setTip((t) => (t ? { ...t, x: e.clientX - rect.left, y: e.clientY - rect.top } : t))
                }}
                onMouseLeave={() => setTip(null)}
              >
                {parts ? (
                  parts.map((pt) => {
                    const h = Math.abs((pt.value / maxAbs) * spanV)
                    const y0 = yOfV(acc + pt.value)
                    acc += pt.value
                    return <rect key={pt.label} x={x} y={y0} width={bwV} height={Math.max(1, h)} fill={pt.color} opacity="0.9" />
                  })
                ) : (
                  <rect x={x} y={y} width={bwV} height={Math.max(1, Math.abs(zeroY - yOfV(total)))} fill={r.color ?? PALETTE.primary} opacity="0.85" rx="1.5" />
                )}
                {r.ciLow != null && r.ciHigh != null ? (
                  <g stroke={PALETTE.ink} strokeWidth="1.1">
                    <line x1={x + bwV / 2} x2={x + bwV / 2} y1={yOfV(r.ciLow)} y2={yOfV(r.ciHigh)} />
                    <line x1={x + bwV / 2 - 3} x2={x + bwV / 2 + 3} y1={yOfV(r.ciLow)} y2={yOfV(r.ciLow)} />
                    <line x1={x + bwV / 2 - 3} x2={x + bwV / 2 + 3} y1={yOfV(r.ciHigh)} y2={yOfV(r.ciHigh)} />
                  </g>
                ) : null}
                <text className="ax-105" x={x + bwV / 2} y={yOfV(total) - 4} textAnchor="middle" fill={PALETTE.ink4}>{valueFormat(total)}</text>
                {rotLabel ? (
                  <text
                    className="ax"
                    x={x + bwV / 2}
                    y={H - 8}
                    textAnchor="end"
                    transform={`rotate(-45 ${x + bwV / 2} ${H - 8})`}
                  >
                    {String(r.label).slice(0, 14)}
                  </text>
                ) : (
                  <text className="ax" x={x + bwV / 2} y={H - 8} textAnchor="middle">{String(r.label).slice(0, 14)}</text>
                )}
              </g>
            )
          })}
        </svg>
        <ChartTooltip tip={tip} />
      </div>
    )
  }

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="条形图" style={{ width: '100%', height, display: 'block' }}>
        {autoDiv ? <line x1={zero} x2={zero} y1={padT} y2={height - 4} stroke={PALETTE.axis} strokeWidth="1" /> : null}
        {refValues.map((v) => (
          <g key={`ref-${v}`} pointerEvents="none">
            <line x1={valX(v)} x2={valX(v)} y1={padT} y2={height - 4} stroke={PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
            <text className="ax-105" x={valX(v) + 3} y={padT + 9} fill={PALETTE.amber}>{v}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = padT + i * rowHeight
          const total = totalOf(r)
          const w = barW(total)
          const x = total >= 0 ? zero : zero - w
          const color = r.color ?? PALETTE.primary
          const groupedSegs = !stacked && r.parts?.length
            ? r.parts.map((part, pi) => ({
                label: part.label,
                value: part.value,
                color: part.color ?? [PALETTE.primary, PALETTE.series, PALETTE.violet, PALETTE.amber][pi % 4],
              }))
            : null
          const segs = stacked && r.parts?.length
            ? r.parts.reduce<{ label: string; value: number; color: string; x: number; w: number }[]>((acc, part, pi) => {
                const prev = acc.length ? acc[acc.length - 1].x + acc[acc.length - 1].w : zero
                const sw = barW(part.value)
                acc.push({
                  label: part.label,
                  value: part.value,
                  color: part.color ?? [PALETTE.primary, PALETTE.series, PALETTE.violet, PALETTE.amber][pi % 4],
                  x: prev,
                  w: sw,
                })
                return acc
              }, [])
            : null
          return (
            <g
              key={r.label + i}
              style={{ cursor: onPick ? 'pointer' : 'default', opacity: highlight && r.label !== highlight ? 0.35 : 1 }}
              onClick={onPick ? () => onPick(r) : undefined}
              onMouseEnter={(e) => {
                const rect = (e.currentTarget as SVGGElement).ownerSVGElement!.getBoundingClientRect()
                onHover?.(r)
                setTip({
                  x: e.clientX - rect.left,
                  y: e.clientY - rect.top,
                  title: r.label,
                  rows: (segs || groupedSegs)
                    ? [
                        ...(segs ?? groupedSegs ?? []).map((sg) => ({ label: sg.label, value: valueFormat(sg.value), color: sg.color })),
                        { label: '合计', value: valueFormat(total) },
                      ]
                    : [{ label: '值', value: valueFormat(total), color }, ...(r.note ? [{ label: '显著性', value: r.note }] : []), ...(r.ciLow != null && r.ciHigh != null ? [{ label: '95% CI', value: `${valueFormat(r.ciLow)} ~ ${valueFormat(r.ciHigh)}` }] : [])],
                })
              }}
              onMouseLeave={() => { setTip(null); onHover?.(null) }}
            >
              <rect x={labelWidth} y={y} width={width - labelWidth - padR} height={rowHeight - 4} fill={PALETTE.grid} opacity="0.25" rx="2" />
              {groupedSegs ? (
                groupedSegs.map((sg) => {
                  const subH = (rowHeight - 4) / groupedSegs.length
                  const sw = barW(sg.value)
                  return (
                    <rect
                      key={sg.label}
                      x={sg.value >= 0 ? zero : zero - sw}
                      y={y + groupedSegs.indexOf(sg) * subH}
                      width={Math.max(1, sw)}
                      height={Math.max(1, subH - 1)}
                      fill={sg.color}
                      opacity="0.9"
                      rx="1"
                    />
                  )
                })
              ) : segs ? (
                segs.map((sg) => (
                  <rect key={sg.label} x={sg.x} y={y} width={Math.max(1, sg.w)} height={rowHeight - 4} fill={sg.color} opacity="0.9" />
                ))
              ) : (
                <rect x={x} y={y} width={Math.max(1.5, w)} height={rowHeight - 4} fill={color} opacity="0.85" rx="2" />
              )}
              {!segs && r.ciLow != null && r.ciHigh != null ? (
                (() => {
                  const x1 = valX(r.ciLow)
                  const x2 = valX(r.ciHigh)
                  const cy = y + (rowHeight - 4) / 2
                  return (
                    <g stroke={PALETTE.ink} strokeWidth="1.2" pointerEvents="none">
                      <line x1={x1} x2={x2} y1={cy} y2={cy} />
                      <line x1={x1} x2={x1} y1={cy - 4} y2={cy + 4} />
                      <line x1={x2} x2={x2} y1={cy - 4} y2={cy + 4} />
                    </g>
                  )
                })()
              ) : null}
              <text className="ax" x={labelWidth - 6} y={y + rowHeight / 2 + 1} textAnchor="end">{r.label.slice(0, 20)}</text>
              <text className="ax-105" x={width - padR + 4} y={y + rowHeight / 2 + 1} textAnchor="start" fill={PALETTE.ink4}>
                {valueFormat(total)}
              </text>
            </g>
          )
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
