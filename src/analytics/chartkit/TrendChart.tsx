import { useMemo, useRef, useState } from 'react'
import { ChartTooltip, PALETTE, domainWith, fmtLogTick, logT, logTicks, svgLocal, useChartSize, useRafCallback } from './frame'
import { seriesSampleIndices } from './sampling'
import type { AxisScale, TipState } from './frame'

export interface TrendSeries {
  key: string
  label: string
  color: string
  values: number[]
}

/** 标准趋势图（折线，多序列）：悬停十字线 + 提示 · 点击取点 · 拖拽刷选区间 · 限值带 · 末点标注。 */
export function TrendChart({
  series: rawSeries,
  labels: rawLabels,
  height = 210,
  bands = [],
  markLast,
  hidden,
  onPoint,
  onBrush,
  yTicks,
  valueSuffix = '%',
  area = false,
  bars = false,
  hover = null,
  onHover,
  selected = null,
  maxPoints = 2000,
  rightSeries: rawRight,
  rightSuffix = '',
  rightDomain,
  ribbon,
  annotations,
  tipExtra,
  yDomain = null,
  yScale = 'linear',
  rightScale = 'linear',
  width: widthProp,
}: {
  series: TrendSeries[]
  labels: string[]
  height?: number
  bands?: { value: number; label?: string; color?: string }[]
  markLast?: { label: string }
  hidden?: Set<string>
  onPoint?: (index: number, label: string) => void
  onBrush?: (range: [number, number]) => void
  yTicks?: number[]
  valueSuffix?: string
  area?: boolean
  bars?: boolean
  /** 外部悬停联动：按横轴 label 高亮（面板/跨图联动用） */
  hover?: string | null
  onHover?: (label: string | null) => void
  /** 外部选中联动：按横轴 label 画选中标记（面板跨图选择） */
  selected?: string | null
  /** 渲染上限：超过时 LTTB 抽稀（保留首尾与极值）；刷选/取点仍映射回原始索引 */
  maxPoints?: number
  /** 右轴序列（组合图：左轴良率 + 右轴失效数等） */
  rightSeries?: TrendSeries[]
  rightSuffix?: string
  /** 右轴域（单侧可填 null）；null = 按数据自适应 */
  rightDomain?: [number | null, number | null] | null
  /** 置信/预测带（画在左轴）：上下界数组与 labels 对齐 */
  ribbon?: { key: string; label?: string; color?: string; upper: (number | null)[]; lower: (number | null)[] }[]
  /** 用户标注（原始 labels 索引）：竖线 + 文本 */
  annotations?: { index: number; label: string; color?: string }[]
  /** tooltip 追加行（按原始索引；如逐点身份：Wafer / DUT / 判定） */
  tipExtra?: (index: number) => { label: string; value: string; color?: string }[]
  /** 固定 Y 轴范围（单侧可填 null = 该侧自适应）；null = 完全自适应 */
  yDomain?: [number | null, number | null] | null
  /** 左轴刻度：linear / log（对数轴忽略 ≤0 的点） */
  yScale?: AxisScale
  /** 右轴刻度：linear / log */
  rightScale?: AxisScale
  width?: number
}) {
  const width = useChartSize(widthProp, 480)

  /* 大样本抽稀：保持首尾与极值，交互索引映射回原始 labels */
  const keep = useMemo(
    () => seriesSampleIndices(rawSeries.map((s) => s.values), rawLabels.length, maxPoints),
    [rawSeries, rawLabels.length, maxPoints],
  )
  const sampled = keep.length < rawLabels.length
  const labels = useMemo(() => keep.map((i) => rawLabels[i]), [keep, rawLabels])
  const series = useMemo(
    () => rawSeries.map((s) => ({ ...s, values: keep.map((i) => s.values[i]) })),
    [keep, rawSeries],
  )
  const right = useMemo(
    () => (rawRight ?? []).map((s) => ({ ...s, values: keep.map((i) => s.values[i]) })),
    [keep, rawRight],
  )
  const ribbons = useMemo(
    () => (ribbon ?? []).map((r) => ({ ...r, upper: keep.map((i) => r.upper[i] ?? null), lower: keep.map((i) => r.lower[i] ?? null) })),
    [keep, ribbon],
  )
  const rawIndex = (i: number) => keep[i] ?? i

  /* 横轴标签排布：优先水平 → 斜 45° → 竖直 90°，都放不下才抽稀（wafer id 很长，横排易重叠） */
  const labelTexts = labels.map((l) => String(l ?? ''))
  const charW = 7.0
  const maxLabelLen = Math.max(1, ...labelTexts.map((l) => l.length))
  const textW = Math.min(Math.max(maxLabelLen * charW, 24), 160)
  const nL = labelTexts.length
  const slotOf = (deg: number) => (deg === 0 ? textW + 10 : deg === 45 ? textW * 0.72 + 14 : 18)
  const leftPadOf = (deg: number) => (deg === 45 ? Math.round(Math.min(textW, 140) * 0.55) : 0)
  const availOf = (deg: number) => width - (44 + leftPadOf(deg)) - 18
  let rot = 90
  for (const d of [0, 45, 90]) {
    if (nL * slotOf(d) <= availOf(d)) { rot = d; break }
  }
  const rotPadB = rot === 0 ? 0 : rot === 45 ? Math.round(Math.min(textW, 140) * 0.72) + 16 : Math.min(textW, 160) + 18
  const H = height + rotPadB            // 旋转后画布向下长高，绘图区高度不变
  const padL = 44 + leftPadOf(rot)
  const hasRight = right.length > 0
  const padR = hasRight ? 44 : 18
  const padT = 16
  const padB = 28
  const iw = width - padL - padR
  const ih = height - padT - padB
  const [tip, setTip] = useState<TipState | null>(null)
  const [cross, setCross] = useState<number | null>(null)
  const dragRef = useRef<number | null>(null)
  const lastHover = useRef<string | null>(null)
  const [brush, setBrush] = useState<[number, number] | null>(null)
  /* 外部 hover（跨图联动）优先于组件内部鼠标位置；两者都用 label 对齐 */
  const externalCross = hover == null ? -1 : labels.findIndex((l) => String(l) === String(hover))
  const selectedIndex = selected == null ? -1 : labels.findIndex((l) => String(l) === String(selected))
  const activeCross = externalCross >= 0 ? externalCross : cross

  const vis = useMemo(() => series.filter((s) => !hidden?.has(s.key) && s.values.length), [series, hidden])
  const n = useMemo(() => Math.max(...(vis.length ? vis.map((s) => s.values.length) : [0]), labels.length), [vis, labels.length])
  const flat = useMemo(() => vis.flatMap((s) => s.values), [vis])
  // 对数轴只取 >0 的值参与自适应域（≤0 的点不画）
  const flatDraw = useMemo(() => (yScale === 'log' ? flat.filter((v) => v > 0) : flat), [flat, yScale])
  const bandVals = useMemo(() => bands.map((b) => b.value).filter((v) => yScale !== 'log' || v > 0), [bands, yScale])
  // 轴域：数据 ∪ 基线 band（超距钐制，band 转边缘标记）
  const dom = useMemo(() => domainWith(
    flatDraw.length ? Math.min(...flatDraw) : 0,
    flatDraw.length ? Math.max(...flatDraw) : 1,
    bandVals, 3,
  ), [flatDraw, bandVals])
  const autoMin = yTicks ? Math.min(...yTicks) : dom.min
  const autoMax = yTicks ? Math.max(...yTicks) : dom.max
  const okBound = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && (yScale !== 'log' || v > 0)
  const yMin = okBound(yDomain?.[0]) ? yDomain[0] : autoMin
  const yMax = okBound(yDomain?.[1]) ? yDomain[1] : autoMax
  const yLo = Math.min(yMin, yMax)
  const yHi = Math.max(yMin, yMax)
  const tY = (v: number) => (yScale === 'log' ? logT(v) : v)
  const tMin = tY(yLo)
  const tMax = tY(yHi)
  const inRange = (v: number) => {
    if (!Number.isFinite(v)) return false
    if (yScale === 'log' && !(v > 0)) return false
    const tv = tY(v)
    return tv >= tMin && tv <= tMax
  }
  const xOf = (i: number) => padL + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw)
  const yOf = (v: number) => padT + ih - ((tY(v) - tMin) / (tMax - tMin || 1)) * ih
  /** 可绘制值（对数轴跳过 ≤0）；null = 断点 */
  const drawY = (v: number | null | undefined) => (v == null || (yScale === 'log' && !(v > 0)) ? null : yOf(v))
  const rightVals = right.flatMap((s) => s.values).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const rPos = rightScale === 'log' ? rightVals.filter((v) => v > 0) : rightVals
  const rAutoLo = rPos.length ? Math.min(...rPos) : 0
  const rAutoHi = rPos.length ? Math.max(...rPos) : 1
  const rLoRaw = okBound(rightDomain?.[0]) ? rightDomain[0] : rAutoLo
  const rHiRaw = okBound(rightDomain?.[1]) ? rightDomain[1] : rAutoHi
  const tR = (v: number) => (rightScale === 'log' ? logT(v) : v)
  const rLo = tR(rLoRaw)
  const rHi = tR(rHiRaw)
  const rSpan = rHi - rLo || 1
  const yOfR = (v: number) => padT + ih - ((tR(v) - rLo) / rSpan) * ih
  const rightVis = right.filter((s) => !hidden?.has(s.key) && s.values.length)
  const anns = (annotations ?? [])
    .map((a) => ({ ...a, vi: keep.indexOf(a.index) }))
    .filter((a) => a.vi >= 0)
  const visibleRibbons = ribbons.filter((r) => !hidden?.has(r.key))
  const ticks = useMemo(
    () => yTicks ?? (yScale === 'log' ? logTicks(yLo, yHi) : [yMax, (yMax + yMin) / 2, yMin]),
    [yTicks, yScale, yLo, yHi, yMax, yMin],
  )

  /* 旋转后仍放不下 → 抽稀；用末位索引替换最后一个刻度保证间距 */
  const slot = slotOf(rot)
  const maxLabels = Math.max(2, Math.floor(iw / slot))
  const labelStep = Math.max(1, Math.ceil(nL / maxLabels))
  const maxChars = Math.max(4, Math.floor(textW / charW))
  const clipLabel = (s: string) => (s.length > maxChars ? `${s.slice(0, Math.max(1, maxChars - 1))}…` : s)
  const lastIdx = nL - 1
  const shownIdx: number[] = []
  for (let i = 0; i < nL; i += labelStep) shownIdx.push(i)
  if (shownIdx.length && shownIdx[shownIdx.length - 1] !== lastIdx) {
    shownIdx[shownIdx.length - 1] = lastIdx
  }

  const idxFromEvent = (e: { clientX: number; clientY: number; currentTarget: EventTarget & Element }) => {
    const p = svgLocal(e)
    const rel = (p.x - padL) / iw
    return Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1))))
  }

  const scheduleMove = useRafCallback((e: { clientX: number; clientY: number; currentTarget: SVGSVGElement }) => {
    const i = idxFromEvent(e)
    setCross(i)
    const hoverLabel = labels[i] ?? null
    if (lastHover.current !== hoverLabel) {
      lastHover.current = hoverLabel
      onHover?.(hoverLabel)
    }
    const p = svgLocal(e)
    if (dragRef.current != null) setBrush([Math.min(dragRef.current, i), Math.max(dragRef.current, i)])
    setTip({
      x: p.x,
      y: p.y,
      title: labels[i] ?? `#${i + 1}`,
      rows: [
        ...vis.map((s) => {
          const v = s.values[i]
          const prev = s.values[i - 1]
          const d = v != null && prev != null ? v - prev : null
          return {
            label: s.label,
            value: v == null ? '—' : `${v}${valueSuffix}${d != null ? `  (${d >= 0 ? '+' : ''}${d.toFixed(2)})` : ''}`,
            color: s.color,
          }
        }),
        ...(tipExtra?.(rawIndex(i)) ?? []),
      ],
    })
  })

  if (!vis.length || n === 0) return <div className="cf-empty">暂无趋势数据</div>

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label="趋势"
        style={{ width: '100%', height: H, display: 'block', cursor: onBrush || onPoint ? 'crosshair' : 'default' }}
        onMouseMove={(e) => scheduleMove({ clientX: e.clientX, clientY: e.clientY, currentTarget: e.currentTarget })}
        onMouseLeave={() => { setTip(null); setCross(null); dragRef.current = null; setBrush(null); lastHover.current = null; onHover?.(null) }}
        onMouseDown={(e) => { dragRef.current = idxFromEvent(e) }}
        onMouseUp={(e) => {
          const i0 = dragRef.current
          dragRef.current = null
          if (i0 == null) return
          const i1 = idxFromEvent(e)
          if (Math.abs(i1 - i0) >= 1 && onBrush) {
            onBrush([rawIndex(Math.min(i0, i1)), rawIndex(Math.max(i0, i1))])
          } else {
            onPoint?.(rawIndex(i1), labels[i1] ?? `#${i1 + 1}`)
          }
          setBrush(null)
        }}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={width - padR} y1={yOf(t)} y2={yOf(t)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={yOf(t) + 3} textAnchor="end">{yScale === 'log' ? fmtLogTick(t) : Number(t).toFixed(1)}</text>
          </g>
        ))}
        {bands.map((b) => {
          if (!inRange(b.value)) {
            const atLow = b.value < Math.min(yMin, yMax)
            const y = atLow ? padT + ih - 3 : padT + 3
            return (
              <g key={b.label ?? b.value}>
                <polygon
                  points={atLow ? `${padL + 6},${y} ${padL + 16},${y} ${padL + 11},${y - 7}` : `${padL + 6},${y} ${padL + 16},${y} ${padL + 11},${y + 7}`}
                  fill={b.color ?? PALETTE.amber}
                />
                <text className="ax-105" x={padL + 20} y={y + 3} fill={b.color ?? PALETTE.amber}>
                  {b.label ?? '基线'} {b.value} {atLow ? '↓ 越界' : '↑ 越界'}
                </text>
              </g>
            )
          }
          return (
            <g key={b.label ?? b.value}>
              <line x1={padL} x2={width - padR} y1={yOf(b.value)} y2={yOf(b.value)} stroke={b.color ?? PALETTE.amber} strokeWidth="1" strokeDasharray="4 3" />
              {b.label ? <text className="ax" x={width - padR} y={yOf(b.value) - 4} textAnchor="end" fill={b.color ?? PALETTE.amber}>{b.label}</text> : null}
            </g>
          )
        })}
        {brush ? (
          <rect x={xOf(brush[0])} y={padT} width={Math.max(1, xOf(brush[1]) - xOf(brush[0]))} height={ih} fill={PALETTE.primary} opacity="0.08" />
        ) : null}
        {visibleRibbons.map((r) => {
          const up = r.upper.map((v, i) => { const y = drawY(v); return y == null ? null : `${xOf(i)},${y}` }).filter((p): p is string => !!p)
          const lo = r.lower.map((v, i) => { const y = drawY(v); return y == null ? null : `${xOf(i)},${y}` }).filter((p): p is string => !!p).reverse()
          if (!up.length || !lo.length) return null
          return (
            <polygon
              key={r.key}
              points={[...up, ...lo].join(' ')}
              fill={r.color ?? PALETTE.violet}
              opacity="0.16"
            />
          )
        })}
        {vis.map((s) => {
          if (bars) {
            const bw = Math.max(2, (iw / Math.max(1, n)) * 0.62)
            return (
              <g key={s.key}>
                {s.values.map((v, i) => {
                  const y = drawY(v)
                  if (y == null) return null
                  return (
                    <rect
                      key={i}
                      x={xOf(i) - bw / 2}
                      y={y}
                      width={bw}
                      height={Math.max(0, padT + ih - y)}
                      fill={s.color}
                      opacity="0.85"
                      rx="1.5"
                    />
                  )
                })}
              </g>
            )
          }
          const pts = s.values.map((v, i) => { const y = drawY(v); return y == null ? null : `${xOf(i)},${y}` }).filter((p): p is string => !!p).join(' ')
          return (
            <g key={s.key}>
              {area ? (
                <polygon points={`${xOf(0)},${padT + ih} ${pts} ${xOf(s.values.length - 1)},${padT + ih}`} fill={s.color} opacity="0.13" />
              ) : null}
              <polyline points={pts} fill="none" stroke={s.color} strokeWidth="1.5" />
            </g>
          )
        })}
        {hasRight ? (
          <>
            <line x1={width - padR} x2={width - padR} y1={padT} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
            {[0, 0.5, 1].map((t) => {
              const v = rightScale === 'log' ? Math.pow(10, rLo + rSpan * t) : rLoRaw + (rHiRaw - rLoRaw) * t
              return (
                <text key={`rt${t}`} className="ax-105" x={width - padR + 5} y={yOfR(v) + 3} textAnchor="start" fill={PALETTE.ink5}>
                  {rightScale === 'log' ? fmtLogTick(v) : Number(v.toPrecision(4)).toLocaleString()}
                  {rightSuffix}
                </text>
              )
            })}
            {rightVis.map((s, ri) => {
              const pts = s.values.map((v, i) => { const y = v == null || (rightScale === 'log' && !(v > 0)) ? null : yOfR(v); return y == null ? null : `${xOf(i)},${y}` }).filter((p): p is string => !!p).join(' ')
              return <polyline key={`r-${ri}-${s.key}`} points={pts} fill="none" stroke={s.color} strokeWidth="1.4" strokeDasharray="5 3" />
            })}
          </>
        ) : null}
        {activeCross != null ? (
          <>
            <line x1={xOf(activeCross)} x2={xOf(activeCross)} y1={padT} y2={padT + ih} stroke={PALETTE.ink5} strokeWidth="1" strokeDasharray="3 3" />
            {vis.map((s) =>
              drawY(s.values[activeCross]) != null ? <circle key={`h${s.key}`} cx={xOf(activeCross)} cy={drawY(s.values[activeCross])!} r="3" fill={s.color} /> : null,
            )}
            {rightVis.map((s) =>
              s.values[activeCross] != null && !(rightScale === 'log' && !(s.values[activeCross] > 0)) ? <circle key={`hr-${s.key}`} cx={xOf(activeCross)} cy={yOfR(s.values[activeCross])} r="3" fill={s.color} /> : null,
            )}
          </>
        ) : null}
        {selectedIndex >= 0 ? (
          <g>
            <line x1={xOf(selectedIndex)} x2={xOf(selectedIndex)} y1={padT} y2={padT + ih} stroke={PALETTE.primary} strokeWidth="1" strokeDasharray="4 3" opacity="0.55" />
            {vis.map((s) =>
              drawY(s.values[selectedIndex]) != null
                ? <circle key={`sel-${s.key}`} cx={xOf(selectedIndex)} cy={drawY(s.values[selectedIndex])!} r="4" fill="#fff" stroke={s.color} strokeWidth="2" />
                : null,
            )}
            {rightVis.map((s) =>
              s.values[selectedIndex] != null && !(rightScale === 'log' && !(s.values[selectedIndex] > 0))
                ? <circle key={`selr-${s.key}`} cx={xOf(selectedIndex)} cy={yOfR(s.values[selectedIndex])} r="4" fill="#fff" stroke={s.color} strokeWidth="2" />
                : null,
            )}
          </g>
        ) : null}
        {markLast && vis.length && vis[0].values.length ? (() => {
          // 末点标记必须用「首条序列自己的末索引」：n 取的是所有序列/标签的最大长度，
          // 若首条序列更短，values[n-1] 为 undefined → yOf 出 NaN，标记丢失/错位。
          const li = vis[0].values.length - 1
          return (
            <>
              <circle cx={xOf(li)} cy={yOf(vis[0].values[li])} r="3.2" fill={PALETTE.red} />
              <text className="ax-105" x={xOf(li) - 4} y={yOf(vis[0].values[li]) - 6} textAnchor="end" fill={PALETTE.red}>
                {markLast.label}
              </text>
            </>
          )
        })() : null}
        {anns.map((a) => (
          <g key={`ann-${a.index}`}>
            <line
              x1={xOf(a.vi)} x2={xOf(a.vi)}
              y1={padT} y2={padT + ih}
              stroke={a.color ?? PALETTE.violet}
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <circle cx={xOf(a.vi)} cy={padT} r="2.2" fill={a.color ?? PALETTE.violet} />
            <text
              className="ax-105"
              x={xOf(a.vi) + 4}
              y={padT + 4}
              textAnchor={xOf(a.vi) > width * 0.7 ? 'end' : 'start'}
              fill={a.color ?? PALETTE.violet}
            >
              {a.label}
            </text>
          </g>
        ))}
        {sampled ? (
          <text className="ax-105" x={width - padR} y={padT + 8} textAnchor="end" fill={PALETTE.ink5}>
            抽稀 {labels.length.toLocaleString()}/{rawLabels.length.toLocaleString()}
          </text>
        ) : null}
        <line x1={padL} x2={width - padR} y1={padT + ih} y2={padT + ih} stroke={PALETTE.axis} strokeWidth="1" />
        {shownIdx.map((i) => {
          const l = labelTexts[i]
          const x = xOf(i)
          if (rot === 0) {
            const anchor = i === 0 ? 'start' : i === lastIdx ? 'end' : 'middle'
            return (
              <text key={`${l}-${i}`} className="ax" x={x} y={height - 8} textAnchor={anchor}>
                {clipLabel(l)}
              </text>
            )
          }
          // 斜排 / 竖排：锚点结束于刻度，文本向下（旋转后）延伸，故画布已加高 rotPadB
          const y = padT + ih + 12
          return (
            <text key={`${l}-${i}`} className="ax" x={x} y={y} textAnchor="end" transform={`rotate(-${rot} ${x} ${y})`}>
              {clipLabel(l)}
            </text>
          )
        })}
      </svg>
      <ChartTooltip tip={tip} />
    </div>
  )
}
