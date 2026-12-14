import { useId, useState } from 'react'
import { ChartTooltip, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export interface StackSegment {
  name: string
  value: number
  color: string
}

/**
 * 分段构成条（测试时长 / 成本结构 / 状态构成）：
 * - 悬停显示段名、值、占比；
 * - 点击段取该段；
 * - 段宽不足时不画标签，避免溢出；图例/明细由调用方补充。
 */
export function StackedBar({
  segments,
  width: widthProp,
  height = 22,
  unit = '',
  onPick,
  valueFormat = (v: number) => String(v),
  showValues = false,
}: {
  segments: StackSegment[]
  width?: number
  height?: number
  unit?: string
  onPick?: (segment: StackSegment, index: number) => void
  valueFormat?: (v: number) => string
  /** 段内显示数值（段宽足够时） */
  showValues?: boolean
}) {
  const width = useChartSize(widthProp, 500)
  const [tip, setTip] = useState<TipState | null>(null)
  const clipId = `sb-${useId().replace(/[:]/g, '')}`
  const total = segments.reduce((a, b) => a + b.value, 0)
  if (!segments.length || total <= 0) return <div className="cf-empty">暂无构成数据</div>
  const H = height + 24
  let x = 0
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${width} ${H}`} role="img" aria-label="构成条" style={{ width: '100%', height: H, display: 'block' }}>
        <defs><clipPath id={clipId}><rect x="0" y="0" width={width} height={height} rx="3" /></clipPath></defs>
        <g clipPath={`url(#${clipId})`}>
          {segments.map((s, i) => {
            const w = (s.value / total) * width
            const el = (
              <g
                key={s.name}
                style={{ cursor: onPick ? 'pointer' : 'default' }}
                onMouseEnter={(e) => {
                  const p = svgLocal(e)
                  setTip({
                    x: p.x,
                    y: p.y,
                    title: s.name,
                    rows: [
                      { label: '值', value: `${valueFormat(s.value)}${unit}`, color: s.color },
                      { label: '占比', value: `${((s.value / total) * 100).toFixed(1)}%` },
                    ],
                  })
                }}
                onMouseMove={(e) => {
                  const p = svgLocal(e)
                  setTip((t) => (t ? { ...t, x: p.x, y: p.y } : t))
                }}
                onMouseLeave={() => setTip(null)}
                onClick={onPick ? () => onPick(s, i) : undefined}
              >
                <rect x={x} y={0} width={w} height={height} fill={s.color} opacity="0.86" />
                {w >= 46 ? <text x={x + 6} y={height / 2 + 4} fontSize="10.5" fill="#FFFFFF">{s.name}</text> : null}
                {showValues && w >= 64 ? (
                  <text x={x + w - 6} y={height / 2 + 4} fontSize="10" fill="#FFFFFF" textAnchor="end" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {valueFormat(s.value)}{unit}
                  </text>
                ) : null}
              </g>
            )
            x += w
            return el
          })}
        </g>
        {[0, 0.5, 1].map((t, i, a) => (
          <text key={t} className="ax" x={t * width} y={height + 16} textAnchor={i === 0 ? 'start' : i === a.length - 1 ? 'end' : 'middle'}>
            {t === 0 ? '0' : `${valueFormat(total * t)}${unit}`}
          </text>
        ))}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
