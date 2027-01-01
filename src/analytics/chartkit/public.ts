/**
 * Cockpit Harness ChartKit 公开入口（供插件 iframe / 原生面板打包使用）。
 * 由 scripts/export-plugin-public.mjs 打成 plugin-public/chartkit/dist/cockpit-chartkit.js 并提供 CSS / d.ts。
 */
export { RecipeChart } from './RecipeChart'
export { DataTable, valueOf, textOf } from './DataTable'
export type {
  DataTableProps, TableColumn, TableRow, TableAggregate, CellRule, TableCellContext,
  TableCellExtraProps, TableViewSnapshot, TableState, TableExprDef,
} from './DataTable'
export { SheetTable } from './SheetTable'
export type { SheetTableProps } from './SheetTable'
export { PivotTable } from './PivotTable'
export type { PivotServerData, PivotMeasure, PivotRule } from './PivotTable'
export type { PivotAgg, PivotRow, PivotSort, PivotNode, DisplayRow } from './pivotModel'
export { GraphicalTable } from './GraphicalTable'
export type { GraphicalColumn, GraphicalTableProps, GraphicalTone } from './GraphicalTable'
export { WaferLegend } from './WaferLegend'
export type { LegendBin } from './WaferLegend'
export { ContextMenuHost, openContextMenu } from '../ContextMenu'
export type { ContextMenuItem } from '../ContextMenu'
export { RECIPE_SCHEMAS, RECIPE_TYPES, channelOptions, makeRecipe } from './recipeSchema'
export type { ChannelKind, ChannelKey, ChannelSpec, OptionKind, OptionKey, OptionSpec, RecipeGroup, TypeSpec } from './recipeSchema'
export {
  normalizeRecipeTable, suggestRecipe, isChartRecipe, applyComputed, buildRecipeFacets, buildRecipeChart,
} from './recipe'
export type {
  ChartRecipe, RecipeAgg, RecipeChartType, RecipeField, RecipeTable, NormalizedRecipeTable,
  RecipeBarRow, RecipeBoxStats, RecipeChartData,
} from './recipe'
export { binColor, binTextColor, robustScale, setStateColorScheme, getStateColorScheme } from './theme'
export { BIN_PASS, BIN_PASS_LIGHT, BIN_SKIP, BIN_FAIL_PALETTE, STATE_UP, STATE_DOWN } from './theme'
export { seqColor, dedupeCells, waferBounds } from './wafer'
export type { WaferCell, WaferGeometry, WaferBounds } from './wafer'
export {
  isFilterActive, parseNum, matchNumber, numberFilterLabel, defaultFormat, matchFilter,
  filterItems, sortItems, parseClipboardTable, serializeClipboardTable,
} from './tableModel'
export type { Cell, SortDir, SortSpec, NumberFilterOp, ColFilter, Item, SortKey, FilterKey } from './tableModel'
export { sheetCellKey, applySheetOverlay, invertSheetChanges } from './sheetOverlay'
export type { SheetEditValue, SheetChange } from './sheetOverlay'
export { compileExpression, evalCompiled, evaluateExpression, ExprError } from './tableExpr'
export type { ExprValue, CompiledExpr } from './tableExpr'
export { MAX_VIRTUAL_PX, computeVirtualWindow, maxNativeScrollTop, nativeTopFromVirtual, virtualTopFromNative } from './virtualScroll'
export type { VirtualWindowInput, VirtualWindowMetrics } from './virtualScroll'
export { chartImageToDataUrl } from '../chartImage'
export { SKIA_EXPORT_WIDTH, SKIA_EXPORT_HEIGHT } from '../skia/SkiaChart'
