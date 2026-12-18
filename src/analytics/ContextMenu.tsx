/**
 * 统一右键菜单（chartkit 的 frame / DataTable 用到）。
 *
 * 原始实现在 yieldmind-app 里基于 zustand；这里换成一个 ~40 行的外部 store，
 * 保持同一个对外 API（openContextMenu / ContextMenuHost / ContextMenuItem），
 * 这样 chartkit 源码一行都不用改，插件也不多带一个依赖。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";

export interface ContextMenuItem {
  id: string;
  label?: string;
  icon?: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  section?: string;
  onClick?: () => void | Promise<void>;
}

interface MenuState {
  x: number;
  y: number;
  title?: string;
  subtitle?: string;
  items: ContextMenuItem[];
}

type OpenMenu = (menu: MenuState) => void;

let openMenu: OpenMenu | null = null;

/** 在任意元素上打开统一右键菜单；输入框保留浏览器原生菜单。 */
export function openContextMenu(e: ReactMouseEvent<Element>, items: ContextMenuItem[], title?: string, subtitle?: string) {
  const target = e.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, [contenteditable="true"], [data-native-context]')) return;
  const usable = items.filter((it) => it.separator || it.label);
  if (!usable.length || !openMenu) return;
  e.preventDefault();
  e.stopPropagation();
  openMenu({ x: e.clientX, y: e.clientY, title, subtitle, items: usable });
}

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

export function ContextMenuHost() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0, ready: false });

  useEffect(() => {
    openMenu = (next) => { setMenu(next); setPos({ x: next.x, y: next.y, ready: false }); };
    return () => { openMenu = null; };
  }, []);

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    setPos({
      x: clamp(menu.x, 8, window.innerWidth - rect.width - 8),
      y: clamp(menu.y, 8, window.innerHeight - rect.height - 8),
      ready: true,
    });
  }, [menu]);

  useEffect(() => {
    if (!menu || !pos.ready) return;
    const buttons = () => Array.from(ref.current?.querySelectorAll<HTMLButtonElement>(".an-ctx-item:not(:disabled)") ?? []);
    buttons()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); setMenu(null); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = buttons();
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next]?.focus();
      }
    };
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(null); };
    const onBlur = () => setMenu(null);
    const onResize = () => setMenu(null);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
    };
  }, [menu, pos.ready]);

  if (!menu) return null;
  return createPortal(
    <div
      ref={ref}
      className="an-ctx"
      role="menu"
      style={{ left: pos.x, top: pos.y, visibility: pos.ready ? "visible" : "hidden" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {(menu.title || menu.subtitle) && (
        <div className="an-ctx-head">
          {menu.title && <b>{menu.title}</b>}
          {menu.subtitle && <span>{menu.subtitle}</span>}
        </div>
      )}
      {menu.items.map((item) => (
        item.separator ? <div key={item.id} className="an-ctx-sep" /> : (
          <button
            key={item.id}
            className={`an-ctx-item${item.danger ? " danger" : ""}`}
            role="menuitem"
            disabled={item.disabled}
            onClick={() => { setMenu(null); void item.onClick?.(); }}
          >
            <span className="an-ctx-label" title={item.label}>{item.label}</span>
            {item.hint && <span className="an-ctx-hint">{item.hint}</span>}
          </button>
        )
      ))}
    </div>,
    document.body,
  );
}
