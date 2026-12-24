/** SkiaChart 画布缩放/平移纯几何：scale ∈ [1, 8]，平移限制在内容范围内；滚轮围绕指针缩放。 */

export interface ChartView {
  scale: number
  tx: number
  ty: number
}

export const IDENTITY_VIEW: ChartView = { scale: 1, tx: 0, ty: 0 }

export function clampChartView(next: ChartView, width: number, height: number): ChartView {
  const scale = Math.max(1, Math.min(8, Number.isFinite(next.scale) ? next.scale : 1))
  const minX = width * (1 - scale)
  const minY = height * (1 - scale)
  const tx = Math.max(minX, Math.min(0, Number.isFinite(next.tx) ? next.tx : 0))
  const ty = Math.max(minY, Math.min(0, Number.isFinite(next.ty) ? next.ty : 0))
  return { scale, tx, ty }
}

export function zoomChartView(
  view: ChartView,
  opts: { mx: number; my: number; factor: number; width: number; height: number },
): ChartView {
  const { mx, my, factor, width, height } = opts
  const scale = Math.max(1, Math.min(8, view.scale * factor))
  if (scale === view.scale) return view
  const lx = (mx - view.tx) / view.scale
  const ly = (my - view.ty) / view.scale
  return clampChartView({ scale, tx: mx - lx * scale, ty: my - ly * scale }, width, height)
}

export function panChartView(
  start: ChartView,
  opts: { dx: number; dy: number; width: number; height: number },
): ChartView {
  return clampChartView({ scale: start.scale, tx: start.tx + opts.dx, ty: start.ty + opts.dy }, opts.width, opts.height)
}
