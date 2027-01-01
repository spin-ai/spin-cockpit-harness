import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Topbar（ZCode）外壳的「左栏列表插槽」。
 *
 * ZCode 的结构是「顶部主导航 + 下面一块只属于当前页的列表」：选工作台时下面
 * 是任务列表，选机器人时是机器人列表，选项目时是项目列表，选知识库时是页面树。
 * 这里由 ZChatSidebar 提供挂载点，各页面把自己原本的内部侧栏（bot-side /
 * ph-col / req-tree / workbench-side）portal 进去，避免主面里再长出一条重复侧栏。
 *
 * 槽没挂载时（别的外壳 / 侧栏收起）组件退回原位渲染，功能不丢。
 */
export const ZCodeSidebarSlotContext = createContext<HTMLElement | null>(null);

export function useZCodeSidebarSlot(): HTMLElement | null {
  return useContext(ZCodeSidebarSlotContext);
}

export function ZCodeSidebarPortal({ children, disabled = false }: { children: ReactNode; disabled?: boolean }) {
  const slot = useZCodeSidebarSlot();
  return slot && !disabled ? createPortal(children, slot) : <>{children}</>;
}
