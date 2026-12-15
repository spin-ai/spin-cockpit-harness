/* ==========================================================================
   chartkit · VizGlyph（图表图示）
   为每种可视化提供一枚极简 SVG 示意图，用于「分析货架」卡片与图表「图示说明」，
   让用户一眼看懂该图长什么样、由哪些元素构成（柱 / 线 / 箱体 / 晶圆 / 表格…）。
   ========================================================================== */

import type { ReactNode } from 'react'

export type VizKind =
  | 'histogram'
  | 'box'
  | 'line'
  | 'bar'
  | 'wafer'
  | 'trellis'
  | 'pareto'
  | 'scatter'
  | 'table'
  | 'tree'
  | 'combo'
  | 'heatmap'

const C = {
  primary: '#014DB2',
  red: '#EF4444',
  amber: '#F59E0B',
  violet: '#A78BFA',
  green: '#10B981',
  series: '#7EB3F5',
  axis: '#CBD5E1',
  grid: '#EEF2F7',
  ink5: '#94A3B8',
}

/** 画布坐标轴（左下） */
function Axes() {
  return (
    <>
      <line x1="6" y1="5" x2="6" y2="41" stroke={C.axis} strokeWidth="1" />
      <line x1="6" y1="41" x2="44" y2="41" stroke={C.axis} strokeWidth="1" />
    </>
  )
}

function HistogramGlyph() {
  const bars = [
    { x: 8, h: 7 },
    { x: 13, h: 15 },
    { x: 18, h: 24 },
    { x: 23, h: 19 },
    { x: 28, h: 11 },
    { x: 33, h: 6 },
  ]
  return (
    <>
      <Axes />
      <rect x="6" y="5" width="38" height="36" fill={C.grid} opacity="0.5" />
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={41 - b.h} width="5" height={b.h} rx="0.8" fill={i === 4 ? C.amber : C.primary} opacity="0.85" />
      ))}
      <line x1="11.5" y1="7" x2="11.5" y2="41" stroke={C.red} strokeWidth="1" strokeDasharray="3 2.5" />
      <line x1="36.5" y1="7" x2="36.5" y2="41" stroke={C.red} strokeWidth="1" strokeDasharray="3 2.5" />
      <path d="M7 41 Q 23 2 39 41" fill="none" stroke={C.violet} strokeWidth="1.4" />
    </>
  )
}

function BoxGlyph() {
  return (
    <>
      <Axes />
      <line x1="9" y1="22" x2="39" y2="22" stroke={C.ink5} strokeWidth="1" />
      <line x1="9" y1="17" x2="9" y2="27" stroke={C.ink5} strokeWidth="1" />
      <line x1="39" y1="17" x2="39" y2="27" stroke={C.ink5} strokeWidth="1" />
      <rect x="15" y="14" width="18" height="16" rx="1.5" fill={C.series} opacity="0.55" stroke={C.primary} strokeWidth="1.2" />
      <line x1="15" y1="22" x2="33" y2="22" stroke={C.primary} strokeWidth="1.6" />
      <circle cx="26" cy="22" r="2" fill={C.amber} />
      <circle cx="38" cy="14" r="1.6" fill={C.red} />
    </>
  )
}

function LineGlyph() {
  return (
    <>
      <Axes />
      <polyline points="9,32 16,25 23,29 30,17 38,13" fill="none" stroke={C.primary} strokeWidth="1.6" />
      {[[9, 32], [16, 25], [23, 29], [30, 17], [38, 13]].map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="1.8" fill="#fff" stroke={C.primary} strokeWidth="1.2" />
      ))}
      <circle cx="38" cy="13" r="2.6" fill={C.amber} />
    </>
  )
}

function BarGlyph() {
  const bars = [
    { y: 7, w: 30, c: C.primary },
    { y: 14, w: 25, c: C.primary },
    { y: 21, w: 20, c: C.primary },
    { y: 28, w: 13, c: C.red },
    { y: 35, w: 8, c: C.red },
  ]
  return (
    <>
      <Axes />
      {bars.map((b, i) => (
        <rect key={i} x="9" y={b.y} width={b.w} height="5" rx="1" fill={b.c} opacity="0.88" />
      ))}
    </>
  )
}

