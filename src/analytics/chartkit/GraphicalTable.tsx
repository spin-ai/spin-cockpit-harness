import type { ReactNode } from 'react'
import { Sparkline } from './Sparkline'
import { DataTable } from './DataTable'
import { deltaDirection, formatGraphicalValue } from './graphicalModel'
import type { DataTableProps, TableColumn, TableRow } from './DataTable'

/** 图形表：在明细网格里嵌入 sparkline / 数据条 / bullet / 状态图标 / Δ。 */

export type GraphicalKind = 'sparkline' | 'bar' | 'bullet' | 'icon' | 'delta' | 'text'
export type GraphicalTone = 'ok' | 'warn' | 'bad' | 'muted'

export interface GraphicalColumn {
  key: string
  label: string
  kind: GraphicalKind
  /** 主数值（用于排序 / 搜索 / 导出 / bullet / bar） */
  value: (row: TableRow) => number | null
  /** sparkline 序列 */
  series?: (row: TableRow) => number[]
  /** bar / bullet 的最大值；默认按当前列最大值 */
  max?: number | ((row: TableRow) => number)
  /** bullet 目标值 / 参考线 */
  target?: number | ((row: TableRow) => number)
  unit?: string
  format?: (v: number) => string
  color?: string | ((v: number, row: TableRow) => string)
  /** icon / delta 的语义色 */
  tone?: (v: number, row: TableRow) => GraphicalTone
  /** 自定义图标；不传时用圆点 */
  icon?: (v: number, row: TableRow) => ReactNode
  /** icon 形状（默认圆形点） */
  shape?: 'circle' | 'square' | 'triangle'
  /** 列宽；默认 120 */
  width?: number
  hint?: string
  /** 阈值规则（与 DataTable 对齐）：命中即给单元格底色，优先于其它样式 */
  rules?: { when: (v: number) => boolean; tone: 'ok' | 'warn' | 'bad'; hint?: string }[]
}

export interface GraphicalDimension {
  key: string
  label: string
  width?: number
  sticky?: boolean
  /** 自定义维度渲染；不传直接取 row[key] */
  render?: (row: TableRow, index: number) => ReactNode
  text?: (row: TableRow) => string | number | null | undefined
}

type BaseTableProps = Omit<DataTableProps, 'columns' | 'rows'>

export interface GraphicalTableProps extends BaseTableProps {
  rows: TableRow[]
  dimensions: GraphicalDimension[]
  graphical: GraphicalColumn[]
}

const TONE_COLOR: Record<GraphicalTone, string> = {
  ok: '#16a34a',
  warn: '#d97706',
  bad: '#dc2626',
  muted: '#94a3b8',
}

function maxOf(rows: TableRow[], g: GraphicalColumn): number {
  if (typeof g.max === 'number') return g.max
  const vals = rows.map((r) => g.value(r)).filter((v): v is number => v != null && Number.isFinite(v))
  return vals.length ? Math.max(...vals) : 1
}

function maxForRow(rows: TableRow[], g: GraphicalColumn, row: TableRow): number {
  if (typeof g.max === 'function') return g.max(row)
  return maxOf(rows, g)
}

function targetForRow(g: GraphicalColumn, row: TableRow): number | null {
  if (typeof g.target === 'number') return g.target
  if (typeof g.target === 'function') return g.target(row)
  return null
}

