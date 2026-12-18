/**
 * Skia 图表导出：从容器里找到 `[data-skia-chart]` 画布，用注册的同一份 draw 指令
 * 在固定 1600×900 画布上重放（不是把屏幕像素截图 / 不是按当前窗口大小导出）。
 *
 * 对照 Spotfire Constraints 文档：
 * - 固定导出尺寸，不随屏幕分辨率 / 窗口大小变化；
 * - 导出强制 light 主题与白底，亮暗模式 / OS 字体抗锯齿差异不影响内容；
 * - 数字格式已在 theme.ts 统一走确定性 fmtNum（不依赖 locale / 千分位）；
 * - 只导出 2D 图（分析插件没有 3D 散点，3D 不支持导出的约束不触发）。
 */
import { getSkiaChartEntry, renderSkiaToDataUrl, SKIA_EXPORT_HEIGHT, SKIA_EXPORT_WIDTH } from "./skia/SkiaChart";

export function chartImageToDataUrl(container: Element | null | undefined): Promise<string | null> {
  if (!container) return Promise.resolve(null);
  const canvas = container.matches?.("canvas[data-skia-chart]")
    ? (container as HTMLCanvasElement)
    : container.querySelector<HTMLCanvasElement>("canvas[data-skia-chart]");
  if (!canvas) return Promise.resolve(null);
  const entry = getSkiaChartEntry(canvas);
  if (!entry) return Promise.resolve(null);
  return Promise.resolve(renderSkiaToDataUrl(entry.draw, { width: SKIA_EXPORT_WIDTH, height: SKIA_EXPORT_HEIGHT }));
}