function WaferGlyph() {
  const cells: ReactNode[] = []
  const colors = [C.green, C.series, C.primary, C.amber, C.red]
  for (let i = 0; i < 6; i += 1) {
    for (let j = 0; j < 6; j += 1) {
      const cx = 24 + (i - 2.5) * 5.4
      const cy = 24 + (j - 2.5) * 5.4
      const d = Math.hypot(cx - 24, cy - 24)
      if (d > 13.5) continue
      cells.push(<rect key={`${i}-${j}`} x={cx - 2.2} y={cy - 2.2} width="4.4" height="4.4" rx="0.6" fill={colors[d < 6 ? 0 : d < 9 ? 1 : d < 11.5 ? 2 : d < 13 ? 3 : 4]} opacity="0.9" />)
    }
  }
  return (
    <>
      {cells}
      <circle cx="24" cy="24" r="17" fill="none" stroke={C.axis} strokeWidth="1.2" />
    </>
  )
}

function TrellisGlyph() {
  const one = (ox: number, oy: number, tone: string) => (
    <g key={`${ox}-${oy}`}>
      <circle cx={ox} cy={oy} r="8.5" fill="#fff" stroke={C.axis} strokeWidth="1" />
      <circle cx={ox - 2} cy={oy - 2} r="2" fill={tone} />
      <circle cx={ox + 2} cy={oy + 1} r="2" fill={tone} opacity="0.6" />
      <circle cx={ox - 1} cy={oy + 3} r="2" fill={tone} opacity="0.8" />
    </g>
  )
  return (
    <>
      {one(14, 14, C.primary)}
      {one(34, 14, C.green)}
      {one(14, 34, C.amber)}
      {one(34, 34, C.series)}
    </>
  )
}

function ParetoGlyph() {
  const bars = [
    { x: 9, h: 26 },
    { x: 16, h: 19 },
    { x: 23, h: 13 },
    { x: 30, h: 8 },
    { x: 37, h: 5 },
  ]
  return (
    <>
      <Axes />
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={41 - b.h} width="5.4" height={b.h} rx="0.8" fill={i === 0 ? C.red : C.series} opacity="0.88" />
      ))}
      <polyline points="11.7,21 18.7,15 25.7,11 32.7,9 39.7,8" fill="none" stroke={C.primary} strokeWidth="1.5" />
      {[[11.7, 21], [18.7, 15], [25.7, 11], [32.7, 9], [39.7, 8]].map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="1.4" fill={C.primary} />
      ))}
    </>
  )
}

function ScatterGlyph() {
  const pts = [[11, 33], [15, 29], [18, 31], [22, 24], [25, 26], [28, 19], [32, 17], [36, 12], [39, 15], [34, 24]]
  return (
    <>
      <Axes />
      <line x1="9" y1="36" x2="41" y2="11" stroke={C.primary} strokeWidth="1.3" strokeDasharray="4 3" />
      {pts.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="1.9" fill={C.series} stroke={C.primary} strokeWidth="0.8" />
      ))}
    </>
  )
}

function TableGlyph() {
  return (
    <>
      <rect x="7" y="9" width="34" height="30" rx="1.5" fill="#fff" stroke={C.axis} strokeWidth="1" />
      <rect x="7" y="9" width="34" height="7" rx="1.5" fill={C.grid} />
      {[16, 23, 30].map((y) => (
        <line key={y} x1="7" y1={y} x2="41" y2={y} stroke={C.grid} strokeWidth="1" />
      ))}
      <line x1="18" y1="9" x2="18" y2="39" stroke={C.grid} strokeWidth="1" />
      <rect x="19" y="17" width="14" height="3" rx="1" fill={C.series} opacity="0.8" />
      <rect x="8.5" y="24" width="8" height="3" rx="1" fill={C.primary} opacity="0.7" />
      <rect x="19" y="24" width="18" height="3" rx="1" fill={C.series} opacity="0.5" />
      <rect x="8.5" y="31" width="8" height="3" rx="1" fill={C.primary} opacity="0.5" />
      <rect x="19" y="31" width="10" height="3" rx="1" fill={C.series} opacity="0.4" />
    </>
  )
}

