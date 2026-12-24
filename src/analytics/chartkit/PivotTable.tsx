import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { downloadCsv } from '../utils/csv'
import {
  buildPivotTree,
  collapsibleKeys,
  flattenPivotTree,
  pivotAggregate as aggregate,
  pivotColumnValues,
  str,
  PIVOT_OTHER,
  type DisplayRow,
  type PivotAgg,
  type PivotNode,
  type PivotRow,
  type PivotSort,
} from './pivotModel'

/** 透视表 / 交叉表：行维度 × 列维度 × 度量，支持层级展开、小计、合计、热力、排序、筛选、拖拽换维。 */

export type { PivotAgg, PivotRow, PivotSort } from './pivotModel'

/** 服务端交叉表结果（与 GET /api/lots/{lot}/pivot 对齐） */
export interface PivotServerData {
  row_dims: string[]
  col_dim: string
  measures: { key: string; label: string; agg: string }[]
  col_values: string[]
  rows: {
    dims: string[]
    cells: Record<string, (number | null)[]>
    total?: (number | null)[]
    kind?: 'group' | 'leaf'
    level?: number
    key?: string
    parentKey?: string | null
  }[]
  total?: number
}
const OTHER = PIVOT_OTHER

export interface PivotMeasure {
  /** 源字段；count 时忽略（按行计数） */
  key: string
  label: string
  agg: PivotAgg
  format?: (v: number) => string
  /** 热力底色 / 单元格内条形 */
  heat?: boolean | 'bar'
  width?: number
  /** 规则色（按顺序命中第一条）：优先于热力；空值不判定 */
  rules?: PivotRule[]
}

export interface PivotRule {
  when: (v: number) => boolean
  tone: 'ok' | 'warn' | 'bad'
  hint?: string
}

