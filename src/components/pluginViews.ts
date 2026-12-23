import type { PluginView } from "../types";

/**
 * 原生插件视图：不走 iframe，也不占独立页面 ——
 * 直接以 React 组件挂在「插件工作台」右栏（Chat 在左，面板在右）。
 *
 * iframe 插件（DeckCraft / GridCraft）是自带整套 UI 的第三方编辑器；
 * 图表分析这类「用宿主的 Chat 上下文、和对话并排看」的面板走这里。
 */
export const NATIVE_PANELS: Record<string, "analytics" | "stdf"> = { analytics: "analytics", stdf: "stdf" };

export function isNativePanelView(view: Pick<PluginView, "id" | "location"> | null | undefined): boolean {
  return Boolean(view && NATIVE_PANELS[view.id] && view.location === "workbench.panel");
}

/** 这个插件视图能不能从插件市场 / 命令面板打开（iframe 面板 / 整页 / 原生面板） */
export function isOpenablePluginView(view: PluginView | null | undefined): boolean {
  if (!view) return false;
  if (isNativePanelView(view)) return true;
  return Boolean(view.entry) && (view.location === "workbench.panel" || view.location === "workbench.page");
}
