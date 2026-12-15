import { useMemo, useState } from 'react'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import { normalizeValue, valueColor } from './colorScale'
import { clusterCols, clusterRows } from './clusterModel'
import type { TipState } from './frame'

export interface HeatmapChartProps {
  /** 行标签（如 Wafer / Lot） */
  rows: string[]
  /** 列标签（如 Bin / 参数） */
  cols: string[]
  /** values[rowIdx][colIdx]；null = 无数据 */
  values: (number | null)[][]
  /** 行/列标题（图内左上角） */
  corner?: string
  height?: number
  /** 固定值域（跨表可比时显式给）；不传按数据 min/max */
  domain?: [number, number]
  /** 发散色（以 0 为中心，负红正蓝） */
  diverging?: boolean
  /** 色阶模式：global=全矩阵统一；col=每列独立（看“同列里哪一行更差”） */
  scaleMode?: 'global' | 'col'
  /** 单元格格式化（tooltip 与图例） */
  format?: (v: number) => string
  /** 列标签过多/过长时旋转 */
  rotateCols?: boolean
  /** 单元格数值标注：true 总是；'auto'（默认）在格子够大时显示 */
  annotate?: boolean | 'auto'
  /** 行排序：标签 / 行合计（降序） */
  sortRows?: 'none' | 'label' | 'total'
  /** 列排序：标签 / 列合计（降序） */
  sortCols?: 'none' | 'label' | 'total'
  /** 聚类排序（优先于 sortRows/sortCols） */
  cluster?: 'none' | 'rows' | 'cols' | 'both'
  onPick?: (row: string, col: string, v: number | null, ri: number, ci: number) => void
  onHover?: (row: string | null, col: string | null) => void
  width?: number
}

/**
 * 通用热图（行 × 列矩阵）：
 * - 顺序色 / 发散色，固定或自适应值域；
 * - 悬停提示（行列 + 值）、点击取格、行列标签自适应；
 * - 行多时容器内纵向滚动（固定行高），列标签按空间旋转。
 */
