/**
 * Composer 左侧「＋」动作菜单（对齐 ZCode 的 plus menu）：附件、上下文、视图三组。
 * 菜单与输入框同一套 token；点击外部 / Esc 关闭，选完立即关闭。
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PlusIcon } from "../Icons";
import { useT } from "../../i18n";

export interface ComposerPlusItem {
  id: string;
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
}

export interface ComposerPlusSection {
  id: string;
  title: string;
  items: ComposerPlusItem[];
}

export function ComposerPlusMenu({
  sections,
  disabled = false,
  title,
  onOpen,
  onFocusInput,
  closeSignal = 0,
  scopeKey = "",
}: {
  sections: ComposerPlusSection[];
  disabled?: boolean;
  title?: string;
  /** 打开前回调（用于记住输入框光标位置） */
  onOpen?: () => void;
  /** 选择菜单项后把焦点还给输入框 */
  onFocusInput?: () => void;
  /** 外层递增这个数即可关闭菜单 */
  closeSignal?: number;
  /** 会话 / 作用域标识：变化时自动关闭菜单 */
  scopeKey?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const label = title || t("chat.plus.title", "添加上下文");

  const close = () => { setOpen(false); setPos(null); };
  const toggle = () => {
    if (disabled) return;
    if (open) { close(); return; }
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = 264;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, r.left));
    const bottom = Math.max(8, window.innerHeight - r.top + 8);
    const maxHeight = Math.max(120, Math.min(window.innerHeight * 0.6, r.top - 16));
    onOpen?.();
    setPos({ left, bottom, maxHeight });
    setOpen(true);
  };

  useEffect(() => {
    if (!closeSignal) return;
    setOpen(false);
    setPos(null);
  }, [closeSignal]);

  useEffect(() => {
    setOpen(false);
    setPos(null);
  }, [scopeKey]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
      setPos(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); close(); triggerRef.current?.focus(); }
    };
    const onResize = () => close();
    const onScroll = (ev: Event) => {
      const target = ev.target as Node | null;
      if (target && popRef.current?.contains(target)) return;
      close();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    const focusTimer = window.setTimeout(() => {
      const first = popRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)');
      first?.focus();
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="ds-add"
        disabled={disabled}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        <PlusIcon size={14} />
      </button>
      {open && pos && createPortal(
        <div
          ref={popRef}
          className="ds-model-pop ds-plus-pop"
          style={{ left: pos.left, bottom: pos.bottom, maxHeight: pos.maxHeight }}
          role="menu"
          aria-label={label}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            const items = Array.from(popRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? []);
            if (!items.length) return;
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const delta = e.key === "ArrowDown" ? 1 : -1;
              const next = current < 0 ? 0 : (current + delta + items.length) % items.length;
              items[next]?.focus();
            } else if (e.key === "Enter" || e.key === " " || e.key === "Tab") {
              const item = current >= 0 ? items[current] : items[0];
              if (!item) return;
              e.preventDefault();
              item.click();
            }
          }}
        >
          {sections.map((section) => (
            <div key={section.id} className="ds-plus-section">
              <div className="ds-plus-title">{section.title}</div>
              {section.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="ds-plus-item"
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={() => {
                    close();
                    item.onClick();
                    if (onFocusInput) window.requestAnimationFrame(() => onFocusInput());
                  }}
                >
                  <span className="ds-plus-label">{item.label}</span>
                  {item.hint ? <span className="ds-plus-hint">{item.hint}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
