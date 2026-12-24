import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode, UIEvent as ReactUIEvent } from 'react'
import { openContextMenu, type ContextMenuItem } from '../ContextMenu'
import { computeVirtualWindow, nativeTopFromVirtual, virtualTopFromNative } from './virtualScroll'
import { copyText } from '../utils/clipboard'
import { compileExpression, evalCompiled, ExprError } from './tableExpr'
import { downloadCsv } from '../utils/csv'
import { downloadXlsx } from '../utils/xlsx'
import { XIcon } from '../../components/Icons'
import {
  defaultFormat,
  filterItems,
  isFilterActive,
  numberFilterLabel,
  sortItems,
  type ColFilter,
  type FilterKey,
  type NumberFilterOp,
  type SortKey,
  type SortSpec,
} from './tableModel'

export type { ColFilter, NumberFilterOp, SortSpec } from './tableModel'

export type TableAggregate = 'sum' | 'avg' | 'min' | 'max' | 'count'

export interface TableColumn {
  key: string
  label: string
  align?: 'r'
  /** 可选的排序列值；不传时用 row[key] / compute / text 的 string/number 值 */
  sortValue?: (row: TableRow) => string | number | null | undefined
  /** 自定义比较器（优先级最高，返回负数/0/正数；内部再乘升/降序） */
  compare?: (a: TableRow, b: TableRow) => number
  /** 域内顺序：不在列表内的值排在已知值之后（如 Bin1/Bin2/Good/Fail、工艺流程阶段） */
  sortOrder?: (string | number)[]
  /** 关闭单列排序 */
  sortable?: boolean
  /** 列宽（px），用于需要稳定布局的明细表 */
  width?: number
  /** 初始隐藏；配合 columnPicker 使用 */
  hidden?: boolean
  /** 冻结在左侧（仅支持连续的前导列，建议同时给 width） */
  sticky?: boolean
  /** 条件格式：热力底色 / 单元格内条形 */
  heat?: boolean | 'bar'
  /** 热力值域；不传时按当前筛选集 min/max（跨表可比时显式给，如 [0, 100]） */
  heatDomain?: [number, number]
  /** 热力类型：顺序色（默认）/ 发散色（负=红、正=蓝，Δ 类列用） */
  heatKind?: 'seq' | 'diverging'
  /** 自定义单元格渲染；index 为原始行序号 */
  render?: (row: TableRow, index: number) => ReactNode
  /** 计算列：不落数据但可排序 / 搜索 / 导出 / 汇总 */
  compute?: (row: TableRow) => string | number | null | undefined
  /** 搜索 / 导出取文本；默认取 compute / 标量值 */
  text?: (row: TableRow) => string | number | null | undefined
  /** 汇总行聚合方式；传入后自动显示汇总行 */
  summary?: TableAggregate
  /** 数值格式化（仅默认渲染且值为 number 时生效） */
  format?: (v: number) => string
  /** 表头提示 */
  hint?: string
  /** 列级筛选：文本包含 / 数值（算子 + 区间）/ 枚举多选（工具栏「筛选」面板） */
  filter?: 'text' | 'number' | 'enum'
  /** 可编辑列（需同时给 DataTable 的 editable + onCellEdit；双击单元格编辑） */
  editable?: boolean
  /** 编辑值解析（默认：原值是数字则转数字，否则字符串） */
  parse?: (text: string) => string | number | null
  /** 条件格式规则（按顺序命中第一条）：判定色，优先于热力 */
  rules?: CellRule[]
}

export interface CellRule {
  when: (v: string | number) => boolean
  tone: 'ok' | 'warn' | 'bad'
  /** 单元格 tooltip 追加说明（如「超规格」） */
  hint?: string
}

export type TableRow = Record<string, ReactNode>

/** 单元格扩展上下文：SheetTable 等外层编辑组件用它挂选区 / 编辑框，不用改 DataTable 内部状态 */
export interface TableCellContext {
  row: TableRow
  column: TableColumn
  rowIndex: number
  rowKey: string
  rowPos: number
  colIndex: number
  text: string
  title?: string
}

export interface TableCellExtraProps {
  className?: string
  style?: CSSProperties
  title?: string
  onPointerDown?: (e: ReactPointerEvent<HTMLTableCellElement>) => void
  onPointerEnter?: (e: ReactPointerEvent<HTMLTableCellElement>) => void
  onDoubleClick?: (e: ReactMouseEvent<HTMLTableCellElement>) => void
  onClick?: (e: ReactMouseEvent<HTMLTableCellElement>) => void
  'data-rk'?: string
  'data-ck'?: string
}

/** 视图快照：排序 / 过滤 / 列显隐之后的真实行序与可见列（供外层做选区、键盘、复制粘贴） */
export interface TableViewSnapshot {
  rows: { key: string; row: TableRow; index: number }[]
  columns: TableColumn[]
  page: number
  pageSize: number
  total: number
}

/** 表格视图状态（供 onStateChange 同步到页面 / 分享链接 / AI 上下文）。 */
export interface TableState {
  sorts: SortSpec[]
  filters: Record<string, ColFilter>
  hiddenKeys: string[]
  widths: Record<string, number>
  order: string[] | null
  query: string
}

interface PersistedTableState {
  sorts?: SortSpec[]
  hiddenKeys?: string[]
  widths?: Record<string, number>
  order?: string[]
  filters?: Record<string, ColFilter>
  expressions?: TableExprDef[]
  groupBy?: string
  collapsedGroups?: string[]
}

/** 计算列定义（运行时声明式表达式） */
export interface TableExprDef {
  id: string
  label: string
  expr: string
}

function readPersisted(stateKey?: string): PersistedTableState | null {
  if (!stateKey || typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(`ym.table.${stateKey}`)
    return raw ? (JSON.parse(raw) as PersistedTableState) : null
  } catch {
    return null
  }
}

export function valueOf(row: TableRow, col: TableColumn): string | number | null | undefined {
  if (col.sortValue) return col.sortValue(row)
  if (col.compute) return col.compute(row)
  // 原始标量优先于 text：text 可能为了导出加了 % / 千分位，不能参与数值排序与汇总。
  const v = row[col.key]
  if (typeof v === 'string' || typeof v === 'number') return v
  if (col.text) return col.text(row)
  return null
}

export function textOf(row: TableRow, col: TableColumn): string {
  if (col.text) {
    const v = col.text(row)
    return v == null ? '' : String(v)
  }
  if (col.compute) {
    const v = col.compute(row)
    return v == null ? '' : String(v)
  }
  const v = row[col.key]
  if (typeof v === 'string' || typeof v === 'number') return String(v)
  return ''
}

/** 标准表格视图：排序 · 分页 · CSV 导出 · 标记行 · 行点击。
 *  作为图表的替代呈现（Bin 明细 / 趋势明细 / 统计明细 / DoD）。
 *
 *  Spotfire 式分析网格（可选能力，全部向后兼容）：
 *  - 多列排序（Shift + 点表头）· 公式化排序优先级
 *  - 全局搜索 · 列显示/隐藏 · 拖拽列宽 · 左侧冻结列
 *  - 行选择（Shift 连选）+ 已选统计 + 复制（TSV）
 *  - 条件格式（热力底色 / 单元格条形）· 汇总行（sum/avg/min/max/count）
 */