function format(v: number | null, measure: PivotMeasure): string {
  if (v == null) return '—'
  return measure.format ? measure.format(v) : v.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

interface ValueColumn {
  key: string
  label: string
  group: string
  measure: PivotMeasure
  colValue: string | null
}

export function PivotTable({
  rows,
  rowDims: rawRowDims,
  rowLabels = {},
  colDim: rawColDim,
  colLabel,
  measures,
  maxCols = 36,
  searchable = true,
  dense = false,
  maxHeight = 420,
  exportName,
  empty = '无数据',
  totalLabel = '合计',
  onRowClick,
  defaultCollapsed = false,
  subtotals = true,
  mode = 'client',
  serverData,
  stateKey,
}: {
  rows: PivotRow[]
  /** 行维度，按层级从粗到细 */
  rowDims: string[]
  rowLabels?: Record<string, string>
  /** 列维度；不传则只展示度量 */
  colDim?: string | null
  colLabel?: string
  measures: PivotMeasure[]
  /** 列维度超过上限时，其余合并为「其他」 */
  maxCols?: number
  searchable?: boolean
  dense?: boolean
  maxHeight?: number | string
  exportName?: string
  empty?: string
  totalLabel?: string
  onRowClick?: (rows: PivotRow[], path: string[]) => void
  defaultCollapsed?: boolean
  /** 组行是否显示小计值（false = 只显示组标签与行数） */
  subtotals?: boolean
  /** server：使用 serverData（服务端聚合结果，扁平矩阵，不展开/不小计） */
  mode?: 'client' | 'server'
  /** 服务端交叉表结果（mode=server 时必填） */
  serverData?: PivotServerData | null
  /** localStorage 键：持久化搜索词与展开/收起状态 */
  stateKey?: string
}) {
  const persisted = useMemo(() => {
    if (!stateKey || typeof window === 'undefined') return null
    try {
      const raw = window.localStorage.getItem(`ym.pivot.${stateKey}`)
      return raw
        ? (JSON.parse(raw) as {
            query?: string
            collapsed?: string[]
            filters?: Record<string, string[]>
            sort?: PivotSort
            dimsOrder?: string[]
            colDim?: string | null
          })
        : null
    } catch {
      return null
    }
  }, [stateKey])
  const [query, setQuery] = useState(() => persisted?.query ?? '')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(persisted?.collapsed ?? []))
  const [dims, setDims] = useState<Record<string, string[]>>(() => persisted?.filters ?? {})
  const [sort, setSort] = useState<PivotSort>(() => persisted?.sort ?? { by: 'label', dir: 'asc' })
  const [dimOrder, setDimOrder] = useState<string[]>(() => persisted?.dimsOrder ?? rawRowDims)
  const [dropDim, setDropDim] = useState<string | null>(null)
  const [serverCollapsed, setServerCollapsed] = useState<Set<string>>(() => new Set())
  const [colKey, setColKey] = useState<string | null>(() => (persisted?.colDim !== undefined ? persisted.colDim : rawColDim ?? null))
  const [colDrop, setColDrop] = useState(false)
  /** 列维（可把行维拖到工具栏的「列维」上换过去） */
  const colDim = colKey
  const dragDimRef = useRef<string | null>(null)
  const dragJustEndedRef = useRef(false)
  const initializedRef = useRef(false)

  /** 行维度顺序（拖拽换维；新维度自动追加末尾；已拖到列维的维度不再作为行维） */
  const rowDims = useMemo(() => {
    const out = dimOrder.filter((d) => rawRowDims.includes(d) && d !== colKey)
    for (const d of rawRowDims) if (d !== colKey && !out.includes(d)) out.push(d)
    return out
  }, [dimOrder, rawRowDims, colKey])

  useEffect(() => {
    if (!stateKey) return
    try {
      window.localStorage.setItem(
        `ym.pivot.${stateKey}`,
        JSON.stringify({ query, collapsed: [...collapsed], filters: dims, sort, dimsOrder: rowDims, colDim: colKey }),
      )
    } catch {
      /* 隐私模式 / 配额不足时静默 */
    }
  }, [stateKey, query, collapsed, dims, sort, rowDims, colKey])

  /** 维度筛选（行维 + 列维，枚举多选）；空数组 = 不筛 */
  const dimKeys = useMemo(() => [...rowDims, ...(colDim && !rowDims.includes(colDim) ? [colDim] : [])], [rowDims, colDim])
  const activeDimFilters = useMemo(
    () => dimKeys.filter((k) => (dims[k]?.length ?? 0) > 0),
    [dimKeys, dims],
  )
  const dimOptions = useMemo(() => {
    const out: Record<string, string[]> = {}
    for (const k of dimKeys) {
      const seen = new Set<string>()
      for (const r of rows) seen.add(str(r[k]))
      out[k] = [...seen].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
    }
    return out
  }, [dimKeys, rows])

  const baseRows = useMemo(() => {
    if (!activeDimFilters.length) return rows
    return rows.filter((r) => activeDimFilters.every((k) => dims[k].includes(str(r[k]))))
  }, [rows, activeDimFilters, dims])

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return baseRows
    return baseRows.filter((r) => Object.values(r).some((v) => (typeof v === 'string' || typeof v === 'number') && String(v).toLowerCase().includes(q)))
  }, [baseRows, query])

  const { shown: shownColValues, other: overflowCols, hasOther } = useMemo(
    () => pivotColumnValues(filteredRows, colDim, maxCols),
    [filteredRows, colDim, maxCols],
  )

  const displayCols = useMemo<ValueColumn[]>(() => {
    if (!colDim) {
      return measures.map((m) => ({ key: m.key, label: m.label, group: '', measure: m, colValue: null }))
    }
    const out: ValueColumn[] = []
    for (const cv of [...shownColValues, ...(hasOther ? [OTHER] : [])]) {
      for (const m of measures) {
        out.push({
          key: `${m.key}|${cv ?? ''}`,
          label: m.label,
          group: cv === OTHER ? '其他' : cv ?? '—',
          measure: m,
          colValue: cv,
        })
      }
    }
    return out
  }, [colDim, measures, shownColValues, hasOther])

  const tree = useMemo(() => buildPivotTree(filteredRows, rowDims, sort, measures), [filteredRows, rowDims, sort, measures])

  const allGroupKeys = useMemo(() => collapsibleKeys(tree, rowDims.length), [tree, rowDims.length])

  useEffect(() => {
    if (!defaultCollapsed || initializedRef.current || !allGroupKeys.length) return
    initializedRef.current = true
    setCollapsed(new Set(allGroupKeys.filter((_, i) => i < allGroupKeys.length - 1)))
  }, [defaultCollapsed, allGroupKeys])

  const collapsedSet = collapsed

  const displayRows = useMemo<DisplayRow[]>(() => flattenPivotTree(tree, collapsedSet), [tree, collapsedSet])

  const valueOfCell = (row: DisplayRow, col: ValueColumn): number | null => {
    let source = row.rows
    if (colDim && col.colValue === OTHER) source = source.filter((r) => overflowCols.has(str(r[colDim])))
    else if (colDim && col.colValue != null) source = source.filter((r) => str(r[colDim]) === col.colValue)
    return aggregate(source, col.measure)
  }

  const valuesByRow = useMemo(() => {
    const map = new Map<string, (number | null)[]>()
    for (const row of displayRows) map.set(row.key, displayCols.map((c) => valueOfCell(row, c)))
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayRows, displayCols, overflowCols, colDim])

  const heatRanges = useMemo(() => {
    const out: Record<string, { min: number; max: number }> = {}
    displayCols.forEach((c, ci) => {
      if (!c.measure.heat) return
      let min = Infinity
      let max = -Infinity
      for (const row of displayRows) {
        const v = valuesByRow.get(row.key)?.[ci]
        if (v == null || !Number.isFinite(v)) continue
        if (v < min) min = v
        if (v > max) max = v
      }
      if (min <= max) out[c.key] = { min, max }
    })
    return out
  }, [displayCols, displayRows, valuesByRow])

  /** 规则色：顺序命中第一条；空值不判定 */
  const ruleOf = (v: number | null, m: PivotMeasure): PivotRule | undefined => {
    if (v == null || !m.rules?.length) return undefined
    return m.rules.find((r) => {
      try {
        return r.when(v)
      } catch {
        return false
      }
    })
  }

  const toggle = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const expandAll = () => setCollapsed(new Set())
  const collapseAll = () => setCollapsed(new Set(allGroupKeys))

  const moveDimToCol = (dim: string) => {
    if (!dim || rowDims.length <= 1) return
    setDimOrder((prev) => prev.filter((d) => d !== dim))
    setColKey(dim)
    setColDrop(false)
  }

  const moveDim = (from: string, to: string) => {
    const keys = [...rowDims]
    const a = keys.indexOf(from)
    const b = keys.indexOf(to)
    if (a < 0 || b < 0 || a === b) return
    keys.splice(b, 0, keys.splice(a, 1)[0])
    setDimOrder(keys)
  }

  const dimDragProps = (d: string) =>
    rowDims.length > 1
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            dragDimRef.current = d
            e.dataTransfer.effectAllowed = 'move'
            try { e.dataTransfer.setData('text/plain', d) } catch { /* 浏览器限制 */ }
          },
          onDragOver: (e: React.DragEvent) => {
            if (!dragDimRef.current || dragDimRef.current === d) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (dropDim !== d) setDropDim(d)
          },
          onDragLeave: () => setDropDim((k) => (k === d ? null : k)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault()
            const from = dragDimRef.current
            dragDimRef.current = null
            setDropDim(null)
            if (from) moveDim(from, d)
          },
          onDragEnd: () => {
            dragDimRef.current = null
            setDropDim(null)
            dragJustEndedRef.current = true
            window.setTimeout(() => { dragJustEndedRef.current = false }, 0)
          },
        }
      : {}

  const toggleLabelSort = () => {
    setSort((prev) =>
      prev.by === 'label' && prev.dir === 'asc' ? { by: 'label', dir: 'desc' } : { by: 'label', dir: 'asc' },
    )
  }
  const toggleMeasureSort = (key: string) => {
    setSort((prev) => {
      if (prev.by === 'measure' && prev.key === key) {
        return prev.dir === 'asc' ? { by: 'measure', key, dir: 'desc' } : { by: 'label', dir: 'asc' }
      }
      return { by: 'measure', key, dir: 'asc' }
    })
  }
  const arrow = (active: boolean) => (active ? (sort.dir === 'asc' ? '↑' : '↓') : '')
  const sortedByLabel = sort.by === 'label'
  const sortKey = sort.by === 'measure' ? sort.key : null

  const exportCsv = () => {
    const head = [
      ...rowDims.map((d) => rowLabels[d] ?? d),
      ...displayCols.map((c) => (colDim ? `${c.group} · ${c.label}` : c.label)),
    ]
    const lines: (string | number | null | undefined)[][] = [head]
    const walk = (nodes: PivotNode[], level: number) => {
      for (const n of nodes) {
        const dims = rowDims.map((_, i) => (i <= level ? n.path[i] ?? '' : ''))
        const values = displayCols.map((c) => format(valueOfCell({ kind: 'leaf', level, path: n.path, label: n.label, rows: n.rows, key: n.path.join('\u0001') }, c), c.measure))
        lines.push([...dims, ...values])
        if (n.children.length) walk(n.children, level + 1)
      }
    }
    walk(tree, 0)
    const totals = displayCols.map((c) => format(valueOfCell({ kind: 'leaf', level: 0, path: [], label: totalLabel, rows: filteredRows, key: '__total__' }, c), c.measure))
    const measureTotals = colDim ? measures.map((m) => format(aggregate(filteredRows, m), m)) : []
    lines.push([totalLabel, ...rowDims.slice(1).map(() => ''), ...totals, ...measureTotals])
    downloadCsv(exportName ?? 'pivot.csv', head, lines.slice(1))
  }

  const colSpan = rowDims.length
  const showTwoHeaderRows = !!colDim && measures.length > 0
  const headerGroups = useMemo(() => {
    if (!colDim) return []
    const out: { label: string; span: number }[] = []
    for (const cv of [...shownColValues, ...(hasOther ? [OTHER] : [])]) {
      out.push({ label: cv === OTHER ? '其他' : cv ?? '—', span: measures.length })
    }
    return out
  }, [colDim, shownColValues, hasOther, measures.length])

  if (mode === 'server' && serverData) {
    const dims = serverData.row_dims
    const cols = serverData.col_values
    const ms = serverData.measures
    const sv = (v: number | null | undefined, _label: string) => (v == null ? '—' : v.toLocaleString('zh-CN', { maximumFractionDigits: 4 }))
    const rowKeyOf = (r: PivotServerData['rows'][number], ri: number) => r.key ?? `${r.dims.join('|')}-${ri}`
    const parentOf = new Map<string, string | null>()
    serverData.rows.forEach((r, ri) => parentOf.set(rowKeyOf(r, ri), r.parentKey ?? null))
    const visibleRows = serverData.rows
      .map((r, ri) => ({ r, ri }))
      .filter(({ r, ri }) => {
        let p = r.parentKey ?? parentOf.get(rowKeyOf(r, ri)) ?? null
        while (p) {
          if (serverCollapsed.has(p)) return false
          p = parentOf.get(p) ?? null
        }
        return true
      })
    const groupKeys = serverData.rows.filter((r) => r.kind === 'group').map((r, ri) => r.key ?? `g${ri}`)
    const hasGroups = groupKeys.length > 0
    const toggleServerGroup = (key: string) => setServerCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    return (
      <div className="cf-pivot-wrap">
        {hasGroups ? (
          <div className="cf-table-tools cf-pivot-tools">
            <span className="cf-table-count">服务端层级 · {groupKeys.length} 组 · 组行即小计</span>
            <span style={{ marginLeft: 'auto' }} />
            <button type="button" className="cf-btn" onClick={() => setServerCollapsed(new Set())}>展开全部</button>
            <button type="button" className="cf-btn" onClick={() => setServerCollapsed(new Set(groupKeys))}>收起全部</button>
          </div>
        ) : null}
        <div className="cf-pivot-scroll" style={{ maxHeight: typeof maxHeight === 'number' ? `${maxHeight}px` : maxHeight }}>
          <table className="tbl cf-pivot-table">
            <thead className="sticky">
              <tr>
                {dims.map((d) => (
                  <th key={d} rowSpan={2} className="cf-pivot-dim">{rowLabels[d] ?? d}</th>
                ))}
                {cols.map((c) => (
                  <th key={c} colSpan={ms.length} className="cf-pivot-group-head">{c}</th>
                ))}
                <th colSpan={ms.length} className="cf-pivot-total-head">合计</th>
              </tr>
              <tr>
                {cols.flatMap((c) => ms.map((m) => (
                  <th key={`${c}|${m.key}`} className="cf-pivot-measure-head">{m.label}</th>
                )))}
                {ms.map((m) => (
                  <th key={`total|${m.key}`} className="cf-pivot-measure-head">{m.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ r, ri }) => {
                const rk = rowKeyOf(r, ri)
                const isGroup = r.kind === 'group'
                const level = r.level ?? 0
                const totals = r.total ?? ms.map((_, mi) => {
                  let sum = 0
                  let any = false
                  for (const c of cols) {
                    const v = r.cells[c]?.[mi]
                    if (typeof v === 'number') { sum += v; any = true }
                  }
                  return any ? sum : null
                })
                return (
                  <tr key={`${rk}-${ri}`} className={isGroup ? 'cf-pivot-group' : 'cf-pivot-leaf'}>
                    {r.dims.map((v, di) => (
                      <td key={di} className={di === 0 ? 'cf-pivot-dim' : undefined} style={di === 0 && level > 0 ? { paddingLeft: 6 + level * 14 } : undefined}>
                        {di === 0 && isGroup ? (
                          <button
                            type="button"
                            className="cf-pivot-toggle"
                            onClick={() => toggleServerGroup(rk)}
                            aria-label={serverCollapsed.has(rk) ? '展开' : '收起'}
                          >
                            {serverCollapsed.has(rk) ? '▸' : '▾'}
                          </button>
                        ) : null}
                        {v}
                      </td>
                    ))}
                    {cols.flatMap((c) => ms.map((m, mi) => (
                      <td key={`${c}|${m.key}`} className="r">{sv(r.cells[c]?.[mi], m.label)}</td>
                    )))}
                    {totals.map((v, mi) => (
                      <td key={`t|${ms[mi].key}`} className="r cf-pivot-total-cell">{sv(v, ms[mi].label)}</td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div className="cf-pivot-note">
          服务端聚合 · 行：{dims.map((d) => rowLabels[d] ?? d).join(' → ')} · 列：{colLabel ?? serverData.col_dim} ·
          共 {serverData.total ?? serverData.rows.length} 行{hasGroups ? '（组行可展开/收起，值为该组小计）' : ''}
        </div>
      </div>
    )
  }

  if (!rows.length) return <div className="cf-empty">{empty}</div>

  return (
    <div className={`cf-pivot-wrap${dense ? ' dense' : ''}`}>
      <div className="cf-table-tools cf-pivot-tools">
        {searchable ? (
          <input
            className="cf-table-search"
            type="search"
            value={query}
            placeholder="搜索透视数据…"
            onChange={(e) => setQuery(e.target.value)}
          />
        ) : null}
        <span className="cf-table-count">
          {filteredRows.length.toLocaleString()} 行 · {displayRows.length} 组
        </span>
        <span style={{ marginLeft: 'auto' }} />
        <span
          className={`cf-btn${colDrop ? ' on' : ''}`}
          title="把行维表头拖到这里 → 变成列维"
          onDragOver={(e) => { if (dragDimRef.current) { e.preventDefault(); setColDrop(true) } }}
          onDragLeave={() => setColDrop(false)}
          onDrop={(e) => {
            e.preventDefault()
            const from = dragDimRef.current
            dragDimRef.current = null
            if (from) moveDimToCol(from)
          }}
        >
          列维：{colDim ? rowLabels[colDim] ?? colDim : '无'}
        </span>
        {dimKeys.length ? (
          <details className="cf-col-picker cf-filter-picker">
            <summary className={`cf-btn${activeDimFilters.length ? ' on' : ''}`}>
              筛选{activeDimFilters.length ? ` ${activeDimFilters.length}` : ''}
            </summary>
            <div className="cf-col-menu cf-filter-menu">
              {dimKeys.map((k) => {
                const opts = dimOptions[k] ?? []
                const picked = dims[k] ?? []
                return (
                  <div className="cf-filter-i" key={k}>
                    <div className="cf-filter-l">{rowLabels[k] ?? k}</div>
                    <div className="cf-filter-enum-list">
                      {opts.map((o) => (
                        <label key={o}>
                          <input
                            type="checkbox"
                            checked={picked.includes(o)}
                            onChange={(e) => {
                              const next = new Set(picked)
                              if (e.target.checked) next.add(o)
                              else next.delete(o)
                              setDims((prev) => ({ ...prev, [k]: [...next] }))
                            }}
                          />
                          <span>{o}</span>
                        </label>
                      ))}
                    </div>
                    <div className="cf-filter-enum-acts">
                      <button type="button" className="cf-btn" onClick={() => setDims((prev) => ({ ...prev, [k]: opts }))}>全选</button>
                      <button
                        type="button"
                        className="cf-btn"
                        onClick={() => setDims((prev) => {
                          const next = { ...prev }
                          delete next[k]
                          return next
                        })}
                      >
                        清空
                      </button>
                    </div>
                  </div>
                )
              })}
              {activeDimFilters.length ? (
                <button type="button" className="cf-btn" onClick={() => setDims({})}>清除全部筛选</button>
              ) : null}
            </div>
          </details>
        ) : null}
        <button
          type="button"
          className="cf-btn"
          onClick={() => {
            setDims({})
            setQuery('')
            setSort({ by: 'label', dir: 'asc' })
            setCollapsed(new Set())
            setColKey(rawColDim ?? null)
          }}
          title="清除筛选 / 搜索 / 排序 / 收起状态"
        >
          重置
        </button>
        <button type="button" className="cf-btn" onClick={expandAll}>展开全部</button>
        <button type="button" className="cf-btn" onClick={collapseAll}>收起全部</button>
        {exportName ? <button type="button" className="cf-btn" onClick={exportCsv}>导出 CSV</button> : null}
      </div>
      <div className="cf-pivot-scroll" style={{ maxHeight: typeof maxHeight === 'number' ? `${maxHeight}px` : maxHeight }}>
        <table className="tbl cf-pivot-table">
          <colgroup>
            {rowDims.map((d) => <col key={d} style={{ width: 136 }} />)}
            {displayCols.map((c) => <col key={c.key} style={{ width: c.measure.width ?? 92 }} />)}
          </colgroup>
          <thead className="sticky">
            {showTwoHeaderRows ? (
              <>
                <tr>
                  {rowDims.map((d, di) => (
                    <th
                      key={d}
                      rowSpan={2}
                      className={`${d === rowDims[0] ? 'cf-pivot-dim ' : ''}cf-pivot-dim-x sortable${sortedByLabel ? ' sorted' : ''}${dropDim === d ? ' cf-drop' : ''}${rowDims.length > 1 ? ' cf-th-drag' : ''}`}
                      style={{ left: di * 136, ...(di === rowDims.length - 1 ? { boxShadow: '2px 0 0 var(--divider)' } : null) }}
                      onClick={() => { if (!dragJustEndedRef.current) toggleLabelSort() }}
                      title={rowDims.length > 1 ? '点击按行标签排序 · 拖拽可调整维度顺序' : '点击按行标签排序'}
                      {...dimDragProps(d)}
                      aria-sort={sortedByLabel ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    >
                      {rowLabels[d] ?? d}
                      {di === 0 ? <span className="cf-sort">{arrow(sortedByLabel)}</span> : null}
                    </th>
                  ))}
                  {headerGroups.map((g) => (
                    <th key={g.label} colSpan={g.span} className="cf-pivot-group-head">{g.label}</th>
                  ))}
                  <th colSpan={measures.length} className="cf-pivot-total-head">合计</th>
                </tr>
                <tr>
                  {[...shownColValues, ...(hasOther ? [OTHER] : [])].flatMap((cv, cvi) =>
                    measures.map((m) => (
                      <th
                        key={`${cv ?? ''}|${m.key}`}
                        className={`cf-pivot-measure-head sortable${sortKey === m.key ? ' sorted' : ''}`}
                        onClick={() => toggleMeasureSort(m.key)}
                        title="点击按该度量排序"
                      >
                        {m.label}
                        {cvi === 0 && sortKey === m.key ? <span className="cf-sort">{arrow(true)}</span> : null}
                      </th>
                    )),
                  )}
                  {measures.map((m) => (
                    <th
                      key={`total|${m.key}`}
                      className={`cf-pivot-measure-head sortable${sortKey === m.key ? ' sorted' : ''}`}
                      onClick={() => toggleMeasureSort(m.key)}
                      title="点击按该度量排序"
                    >
                      {m.label}
                    </th>
                  ))}
                </tr>
              </>
            ) : (
              <tr>
                {rowDims.map((d, di) => (
                  <th
                    key={d}
                    className={`${d === rowDims[0] ? 'cf-pivot-dim ' : ''}cf-pivot-dim-x sortable${sortedByLabel ? ' sorted' : ''}${dropDim === d ? ' cf-drop' : ''}${rowDims.length > 1 ? ' cf-th-drag' : ''}`}
                    style={{ left: di * 136, ...(di === rowDims.length - 1 ? { boxShadow: '2px 0 0 var(--divider)' } : null) }}
                    onClick={() => { if (!dragJustEndedRef.current) toggleLabelSort() }}
                    title={rowDims.length > 1 ? '点击排序 · 拖拽调整维度顺序' : '点击按行标签排序'}
                    aria-sort={sortedByLabel ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    {...dimDragProps(d)}
                  >
                    {rowLabels[d] ?? d}
                    {di === 0 ? <span className="cf-sort">{arrow(sortedByLabel)}</span> : null}
                  </th>
                ))}
                {displayCols.map((c) => (
                  <th
                    key={c.key}
                    className={`sortable${sortKey === c.measure.key ? ' sorted' : ''}`}
                    onClick={() => toggleMeasureSort(c.measure.key)}
                    title="点击按该度量排序"
                  >
                    {c.label}
                    {sortKey === c.measure.key ? <span className="cf-sort">{arrow(true)}</span> : null}
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {!displayRows.length ? (
              <tr>
                <td colSpan={colSpan + displayCols.length + (colDim ? measures.length : 0)} className="cf-table-empty">
                  无匹配数据
                </td>
              </tr>
            ) : null}
            {displayRows.map((row) => {
              const values = valuesByRow.get(row.key) ?? []
              const totalValues = colDim ? measures.map((m) => aggregate(row.rows, m)) : []
              return (
                <tr
                  key={row.key}
                  className={row.kind === 'group' ? 'cf-pivot-group' : 'cf-pivot-leaf'}
                  onClick={onRowClick ? () => onRowClick(row.rows, row.path) : undefined}
                  style={onRowClick ? { cursor: 'pointer' } : undefined}
                >
                  {rowDims.map((d, i) => {
                    const isDimCell = row.kind === 'group' ? i === row.level : true
                    return (
                      <td
                        key={d}
                        className={d === rowDims[0] ? 'cf-pivot-dim cf-pivot-dim-x' : 'cf-pivot-dim-x'}
                        style={{
                          left: i * 136,
                          ...(i === 0 ? { paddingLeft: 6 + row.level * 14 } : null),
                          ...(i === rowDims.length - 1 ? { boxShadow: '2px 0 0 var(--divider)' } : null),
                        }}
                      >
                        {isDimCell ? (
                          <>
                            {row.kind === 'group' && i === row.level ? (
                              <button
                                type="button"
                                className="cf-pivot-toggle"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggle(row.key)
                                }}
                                aria-label={collapsedSet.has(row.key) ? '展开' : '收起'}
                              >
                                {collapsedSet.has(row.key) ? '▸' : '▾'}
                              </button>
                            ) : null}
                            {row.kind === 'group' && i === row.level ? row.label : str(row.rows[0]?.[d])}
                          </>
                        ) : null}
                      </td>
                    )
                  })}
                  {values.map((v, ci) => {
                    const c = displayCols[ci]
                    const range = heatRanges[c.key]
                    const rule = ruleOf(v, c.measure)
                    return (
                      <td
                        key={c.key}
                        className="r"
                        style={rule ? { background: `var(--tone-${rule.tone}-weak)` } : heatStyle(v, range, c.measure.heat)}
                        title={rule?.hint}
                      >
                        {row.kind === 'group' && !subtotals ? '' : format(v, c.measure)}
                      </td>
                    )
                  })}
                  {totalValues.map((v, mi) => {
                    const rule = ruleOf(v, measures[mi])
                    return (
                      <td
                        key={`t|${measures[mi].key}`}
                        className="r cf-pivot-total-cell"
                        style={rule ? { background: `var(--tone-${rule.tone}-weak)` } : undefined}
                        title={rule?.hint}
                      >
                        {row.kind === 'group' && !subtotals ? '' : format(v, measures[mi])}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
          {filteredRows.length ? <tfoot>
            <tr className="cf-pivot-total">
              <td colSpan={colSpan} className="cf-pivot-dim">
                {totalLabel}
              </td>
              {displayCols.map((c) => (
                <td key={c.key} className="r">{format(valueOfCell({ kind: 'leaf', level: 0, path: [], label: totalLabel, rows: filteredRows, key: '__total__' }, c), c.measure)}</td>
              ))}
              {colDim ? measures.map((m) => (
                <td key={`t|${m.key}`} className="r">{format(aggregate(filteredRows, m), m)}</td>
              )) : null}
            </tr>
          </tfoot> : null}
        </table>
      </div>
      <div className="cf-pivot-note">
        行：{rowDims.map((d) => rowLabels[d] ?? d).join(' → ')}
        {colDim ? ` · 列：${colLabel ?? colDim}${hasOther ? `（前 ${maxCols} 项 + 其他）` : ''}` : ''}
        {' · '}点击组行前的 ▸/▾ 展开或收起；组行值即该组小计。
      </div>
    </div>
  )
}

function heatStyle(v: number | null, range: { min: number; max: number } | undefined, mode: boolean | 'bar' | undefined): CSSProperties | undefined {
  if (v == null || !range || !mode) return undefined
  const t = range.max === range.min ? 0.5 : (v - range.min) / (range.max - range.min)
  if (mode === 'bar') {
    const pct = Math.round(t * 100)
    return { background: `linear-gradient(to right, rgba(1,77,178,.16) ${pct}%, transparent ${pct}%)` }
  }
  return { background: `rgba(1,77,178,${(0.04 + t * 0.26).toFixed(3)})` }
}
