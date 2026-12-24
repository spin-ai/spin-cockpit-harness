/**
 * SheetTable：在 DataTable 展示能力之上的 Excel 式编辑层。
 *
 * 分工：
 * - DataTable 只负责展示（排序 / 筛选 / 列宽 / 虚拟滚动 / 导出），不持有编辑状态；
 * - SheetTable 通过 DataTable 的 `onViewChange` 拿到排序过滤后的行序列与可见列，
 *   自己持有选区、编辑框、撤销/重做、剪贴板和编辑栏；用 `renderCell` / `getCellProps` / `rowMenuExtra` 挂到单元格上。
 *
 * 调用方只需传 columns / rows / onCellEdit，不直接接触 DataTable 的内部状态。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ClipboardEvent as ReactClipboardEvent,
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import type { ContextMenuItem } from '../ContextMenu'
import { copyText } from '../utils/clipboard'
import {
  DataTable,
  textOf,
  valueOf,
  type DataTableProps,
  type TableCellContext,
  type TableCellExtraProps,
  type TableColumn,
  type TableRow,
  type TableViewSnapshot,
} from './DataTable'
import { parseClipboardTable, serializeClipboardTable } from './tableModel'
import { applySheetOverlay, invertSheetChanges, sheetCellKey, type SheetChange, type SheetEditValue } from './sheetOverlay'

export type { TableColumn, TableRow } from './DataTable'

export type { SheetEditValue } from './sheetOverlay'

type CellChange = SheetChange

export interface SheetTableProps
  extends Omit<DataTableProps, 'onCellEdit' | 'renderCell' | 'getCellProps' | 'onViewChange' | 'rowMenuExtra'> {
  /** 允许编辑（默认 true；还需列上 editable + 传 onCellEdit） */
  editable?: boolean
  /** 提交一个或一批单元格修改（粘贴 / 清空会逐个调用；返回 Promise 时组件等待） */
  onCellEdit?: (row: TableRow, column: TableColumn, value: SheetEditValue, rowIndex: number) => void | Promise<void>
  /** 跨页撤销/重做：目标行不在当前页时仍可回写（rowKey / columnKey / value / 原值） */
  onCellEditKey?: (rowKey: string, columnKey: string, value: SheetEditValue, before: SheetEditValue) => void | Promise<void>
  /** 数据集标识；变化时清空跨页编辑覆盖层与撤销栈 */
  dataKey?: string
  /** 受控恢复：父级在视图切换后重新挂载时传回上次的会话 */
  initialOverrides?: Map<string, SheetEditValue>
  initialUndoStack?: SheetChange[][]
  initialRedoStack?: SheetChange[][]
  onOverridesChange?: (overrides: Map<string, SheetEditValue>) => void
  onHistoryChange?: (undoStack: SheetChange[][], redoStack: SheetChange[][]) => void
}

function colAddress(r: number, c: number): string {
  let n = c + 1
  let letters = ''
  while (n > 0) {
    const m = (n - 1) % 26
    letters = String.fromCharCode(65 + m) + letters
    n = Math.floor((n - 1) / 26)
  }
  return `${letters}${r + 1}`
}