export function DataTable({
  columns,
  rows,
  onRowClick,
  marks = [],
  empty = '无数据',
  markKey,
  sortable = true,
  pageSize = 0,
  pageSizeOptions,
  onPageSizeChange,
  busy = false,
  exportName,
  dense = false,
  stickyHeader = true,
  rowKey,
  selectable = false,
  selected,
  onSelectionChange,
  searchable = false,
  columnPicker = false,
  resizable = false,
  showSummary,
  summaryLabel = '合计',
  maxHeight,
  defaultSort,
  copyable = false,
  noMatch = '无匹配行',
  virtual = false,
  rowHeight = 28,
  overscan = 6,
  stateKey,
  exportUrl,
  reorderable = false,
  enableExpressions = false,
  groupBy,
  groupable = false,
  editable = false,
  onCellEdit,
  nullsLast = true,
  onStateChange,
  loading = false,
  error,
  mode = 'client',
  totalRows,
  onQueryChange,
  renderCell,
  getCellProps,
  onViewChange,
  rowMenuExtra,
}: {
  columns: TableColumn[]
  rows: TableRow[]
  onRowClick?: (row: TableRow, index: number) => void
  marks?: string[]
  empty?: string
  markKey?: string
  /** 是否允许点表头排序（默认开启；无 sortValue/原始标量时自动跳过） */
  sortable?: boolean
  /** >0 时分页；默认 0 = 不分页 */
  pageSize?: number
  /** server 模式：可选每页行数（传入后 footer 显示选择器） */
  pageSizeOptions?: number[]
  /** server 模式：切换每页行数（父级更新 pageSize 并重新拉取） */
  onPageSizeChange?: (pageSize: number) => void
  /** 后台刷新中（保留旧页行，不闪空态） */
  busy?: boolean
  /** 传入文件名时显示「导出 CSV」 */
  exportName?: string
  dense?: boolean
  stickyHeader?: boolean
  /** 稳定行主键（选择状态跨排序/分页保持）；默认用原始行序号 */
  rowKey?: (row: TableRow, index: number) => string | number
  /** 显示行选择列 */
  selectable?: boolean
  /** 受控选择（rowKey 字符串化后的值） */
  selected?: (string | number)[]
  onSelectionChange?: (keys: string[], rows: TableRow[]) => void
  /** 显示全局搜索框 */
  searchable?: boolean
  /** 显示列选择器（初始隐藏列用 column.hidden） */
  columnPicker?: boolean
  /** 允许拖拽调整列宽（双击分隔条恢复自动宽度） */
  resizable?: boolean
  /** 汇总行；不传时若有列声明 summary 则自动显示 */
  showSummary?: boolean
  summaryLabel?: string
  /** 表格滚动区最大高度；数字为 px */
  maxHeight?: number | string
  /** 初始排序（可多列） */
  defaultSort?: SortSpec | SortSpec[]
  /** 显示复制按钮；有选中行时复制选中，否则复制当前显示行 */
  copyable?: boolean
  /** 搜索无结果时的空态文案 */
  noMatch?: string
  /** 虚拟滚动：只渲染视口附近行，适合 10k+ 明细（与 pageSize 互斥） */
  virtual?: boolean
  /** 虚拟滚动行高（px） */
  rowHeight?: number
  /** 虚拟滚动上下预渲染行数 */
  overscan?: number
  /** localStorage 键：持久化排序 / 列显隐 / 列宽；同时显示「重置视图」 */
  stateKey?: string
  /** 服务端流式 CSV 地址；提供时导出菜单同时给出「当前视图」与「全部结果」 */
  exportUrl?: string
  /** 允许拖拽表头调整列顺序（写入 stateKey 持久化） */
  reorderable?: boolean
  /** 开启「＋计算列」：用声明式表达式新增列（排序 / 搜索 / 导出 / 汇总均可用） */
  enableExpressions?: boolean
  /** 受控分组列；给出时按该列分组（组行可展开/收起） */
  groupBy?: string
  /** 显示「分组」下拉（选择任意列） */
  groupable?: boolean
  /** 开启单元格编辑（配合 column.editable + onCellEdit） */
  editable?: boolean
  /** 提交单元格编辑（页面负责写回/刷新；返回 Promise 时组件等待） */
  onCellEdit?: (row: TableRow, column: TableColumn, value: string | number) => void | Promise<void>
  /** 空值排序位置：true（默认）= 总在最后；false = 升序在前、降序在后 */
  nullsLast?: boolean
  /** 排序 / 筛选 / 列显隐 / 列宽 / 列序 变化时回调（用于同步页面、分享链接、AI 上下文） */
  onStateChange?: (state: TableState) => void
  /** 数据模式：client=全量在前端筛选/排序；server=父级按 onQueryChange 拉当前页 */
  mode?: 'client' | 'server'
  /** server 模式：跨页总行数（用于分页与「x–y / total」） */
  totalRows?: number
  /** server 模式：排序 / 筛选 / 搜索 / 翻页变化时回调（父级据此请求；请用 useCallback 稳定引用） */
  onQueryChange?: (q: {
    sorts: SortSpec[]
    filters: Record<string, ColFilter>
    query: string
    page: number
    pageSize: number
  }) => void
  /** 首次加载中（无数据时显示加载态，而非「无数据」） */
  loading?: boolean
  /** 请求失败提示（显示错误态） */
  error?: string
  /** 扩展：外层自定义单元格内容（返回 undefined 时退回默认渲染） */
  renderCell?: (ctx: TableCellContext) => ReactNode | undefined
  /** 扩展：外层追加单元格属性（选区 class / 指针事件 / data 属性） */
  getCellProps?: (ctx: TableCellContext) => TableCellExtraProps | undefined
  /** 扩展：数据视图变化时回调（排序 / 过滤 / 列显隐 / 翻页后） */
  onViewChange?: (view: TableViewSnapshot) => void
  /** 扩展：右键行菜单追加项（如「编辑」） */
  rowMenuExtra?: (ctx: { row: TableRow; column?: TableColumn; rowIndex: number; itemKey: string }) => ContextMenuItem[]
}) {
  const persisted = useMemo(() => readPersisted(stateKey), [stateKey])
  const defaultSorts = useMemo<SortSpec[]>(
    () => (defaultSort ? (Array.isArray(defaultSort) ? defaultSort : [defaultSort]) : []),
    [defaultSort],
  )
  const [sorts, setSorts] = useState<SortSpec[]>(() => persisted?.sorts ?? defaultSorts)
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const [hiddenKeys, setHiddenKeys] = useState<string[]>(
    () => persisted?.hiddenKeys ?? columns.filter((c) => c.hidden).map((c) => c.key),
  )
  const [widths, setWidths] = useState<Record<string, number>>(() => persisted?.widths ?? {})
  const [order, setOrder] = useState<string[] | null>(() => persisted?.order ?? null)
  const [colFilters, setColFilters] = useState<Record<string, ColFilter>>(() => persisted?.filters ?? {})
  const [exprs, setExprs] = useState<TableExprDef[]>(() => persisted?.expressions ?? [])
  const [groupKey, setGroupKey] = useState<string>(() => (persisted?.groupBy ?? groupBy ?? ''))
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(persisted?.collapsedGroups ?? []))
  const [exprDraft, setExprDraft] = useState({ label: '', expr: '' })
  const [editing, setEditing] = useState<{ key: string; col: string } | null>(null)
  const [draft, setDraft] = useState('')
  const [, setSaving] = useState(false)
  const [exprError, setExprError] = useState<string | null>(null)
  const [dropKey, setDropKey] = useState<string | null>(null)
  const [internalSel, setInternalSel] = useState<Set<string>>(() => new Set())
  const [lastKey, setLastKey] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const [pageJump, setPageJump] = useState('')
  const [measuredH, setMeasuredH] = useState(0)
  const virtualTopRef = useRef(0)
  const resizingRef = useRef(false)
  const dragKeyRef = useRef<string | null>(null)
  const dragJustEndedRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const markset = useMemo(() => new Set(marks), [marks])

  useEffect(() => {
    if (!stateKey) return
    try {
      window.localStorage.setItem(
        `ym.table.${stateKey}`,
        JSON.stringify({
          sorts,
          hiddenKeys,
          widths,
          filters: colFilters,
          expressions: exprs,
          groupBy: groupKey || undefined,
          collapsedGroups: [...collapsedGroups],
          ...(order ? { order } : null),
        } satisfies PersistedTableState),
      )
    } catch {
      /* 隐私模式 / 配额不足时静默 */
    }
  }, [stateKey, sorts, hiddenKeys, widths, order, colFilters, exprs, groupKey, collapsedGroups])

  useEffect(() => {
    onStateChange?.({ sorts, filters: colFilters, hiddenKeys, widths, order, query })
  }, [onStateChange, sorts, colFilters, hiddenKeys, widths, order, query])


  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = 0
    virtualTopRef.current = 0
    setScrollTop(0)
  }, [query, sorts, hiddenKeys, colFilters, order])

  useEffect(() => {
    virtualTopRef.current = scrollTop
  }, [scrollTop])

  const keyOf = (row: TableRow, index: number): string => String(rowKey ? rowKey(row, index) : index)

  /** 列顺序：拖拽后的 order（新列自动追加末尾）→ 原 columns 顺序 */
  const ordered = useMemo(() => {
    if (!order) return columns
    const byKey = new Map(columns.map((c) => [c.key, c]))
    const out = order.map((k) => byKey.get(k)).filter((c): c is TableColumn => !!c)
    for (const c of columns) if (!order.includes(c.key)) out.push(c)
    return out
  }, [columns, order])

  /** 编译计算列（错误只在编辑面板提示，不阻塞其它列） */
  const compiledExprs = useMemo(
    () =>
      exprs.map((e) => {
        try {
          return { ...e, compiled: compileExpression(e.expr), error: null as string | null }
        } catch (err) {
          return { ...e, compiled: null, error: err instanceof Error ? err.message : '表达式错误' }
        }
      }),
    [exprs],
  )
  const exprColumns = useMemo<TableColumn[]>(
    () =>
      compiledExprs
        .filter((e) => e.compiled)
        .map((e) => ({
          key: `expr:${e.id}`,
          label: e.label || '计算列',
          sortable: true,
          hint: `= ${e.expr}`,
          compute: (row: TableRow): string | number | null => {
            const v = evalCompiled(e.compiled!, row)
            // 布尔转文本（TableColumn.compute 只接受 string | number | null）
            return typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v
          },
          format: (v: number) => (Number.isInteger(v) ? v.toLocaleString('zh-CN') : String(Number(v.toPrecision(6)))),
        })),
    [compiledExprs],
  )
  /** 数据列 + 计算列（计算列固定追加在末尾） */
  const allColumns = useMemo(() => [...ordered, ...exprColumns], [ordered, exprColumns])

  const visible = useMemo(() => allColumns.filter((c) => !hiddenKeys.includes(c.key)), [allColumns, hiddenKeys])
  const summaryCols = useMemo(() => visible.filter((c) => c.summary), [visible])
  const withSummary = showSummary ?? summaryCols.length > 0

  /** 可筛选的列（工具栏「筛选」面板）。包含隐藏列：隐藏不应让筛选静默失效。 */
  const filterable = useMemo(() => allColumns.filter((c) => c.filter), [allColumns])
  const activeFilters = useMemo(
    () => filterable.filter((c) => isFilterActive(c.filter, colFilters[c.key])),
    [filterable, colFilters],
  )

  const server = mode === 'server'
  /**
   * 超大数据表的只读快速路径：不预先给 1000 万行都包一层 { row, i, key } 对象，
   * 只按需生成视口内的行（Proxy 数组）；排序 / 筛选 / 选择 / 编辑时自动退回完整索引。
   */
  const simpleVirtualView = virtual && !server && pageSize === 0 && !groupKey
    && sorts.length === 0 && !query.trim() && activeFilters.length === 0 && compiledExprs.length === 0
    && !selectable && !onViewChange && !showSummary
    && !renderCell && !getCellProps
    && visible.every((c) => !c.heat && !c.summary)
    && filterable.every((c) => c.filter !== 'enum')

  const indexed = useMemo(() => {
    if (!simpleVirtualView) return rows.map((row, i) => ({ row, i, key: keyOf(row, i) }))
    const lazy: { row: TableRow; i: number; key: string }[] = []
    const itemAt = (i: number) => ({ row: rows[i], i, key: keyOf(rows[i], i) })
    const proxy = new Proxy(lazy, {
      get(target, prop, receiver) {
        if (prop === 'length') return rows.length
        if (prop === 'slice') {
          return (start = 0, end = rows.length) => {
            const from = Math.max(0, start < 0 ? rows.length + start : start)
            const to = Math.min(rows.length, end < 0 ? rows.length + end : end)
            const out: { row: TableRow; i: number; key: string }[] = []
            for (let i = from; i < to; i++) out.push(itemAt(i))
            return out
          }
        }
        if (prop === 'filter') {
          return (fn: (item: { row: TableRow; i: number; key: string }, i: number, arr: unknown) => unknown) => {
            const out: { row: TableRow; i: number; key: string }[] = []
            for (let i = 0; i < rows.length; i++) {
              const item = itemAt(i)
              if (fn(item, i, proxy)) out.push(item)
            }
            return out
          }
        }
        if (prop === 'map') {
          return (fn: (item: { row: TableRow; i: number; key: string }, i: number, arr: unknown) => unknown) => {
            const out = new Array(rows.length)
            for (let i = 0; i < rows.length; i++) out[i] = fn(itemAt(i), i, proxy)
            return out
          }
        }
        if (prop === Symbol.iterator) {
          return function* () { for (let i = 0; i < rows.length; i++) yield itemAt(i) }
        }
        if (typeof prop === 'string') {
          const idx = Number(prop)
          if (Number.isInteger(idx) && idx >= 0) return idx < rows.length ? itemAt(idx) : undefined
        }
        return Reflect.get(target, prop, receiver)
      },
      has(target, prop) {
        if (prop === 'length') return true
        if (typeof prop === 'string') {
          const idx = Number(prop)
          if (Number.isInteger(idx) && idx >= 0) return idx < rows.length
        }
        return Reflect.has(target, prop)
      },
    }) as unknown as { row: TableRow; i: number; key: string }[]
    return proxy
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simpleVirtualView, rows, rowKey])

  const enumOptions = useMemo(() => {
    const out: Record<string, string[]> = {}
    for (const c of filterable) {
      if (c.filter !== 'enum') continue
      const seen = new Set<string>()
      for (const { row } of indexed) {
        const t = textOf(row, c)
        if (t) seen.add(t)
        if (seen.size > 200) break
      }
      out[c.key] = [...seen].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
    }
    return out
  }, [filterable, indexed])
  const enumHasEmpty = useMemo(() => {
    const out: Record<string, boolean> = {}
    for (const c of filterable) {
      if (c.filter !== 'enum') continue
      out[c.key] = indexed.some(({ row }) => textOf(row, c) === '')
    }
    return out
  }, [filterable, indexed])

  /** 搜索参与列：优先 text / compute，其次原始标量（与旧行为一致） */
  const searchValues = useMemo(
    () =>
      columns.map((c) => (row: TableRow) => {
        const v = c.text ? c.text(row) : c.compute ? c.compute(row) : row[c.key]
        return typeof v === 'string' || typeof v === 'number' ? v : null
      }),
    [columns],
  )

  const filterKeys = useMemo<FilterKey<TableRow>[]>(
    () =>
      activeFilters.map((c) => ({
        kind: c.filter as 'text' | 'number' | 'enum',
        filter: colFilters[c.key] ?? {},
        text: (row) => textOf(row, c),
        value: (row) => valueOf(row, c),
      })),
    [activeFilters, colFilters],
  )

  const filtered = useMemo(
    () => (server ? indexed : filterItems(indexed, { query, searchValues, filters: filterKeys })),
    [server, indexed, query, searchValues, filterKeys],
  )

  const sorted = useMemo(() => {
    if (server || !sortable || !sorts.length) return filtered
    const keys: SortKey<TableRow>[] = []
    for (const spec of sorts) {
      const col = columns.find((c) => c.key === spec.key)
      if (!col || col.sortable === false) continue
      keys.push({
        dir: spec.dir,
        compare: col.compare,
        sortOrder: col.sortOrder,
        get: (row) => valueOf(row, col),
      })
    }
    return sortItems(filtered, keys, nullsLast)
  }, [server, filtered, sorts, columns, sortable, nullsLast])

  const groupCol = groupKey ? allColumns.find((c) => c.key === groupKey) : undefined
  const grouped = useMemo(() => {
    if (!groupCol) return null
    const map = new Map<string, { row: TableRow; i: number; key: string }[]>()
    for (const it of sorted) {
      const label = textOf(it.row, groupCol) || '（空）'
      const arr = map.get(label)
      if (arr) arr.push(it)
      else map.set(label, [it])
    }
    return [...map.entries()].map(([label, items]) => ({ label, items }))
  }, [sorted, groupCol])

  const rowTotal = server ? totalRows ?? sorted.length : sorted.length
  const maxPage = pageSize > 0 ? Math.max(0, Math.ceil(rowTotal / pageSize) - 1) : 0
  const curPage = Math.min(page, maxPage)
  const shown = server
    ? sorted // 父级已给当前页
    : grouped
      ? sorted // 分组时不分页（组内全部展开/收起）
      : pageSize > 0
        ? sorted.slice(curPage * pageSize, curPage * pageSize + pageSize)
        : sorted

  // 虚拟滚动：用两个 spacer 行撑出总高度，只渲染视口附近的行。
  const virtualOn = !server && !grouped && virtual && pageSize === 0 && sorted.length > 120
  // 视口高度优先用实测值（maxHeight 可能是 '50vh'）：否则窗口算错会出现空白/跳行。
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !virtualOn) return
    const measure = () => setMeasuredH(el.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [virtualOn])
  const viewportH = measuredH > 0 ? measuredH : typeof maxHeight === 'number' ? maxHeight : 360
  const virtualMetrics = useMemo(
    () => (virtualOn
      ? computeVirtualWindow({ total: sorted.length, rowHeight, viewportH, virtualTop: scrollTop, overscan })
      : null),
    [virtualOn, sorted.length, rowHeight, viewportH, scrollTop, overscan],
  )
  const scaledVirtual = Boolean(virtualMetrics?.scaled)
  const vStart = virtualMetrics ? virtualMetrics.vStart : 0
  const vEnd = virtualMetrics ? virtualMetrics.vEnd : shown.length
  const topPad = virtualMetrics ? virtualMetrics.topPad : 0
  const bottomPad = virtualMetrics ? virtualMetrics.bottomPad : 0
  const visibleRows = virtualOn ? sorted.slice(vStart, vEnd) : shown
  const rowOffset = virtualOn ? vStart : curPage * (pageSize || 0)

  /* 超过浏览器最大滚动高度时：原生滚动条只做粗定位，滚轮按真实像素逐行滚动。 */
  useEffect(() => {
    if (!virtualOn || !scaledVirtual) return
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.ctrlKey) return
      e.preventDefault()
      let delta = e.deltaY
      if (e.deltaMode === 1) delta *= rowHeight
      else if (e.deltaMode === 2) delta *= viewportH
      const maxVirtualTop = virtualMetrics?.maxVirtualTop ?? 0
      const next = Math.max(0, Math.min(maxVirtualTop, virtualTopRef.current + delta))
      virtualTopRef.current = next
      setScrollTop(next)
      el.scrollTop = nativeTopFromVirtual({ total: sorted.length, rowHeight, viewportH, virtualTop: next })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [virtualOn, scaledVirtual, rowHeight, viewportH, sorted.length, virtualMetrics?.maxVirtualTop])

  const handleTableScroll = (e: ReactUIEvent<HTMLDivElement>) => {
    if (!virtualOn) return
    const el = e.currentTarget
    if (!scaledVirtual) {
      setScrollTop(el.scrollTop)
      return
    }
    const expected = nativeTopFromVirtual({ total: sorted.length, rowHeight, viewportH, virtualTop: virtualTopRef.current })
    if (Math.abs(el.scrollTop - expected) <= 0.75) return
    const next = virtualTopFromNative({ total: sorted.length, rowHeight, viewportH, nativeTop: el.scrollTop })
    virtualTopRef.current = next
    setScrollTop(next)
  }

  useEffect(() => {
    onViewChange?.({
      rows: sorted.map((it) => ({ key: it.key, row: it.row, index: it.i })),
      columns: visible,
      page: curPage,
      pageSize,
      total: rowTotal,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onViewChange, sorted, visible, curPage, pageSize, rowTotal])

  /** 渲染序列：分组时插入组头行（可收起），否则就是当前页行 */
  const renderRows = useMemo<
    ({ kind: 'group'; label: string; count: number } | { kind: 'item'; item: (typeof visibleRows)[number]; index: number })[]
  >(() => {
    if (!grouped) return visibleRows.map((item, idx) => ({ kind: 'item' as const, item, index: rowOffset + idx }))
    const out: ({ kind: 'group'; label: string; count: number } | { kind: 'item'; item: (typeof visibleRows)[number]; index: number })[] = []
    for (const g of grouped) {
      out.push({ kind: 'group', label: g.label, count: g.items.length })
      if (!collapsedGroups.has(g.label)) {
        for (const item of g.items) out.push({ kind: 'item', item, index: item.i })
      }
    }
    return out
  }, [grouped, visibleRows, rowOffset, collapsedGroups])

  /* server 模式：把视图状态交给父级拉数据（父级请用 useCallback 稳定引用） */
  useEffect(() => {
    if (!server) return
    onQueryChange?.({ sorts, filters: colFilters, query, page: curPage, pageSize })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server, onQueryChange, sorts, colFilters, query, curPage, pageSize])

  const selectedSet = useMemo(
    () => new Set((selected ?? [...internalSel]).map(String)),
    [selected, internalSel],
  )

  const emitSelection = (next: Set<string>) => {
    if (selected === undefined) setInternalSel(next)
    const keys = [...next]
    const picked = indexed.filter((x) => next.has(x.key)).map((x) => x.row)
    onSelectionChange?.(keys, picked)
  }

  const toggleRow = (item: { key: string }, shift: boolean) => {
    const next = new Set(selectedSet)
    if (shift && lastKey) {
      const a = posByKey?.get(lastKey) ?? -1
      const b = posByKey?.get(item.key) ?? -1
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        for (let i = lo; i <= hi; i++) next.add(sorted[i].key)
      } else if (next.has(item.key)) next.delete(item.key)
      else next.add(item.key)
    } else if (next.has(item.key)) next.delete(item.key)
    else next.add(item.key)
    setLastKey(item.key)
    emitSelection(next)
  }

  const needRowPos = selectable || !!renderCell || !!getCellProps
  const displayedKeys = useMemo(
    () => (selectable ? sorted.map((x) => x.key) : []),
    [selectable, sorted],
  )
  const posByKey = useMemo(() => {
    if (!needRowPos) return null
    const map = new Map<string, number>()
    for (let i = 0; i < sorted.length; i++) map.set(sorted[i].key, i)
    return map
  }, [needRowPos, sorted])
  const allSelected = selectable && displayedKeys.length > 0 && displayedKeys.every((k) => selectedSet.has(k))
  const someSelected = selectable && displayedKeys.some((k) => selectedSet.has(k))

  const toggleAll = () => {
    const next = new Set(selectedSet)
    if (allSelected) displayedKeys.forEach((k) => next.delete(k))
    else displayedKeys.forEach((k) => next.add(k))
    setLastKey(null)
    emitSelection(next)
  }

  const heatRanges = useMemo(() => {
    const out: Record<string, { min: number; max: number }> = {}
    for (const c of visible) {
      if (!c.heat) continue
      if (c.heatDomain) {
        out[c.key] = { min: c.heatDomain[0], max: c.heatDomain[1] }
        continue
      }
      let min = Infinity
      let max = -Infinity
      for (const { row } of sorted) {
        const v = valueOf(row, c)
        if (typeof v === 'number' && Number.isFinite(v)) {
          if (v < min) min = v
          if (v > max) max = v
        }
      }
      if (min <= max) out[c.key] = { min, max }
    }
    return out
  }, [sorted, visible])

  const aggregates = useMemo(() => {
    const out: Record<string, string> = {}
    for (const c of summaryCols) {
      const vals = sorted
        .map(({ row }) => valueOf(row, c))
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      if (!vals.length) {
        out[c.key] = '—'
        continue
      }
      let v: number
      switch (c.summary) {
        case 'count':
          v = vals.length
          break
        case 'min':
          v = Math.min(...vals)
          break
        case 'max':
          v = Math.max(...vals)
          break
        case 'avg':
          v = vals.reduce((a, b) => a + b, 0) / vals.length
          break
        default:
          v = vals.reduce((a, b) => a + b, 0)
      }
      out[c.key] = c.format ? c.format(v) : v.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
    }
    return out
  }, [sorted, summaryCols])

  const widthOf = (c: TableColumn) => widths[c.key] ?? c.width ?? 120
  const stickyLeft = useMemo(() => {
    const out: Record<string, number> = {}
    let left = selectable ? 28 : 0
    let leading = true
    for (const c of visible) {
      if (!leading || !c.sticky) {
        leading = false
        continue
      }
      out[c.key] = left
      left += widthOf(c)
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, widths, selectable])

  const lastStickyKey = useMemo(() => {
    let key: string | undefined
    for (const c of visible) if (stickyLeft[c.key] != null) key = c.key
    return key
  }, [visible, stickyLeft])

  const toggleSort = (col: TableColumn, additive: boolean) => {
    if (!sortable || col.sortable === false) return
    setPage(0)
    setSorts((prev) => {
      const i = prev.findIndex((s) => s.key === col.key)
      if (!additive) {
        if (i === 0 && prev.length === 1) return prev[0].dir === 'asc' ? [{ key: col.key, dir: 'desc' }] : []
        return [{ key: col.key, dir: 'asc' }]
      }
      if (i < 0) return [...prev, { key: col.key, dir: 'asc' }]
      const next = [...prev]
      if (next[i].dir === 'asc') next[i] = { key: col.key, dir: 'desc' }
      else next.splice(i, 1)
      return next
    })
  }

  const toggleColumn = (key: string) => {
    setPage(0)
    setHiddenKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  const startResize = (e: ReactPointerEvent<HTMLSpanElement>, col: TableColumn) => {
    e.preventDefault()
    e.stopPropagation()
    resizingRef.current = true
    const th = e.currentTarget.parentElement
    const startW = widths[col.key] ?? col.width ?? th?.getBoundingClientRect().width ?? 120
    const startX = e.clientX
    const onMove = (ev: PointerEvent) => {
      const w = Math.max(48, Math.round(startW + ev.clientX - startX))
      setWidths((prev) => ({ ...prev, [col.key]: w }))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      // 让随后同步触发的 click 被忽略，避免“拖列宽”误触排序；下一拍再解除。
      window.setTimeout(() => { resizingRef.current = false }, 0)
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /** 导出范围与「复制」同口径：有勾选只导出勾选行，否则导出当前视图全部行 */
  const exportRows = () => {
    const picked = sorted.filter((x) => selectedSet.has(x.key))
    return picked.length ? picked : sorted
  }

  const exportCsv = () => {
    downloadCsv(
      exportName ?? 'table.csv',
      visible.map((c) => c.label),
      exportRows().map(({ row }) => visible.map((c) => textOf(row, c))),
    )
  }

  const exportXlsx = () => {
    downloadXlsx(
      exportName ?? 'table.xlsx',
      visible.map((c) => c.label),
      exportRows().map(({ row }) => visible.map((c) => {
        const v = valueOf(row, c)
        return typeof v === 'number' ? v : textOf(row, c)
      })),
    )
  }

  const jumpToRow = () => {
    if (pageSize <= 0) return
    const raw = pageJump.trim()
    if (!raw) return
    const n = Math.floor(Number(raw))
    if (!Number.isFinite(n)) { setPageJump(''); return }
    const totalForPage = server ? rowTotal : sorted.length
    if (totalForPage <= 0) { setPageJump(''); return }
    const target = Math.max(1, Math.min(totalForPage, n))
    setPage(Math.max(0, Math.min(maxPage, Math.floor((target - 1) / pageSize))))
    setPageJump('')
  }

  useEffect(() => {
    setPageJump('')
  }, [curPage, pageSize, rowTotal])

  const resetView = () => {
    setSorts(defaultSorts)
    setHiddenKeys(columns.filter((c) => c.hidden).map((c) => c.key))
    setWidths({})
    setOrder(null)
    setColFilters({})
    setExprs(persisted?.expressions ?? [])
    setGroupKey(groupBy ?? '')
    setCollapsedGroups(new Set())
    setExprError(null)
    setQuery('')
    setPage(0)
  }

  /** 是否偏离默认视图（决定「重置视图」是否常显） */
  const dirty = useMemo(
    () =>
      !!query.trim() ||
      activeFilters.length > 0 ||
      Object.keys(widths).length > 0 ||
      !!order ||
      exprs.length > 0 ||
      JSON.stringify(sorts) !== JSON.stringify(defaultSorts) ||
      [...hiddenKeys].sort().join('|') !== columns.filter((c) => c.hidden).map((c) => c.key).sort().join('|'),
    [query, activeFilters.length, widths, order, sorts, defaultSorts, hiddenKeys, columns, exprs.length],
  )

  /** 激活中的筛选条件（常显 chips，可单个移除） */
  const chips = useMemo(() => {
    const out: { id: string; label: string; clear: () => void }[] = []
    if (query.trim()) {
      out.push({ id: '__q', label: `搜索 “${query.trim()}”`, clear: () => setQuery('') })
    }
    for (const c of activeFilters) {
      const f = colFilters[c.key]
      let desc = ''
      if (c.filter === 'text') desc = `包含 “${(f.text ?? '').trim()}”`
      else if (c.filter === 'number') desc = numberFilterLabel(f)
      else {
        const vals = f.values ?? []
        const shown = vals.length <= 3 ? vals.join(' / ') : `${vals.slice(0, 2).join(' / ')} +${vals.length - 2}`
        desc = `${shown || '（未选）'}${f.includeEmpty ? ' + 空值' : ''}`
      }
      out.push({
        id: c.key,
        label: `${c.label} ${desc}`,
        clear: () => setColFilters((prev) => {
          const next = { ...prev }
          delete next[c.key]
          return next
        }),
      })
    }
    return out
  }, [query, activeFilters, colFilters])

  const addExpression = () => {
    const expr = exprDraft.expr.trim()
    if (!expr) return
    try {
      compileExpression(expr)
    } catch (err) {
      setExprError(err instanceof ExprError ? err.message : '表达式错误')
      return
    }
    setExprs((prev) => [...prev, { id: `ex-${Date.now()}`, label: exprDraft.label.trim() || `计算列 ${prev.length + 1}`, expr }])
    setExprDraft({ label: '', expr: '' })
    setExprError(null)
    setPage(0)
  }

  const removeExpression = (id: string) => {
    setExprs((prev) => prev.filter((e) => e.id !== id))
    setHiddenKeys((prev) => prev.filter((k) => k !== `expr:${id}`))
  }

  const commitEdit = async (row: TableRow, col: TableColumn) => {
    if (!onCellEdit || !editing || editing.col !== col.key) return
    const original = valueOf(row, col)
    let value: string | number = draft
    if (col.parse) {
      const parsed = col.parse(draft)
      if (parsed == null) {
        setEditing(null)
        return
      }
      value = parsed
    } else if (typeof original === 'number') {
      const n = Number(draft)
      if (!Number.isFinite(n)) {
        setEditing(null)
        return
      }
      value = n
    }
    setSaving(true)
    try {
      await onCellEdit(row, col, value)
    } finally {
      setSaving(false)
      setEditing(null)
    }
  }

  const moveColumn = (from: string, to: string) => {
    const keys = visible.map((c) => c.key)
    const a = keys.indexOf(from)
    const b = keys.indexOf(to)
    if (a < 0 || b < 0 || a === b) return
    keys.splice(b, 0, keys.splice(a, 1)[0])
    // 隐藏列保持原有相对顺序，追加到可见列之后
    const rest = allColumns.map((c) => c.key).filter((k) => !keys.includes(k))
    setOrder([...keys, ...rest])
  }

  const copyRows = async () => {
    const picked = sorted.filter((x) => selectedSet.has(x.key))
    const list = picked.length ? picked : visibleRows
    if (!list.length) return
    const lines = [
      visible.map((c) => c.label).join('\t'),
      ...list.map(({ row }) => visible.map((c) => textOf(row, c)).join('\t')),
    ]
    await copyText(lines.join('\n'))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1200)
  }

  const openRowMenu = (e: ReactMouseEvent<HTMLTableRowElement>, row: TableRow, rowIndex: number, itemKey: string) => {
    const td = (e.target as HTMLElement).closest('td')
    const cellIndex = td instanceof HTMLTableCellElement ? td.cellIndex : -1
    const offset = selectable ? 1 : 0
    const col = cellIndex >= 0 ? visible[cellIndex - offset] : undefined
    const rowText = visible.map((c) => textOf(row, c)).join('\t')
    const rowLabel = visible.length ? String(textOf(row, visible[0]) ?? `第 ${rowIndex + 1} 行`) : `第 ${rowIndex + 1} 行`
    openContextMenu(e, [
      ...(col && editable && col.editable && onCellEdit && !col.render ? [
        { id: 'edit-cell', section: '编辑', icon: '✎', label: `编辑「${col.label}」`, onClick: () => { setEditing({ key: itemKey, col: col.key }); setDraft(String(textOf(row, col) ?? '')) } },
      ] : []),
      ...(rowMenuExtra ? rowMenuExtra({ row, column: col, rowIndex, itemKey }) : []),
      { id: 'copy-row', section: '复制', icon: '⧉', label: '复制本行', onClick: () => void copyText(rowText) },
      ...(col ? [{ id: 'copy-cell', icon: '⧉', label: `复制「${col.label}」`, onClick: () => void copyText(String(textOf(row, col) ?? '')) }] : []),
      { id: 'copy-table', icon: '⧉', label: '复制当前表格', onClick: () => void copyRows() },
      { id: 'table-sep', separator: true },
      { id: 'export-csv', section: '导出', icon: '⤓', label: '导出 CSV', onClick: exportCsv },
      { id: 'export-xlsx', icon: '⤓', label: '导出 XLSX', onClick: exportXlsx },
      ...(onRowClick ? [{ id: 'open-row', section: '行操作', icon: '↗', label: '打开详情', onClick: () => onRowClick(row, rowIndex) }] : []),
    ], rowLabel, '表格行')
  }

  const heatStyle = (col: TableColumn, row: TableRow): CSSProperties | undefined => {
    if (!col.heat) return undefined
    const range = heatRanges[col.key]
    if (!range) return undefined
    const v = valueOf(row, col)
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
    // 发散色：以 0 为中点，负值红、正值蓝（Δ / 偏差类列）；域默认对称。
    if (col.heatKind === 'diverging') {
      const span = Math.max(Math.abs(range.min), Math.abs(range.max)) || 1
      const t = Math.max(-1, Math.min(1, v / span))
      const a = (0.06 + Math.abs(t) * 0.28).toFixed(3)
      const rgb = t < 0 ? '196,42,42' : '1,77,178'
      if (col.heat === 'bar') {
        const pct = Math.round(Math.abs(t) * 100)
        return { background: `linear-gradient(to right, rgba(${rgb},.22) ${pct}%, transparent ${pct}%)` }
      }
      return { background: `rgba(${rgb},${a})` }
    }
    const t = range.max === range.min ? 0.5 : (v - range.min) / (range.max - range.min)
    const clamped = Math.max(0, Math.min(1, t))
    if (col.heat === 'bar') {
      const pct = Math.round(clamped * 100)
      return { background: `linear-gradient(to right, rgba(1,77,178,.16) ${pct}%, transparent ${pct}%)` }
    }
    return { background: `rgba(1,77,178,${(0.04 + clamped * 0.26).toFixed(3)})` }
  }

  /** 规则命中：返回 tone + hint（顺序取第一条命中的规则） */
  const toneOf = (col: TableColumn, row: TableRow): CellRule | undefined => {
    if (!col.rules?.length) return undefined
    const v = valueOf(row, col)
    // 空值不参与规则判定（缺测 ≠ 超规格）
    if (v == null || (typeof v === 'string' && v.trim() === '')) return undefined
    return col.rules.find((r) => {
      try {
        return r.when(v)
      } catch {
        return false
      }
    })
  }

  const cellStyle = (col: TableColumn, row: TableRow, marked: boolean): CSSProperties | undefined => {
    const sticky = stickyLeft[col.key]
    const heat = heatStyle(col, row)
    const rule = toneOf(col, row)
    if (sticky == null && !heat && !marked && !rule) return undefined
    return {
      ...(sticky != null ? { position: 'sticky', left: sticky, background: 'var(--surface)', zIndex: 2 } : null),
      ...(marked ? { background: 'var(--primary-weak)' } : null),
      ...heat,
      // 规则色优先级最高（超规格/判定比热力更重要）
      ...(rule ? { background: `var(--tone-${rule.tone}-weak)` } : null),
    }
  }

  const hasTools = !!(searchable || columnPicker || selectable || copyable || exportName || exportUrl || stateKey || filterable.length || (groupable && !server) || enableExpressions)
  const colCount = visible.length + (selectable ? 1 : 0)
  // 冻结列需要固定布局，否则浏览器自动布局会把列拉宽，sticky left 偏移会错位。
  const fixedLayout = resizable || visible.some((c) => c.sticky)

  if (error) return <div className="cf-empty cf-error">{error}</div>
  if (loading && !rows.length) return <div className="cf-empty cf-loading">加载中…</div>
  if (!rows.length) return <div className="cf-empty">{empty}</div>

  return (
    <div className={`cf-table-wrap${dense ? ' dense' : ''}${busy ? ' is-busy' : ''}`} aria-busy={busy || undefined}>
      {hasTools ? (
        <div className="cf-table-tools">
          {searchable ? (
            <input
              className="cf-input cf-table-search"
              type="search"
              value={query}
              placeholder="搜索全部列…"
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(0)
              }}
            />
          ) : null}
          <span className="cf-table-count">
            {server
              ? `${(curPage * (pageSize || 0) + 1).toLocaleString()}–${(curPage * (pageSize || 0) + shown.length).toLocaleString()} / ${rowTotal.toLocaleString()}`
              : query
                ? `${sorted.length.toLocaleString()} / ${rows.length.toLocaleString()}`
                : sorted.length.toLocaleString()}{' '}行{busy ? ' · 查询中…' : ''}
          </span>
          {selectable && selectedSet.size > 0 ? <span className="cf-table-count">已选 {selectedSet.size}</span> : null}
          {groupable && !server && allColumns.length > 1 ? (
            <select
              className="cf-select"
              value={groupKey}
              aria-label="分组"
              title="按列分组（组头可展开/收起）"
              onChange={(e) => {
                setGroupKey(e.target.value)
                setCollapsedGroups(new Set())
                setPage(0)
              }}
            >
              <option value="">不分组</option>
              {allColumns.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          ) : null}
          {columnPicker ? (
            <details className="cf-col-picker">
              <summary className="cf-btn">列 {visible.length}/{columns.length}</summary>
              <div className="cf-col-menu">
                {allColumns.map((c) => {
                  const on = !hiddenKeys.includes(c.key)
                  return (
                    <label key={c.key}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={on && visible.length <= 1}
                        onChange={() => toggleColumn(c.key)}
                      />
                      <span>{c.label}</span>
                    </label>
                  )
                })}
              </div>
            </details>
          ) : null}
          {enableExpressions ? (
            <details className="cf-col-picker cf-expr-picker">
              <summary className="cf-btn">＋计算列{compiledExprs.length ? ` ${compiledExprs.length}` : ''}</summary>
              <div className="cf-col-menu cf-expr-menu">
                <input
                  className="cf-table-search"
                  placeholder="列名（可选，如 良率×100）"
                  value={exprDraft.label}
                  aria-label="计算列名称"
                  onChange={(e) => setExprDraft((d) => ({ ...d, label: e.target.value }))}
                />
                <input
                  className="cf-table-search"
                  placeholder="表达式：value * 1000"
                  value={exprDraft.expr}
                  aria-label="计算列表达式"
                  onChange={(e) => {
                    setExprDraft((d) => ({ ...d, expr: e.target.value }))
                    setExprError(null)
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter') addExpression() }}
                />
                <div className="cf-expr-hint">
                  + - * / % · 比较 · if / round / min / max / coalesce · 列名含空格用 [Part ID]
                </div>
                {exprError ? <div className="cf-expr-err">{exprError}</div> : null}
                <button type="button" className="cf-btn" onClick={addExpression} disabled={!exprDraft.expr.trim()}>
                  添加计算列
                </button>
                {compiledExprs.length ? (
                  <div className="cf-expr-list">
                    {compiledExprs.map((e) => (
                      <div className="cf-expr-i" key={e.id}>
                        <span className="cf-expr-l" title={e.label}>{e.label}</span>
                        <code title={e.expr}>{e.expr}</code>
                        {e.error ? <span className="cf-expr-bad" title={e.error}>!</span> : null}
                        <button
                          type="button"
                          className="cf-expr-x"
                          aria-label={`删除 ${e.label}`}
                          onClick={() => removeExpression(e.id)}
                        >
                          <XIcon size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </details>
          ) : null}
          {filterable.length ? (
            <details className="cf-col-picker cf-filter-picker">
              <summary className={`cf-btn${activeFilters.length ? ' on' : ''}`}>
                筛选{activeFilters.length ? ` ${activeFilters.length}` : ''}
              </summary>
              <div className="cf-col-menu cf-filter-menu">
                {filterable.map((c) => {
                  const f = colFilters[c.key] ?? {}
                  const set = (patch: Partial<ColFilter>) =>
                    setColFilters((prev) => ({ ...prev, [c.key]: { ...prev[c.key], ...patch } }))
                  return (
                    <div className="cf-filter-i" key={c.key}>
                      <div className="cf-filter-l">{c.label}</div>
                      {c.filter === 'text' ? (
                        <input
                          className="cf-table-search"
                          value={f.text ?? ''}
                          placeholder="包含…"
                          onChange={(e) => set({ text: e.target.value })}
                        />
                      ) : null}
                      {c.filter === 'number' ? (() => {
                        const op = f.op ?? 'between'
                        const twoSided = op === 'between' || op === 'outside'
                        return (
                          <div className="cf-filter-num">
                            <select
                              className="cf-select"
                              value={op}
                              aria-label={`${c.label} 运算符`}
                              onChange={(e) => set({ op: e.target.value as NumberFilterOp })}
                            >
                              <option value="between">区间内</option>
                              <option value="outside">区间外</option>
                              <option value="eq">等于 =</option>
                              <option value="ne">不等于 ≠</option>
                              <option value="gte">≥</option>
                              <option value="lte">≤</option>
                              <option value="gt">&gt;</option>
                              <option value="lt">&lt;</option>
                            </select>
                            <div className="cf-filter-range">
                              <input
                                className="cf-table-search"
                                value={f.min ?? ''}
                                placeholder={twoSided ? '最小' : '值'}
                                inputMode="decimal"
                                aria-label={`${c.label} 数值`}
                                onChange={(e) => set({ min: e.target.value })}
                              />
                              {twoSided ? (
                                <>
                                  <span>–</span>
                                  <input
                                    className="cf-table-search"
                                    value={f.max ?? ''}
                                    placeholder="最大"
                                    inputMode="decimal"
                                    aria-label={`${c.label} 上界`}
                                    onChange={(e) => set({ max: e.target.value })}
                                  />
                                </>
                              ) : null}
                            </div>
                          </div>
                        )
                      })() : null}
                      {c.filter === 'enum' ? (() => {
                        const options = enumOptions[c.key] ?? []
                        const picked = f.values ?? []
                        const q = (f.optionQuery ?? '').toLowerCase()
                        const shownOpts = q ? options.filter((o) => o.toLowerCase().includes(q)) : options
                        return (
                          <div className="cf-filter-enum">
                            {options.length > 8 ? (
                              <input
                                className="cf-table-search"
                                value={f.optionQuery ?? ''}
                                placeholder="筛选项…"
                                aria-label={`筛选 ${c.label} 选项`}
                                onChange={(e) => set({ optionQuery: e.target.value })}
                              />
                            ) : null}
                            <div className="cf-filter-enum-list">
                              {shownOpts.map((o) => (
                                <label key={o}>
                                  <input
                                    type="checkbox"
                                    checked={picked.includes(o)}
                                    onChange={(e) => {
                                      const next = new Set(picked)
                                      if (e.target.checked) next.add(o)
                                      else next.delete(o)
                                      set({ values: [...next] })
                                    }}
                                  />
                                  <span>{o}</span>
                                </label>
                              ))}
                              {enumHasEmpty[c.key] ? (
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={!!f.includeEmpty}
                                    onChange={(e) => set({ includeEmpty: e.target.checked })}
                                  />
                                  <span className="cf-filter-empty">（空值）</span>
                                </label>
                              ) : null}
                              {!shownOpts.length ? <span className="cf-filter-empty">无匹配项</span> : null}
                            </div>
                            <div className="cf-filter-enum-acts">
                              <button type="button" className="cf-btn" onClick={() => set({ values: options, optionQuery: '' })}>全选</button>
                              <button type="button" className="cf-btn" onClick={() => set({ values: [], includeEmpty: false })}>清空</button>
                            </div>
                          </div>
                        )
                      })() : null}
                    </div>
                  )
                })}
                {activeFilters.length ? (
                  <button type="button" className="cf-btn" onClick={() => setColFilters({})}>
                    清除全部筛选
                  </button>
                ) : null}
              </div>
            </details>
          ) : null}
          <span style={{ marginLeft: 'auto' }} />
          {dirty || stateKey ? (
            <button type="button" className="cf-btn" onClick={resetView} title="恢复默认排序 / 筛选 / 列显隐 / 列宽 / 列序">
              重置视图
            </button>
          ) : null}
          {copyable ? (
            <button type="button" className="cf-btn" onClick={copyRows} title="复制为 TSV，可直接粘贴到 Excel">
              {copied ? '已复制' : `复制${selectedSet.size ? ` ${selectedSet.size}` : ''}`}
            </button>
          ) : null}
          {selectable && selectedSet.size > 0 ? (
            <button type="button" className="cf-btn" onClick={() => emitSelection(new Set())}>清空选择</button>
          ) : null}
          {exportUrl ? (
            <details className="cf-col-picker cf-export-picker">
              <summary className="cf-btn">导出</summary>
              <div className="cf-col-menu cf-export-menu">
                <button type="button" className="cf-export-i" onClick={exportCsv}>
                  {selectedSet.size ? `勾选 ${selectedSet.size} 行 CSV` : `当前视图 CSV · ${sorted.length.toLocaleString()} 行`}
                  <span className="cf-export-hint">{selectedSet.size ? '仅导出勾选行（含当前列显隐）' : '含搜索 / 筛选 / 排序 / 列显隐'}</span>
                </button>
                <button type="button" className="cf-export-i" onClick={exportXlsx}>
                  {selectedSet.size ? `勾选 ${selectedSet.size} 行 Excel（.xlsx）` : '当前视图 Excel（.xlsx）'}
                  <span className="cf-export-hint">{selectedSet.size ? '仅导出勾选行 · 数值列保留为数字' : 'OOXML · 数值列保留为数字'}</span>
                </button>
                <a className="cf-export-i" href={exportUrl} download onClick={(e) => e.stopPropagation()}>
                  全部结果 · 服务端流式
                  <span className="cf-export-hint">按 Lot / Wafer / 测试项取全量，不受表格视图影响</span>
                </a>
              </div>
            </details>
          ) : exportName ? (
            <>
              <button
                type="button"
                className="cf-btn"
                onClick={exportCsv}
                title={selectedSet.size ? `仅导出勾选 ${selectedSet.size} 行（CSV）` : 'UTF-8 CSV，纯文本'}
              >
                {selectedSet.size ? `CSV (${selectedSet.size})` : 'CSV'}
              </button>
              <button
                type="button"
                className="cf-btn"
                onClick={exportXlsx}
                title={selectedSet.size ? `仅导出勾选 ${selectedSet.size} 行（Excel）` : 'OOXML .xlsx，数值列保留为数字'}
              >
                {selectedSet.size ? `Excel (${selectedSet.size})` : 'Excel'}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {chips.length ? (
        <div className="cf-filter-chips">
          {chips.map((chip) => (
            <button key={chip.id} type="button" className="cf-chip" title="移除该条件" onClick={chip.clear}>
              {chip.label}
              <span className="cf-chip-x"><XIcon size={10} /></span>
            </button>
          ))}
          {chips.length > 1 ? (
            <button type="button" className="cf-chip cf-chip-all" onClick={resetView}>
              清除全部
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        ref={scrollRef}
        className="cf-table-scroll"
        onScroll={virtualOn ? handleTableScroll : undefined}
        style={
          maxHeight != null
            ? { maxHeight: typeof maxHeight === 'number' ? `${maxHeight}px` : maxHeight }
            : virtual
              ? { maxHeight: 360 }
              : undefined
        }
      >
        <table className={`tbl cf-table${fixedLayout ? ' cf-fixed' : ''}`} style={fixedLayout ? { tableLayout: 'fixed' } : undefined}>
          {fixedLayout ? (
            <colgroup>
              {selectable ? <col style={{ width: 28 }} /> : null}
              {visible.map((c, i) => (
                <col
                  key={c.key}
                  style={{
                    // 最后一列留 auto 吸收容器剩余宽度，避免 fixed 布局把所有列一起拉宽、
                    // 导致 sticky 列的 left 偏移与实际宽度不一致。
                    ...(i === visible.length - 1 && !c.sticky ? null : { width: widthOf(c) }),
                  }}
                />
              ))}
            </colgroup>
          ) : null}
          <thead className={stickyHeader ? 'sticky' : undefined}>
            <tr>
              {selectable ? (
                <th className="cf-check-col cf-sticky" style={{ left: 0, width: 28, minWidth: 28 }}>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected && !allSelected
                    }}
                    onChange={toggleAll}
                    aria-label="全选当前行"
                  />
                </th>
              ) : null}
              {visible.map((c, ci) => {
                const activeIdx = sorts.findIndex((s) => s.key === c.key)
                const active = activeIdx >= 0
                const canSort = sortable && c.sortable !== false
                const sticky = stickyLeft[c.key]
                const flexible = fixedLayout && ci === visible.length - 1 && !c.sticky
                const w = flexible ? null : widths[c.key] ?? c.width
                return (
                  <th
                    key={c.key}
                    className={`${c.align === 'r' ? 'r ' : ''}${canSort ? 'sortable ' : ''}${active ? 'sorted ' : ''}${sticky != null ? 'cf-sticky ' : ''}${c.key === lastStickyKey ? 'cf-sticky-edge ' : ''}${reorderable ? 'cf-th-drag ' : ''}${dropKey === c.key ? 'cf-drop' : ''}`}
                    style={{
                      ...(w != null ? { width: w, minWidth: w } : null),
                      ...(sticky != null ? { left: sticky } : null),
                    }}
                    aria-sort={active ? (sorts[activeIdx].dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    onClick={canSort ? (e) => {
                      if (!resizingRef.current && !dragJustEndedRef.current) toggleSort(c, e.shiftKey)
                    } : undefined}
                    onKeyDown={canSort ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggleSort(c, e.shiftKey)
                      }
                    } : undefined}
                    tabIndex={canSort ? 0 : undefined}
                    draggable={reorderable || undefined}
                    onDragStart={reorderable ? (e) => {
                      dragKeyRef.current = c.key
                      e.dataTransfer.effectAllowed = 'move'
                      try { e.dataTransfer.setData('text/plain', c.key) } catch { /* 某些浏览器限制 */ }
                    } : undefined}
                    onDragOver={reorderable ? (e) => {
                      if (!dragKeyRef.current || dragKeyRef.current === c.key) return
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      if (dropKey !== c.key) setDropKey(c.key)
                    } : undefined}
                    onDragLeave={reorderable ? () => setDropKey((k) => (k === c.key ? null : k)) : undefined}
                    onDrop={reorderable ? (e) => {
                      e.preventDefault()
                      const from = dragKeyRef.current
                      dragKeyRef.current = null
                      setDropKey(null)
                      if (from) moveColumn(from, c.key)
                    } : undefined}
                    onDragEnd={reorderable ? () => {
                      dragKeyRef.current = null
                      setDropKey(null)
                      dragJustEndedRef.current = true
                      window.setTimeout(() => { dragJustEndedRef.current = false }, 0)
                    } : undefined}
                    title={[c.hint, canSort ? '点击排序（Shift + 点击追加多列）' : '', reorderable ? '可拖拽调整列顺序' : ''].filter(Boolean).join(' · ') || undefined}
                  >
                    {c.label}
                    {active ? (
                      <span className="cf-sort">
                        {sorts[activeIdx].dir === 'asc' ? '↑' : '↓'}
                        {sorts.length > 1 ? activeIdx + 1 : ''}
                      </span>
                    ) : null}
                    {resizable ? (
                      <span
                        className="cf-col-resize"
                        title="拖拽调整列宽；双击恢复"
                        onPointerDown={(e) => startResize(e, c)}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          setWidths((prev) => {
                            const next = { ...prev }
                            delete next[c.key]
                            return next
                          })
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : null}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {!sorted.length ? (
              <tr>
                <td colSpan={colCount} className="cf-table-empty">
                  {query.trim() && !activeFilters.length
                    ? noMatch
                    : activeFilters.length
                      ? `无匹配行（${activeFilters.map((c) => c.label).join(' / ')} 筛选）`
                      : server
                        ? '本页无数据'
                        : noMatch}
                </td>
              </tr>
            ) : (
              <>
                {virtualOn && topPad > 0 ? (
                  <tr aria-hidden style={{ height: topPad }}>
                    <td colSpan={colCount} style={{ height: topPad, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
                {renderRows.map((entry) => {
                  if (entry.kind === 'group') {
                    const open = !collapsedGroups.has(entry.label)
                    return (
                      <tr key={`g:${entry.label}`} className="cf-group-row">
                        <td colSpan={colCount}>
                          <button
                            type="button"
                            className="cf-group-toggle"
                            aria-expanded={open}
                            onClick={() => setCollapsedGroups((prev) => {
                              const next = new Set(prev)
                              if (next.has(entry.label)) next.delete(entry.label)
                              else next.add(entry.label)
                              return next
                            })}
                          >
                            {open ? '▾' : '▸'}
                          </button>
                          <span className="cf-group-label">{groupCol?.label ?? groupKey}: {entry.label}</span>
                          <span className="cf-group-count">{entry.count} 行</span>
                        </td>
                      </tr>
                    )
                  }
                  const item = entry.item
                  const rowIndex = entry.index
                  const on = markKey != null && markset.has(String(item.row[markKey]))
                  const picked = selectedSet.has(item.key)
                  return (
                <tr
                  key={item.key}
                  className={`${onRowClick ? 'selectable ' : ''}${picked ? 'cf-selected' : ''}`}
                  onClick={onRowClick ? () => onRowClick(item.row, rowIndex) : undefined}
                  onContextMenu={(e) => openRowMenu(e, item.row, rowIndex, item.key)}
                >
                  {selectable ? (
                    <td
                      className="cf-check-col cf-sticky"
                      style={{ left: 0, width: 28, minWidth: 28, background: picked ? 'var(--primary-weak)' : 'var(--surface)' }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={picked}
                        onChange={(e) => toggleRow(item, (e.nativeEvent as MouseEvent).shiftKey)}
                        aria-label="选择行"
                      />
                    </td>
                  ) : null}
                  {visible.map((c, ci) => {
                    const v = item.row[c.key]
                    const computed = c.compute ? c.compute(item.row) : undefined
                    const shownValue = computed !== undefined ? computed : v
                    const canEdit = editable && !!c.editable && !!onCellEdit && !c.render
                    const isEditing = canEdit && editing?.key === item.key && editing?.col === c.key
                    const content = isEditing ? (
                      <input
                        className="cf-cell-edit"
                        value={draft}
                        autoFocus
                        aria-label={`编辑 ${c.label}`}
                        onChange={(e) => setDraft(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void commitEdit(item.row, c)
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            setEditing(null)
                          }
                        }}
                        onBlur={() => { void commitEdit(item.row, c) }}
                      />
                    ) : c.render
                      ? c.render(item.row, item.i)
                      : typeof shownValue === 'number'
                        ? (c.format ? c.format(shownValue) : defaultFormat(shownValue))
                        : shownValue
                    const fullText = textOf(item.row, c)
                    const rule = toneOf(c, item.row)
                    const baseTitle = [rule?.hint, fullText.length > 14 ? fullText : '', canEdit ? '双击编辑' : ''].filter(Boolean).join(' · ') || undefined
                    const cellCtx: TableCellContext = {
                      row: item.row,
                      column: c,
                      rowIndex: item.i,
                      rowKey: item.key,
                      rowPos: posByKey?.get(item.key) ?? -1,
                      colIndex: ci,
                      text: fullText,
                      title: baseTitle,
                    }
                    const extra = getCellProps?.(cellCtx)
                    const override = renderCell?.(cellCtx)
                    const tdClass = `${c.align === 'r' || typeof shownValue === 'number' ? 'r' : ''}${stickyLeft[c.key] != null ? ' cf-sticky' : ''}${c.key === lastStickyKey ? ' cf-sticky-edge' : ''}${extra?.className ? ` ${extra.className}` : ''}`
                    const baseStyle = cellStyle(c, item.row, on || picked)
                    const tdStyle = extra?.style ? { ...baseStyle, ...extra.style } : baseStyle
                    const tdTitle = extra?.title ?? baseTitle
                    return (
                      <td
                        key={c.key}
                        data-rk={extra?.['data-rk']}
                        data-ck={extra?.['data-ck']}
                        className={tdClass}
                        style={tdStyle}
                        title={tdTitle}
                        onPointerDown={extra?.onPointerDown}
                        onPointerEnter={extra?.onPointerEnter}
                        onClick={extra?.onClick}
                        onDoubleClick={extra?.onDoubleClick ?? (canEdit ? (e) => {
                          e.stopPropagation()
                          setEditing({ key: item.key, col: c.key })
                          setDraft(fullText)
                        } : undefined)}
                      >
                        {override !== undefined ? override : content}
                      </td>
                    )
                  })}
                </tr>
                  )
                })}
                {virtualOn && bottomPad > 0 ? (
                  <tr aria-hidden style={{ height: bottomPad }}>
                    <td
                      colSpan={colCount}
                      style={{ height: bottomPad, padding: 0, border: 0 }}
                    />
                  </tr>
                ) : null}
              </>
            )}
          </tbody>
          {withSummary && sorted.length ? (
            <tfoot>
              <tr className="cf-table-summary">
                {selectable ? <td className="cf-check-col cf-sticky" style={{ left: 0 }} /> : null}
                {visible.map((c, i) => (
                  <td
                    key={c.key}
                    className={`${c.align === 'r' ? 'r' : ''}${stickyLeft[c.key] != null ? ' cf-sticky' : ''}${c.key === lastStickyKey ? ' cf-sticky-edge' : ''}`}
                    style={stickyLeft[c.key] != null ? { left: stickyLeft[c.key] ?? 0 } : undefined}
                  >
                    {i === 0 ? <span className="cf-sum-label">{summaryLabel}</span> : null}
                    {c.summary ? <span className={i === 0 ? 'cf-sum-value' : ''}>{aggregates[c.key]}</span> : null}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {pageSize > 0 && (rowTotal > pageSize || (pageSizeOptions?.length ?? 0) > 0) ? (
        <div className="cf-table-foot">
          <span>
            第 {(rowTotal ? curPage * pageSize + 1 : 0).toLocaleString()}–{Math.min(rowTotal, (curPage + 1) * pageSize).toLocaleString()} 行 / 共 {rowTotal.toLocaleString()} 行
            {' · '}第 {curPage + 1} / {maxPage + 1} 页
            {pageSizeOptions?.length ? '' : ` · 每页 ${pageSize} 行`}
          </span>
          {pageSizeOptions?.length ? (
            <select
              className="cf-select cf-page-size"
              value={pageSize}
              aria-label="每页行数"
              title="每页行数"
              onChange={(e) => {
                const n = Number(e.target.value) || pageSize
                setPage(0)
                setPageJump('')
                onPageSizeChange?.(n)
              }}
            >
              {pageSizeOptions.map((n) => <option key={n} value={n}>每页 {n} 行</option>)}
            </select>
          ) : null}
          <span style={{ marginLeft: 'auto' }} />
          <label className="cf-page-jump" title="输入行号后回车，直接跳到该行（千万行也能一步到位）">
            跳到行
            <input
              className="cf-page-input"
              type="number"
              min={1}
              max={Math.max(1, rowTotal)}
              inputMode="numeric"
              value={pageJump}
              placeholder={String(Math.min(Math.max(1, rowTotal), curPage * pageSize + 1))}
              aria-label="跳到行"
              onChange={(e) => setPageJump(e.target.value)}
              onBlur={() => jumpToRow()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); jumpToRow() }
                else if (e.key === 'Escape') { setPageJump('') }
              }}
            />
          </label>
          <button type="button" className="cf-btn" disabled={curPage <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>上一页</button>
          <button type="button" className="cf-btn" disabled={curPage >= maxPage} onClick={() => setPage((p) => Math.min(maxPage, p + 1))}>下一页</button>
        </div>
      ) : null}
    </div>
  )
}

/** 供 GraphicalTable 等组合组件复用全部 props。 */
export type DataTableProps = Parameters<typeof DataTable>[0]
