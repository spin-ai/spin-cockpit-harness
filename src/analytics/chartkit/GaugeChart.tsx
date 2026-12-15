import { useState } from 'react'
import { ChartTooltip } from './frame'
import type { TipState } from './frame'
import { PALETTE } from './frame'

export interface GaugeZone {
  /** 区间上界（0–100 或 0–max） */
  to: number
  color: string
  label?: string
}

/**
 * 环形健康度 / 完成度。支持阈值分区（红/黄/绿），点击可下钻。
 * 与 Spotfire 的 bullet/gauge 思路一致：先看是否越过阈值，再看数值。
 */
export function GaugeChart({
  value,
  max = 100,
  label,
  size = 96,
  color,
  zones,
  onPick,
  valueFormat = (v: number) => String(v),
  onHover,
}: {
  value: number
  max?: number
  label: string
  size?: number
  color?: string
  zones?: GaugeZone[]
  onPick?: () => void
  valueFormat?: (v: number) => string
  onHover?: (active: boolean) => void
}) {
  const [tip, setTip] = useState<TipState | null>(null)
  const r = size / 2 - 7
  const c = 2 * Math.PI * r
  const pct = Math.max(0, Math.min(1, value / (max || 1)))
  const main = color ?? (zones?.length
    ? [...zones].reverse().find((z) => value <= z.to)?.color ?? PALETTE.green
    : PALETTE.primary)
  return (
    <div
      className="chart gauge-chart"
      style={{ width: size, position: 'relative' }}
      onClick={onPick}
      role={onPick ? 'button' : undefined}
      onMouseEnter={() => {
        onHover?.(true)
        setTip({
          x: size * 0.62,
          y: size * 0.72,
          title: label,
          rows: [
            { label: '当前', value: valueFormat(value), color: main },
            { label: '上限', value: valueFormat(max) },
          ],
        })
      }}
      onMouseLeave={() => { setTip(null); onHover?.(false) }}
    >
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={label}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={PALETTE.grid} strokeWidth="7" />
        {zones?.map((z, i) => {
          const from = i === 0 ? 0 : zones[i - 1].to
          const len = Math.max(0, Math.min(1, z.to / (max || 1)) - Math.min(1, from / (max || 1)))
          return (
            <circle
              key={`${z.to}-${i}`}
              cx={size / 2} cy={size / 2} r={r}
              fill="none" stroke={z.color} strokeWidth="2" opacity="0.5"
              strokeDasharray={`${len * c} ${c}`}
              strokeDashoffset={-Math.min(1, from / (max || 1)) * c}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          )
        })}
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke={main} strokeWidth="7"
          strokeDasharray={`${pct * c} ${c}`} strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
        <text x={size / 2} y={size / 2 + 2} textAnchor="middle" fontSize="17" fill={PALETTE.ink} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {valueFormat(value)}
        </text>
        <text x={size / 2} y={size / 2 + 15} textAnchor="middle" fontSize="9" fill={PALETTE.ink5}>
          / {valueFormat(max)}
        </text>
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