function TreeGlyph() {
  return (
    <>
      <rect x="5" y="18" width="11" height="11" rx="2" fill={C.primary} opacity="0.9" />
      {[10, 23, 36].map((y, i) => (
        <g key={y}>
          <rect x="31" y={y - 5} width="12" height="10" rx="2" fill={i === 1 ? C.amber : C.series} opacity="0.9" />
          <path d={`M16 23.5 H23 V${y} H31`} fill="none" stroke={C.axis} strokeWidth="1.1" />
        </g>
      ))}
    </>
  )
}
function ComboGlyph() {
  const bars = [{ x: 9, h: 12 }, { x: 16, h: 20 }, { x: 23, h: 9 }, { x: 30, h: 16 }, { x: 37, h: 7 }]
  return (
    <>
      <Axes />
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={41 - b.h} width="4" height={b.h} rx="0.8" fill={C.primary} opacity="0.6" />
      ))}
      <polyline points="11,26 18,16 25,22 32,12 39,17" fill="none" stroke={C.red} strokeWidth="1.6" />
      {[[11, 26], [18, 16], [25, 22], [32, 12], [39, 17]].map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="1.7" fill="#fff" stroke={C.red} strokeWidth="1.2" />
      ))}
      <line x1="44" y1="5" x2="44" y2="41" stroke={C.axis} strokeWidth="1" />
    </>
  )
}

function HeatmapGlyph() {
  const cells: { x: number; y: number; o: number }[] = []
  const tones = [0.15, 0.45, 0.75, 0.95, 0.3, 0.6]
  for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) cells.push({ x: 8 + c * 7.4, y: 8 + r * 8.4, o: tones[(r * 5 + c) % tones.length] })
  return (
    <>
      <rect x="6" y="5" width="38" height="36" fill={C.grid} opacity="0.4" />
      {cells.map((c, i) => (
        <rect key={i} x={c.x} y={c.y} width="6.4" height="7.4" rx="0.8" fill={C.primary} opacity={c.o} />
      ))}
    </>
  )
}

const RENDERERS: Record<VizKind, () => ReactNode> = {
  histogram: HistogramGlyph,
  box: BoxGlyph,
  line: LineGlyph,
  bar: BarGlyph,
  wafer: WaferGlyph,
  trellis: TrellisGlyph,
  pareto: ParetoGlyph,
  scatter: ScatterGlyph,
  table: TableGlyph,
  tree: TreeGlyph,
  combo: ComboGlyph,
  heatmap: HeatmapGlyph,
}

/** 图表图示：一枚极简示意图，说明该图由哪些元素构成。 */
export function VizGlyph({ kind, size = 40, className = '' }: { kind: VizKind; size?: number; className?: string }) {
  const Render = RENDERERS[kind]
  return (
    <svg
      className={`viz-glyph${className ? ` ${className}` : ''}`}
      viewBox="0 0 48 48"
      width={size}
      height={size}
      role="img"
      aria-label={`${kind} 图示`}
    >
      <Render />
    </svg>
  )
}

/** 图表图示说明：示意图 + 一段「怎么看这张图」的说明，放在 ChartFrame 顶部。 */
export function ChartGuide({ kind, text }: { kind: VizKind; text: ReactNode }) {
  return (
    <div className="cf-guide">
      <span className="cf-guide-glyph" aria-hidden="true">
        <VizGlyph kind={kind} size={40} />
      </span>
      <div className="cf-guide-txt">
        <span className="cf-guide-k">图示</span>
        <span>{text}</span>
      </div>
    </div>
  )
}
