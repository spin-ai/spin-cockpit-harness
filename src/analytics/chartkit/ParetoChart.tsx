import { useMemo, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize, useRafCallback } from './frame'
import type { TipState } from './frame'

export interface ParetoRow {
  name: string
  count: number
  pct: number
  cum: number
  /** 堆叠分段（给出时按分段绘制；count 仍作为合计） */
  parts?: { label: string; value: number; color?: string }[]
  /** 分组颜色（groups 模式） */
  color?: string
}

/** 标准 Pareto 图：柱（数量）+ 折线（累计占比，右轴）。
 *  交互：悬停提示 · 点击标记 · 标记高亮/淡化 · 图例显隐累计线。 */
export function ParetoChart({
  data: dataIn,
  height = 240,
  marks = [],
  hidden,
  onPick,
  valueLabel = 'die',
  unit = '',
  variant = 'pareto',
  hover = null,
  onHover,
  topN = 0,
  compare,
  compareLabel = '对比批',
  groups,
  width: widthProp,
}: {
  data: ParetoRow[]
  height?: number
  marks?: string[]
  hidden?: Set<string>
  onPick?: (name: string) => void
  valueLabel?: string
  unit?: string
  variant?: 'pareto' | 'bar'
  hover?: string | null
  onHover?: (name: string | null) => void
  /** 只显示前 N 个 Bin，其余合并为「其他」（0 = 全部） */
  topN?: number
  /** 两批对比（同名 Bin 并排显示；累计线仍为当前批） */
  compare?: ParetoRow[]
  compareLabel?: string
  /** 按类别分组聚合（如 Pass / Fail / 其他），替代逐 Bin */
  groups?: { label: string; match: (name: string) => boolean; color?: string }[]
  width?: number
}) {
  const data = useMemo(() => {
    const withPct = (rows: ParetoRow[]): ParetoRow[] => {
      const total = rows.reduce((a, b) => a + b.count, 0) || 1
      let acc = 0
      return rows.map((r) => {
        acc += r.count
        return { ...r, pct: Number(((r.count / total) * 100).toFixed(2)), cum: Number(((acc / total) * 100).toFixed(2)) }
      })
    }
    if (groups?.length) {
      const used = new Set<number>()
      const rows: ParetoRow[] = groups.map((g) => {
        const hit = dataIn.filter((d, i) => g.match(d.name) && (used.add(i), true))
        return {
          name: g.label,
          count: hit.reduce((a, b) => a + b.count, 0),
          pct: 0,
          cum: 0,
          color: g.color,
        }
      })
      const rest = dataIn.filter((_, i) => !used.has(i))
      if (rest.length) rows.push({ name: `其他（${rest.length} 项）`, count: rest.reduce((a, b) => a + b.count, 0), pct: 0, cum: 0 })
      return withPct(rows.filter((r) => r.count > 0).sort((a, b) => b.count - a.count))
    }
    if (!topN || dataIn.length <= topN) return withPct(dataIn)
    const head = dataIn.slice(0, topN)
    const rest = dataIn.slice(topN)
    return withPct([...head, { name: `其他（${rest.length} 项）`, count: rest.reduce((a, b) => a + b.count, 0), pct: 0, cum: 0 }])
  }, [dataIn, topN, groups])
  const [tip, setTip] = useState<TipState | null>(null)
  const moveTip = useRafCallback((x: number, y: number) => setTip((t) => (t ? { ...t, x, y } : t)))
  const width = useChartSize(widthProp, 480)
  const padL = 44
  const padR = variant === 'pareto' ? 44 : 16
  const padT = 16
  const padB = 34
  const iw = width - padL - padR
  const ih = height - padT - padB
  const markset = useMemo(() => new Set(marks), [marks])
  const hl = useMemo(() => (hover && !markset.has(hover) ? new Set([...marks, hover]) : markset), [hover, marks, markset])
  const hasMarks = hl.size > 0
  const showCum = variant === 'pareto' && !hidden?.has('cum')

  const cmpMap = useMemo(() => (compare?.length ? new Map(compare.map((r) => [r.name, r])) : null), [compare])
  const max = useMemo(() => {
    const all = [...data.map((d) => d.count), ...(compare?.map((d) => d.count) ?? [])]
    return (all.length ? Math.max(...all) * 1.2 : 1) || 1
  }, [data, compare])
  const step = iw / data.length
  const bw = step * 0.58
  const colorOf = (i: number) => (i === 0 ? PALETTE.red : i === 1 ? PALETTE.amber : i === 2 ? PALETTE.violet : PALETTE.series)
  const yOf = (v: number) => padT + ih - (v / max) * ih
  const yPct = (p: number) => padT + ih - (p / 100) * ih
  const cumPts = useMemo(() => data.map((d, i) => `${padL + step * i + step / 2},${padT + ih - (d.cum / 100) * ih}`).join(' '), [data, step, padL, padT, ih])
  const ticks = useMemo(() => Array.from(new Set([0, Math.round(max / 2), Math.round(max)])), [max])
  const labelStep = data.length > 10 ? Math.ceil(data.length / 8) : 1

  /* 空态必须在所有 hooks 之后：否则 data 由空变非空会改变 hook 调用顺序 */
  if (!data.length) return <div className="cf-empty">无可绘制的 Bin 数据</div>

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Bin Pareto" style={{ width: '100%', height, display: 'block' }}>
        {ticks.map((t) => (
          <g key={`l${t}`}>
            <line x1={padL} x2={width - padR} y1={yOf(t)} y2={yOf(t)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={yOf(t) + 3} textAnchor="end">{t.toLocaleString()}</text>
          </g>
        ))}
        {variant === 'pareto' ?
          [0, 25, 50, 75, 100].map((p) => (
            <text key={`r${p}`} className="ax" x={width - padR + 6} y={yPct(p) + 3} textAnchor="start" fill={PALETTE.ink5}>{p}%</text>
          )) : null}
        {showCum ? (
          <>
            <polyline points={cumPts} fill="none" stroke={PALETTE.primary} strokeWidth="1.4" />
            {data.map((d, i) => (
              <circle key={`c${d.name}`} cx={padL + step * i + step / 2} cy={yPct(d.cum)} r="2.4" fill={PALETTE.primary} />
            ))}
          </>
        ) : null}
        {data.map((d, i) => {
          const on = hl.has(d.name)
          const dim = hasMarks && !on
          const cm = cmpMap?.get(d.name)
          const gap = cmpMap ? 1 : 0
          const bwMain = cmpMap ? (bw - gap) / 2 : bw
          const x = padL + step * i + (step - bw) / 2
          return (
            <g
              key={d.name}
              style={{ cursor: onPick ? 'pointer' : 'default' }}
              onClick={onPick ? () => onPick(d.name) : undefined}
              onMouseEnter={(e) => {
                const p = svgLocal(e)
                setTip({
                  x: p.x,
                  y: p.y,
                  title: d.name,
                  rows: [
                    ...(d.parts?.length
                      ? d.parts.map((part, pi) => ({
                          label: part.label,
                          value: `${part.value.toLocaleString()}${unit}`,
                          color: part.color ?? [PALETTE.primary, PALETTE.series, PALETTE.violet, PALETTE.amber][pi % 4],
                        }))
                      : [{ label: valueLabel, value: `${d.count.toLocaleString()}${unit}`, color: colorOf(i) }]),
                    ...(cmpMap ? [{
                      label: compareLabel,
                      value: cm ? `${cm.count.toLocaleString()}${unit}${cm ? ` (${d.count - cm.count >= 0 ? '+' : ''}${(d.count - cm.count).toLocaleString()})` : ''}` : '—',
                      color: PALETTE.amber,
                    }] : []),
                    { label: '占总 die', value: `${d.pct}%` },
                    { label: '累计占失效', value: `${d.cum}%` },
                  ],
                })
                onHover?.(d.name)
              }}
              onMouseMove={(e) => {
                const p = svgLocal(e)
                moveTip(p.x, p.y)
              }}
              onMouseLeave={() => {
                setTip(null)
                onHover?.(null)
              }}
            >
              {!cmpMap && d.parts?.length ? (
                (() => {
                  let acc = 0
                  return d.parts.map((part, pi) => {
                    const y0 = yOf(acc + part.value)
                    const h = Math.max(1, yOf(acc) - y0)
                    acc += part.value
                    return (
                      <rect
                        key={`${d.name}-${part.label}-${pi}`}
                        x={x}
                        y={y0}
                        width={bwMain}
                        height={h}
                        fill={part.color ?? [PALETTE.primary, PALETTE.series, PALETTE.violet, PALETTE.amber][pi % 4]}
                        opacity={dim ? 0.16 : 0.94}
                        stroke={on ? PALETTE.primary : 'none'}
                        strokeWidth={on ? 1.6 : 0}
                      />
                    )
                  })
                })()
              ) : (
              <rect x={x} y={yOf(d.count)} width={bwMain} height={padT + ih - yOf(d.count)} rx="2"
                fill={colorOf(i)} opacity={dim ? 0.16 : 0.94}
                stroke={on ? PALETTE.primary : 'none'} strokeWidth={on ? 1.6 : 0} />
              )}
              {cmpMap ? (
                <rect
                  x={x + bwMain + gap}
                  y={yOf(cm?.count ?? 0)}
                  width={bwMain}
                  height={padT + ih - yOf(cm?.count ?? 0)}
                  rx="2"
                  fill={PALETTE.amber}
                  opacity={dim ? 0.14 : 0.55}
                />
              ) : null}
              {labelStep === 1 || i % labelStep === 0 || i === data.length - 1 ? (
                <text className="ax-105" x={padL + step * i + step / 2} y={height - 12} textAnchor="middle" opacity={dim ? 0.3 : 1}>
                  {d.name}
                </text>
              ) : null}
            </g>
          )
        })}
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