function MiniBar({ value, max, color, label }: { value: number; max: number; color: string; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0
  return (
    <span className="cf-gbar">
      <span className="cf-gbar-track">
        <span className="cf-gbar-fill" style={{ width: `${pct}%`, background: color }} />
      </span>
      <span className="cf-gbar-num">{label}</span>
    </span>
  )
}

function Bullet({ value, target, max, color, label }: { value: number; target: number | null; max: number; color: string; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0
  const tPct = target != null && max > 0 ? Math.max(0, Math.min(100, (target / max) * 100)) : null
  return (
    <span className="cf-bullet">
      <span className="cf-bullet-track">
        <span className="cf-bullet-fill" style={{ width: `${pct}%`, background: color }} />
        {tPct != null ? <span className="cf-bullet-target" style={{ left: `${tPct}%` }} /> : null}
      </span>
      <span className="cf-bullet-num">{label}</span>
    </span>
  )
}

function Delta({ value, label, tone }: { value: number; label: string; tone: GraphicalTone }) {
  const dir = deltaDirection(value)
  return (
    <span className={`cf-gdelta ${tone}`}>
      <span className="cf-gdelta-arrow">{dir === 'flat' ? '→' : dir === 'up' ? '▲' : '▼'}</span>
      {label}
    </span>
  )
}

function toneOf(g: GraphicalColumn, v: number, row: TableRow): GraphicalTone {
  if (g.tone) return g.tone(v, row)
  const target = targetForRow(g, row)
  if (target == null) return 'muted'
  return v >= target ? 'ok' : v >= target * 0.9 ? 'warn' : 'bad'
}

function GraphicalCell({ g, row, allRows }: { g: GraphicalColumn; row: TableRow; allRows: TableRow[] }) {
  const raw = g.value(row)
  const v = raw != null && Number.isFinite(raw) ? raw : null
  if (v == null) return <span className="cf-gtext muted">—</span>
  const label = formatGraphicalValue(v, { format: g.format })
  const colorOf = (tone: GraphicalTone) => (typeof g.color === 'function' ? g.color(v, row) : g.color) ?? TONE_COLOR[tone]
  if (g.kind === 'sparkline') {
    return <Sparkline values={g.series ? g.series(row) : []} width={78} height={16} color={colorOf(toneOf(g, v, row))} ariaLabel={g.label} />
  }
  if (g.kind === 'bar') {
    return <MiniBar value={v} max={maxForRow(allRows, g, row)} color={colorOf(toneOf(g, v, row))} label={label} />
  }
  if (g.kind === 'bullet') {
    return (
      <Bullet
        value={v}
        target={targetForRow(g, row)}
        max={maxForRow(allRows, g, row)}
        color={colorOf(toneOf(g, v, row))}
        label={label}
      />
    )
  }
  if (g.kind === 'icon') {
    const tone = toneOf(g, v, row)
    return (
      <span className={`cf-gicon ${tone}`}>
        {g.icon ? g.icon(v, row) : <span className={`cf-gicon-dot cf-gicon-${g.shape ?? 'circle'}`} />}
        <span>{label}{g.unit ?? ''}</span>
      </span>
    )
  }
  if (g.kind === 'delta') {
    const tone = toneOf(g, v, row)
    return <Delta value={v} label={`${v > 0 ? '+' : ''}${label}${g.unit ?? ''}`} tone={tone} />
  }
  return <span className="cf-gtext">{label}{g.unit ?? ''}</span>
}

export function GraphicalTable({ rows, dimensions, graphical, ...rest }: GraphicalTableProps) {
  const columns: TableColumn[] = [
    ...dimensions.map((d) => ({
      key: d.key,
      label: d.label,
      width: d.width,
      sticky: d.sticky,
      render: d.render,
      text: d.text,
    })),
    ...graphical.map((g) => ({
      key: g.key,
      label: g.label,
      width: g.width ?? 120,
      hint: g.hint,
      sortValue: (row: TableRow) => g.value(row),
      compute: (row: TableRow) => g.value(row),
      text: (row: TableRow) => {
        const v = g.value(row)
        return formatGraphicalValue(v, { format: g.format, unit: g.unit })
      },
      render: (row: TableRow) => <GraphicalCell g={g} row={row} allRows={rows} />,
      rules: g.rules?.map((r) => ({
        when: (v: string | number) => typeof v === 'number' && r.when(v),
        tone: r.tone,
        hint: r.hint,
      })),
    })),
  ]

  return <DataTable {...rest} rows={rows} columns={columns} />
}