export function HeatmapChart({
  rows: rawRows,
  cols: rawCols,
  values: rawValues,
  corner = '',
  height = 260,
  domain,
  diverging = false,
  scaleMode = 'global',
  format = (v: number) => (Number.isInteger(v) ? v.toLocaleString('zh-CN') : v.toPrecision(4)),
  rotateCols,
  annotate = 'auto',
  sortRows = 'none',
  sortCols = 'none',
  cluster = 'none',
  onPick,
  onHover,
  width: widthProp,
}: HeatmapChartProps) {
  const width = useChartSize(widthProp, 520)
  const [tip, setTip] = useState<TipState | null>(null)
  const [active, setActive] = useState<[number, number] | null>(null)

  /** 行列排序（不改变原始数据，只重排视图索引） */
  const view = useMemo(() => {
    let ri = rawRows.map((_, i) => i)
    let ci = rawCols.map((_, i) => i)
    if (cluster === 'rows' || cluster === 'both') ri = clusterRows(rawValues)
    if (cluster === 'cols' || cluster === 'both') ci = clusterCols(rawValues)
    const rowSum = (i: number) => {
      let sum = 0
      for (const v of rawValues[i] ?? []) if (typeof v === 'number') sum += v
      return sum
    }
    const colSum = (j: number) => {
      let sum = 0
      for (const r of rawValues) {
        const v = r?.[j]
        if (typeof v === 'number') sum += v
      }
      return sum
    }
    if (cluster === 'none') {
      if (sortRows === 'label') ri.sort((a, b) => rawRows[a].localeCompare(rawRows[b], 'zh-CN', { numeric: true }))
      if (sortRows === 'total') ri.sort((a, b) => rowSum(b) - rowSum(a))
    }
    if (cluster === 'none' || cluster === 'rows') {
      if (sortCols === 'label') ci.sort((a, b) => rawCols[a].localeCompare(rawCols[b], 'zh-CN', { numeric: true }))
      if (sortCols === 'total') ci.sort((a, b) => colSum(b) - colSum(a))
    }
    return {
      rows: ri.map((i) => rawRows[i]),
      cols: ci.map((i) => rawCols[i]),
      values: ri.map((i) => ci.map((j) => rawValues[i]?.[j] ?? null)),
    }
  }, [rawRows, rawCols, rawValues, sortRows, sortCols, cluster])
  const rows = view.rows
  const cols = view.cols
  const values = view.values

  const stats = useMemo(() => {
    let min = Infinity
    let max = -Infinity
    for (const row of values) {
      for (const v of row) {
        if (v == null || !Number.isFinite(v)) continue
        if (v < min) min = v
        if (v > max) max = v
      }
    }
    if (domain) [min, max] = domain
    if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 }
    return { min, max }
  }, [values, domain])

  /** 每列 min/max（scaleMode='col' 时使用） */
  const colStats = useMemo(() => {
    if (scaleMode !== 'col') return null
    return cols.map((_, ci) => {
      let lo = Infinity
      let hi = -Infinity
      for (const row of values) {
        const v = row[ci]
        if (v == null || !Number.isFinite(v)) continue
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
      return Number.isFinite(lo) ? { min: lo, max: hi } : { min: 0, max: 1 }
    })
  }, [cols, values, scaleMode])

  const labelLen = Math.max(0, ...rows.map((r) => r.length))
  const padL = Math.min(220, Math.max(92, 22 + labelLen * 6.6))
  const padT = 34
  const padR = 10
  const padB = 10
  const nR = rows.length
  const nC = cols.length

  if (!nR || !nC) return <div className="cf-empty">暂无热图数据</div>

  const iw = width - padL - padR
  const cw = iw / nC
  const rowH = 20
  const H = padT + rowH * nR + padB
  const rot = rotateCols ?? (Math.max(...cols.map((c) => c.length)) * 6 > cw - 4)

  const showNumbers = annotate === true || (annotate === 'auto' && cw >= 34 && rowH >= 18)
  /** 标注用紧凑格式（4 位有效数字会挤满格子） */
  const labelFmt = (v: number): string => {
    const a = Math.abs(v)
    if (a >= 1000) return Math.round(v).toLocaleString()
    if (a >= 100) return String(Math.round(v))
    if (a >= 10) return v.toFixed(1)
    return String(Number(v.toPrecision(3)))
  }
  const cellColor = (v: number | null, ci: number): string => {
    if (v == null) return 'var(--surface-3)'
    const st = colStats?.[ci]
    return st ? valueColor(v, st.min, st.max, diverging) : valueColor(v, stats.min, stats.max, diverging)
  }
  const cellT = (v: number, ci: number): number => {
    const st = colStats?.[ci]
    return st ? normalizeValue(v, st.min, st.max, diverging) : normalizeValue(v, stats.min, stats.max, diverging)
  }

  return (
    <div className="chart">
      <div className="hm-scroll" style={{ maxHeight: typeof height === 'number' ? height : undefined }}>
      <svg
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label="热图"
        style={{ width: '100%', height: H, display: 'block' }}
        onMouseLeave={() => {
          setTip(null)
          setActive(null)
          onHover?.(null, null)
        }}
      >
        <text className="ax-105" x={6} y={14} fill={PALETTE.ink4}>{corner}</text>
        {/* 列标签 */}
        {cols.map((c, ci) => {
          const x = padL + ci * cw + cw / 2
          return rot ? (
            <text
              key={`c-${ci}-${c}`}
              className="ax-105"
              x={padL + ci * cw + cw - 3}
              y={padT - 6}
              textAnchor="start"
              fill={PALETTE.ink4}
              transform={`rotate(-45 ${padL + ci * cw + cw - 3} ${padT - 6})`}
            >
              {c.length > 10 ? `${c.slice(0, 9)}…` : c}
            </text>
          ) : (
            <text key={`c-${ci}-${c}`} className="ax-105" x={x} y={padT - 8} textAnchor="middle" fill={PALETTE.ink4}>
              {c.length > 10 ? `${c.slice(0, 9)}…` : c}
            </text>
          )
        })}
        {/* 行标签 + 单元格 */}
        {rows.map((r, ri) => (
          <g key={`r-${ri}-${r}`}>
            <text className="ax-105" x={padL - 6} y={padT + ri * rowH + rowH / 2 + 3} textAnchor="end" fill={PALETTE.ink4}>
              {r.length > 14 ? `${r.slice(0, 13)}…` : r}
            </text>
            {cols.map((c, ci) => {
              const v = values[ri]?.[ci] ?? null
              const isActive = active?.[0] === ri && active?.[1] === ci
              const isRow = active?.[0] === ri
              const isCol = active?.[1] === ci
              const dark = v != null && cellT(v, ci) > 0.55
              return (
                <g key={`${ri}-${ci}-${c}`}>
                <rect
                  x={padL + ci * cw}
                  y={padT + ri * rowH}
                  width={Math.max(1, cw - 1)}
                  height={rowH - 1}
                  rx={1.5}
                  fill={cellColor(v, ci)}
                  stroke={isActive ? PALETTE.ink : isRow || isCol ? PALETTE.axis : 'none'}
                  strokeWidth={isActive ? 1.4 : 0.6}
                  style={{ cursor: onPick ? 'pointer' : 'default' }}
                  onMouseEnter={(e) => {
                    const p = svgLocal(e)
                    setActive([ri, ci])
                    onHover?.(r, c)
                    if (v != null) {
                      setTip({
                        x: p.x,
                        y: p.y,
                        title: `${r} · ${c}`,
                        rows: [{ label: corner || '值', value: format(v) }],
                      })
                    }
                  }}
                  onClick={() => onPick?.(r, c, v, ri, ci)}
                />
                {showNumbers && v != null && labelFmt(v).length * 5.4 <= cw - 4 ? (
                  <text
                    className="ax-105"
                    x={padL + ci * cw + cw / 2}
                    y={padT + ri * rowH + rowH / 2 + 3}
                    textAnchor="middle"
                    style={{ pointerEvents: 'none', fill: dark ? '#fff' : PALETTE.ink }}
                  >
                    {labelFmt(v)}
                  </text>
                ) : null}
                </g>
              )
            })}
          </g>
        ))}
        {active && values[active[0]]?.[active[1]] != null ? (() => {
          const v = values[active[0]]![active[1]] as number
          const dark = cellT(v, active[1]) > 0.55
          return (
            <text
              className="ax-105"
              x={padL + active[1] * cw + cw / 2}
              y={padT + active[0] * rowH + rowH / 2 + 3}
              textAnchor="middle"
              style={{ pointerEvents: 'none', fill: dark ? '#fff' : PALETTE.ink }}
            >
              {format(v)}
            </text>
          )
        })() : null}
      </svg>
      </div>
      <ChartTooltip tip={tip} />
      <div className="chart-note sm">
        行=「{corner || '行'}」· 列={nC} 项 · 色阶
        {scaleMode === 'col' ? ' 每列自适应（列内 min→max）' : ` ${format(stats.min)} → ${format(stats.max)}`}
        {diverging ? '（发散：负红 / 正蓝）' : ''}
        {onPick ? ' · 点击取格' : ''}
      </div>
    </div>
  )
}
