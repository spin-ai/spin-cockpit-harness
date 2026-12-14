/* ==========================================================================
   chartkit · TradeoffChart（覆盖率 × 测试时间 权衡 / Pareto 前沿）
   自适应测试的核心决策图：每个点是一套「裁剪/限值」策略的工作点，
   x = 测试时间节省 %，y = 失效捕获覆盖率 %；红色虚线为覆盖率护栏。
   帕累托前沿（不被任何点支配）用折线连出，冠军工作点高亮。
   ========================================================================== */

import { useState } from 'react'
import { downloadCsv } from '../utils/csv'
import { ChartTooltip, PALETTE, svgLocal, useChartSize } from './frame'
import type { TipState } from './frame'

export interface TradeoffPoint {
  id: string
  label: string
  /** 测试时间节省 %（越大越好） */
  timeSaved: number
  /** 失效捕获覆盖率 %（越大越好） */
  coverage: number
  selected?: boolean
  /** 节点标注（如「冠军」/「候选」），设置后会绘制高亮环与标签 */
  tag?: string
  note?: string
}

export function TradeoffChart({
  points,
  floor = 99,
  height = 214,
  width: widthProp,
  xLabel = '测试时间节省',
  yLabel = '失效捕获覆盖率',
  onPointMove,
  exportName,
}: {
  points: TradeoffPoint[]
  /** 覆盖率护栏（低于此值的策略不可上线） */
  floor?: number
  height?: number
  width?: number
  xLabel?: string
  yLabel?: string
  /** 拖拽工作点（时间节省 / 覆盖率） */
  onPointMove?: (id: string, point: { timeSaved: number; coverage: number }) => void
  /** 提供文件名时显示「导出 CSV」 */
  exportName?: string
}) {
  const width = useChartSize(widthProp, 460)
  const padL = 52
  const padR = 18
  const padT = 16
  const padB = 34
  const iw = width - padL - padR
  const ih = height - padT - padB
  const [tip, setTip] = useState<TipState | null>(null)
  const [, setDragId] = useState<string | null>(null)
  const [override] = useState<Record<string, { timeSaved: number; coverage: number }>>({})

  if (!points.length) return <div className="cf-empty">暂无权衡数据</div>
  const viewPoints = points.map((p) => (override[p.id] ? { ...p, ...override[p.id] } : p))

  const x0 = 0
  const x1 = Math.max(10, Math.max(...points.map((p) => p.timeSaved)) * 1.15)
  const yLo = Math.min(floor, Math.min(...points.map((p) => p.coverage))) - 0.6
  const yHi = Math.max(100.05, Math.max(...points.map((p) => p.coverage)) + 0.15)
  const X = (v: number) => padL + ((v - x0) / (x1 - x0)) * iw
  const Y = (v: number) => padT + ih - ((v - yLo) / (yHi - yLo)) * ih

  const dominated = (p: TradeoffPoint) =>
    viewPoints.some(
      (q) => q.id !== p.id && q.timeSaved >= p.timeSaved && q.coverage >= p.coverage && (q.timeSaved > p.timeSaved || q.coverage > p.coverage),
    )
  const frontier = viewPoints.filter((p) => !dominated(p)).sort((a, b) => a.timeSaved - b.timeSaved)

  const yTicks = [yLo, (yLo + yHi) / 2, 100].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b)
  const xTicks = [0, x1 / 2, x1]

  const pick = (e: React.MouseEvent<SVGSVGElement>) => {
    const p = svgLocal(e)
    let best: TradeoffPoint | null = null
    let bd = 16 * 16
    points.forEach((pt) => {
      const dx = X(pt.timeSaved) - p.x
      const dy = Y(pt.coverage) - p.y
      const d = dx * dx + dy * dy
      if (d < bd) {
        bd = d
        best = pt
      }
    })
    return { p, best } as { p: { x: number; y: number }; best: TradeoffPoint | null }
  }

  return (
    <div className="chart">
      {exportName ? (
        <div className="rank-toolbar">
          <button
            type="button"
            className="card-link"
            onClick={() => downloadCsv(exportName, ['id', '名称', '时间节省 %', '覆盖率 %', '标签'], viewPoints.map((p) => [p.id, p.label, p.timeSaved, p.coverage, p.tag ?? '']))}
          >
            导出 CSV
          </button>
        </div>
      ) : null}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="覆盖率与测试时间权衡"
        style={{ width: '100%', height, display: 'block' }}
        onMouseMove={(e) => {
          const { p, best } = pick(e)
          if (!best) {
            setTip(null)
            return
          }
          setTip({
            x: p.x,
            y: p.y,
            title: best.label,
            rows: [
              { label: xLabel, value: `${best.timeSaved}%` },
              { label: yLabel, value: `${best.coverage}%` },
              { label: '判定', value: best.coverage >= floor ? '可上线' : '低于护栏', color: best.coverage >= floor ? PALETTE.green : PALETTE.red },
              ...(best.note ? [{ label: '备注', value: best.note }] : []),
            ],
          })
        }}
        onMouseLeave={() => setTip(null)}
      >
        {/* 护栏以下禁入区 */}
        <rect x={padL} y={Y(floor)} width={iw} height={padT + ih - Y(floor)} fill={PALETTE.red} opacity="0.055" />

        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={padL} x2={width - padR} y1={Y(t)} y2={Y(t)} stroke={PALETTE.grid} strokeWidth="1" />
            <text className="ax" x={padL - 6} y={Y(t) + 3} textAnchor="end">{t.toFixed(1)}</text>
          </g>
        ))}
        {/* 覆盖率护栏 */}
        <line x1={padL} x2={width - padR} y1={Y(floor)} y2={Y(floor)} stroke={PALETTE.red} strokeWidth="1.1" strokeDasharray="5 3" />
        <text className="ax-105" x={width - padR} y={Y(floor) - 4} textAnchor="end" fill={PALETTE.red}>覆盖率护栏 {floor}%</text>

        {xTicks.map((t, i) => (
          <text key={`x${t}`} className="ax" x={X(t)} y={height - 8} textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}>
            {t.toFixed(0)}%
          </text>
        ))}
        <text className="ax-105" x={padL + iw / 2} y={height - 20} textAnchor="middle" fill={PALETTE.ink5}>{xLabel}</text>

        {/* 帕累托前沿 */}
        {frontier.length >= 2 ? (
          <polyline
            points={frontier.map((p) => `${X(p.timeSaved)},${Y(p.coverage)}`).join(' ')}
            fill="none"
            stroke={PALETTE.primary}
            strokeWidth="1.4"
            strokeDasharray="4 3"
            opacity="0.75"
          />
        ) : null}

        {viewPoints.map((p) => {
          const feasible = p.coverage >= floor
          const color = p.selected ? PALETTE.primary : feasible ? PALETTE.series : PALETTE.red
          const tagged = p.selected || !!p.tag
          return (
            <g key={p.id}>
              {tagged ? <circle cx={X(p.timeSaved)} cy={Y(p.coverage)} r="8" fill="none" stroke={PALETTE.primary} strokeWidth="1.1" opacity="0.5" /> : null}
              <circle
                cx={X(p.timeSaved)}
                cy={Y(p.coverage)}
                r={tagged ? 5 : 3.4}
                fill={color}
                stroke="#fff"
                strokeWidth="1.2"
                style={{ cursor: onPointMove ? 'grab' : 'default' }}
                onPointerDown={onPointMove ? (e) => { e.stopPropagation(); setDragId(p.id) } : undefined}
              />
              {tagged ? (
                <text className="ax-105" x={X(p.timeSaved)} y={Y(p.coverage) - 11} textAnchor="middle" fill={PALETTE.primary}>{p.tag ?? '冠军'}</text>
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