export function SheetTable({
  columns,
  rows,
  onCellEdit,
  onCellEditKey,
  dataKey,
  initialOverrides,
  initialUndoStack,
  initialRedoStack,
  onOverridesChange,
  onHistoryChange,
  editable = true,
  rowKey,
  virtual = false,
  rowHeight = 28,
  pageSize = 0,
  ...rest
}: SheetTableProps) {
  const sheet = editable && !!onCellEdit
  const wrapperRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<TableViewSnapshot>({ rows: [], columns: [], page: 0, pageSize: 0, total: 0 })
  const [sel, setSel] = useState<{ anchor: { key: string; col: string }; focus: { key: string; col: string } } | null>(null)
  const [editing, setEditingRaw] = useState<{ key: string; col: string } | null>(null)
  const [draft, setDraftRaw] = useState('')
  const editingRef = useRef<{ key: string; col: string } | null>(null)
  const draftRef = useRef('')
  const setEditing = (next: { key: string; col: string } | null) => {
    editingRef.current = next
    setEditingRaw(next)
  }
  const setDraft = (next: string) => {
    draftRef.current = next
    setDraftRaw(next)
  }
  const [undoStack, setUndoStack] = useState<CellChange[][]>(() => initialUndoStack ?? [])
  const [redoStack, setRedoStack] = useState<CellChange[][]>(() => initialRedoStack ?? [])
  const [editingBusy, setEditingBusy] = useState(false)
  const dragSelectRef = useRef(false)
  /** 跨页编辑覆盖层：rowKey + colKey → 值；DataTable 每次翻页拿回原始行也先套这层 */
  const [overrides, setOverrides] = useState<Map<string, SheetEditValue>>(() => new Map(initialOverrides ?? []))
  const dataKeyRef = useRef(dataKey)
  const onOverridesChangeRef = useRef(onOverridesChange)
  onOverridesChangeRef.current = onOverridesChange
  const onHistoryChangeRef = useRef(onHistoryChange)
  onHistoryChangeRef.current = onHistoryChange

  useEffect(() => { onOverridesChangeRef.current?.(overrides) }, [overrides])
  useEffect(() => { onHistoryChangeRef.current?.(undoStack, redoStack) }, [undoStack, redoStack])

  useEffect(() => {
    if (dataKeyRef.current === dataKey) return
    dataKeyRef.current = dataKey
    const empty = new Map<string, SheetEditValue>()
    setOverrides(empty)
    setUndoStack([])
    setRedoStack([])
    setSel(null)
    setEditing(null)
    onOverridesChangeRef.current?.(empty)
    onHistoryChangeRef.current?.([], [])
  }, [dataKey])

  const displayRows = useMemo(
    () => applySheetOverlay(rows, (row, i) => String(rowKey ? rowKey(row, i) : i), overrides),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, rowKey, overrides],
  )

  const onViewChange = useCallback((next: TableViewSnapshot) => setView(next), [])

  const rowsView = view.rows
  const colsView = view.columns
  const posOfKey = useMemo(() => {
    const map = new Map<string, number>()
    rowsView.forEach((it, idx) => map.set(it.key, idx))
    return map
  }, [rowsView])
  const colPos = useMemo(() => new Map(colsView.map((c, idx) => [c.key, idx])), [colsView])
  const selRect = useMemo(() => {
    if (!sel) return null
    const ar = posOfKey.get(sel.anchor.key)
    const ac = colPos.get(sel.anchor.col)
    const fr = posOfKey.get(sel.focus.key)
    const fc = colPos.get(sel.focus.col)
    if (ar == null || ac == null || fr == null || fc == null) return null
    return {
      r0: Math.min(ar, fr), r1: Math.max(ar, fr),
      c0: Math.min(ac, fc), c1: Math.max(ac, fc),
      anchorR: ar, anchorC: ac, focusR: fr, focusC: fc,
    }
  }, [sel, posOfKey, colPos])

  useEffect(() => {
    const stop = () => { dragSelectRef.current = false }
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }, [])

  const canEditCell = (col: TableColumn) => sheet && !!col.editable && !col.render && !col.compute

  const rawValueOf = (row: TableRow, col: TableColumn): SheetEditValue => {
    const v = valueOf(row, col)
    if (typeof v === 'number') return Number.isFinite(v) ? v : null
    return v == null ? null : String(v)
  }

  const parseCellText = (col: TableColumn, row: TableRow, text: string): { ok: boolean; value: SheetEditValue } => {
    if (col.parse) {
      const parsed = col.parse(text)
      return parsed == null ? { ok: false, value: null } : { ok: true, value: parsed }
    }
    const original = valueOf(row, col)
    if (typeof original === 'number') {
      const t = text.trim()
      if (!t) return { ok: true, value: null }
      const n = Number(t)
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, value: null }
    }
    return { ok: true, value: text }
  }

  const scrollToCell = (key: string, colKey: string, rowPos: number) => {
    const root = wrapperRef.current
    if (!root) return
    if (virtual) {
      const scroller = root.querySelector<HTMLElement>('.cf-table-scroll')
      if (scroller) {
        const top = rowPos * rowHeight
        const bottom = top + rowHeight
        if (top < scroller.scrollTop) scroller.scrollTop = top
        else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight
      }
      return
    }
    window.requestAnimationFrame(() => {
      for (const td of root.querySelectorAll<HTMLElement>('td[data-rk]')) {
        if (td.dataset.rk === key && td.dataset.ck === colKey) {
          td.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          break
        }
      }
    })
  }

  const moveToPos = (nr: number, nc: number, extend = false, from?: { key: string; col: string }) => {
    if (!rowsView.length || !colsView.length) return
    let lo = 0
    let hi = rowsView.length - 1
    if (view.pageSize > 0) {
      lo = view.page * view.pageSize
      hi = Math.min(rowsView.length - 1, lo + view.pageSize - 1)
    }
    const row = Math.max(lo, Math.min(hi, nr))
    const col = Math.max(0, Math.min(colsView.length - 1, nc))
    const key = rowsView[row].key
    const colKey = colsView[col].key
    setSel((prev) => {
      if (extend) {
        const anchor = prev?.anchor ?? (from ? { key: from.key, col: from.col } : { key, col: colKey })
        return { anchor, focus: { key, col: colKey } }
      }
      return { anchor: { key, col: colKey }, focus: { key, col: colKey } }
    })
    scrollToCell(key, colKey, row)
  }

  const moveSelectionBy = (fromKey: string, fromCol: string, dr: number, dc: number, extend = false) => {
    const r = posOfKey.get(fromKey)
    const c = colPos.get(fromCol)
    if (r == null || c == null) return
    moveToPos(r + dr, c + dc, extend, { key: fromKey, col: fromCol })
  }

  const applyChanges = async (changes: CellChange[], { record = true }: { record?: boolean } = {}) => {
    if (!changes.length) return
    setEditingBusy(true)
    const applied: CellChange[] = []
    try {
      for (const ch of changes) {
        const item = rowsView.find((x) => x.key === ch.key)
        const col = colsView.find((c) => c.key === ch.col) ?? columns.find((c) => c.key === ch.col)
        if (!col || !canEditCell(col)) continue
        const before = item ? rawValueOf(item.row, col) : ch.before
        if (before === ch.after) continue
        const ovKey = sheetCellKey(ch.key, ch.col)
        setOverrides((prev) => {
          const next = new Map(prev)
          next.set(ovKey, ch.after)
          return next
        })
        if (item && onCellEdit) await onCellEdit(item.row, col, ch.after, item.index)
        else if (onCellEditKey) await onCellEditKey(ch.key, ch.col, ch.after, before)
        applied.push({ ...ch, before })
      }
    } finally {
      setEditingBusy(false)
    }
    if (record && applied.length) {
      setUndoStack((prev) => [...prev.slice(-99), applied])
      setRedoStack([])
    }
  }

  const undoCells = async () => {
    const batch = undoStack[undoStack.length - 1]
    if (!batch?.length) return
    setUndoStack((prev) => prev.slice(0, -1))
    const inverse = invertSheetChanges(batch)
    await applyChanges(inverse, { record: false })
    setRedoStack((prev) => [...prev.slice(-99), batch])
  }

  const redoCells = async () => {
    const batch = redoStack[redoStack.length - 1]
    if (!batch?.length) return
    setRedoStack((prev) => prev.slice(0, -1))
    const forward = batch.map((ch) => ({ key: ch.key, col: ch.col, before: ch.before, after: ch.after }))
    await applyChanges(forward, { record: false })
    setUndoStack((prev) => [...prev.slice(-99), batch])
  }

  const startEditingCell = (key: string, colKey: string, initial?: string) => {
    const item = rowsView.find((x) => x.key === key)
    const col = colsView.find((c) => c.key === colKey)
    if (!item || !col || !canEditCell(col)) return false
    setSel({ anchor: { key, col: colKey }, focus: { key, col: colKey } })
    setDraft(initial !== undefined ? initial : textOf(item.row, col))
    setEditing({ key, col: colKey })
    return true
  }

  const cancelEdit = () => setEditing(null)

  const commitEdit = async (move?: { dr: number; dc: number }) => {
    const cur = editingRef.current
    if (!cur || !onCellEdit) return
    const item = rowsView.find((x) => x.key === cur.key)
    const col = colsView.find((c) => c.key === cur.col)
    setEditing(null)
    if (!item || !col || !canEditCell(col)) return
    const parsed = parseCellText(col, item.row, draftRef.current)
    if (!parsed.ok) return
    const before = rawValueOf(item.row, col)
    if (before !== parsed.value) {
      await applyChanges([{ key: cur.key, col: cur.col, before, after: parsed.value }])
    }
    if (move) moveSelectionBy(cur.key, cur.col, move.dr, move.dc)
  }

  const beginEditAtFocus = (initial?: string) => {
    if (!selRect || !sel) return false
    const item = rowsView[selRect.focusR]
    const col = colsView[selRect.focusC]
    if (!item || !col) return false
    return startEditingCell(item.key, col.key, initial)
  }

  const clearSelectionCells = async () => {
    if (!selRect) return
    const changes: CellChange[] = []
    for (let r = selRect.r0; r <= selRect.r1; r++) {
      const item = rowsView[r]
      if (!item) continue
      for (let c = selRect.c0; c <= selRect.c1; c++) {
        const col = colsView[c]
        if (!col || !canEditCell(col)) continue
        const before = rawValueOf(item.row, col)
        if (before === null || before === '') continue
        changes.push({ key: item.key, col: col.key, before, after: null })
      }
    }
    await applyChanges(changes)
  }

  const copySelection = async () => {
    if (!selRect) return
    const slice = rowsView.slice(selRect.r0, Math.min(selRect.r1, selRect.r0 + 9999) + 1)
    const cols = colsView.slice(selRect.c0, selRect.c1 + 1)
    if (!slice.length || !cols.length) return
    const matrix = slice.map(({ row }) => cols.map((c) => textOf(row, c)))
    await copyText(serializeClipboardTable(matrix))
  }

  const applyPastedText = async (text: string) => {
    if (!sheet) return
    const matrix = parseClipboardTable(text)
    if (!matrix.length) return
    const anchor = sel?.anchor ?? (rowsView[0] && colsView[0] ? { key: rowsView[0].key, col: colsView[0].key } : null)
    if (!anchor) return
    const startR = posOfKey.get(anchor.key)
    const startC = colPos.get(anchor.col)
    if (startR == null || startC == null) return
    const width = Math.max(...matrix.map((r) => r.length))
    const changes: CellChange[] = []
    for (let i = 0; i < matrix.length; i++) {
      const item = rowsView[startR + i]
      if (!item) break
      for (let j = 0; j < width; j++) {
        const col = colsView[startC + j]
        if (!col || !canEditCell(col)) continue
        const raw = matrix[i]?.[j] ?? ''
        const parsed = parseCellText(col, item.row, raw)
        if (!parsed.ok) continue
        const before = rawValueOf(item.row, col)
        if (before === parsed.value) continue
        changes.push({ key: item.key, col: col.key, before, after: parsed.value })
      }
    }
    const lastR = Math.min(rowsView.length - 1, startR + matrix.length - 1)
    const lastC = Math.min(colsView.length - 1, startC + width - 1)
    setSel({
      anchor: { key: rowsView[startR].key, col: colsView[startC].key },
      focus: { key: rowsView[lastR].key, col: colsView[lastC].key },
    })
    await applyChanges(changes)
  }

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text) await applyPastedText(text)
    } catch {
      /* 剪贴板权限被拒时等待 paste 事件兜底 */
    }
  }

  const gridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!sheet) return
    const target = e.target as HTMLElement
    if (target.closest('input,textarea,select')) return
    const mod = e.metaKey || e.ctrlKey
    const key = e.key
    if (mod && key.toLowerCase() === 'z') {
      e.preventDefault()
      if (e.shiftKey) void redoCells()
      else void undoCells()
      return
    }
    if (mod && key.toLowerCase() === 'y') { e.preventDefault(); void redoCells(); return }
    if (mod && key.toLowerCase() === 'a') {
      e.preventDefault()
      if (rowsView.length && colsView.length) {
        setSel({
          anchor: { key: rowsView[0].key, col: colsView[0].key },
          focus: { key: rowsView[rowsView.length - 1].key, col: colsView[colsView.length - 1].key },
        })
      }
      return
    }
    if (mod && key.toLowerCase() === 'c') { e.preventDefault(); void copySelection(); return }
    if (mod && key.toLowerCase() === 'v') { e.preventDefault(); void pasteFromClipboard(); return }
    if (key === 'Escape') { e.preventDefault(); cancelEdit(); setSel(null); return }
    if (!selRect || !sel) {
      if (rowsView.length && colsView.length && key.startsWith('Arrow')) {
        e.preventDefault()
        moveToPos(0, 0)
      }
      return
    }
    if (key === 'ArrowUp') { e.preventDefault(); moveSelectionBy(sel.focus.key, sel.focus.col, -1, 0, e.shiftKey); return }
    if (key === 'ArrowDown') { e.preventDefault(); moveSelectionBy(sel.focus.key, sel.focus.col, 1, 0, e.shiftKey); return }
    if (key === 'ArrowLeft') { e.preventDefault(); moveSelectionBy(sel.focus.key, sel.focus.col, 0, -1, e.shiftKey); return }
    if (key === 'ArrowRight') { e.preventDefault(); moveSelectionBy(sel.focus.key, sel.focus.col, 0, 1, e.shiftKey); return }
    if (key === 'Tab') {
      e.preventDefault()
      let nr = selRect.focusR
      let nc = selRect.focusC + (e.shiftKey ? -1 : 1)
      if (nc >= colsView.length) { nc = 0; nr = Math.min(rowsView.length - 1, nr + 1) }
      else if (nc < 0) { nc = colsView.length - 1; nr = Math.max(0, nr - 1) }
      moveToPos(nr, nc)
      return
    }
    if (key === 'Enter' || key === 'F2') {
      e.preventDefault()
      beginEditAtFocus()
      return
    }
    if (key === 'Delete') {
      e.preventDefault()
      void clearSelectionCells()
      return
    }
    if (key.length === 1 && !mod && !e.altKey) {
      if (beginEditAtFocus(key)) e.preventDefault()
    }
  }

  const handlePaste = (e: ReactClipboardEvent<HTMLDivElement>) => {
    if (!sheet) return
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (!text) return
    e.preventDefault()
    void applyPastedText(text)
  }

  const cellPointerDown = (e: ReactPointerEvent<HTMLTableCellElement>, key: string, colKey: string) => {
    if (!sheet || e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('input,button,select,a,textarea')) return
    const hadEdit = !!editingRef.current
    if (hadEdit) void commitEdit()
    dragSelectRef.current = true
    wrapperRef.current?.focus({ preventScroll: true })
    if (!hadEdit) e.preventDefault()
    setSel((prev) => {
      if (e.shiftKey && prev) return { anchor: prev.anchor, focus: { key, col: colKey } }
      return { anchor: { key, col: colKey }, focus: { key, col: colKey } }
    })
  }

  const cellPointerEnter = (e: ReactPointerEvent<HTMLTableCellElement>, key: string, colKey: string) => {
    if (!sheet || !dragSelectRef.current || e.buttons !== 1) return
    setSel((prev) => (prev ? { anchor: prev.anchor, focus: { key, col: colKey } } : { anchor: { key, col: colKey }, focus: { key, col: colKey } }))
  }

  const renderCell = (ctx: TableCellContext) => {
    if (!sheet || !canEditCell(ctx.column)) return undefined
    if (editing?.key !== ctx.rowKey || editing.col !== ctx.column.key) return undefined
    return (
      <input
        className="cf-cell-edit"
        value={draft}
        autoFocus
        aria-label={`编辑 ${ctx.column.label}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') {
            e.preventDefault()
            void commitEdit({ dr: e.shiftKey ? -1 : 1, dc: 0 })
          } else if (e.key === 'Tab') {
            e.preventDefault()
            void commitEdit({ dr: 0, dc: e.shiftKey ? -1 : 1 })
          } else if (e.key === 'Escape') {
            e.preventDefault()
            cancelEdit()
          }
        }}
        onBlur={() => { void commitEdit() }}
      />
    )
  }

  const getCellProps = (ctx: TableCellContext): TableCellExtraProps | undefined => {
    if (!sheet) return undefined
    const selected = !!selRect && ctx.rowPos >= 0
      && ctx.rowPos >= selRect.r0 && ctx.rowPos <= selRect.r1
      && ctx.colIndex >= selRect.c0 && ctx.colIndex <= selRect.c1
    const active = !!sel && sel.focus.key === ctx.rowKey && sel.focus.col === ctx.column.key
    const canEdit = canEditCell(ctx.column)
    const style: CSSProperties | undefined = selected || active
      ? {
          ...(selected ? { background: 'var(--primary-weak)' } : null),
          ...(active ? { boxShadow: 'inset 0 0 0 1px var(--primary-line)' } : null),
        }
      : undefined
    return {
      className: `${selected ? 'cf-cell-sel' : ''}${active ? ' cf-cell-active' : ''}`.trim() || undefined,
      style,
      title: [ctx.title, canEdit ? '双击或回车编辑' : ''].filter(Boolean).join(' · ') || undefined,
      'data-rk': ctx.rowKey,
      'data-ck': ctx.column.key,
      onPointerDown: (e) => cellPointerDown(e, ctx.rowKey, ctx.column.key),
      onPointerEnter: (e) => cellPointerEnter(e, ctx.rowKey, ctx.column.key),
      onDoubleClick: canEdit ? (e) => {
        e.stopPropagation()
        startEditingCell(ctx.rowKey, ctx.column.key)
      } : undefined,
    }
  }

  const rowMenuExtra = (ctx: { row: TableRow; column?: TableColumn; rowIndex: number; itemKey: string }): ContextMenuItem[] => {
    const col = ctx.column
    if (!col || !canEditCell(col)) return []
    return [{
      id: 'edit-cell',
      section: '编辑',
      icon: '✎',
      label: `编辑「${col.label}」`,
      onClick: () => { startEditingCell(ctx.itemKey, col.key) },
    }]
  }

  const focusPos = sel ? posOfKey.get(sel.focus.key) : undefined
  const focusItem = focusPos != null ? rowsView[focusPos] : null
  const focusCol = sel ? colsView.find((c) => c.key === sel.focus.col) ?? null : null
  const focusValue = focusItem && focusCol ? textOf(focusItem.row, focusCol) : ''
  const focusEditable = !!focusCol && canEditCell(focusCol)
  const selLabel = selRect
    ? (selRect.r0 === selRect.r1 && selRect.c0 === selRect.c1
      ? colAddress(selRect.focusR, selRect.focusC)
      : `${colAddress(selRect.r0, selRect.c0)}:${colAddress(selRect.r1, selRect.c1)}`)
    : '—'

  return (
    <div
      ref={wrapperRef}
      className="cf-sheet"
      tabIndex={sheet ? 0 : undefined}
      aria-label={sheet ? '可编辑表格，方向键移动，回车编辑，支持整片粘贴' : undefined}
      onKeyDown={sheet ? gridKeyDown : undefined}
      onPaste={sheet ? handlePaste : undefined}
    >
      {sheet ? (
        <div className="cf-sheet-bar">
          <span className="cf-sheet-ref" title="当前单元格 / 选区">{selLabel}</span>
          {overrides.size ? <span className="cf-sheet-dirty" title="修改按行主键保存在当前会话，翻页/排序后仍保留">{overrides.size} 格已改</span> : null}
          <input
            className="cf-sheet-input"
            value={editing ? draft : focusValue}
            placeholder={focusEditable ? '输入内容，或直接粘贴整片单元格' : '选中可编辑单元格'}
            aria-label="单元格内容"
            disabled={!focusEditable && !editing}
            onFocus={(e) => { if (!editingRef.current) e.currentTarget.select() }}
            onBlur={() => { if (editingRef.current) void commitEdit() }}
            onChange={(e) => {
              if (!focusItem || !focusCol || !canEditCell(focusCol)) return
              if (!editingRef.current) startEditingCell(focusItem.key, focusCol.key, e.target.value)
              else setDraft(e.target.value)
            }}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') {
                e.preventDefault()
                if (!editingRef.current && focusItem && focusCol) startEditingCell(focusItem.key, focusCol.key)
                else void commitEdit({ dr: e.shiftKey ? -1 : 1, dc: 0 })
              } else if (e.key === 'Tab') {
                e.preventDefault()
                void commitEdit({ dr: 0, dc: e.shiftKey ? -1 : 1 })
              } else if (e.key === 'Escape') {
                e.preventDefault()
                cancelEdit()
              }
            }}
          />
          <button
            type="button"
            className="cf-btn"
            disabled={!undoStack.length || editingBusy}
            title="撤销 (⌘Z)"
            onClick={() => void undoCells()}
          >
            撤销
          </button>
          <button
            type="button"
            className="cf-btn"
            disabled={!redoStack.length || editingBusy}
            title="重做 (⇧⌘Z / ⌘Y)"
            onClick={() => void redoCells()}
          >
            重做
          </button>
        </div>
      ) : null}
      <DataTable
        {...rest}
        columns={columns}
        rows={displayRows}
        rowKey={rowKey}
        virtual={virtual}
        rowHeight={rowHeight}
        pageSize={pageSize}
        onViewChange={onViewChange}
        renderCell={renderCell}
        getCellProps={getCellProps}
        rowMenuExtra={rowMenuExtra}
      />
    </div>
  )
}
