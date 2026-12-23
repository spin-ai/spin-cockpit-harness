/**
 * Composer 的「模型 / 思考档」合并入口（对齐 ZCode 的 ModelConfigSelect）。
 *
 * 一个触发器显示模型名 + 当前思考档；菜单按供应商分组列模型，下面是一条离散思考档滑杆。
 * 选模型 / 调档后菜单保持打开；点外部或 Esc 关闭。不在这里管发送 / 会话状态。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDownIcon } from "../Icons";
import { useT } from "../../i18n";

export interface ComposerModelChoice {
  provider: string;
  id: string;
  name: string;
}

export function ComposerModelPicker({
  model,
  models,
  levels = [],
  thinking = null,
  levelLabel,
  placeholder,
  disabled = false,
  onSelectModel,
  onSelectThinking,
  onFocusInput,
  openSignal = 0,
  onOpened,
  closeSignal = 0,
  scopeKey = "",
}: {
  model: ComposerModelChoice | null;
  models: ComposerModelChoice[];
  /** 原始思考档 value 列表（按来源顺序，不重排） */
  levels?: string[];
  thinking?: string | null;
  levelLabel?: (level: string) => string;
  placeholder?: string;
  disabled?: boolean;
  onSelectModel: (model: ComposerModelChoice) => void | Promise<void>;
  onSelectThinking?: (level: string) => void | Promise<void>;
  onFocusInput?: () => void;
  /** 外部快捷键（Ctrl+M）递增这个数即可打开菜单 */
  openSignal?: number;
  /** 菜单打开时通知外层（用于关掉另一个 composer 菜单） */
  onOpened?: () => void;
  /** 外层递增这个数即可关闭菜单 */
  closeSignal?: number;
  /** 会话 / 作用域标识：变化时自动关闭菜单，避免旧会话的菜单残留 */
  scopeKey?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => {
    const map = new Map<string, ComposerModelChoice[]>();
    for (const item of models) {
      const provider = item.provider || "";
      const list = map.get(provider);
      if (list) list.push(item);
      else map.set(provider, [item]);
    }
    return [...map.entries()].map(([provider, items]) => ({ provider, items }));
  }, [models]);
  const multiProvider = groups.length > 1;
  const levelIndex = thinking ? levels.indexOf(thinking) : -1;
  const labelOfLevel = (level: string) => (levelLabel ? levelLabel(level) : level);
  const currentName = model?.name?.trim() || placeholder || t("chat.model.select", "选择模型");
  // 关闭 / 无效档位不显示占位（ZCode：关闭或无效选择为空槽）
  const thinkingText = model && levelIndex >= 0 ? labelOfLevel(levels[levelIndex]) : "";
  const isOff = (level: string) => /^(off|disabled|false|no|none|nothink|no-think|no_think)$/i.test(level);
  const showEffort = Boolean(model && onSelectThinking && levels.length > 0 && !(levels.length === 1 && isOff(levels[0])));
  const canOpen = !disabled && models.length > 0;

  const close = (focusInput = false) => {
    setOpen(false);
    setPos(null);
    if (focusInput) onFocusInput?.();
  };

  const openMenu = () => {
    if (!canOpen) return;
    if (open) { close(); return; }
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = 264;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, r.left));
    const bottom = Math.max(8, window.innerHeight - r.top + 8);
    const maxHeight = Math.max(120, Math.min(window.innerHeight * 0.6, r.top - 16));
    setPos({ left, bottom, maxHeight });
    setOpen(true);
    onOpened?.();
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
    if (!openSignal || !canOpen) return;
    const r = triggerRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = 264;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, r.left));
    const bottom = Math.max(8, window.innerHeight - r.top + 8);
    const maxHeight = Math.max(120, Math.min(window.innerHeight * 0.6, r.top - 16));
    setPos({ left, bottom, maxHeight });
    setOpen(true);
    onOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
      setPos(null);
      const el = e.target as HTMLElement | null;
      const focusable = el?.closest?.('button,a,input,select,textarea,[contenteditable="true"]');
      if (!focusable) window.setTimeout(() => onFocusInput?.(), 0);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      }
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
      const first = popRef.current?.querySelector<HTMLButtonElement>('button[role="menuitemradio"]:not(:disabled)');
      first?.focus();
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="ds-model ds-model-composer"
        disabled={disabled || models.length === 0}
        title={t("chat.model.pick", "选择模型（对下一次运行生效）")}
        aria-label={[currentName, thinkingText].filter(Boolean).join(" · ")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={openMenu}
      >
        <span className="ellipsis">{currentName}</span>
        {thinkingText ? <span className="ds-effort">{thinkingText}</span> : null}
        <ChevronDownIcon size={11} />
      </button>
      {open && pos && createPortal(
        <div
          ref={popRef}
          className="ds-model-pop ds-composer-model-pop"
          style={{ left: pos.left, bottom: pos.bottom, maxHeight: pos.maxHeight }}
          role="menu"
          aria-label={t("chat.model.select", "选择模型")}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if ((e.target as HTMLElement).closest("input")) return;
            const items = Array.from(popRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]:not(:disabled)') ?? []);
            if (!items.length) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const current = items.indexOf(document.activeElement as HTMLButtonElement);
              const delta = e.key === "ArrowDown" ? 1 : -1;
              const next = current < 0 ? 0 : (current + delta + items.length) % items.length;
              items[next]?.focus();
            }
          }}
        >
          {groups.map((group, gi) => (
            <div key={`${group.provider}:${gi}`} className="ds-model-group">
              {multiProvider ? <div className="ds-model-provider">{group.provider || t("chat.model.group", "模型")}</div> : null}
              {group.items.map((item) => {
                const on = Boolean(model && model.provider === item.provider && model.id === item.id);
                return (
                  <button
                    key={`${item.provider}:${item.id}`}
                    type="button"
                    className={`ds-model-item${on ? " on" : ""}`}
                    role="menuitemradio"
                    aria-checked={on}
                    onClick={() => { void onSelectModel(item); }}
                  >
                    <b>{item.name}</b>
                  </button>
                );
              })}
            </div>
          ))}
          {showEffort ? (
            <div className="ds-model-effort">
              <div className="ds-model-sep" />
              <div className="ds-effort-head">
                <span>{t("chat.think.title", "思考档")}</span>
                <b>{levelIndex >= 0 ? labelOfLevel(levels[levelIndex]) : t("chat.think.unset", "未设置")}</b>
              </div>
              <input
                className="ds-effort-range"
                type="range"
                min={0}
                max={levels.length - 1}
                step={1}
                value={levelIndex >= 0 ? levelIndex : 0}
                disabled={disabled || levels.length <= 1}
                aria-label={t("chat.think.title", "思考档")}
                aria-valuetext={levelIndex >= 0 ? labelOfLevel(levels[levelIndex]) : ""}
                onChange={(e) => {
                  const next = levels[Number(e.target.value)];
                  if (next != null && onSelectThinking) void onSelectThinking(next);
                }}
              />
            </div>
          ) : null}
        </div>,
        document.body,
      )}
    </>
  );
}
