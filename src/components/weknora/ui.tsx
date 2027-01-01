import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/* ---------- icons: TDesign-style names used by the WeKnora templates ---------- */
const PATHS: Record<string, ReactNode> = {
  add: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m5 12 4.5 4.5L19 7" />,
  "chevron-left": <path d="m15 18-6-6 6-6" />,
  "chevron-right": <path d="m9 18 6-6-6-6" />,
  "chevron-down": <path d="m6 9 6 6 6-6" />,
  "chevron-up": <path d="m6 15 6-6 6 6" />,
  "chevron-left-double": <path d="m11 17-5-5 5-5M18 17l-5-5 5-5" />,
  "chevron-right-double": <path d="m13 7 5 5-5 5M6 7l5 5-5 5" />,
  more: <><circle cx="5" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="19" cy="12" r="1.2" fill="currentColor" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  filter: <path d="M3 5h18l-7 8v5l-4 2v-7L3 5Z" />,
  "filter-sort": <><path d="M4 6h16M4 12h10M4 18h6" /><path d="m17 14 0 6M14 17l3 3 3-3" /></>,
  "view-module": <><rect x="4" y="4" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" /></>,
  "view-list": <><path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r="1" fill="currentColor" /><circle cx="4" cy="12" r="1" fill="currentColor" /><circle cx="4" cy="18" r="1" fill="currentColor" /></>,
  "tree-list": <><rect x="4" y="4" width="16" height="4" rx="1" /><path d="M8 8v4h8v4M12 16v4" /></>,
  file: <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5" />,
  "file-add": <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5" /><path d="M9 15h6M12 12v6" /></>,
  "file-unknown": <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5" /><path d="M9.5 12a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4M12 18h.01" /></>,
  "file-copy": <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  "folder-open": <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1" /><path d="M3 9h18l-2 9a2 2 0 0 1-2 1.7H5.7A2 2 0 0 1 3.7 18L2 9Z" /></>,
  "folder-add": <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /><path d="M12 11v6M9 14h6" /></>,
  link: <path d="M10 13a5 5 0 0 0 7.1 0l2-2A5 5 0 0 0 12 4l-1 1M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20l1-1" />,
  download: <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16" />,
  upload: <path d="M12 17V5m0 0L8 9m4-4 4 4M4 19h16" />,
  edit: <><path d="M4 20h4L19 9l-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></>,
  refresh: <><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v5h-5" /></>,
  "close-circle": <><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6M15 9l-6 6" /></>,
  "close-circle-filled": <><circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" /><path d="m9 9 6 6M15 9l-6 6" stroke="var(--td-bg-color-container)" strokeWidth="2" fill="none" /></>,
  "error-circle": <><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" /></>,
  "error-circle-filled": <><circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" /><path d="M12 8v5M12 16h.01" stroke="var(--td-bg-color-container)" strokeWidth="2" fill="none" /></>,
  "info-circle": <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  delete: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /><path d="M10 11v5M14 11v5" /></>,
  tag: <><path d="M3 12V4h8l10 10-8 8L3 12Z" /><circle cx="7.5" cy="8.5" r="1.2" fill="currentColor" /></>,
  swap: <path d="M4 8h14m0 0-3-3m3 3-3 3M20 16H6m0 0 3-3m-3 3 3 3" />,
  queue: <><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="21" cy="12" r=".5" /></>,
  time: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  loading: <path d="M12 3a9 9 0 1 0 9 9" />,
  "chart-bar": <path d="M5 20V10M12 20V4M19 20v-7" />,
  "chart-line": <path d="m4 17 5-6 4 3 7-9" />,
  "chart-bubble": <><circle cx="7" cy="8" r="2.5" /><circle cx="16" cy="7" r="2" /><circle cx="13" cy="16" r="2.8" /><circle cx="5" cy="17" r="1.8" /></>,
  server: <><rect x="4" y="4" width="16" height="7" rx="2" /><rect x="4" y="13" width="16" height="7" rx="2" /><path d="M8 8h.01M8 17h.01" /></>,
  root: <><rect x="4" y="4" width="16" height="6" rx="1" /><path d="M8 10v4h8v6" /></>,
  "root-list": <><path d="M4 6h16M4 12h16M4 18h10" /></>,
  "check-rectangle": <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8 12 3 3 5-6" /></>,
  "stop-circle": <><circle cx="12" cy="12" r="9" /><rect x="9" y="9" width="6" height="6" rx="1" /></>,
  "arrow-right": <path d="M4 12h16m0 0-6-6m6 6-6 6" />,
  "arrow-left": <path d="M20 12H4m0 0 6-6m-6 6 6 6" />,
  "arrow-right-circle": <><circle cx="12" cy="12" r="9" /><path d="M8 12h8m0 0-3-3m3 3-3 3" /></>,
  rollback: <><path d="M4 10h10a5 5 0 0 1 0 10H9" /><path d="m8 6-4 4 4 4" /></>,
  history: <><path d="M4 12a8 8 0 1 0 2.3-5.6" /><path d="M4 4v5h5" /><path d="M12 8v4l3 2" /></>,
  "zoom-in": <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5M11 8v6M8 11h6" /></>,
  "zoom-out": <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5M8 11h6" /></>,
  rotation: <><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v5h-5" /><rect x="9" y="9" width="6" height="6" rx="1" /></>,
  jump: <path d="M14 4h6v6m0-6-9 9M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4" />,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m4 18 5-5 4 4 3-3 4 4" /></>,
  "image-error": <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m4 18 5-5 4 4 3-3 4 4M9 9h.01" /></>,
  "help-circle": <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4M12 16h.01" /></>,
  "browse": <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  "browse-off": <><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.2 3.2M6.2 6.2C3.4 8 2 12 2 12s3.5 7 10 7c1.3 0 2.5-.2 3.6-.6" /></>,
  focus: <><path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4" /><circle cx="12" cy="12" r="2.5" /></>,
  catalog: <><path d="M4 5h16v14H4z" /><path d="M4 9h16M9 9v10" /></>,
  "cloud-download": <path d="M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1 0 9H7Zm5-9v8m0 0 3-3m-3 3-3-3" />,
  save: <><path d="M5 4h11l3 3v13H5V4Z" /><path d="M8 4v5h7V4M8 20v-6h8v6" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3H9.8l-.4 2.7a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.7h4.4l.4-2.7a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z" /></>,
};

export function TIcon({ name, size = 16, className, style, spin }: { name: string; size?: number; className?: string; style?: CSSProperties; spin?: boolean }) {
  const body = PATHS[name] || PATHS.file;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"
      className={`t-icon t-icon-${name} wk-icon${spin ? " wk-spin" : ""}${className ? ` ${className}` : ""}`} style={style} aria-hidden="true">
      {body}
    </svg>
  );
}

/* ---------- light-weight TDesign-like controls ---------- */
export function WInput({ value, onChange, placeholder, prefix, clearable, onEnter, className, ariaLabel, autoFocus, type = "text", disabled, style, onFocus, onBlur }: {
  value: string; onChange: (v: string) => void; placeholder?: string; prefix?: ReactNode; clearable?: boolean;
  onEnter?: () => void; className?: string; ariaLabel?: string; autoFocus?: boolean; type?: string; disabled?: boolean;
  style?: CSSProperties; onFocus?: () => void; onBlur?: () => void;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className={`t-input__wrap wk-input${className ? ` ${className}` : ""}`} style={style}>
      <div className={`t-input t-size-m${focused ? " t-is-focused" : ""}${disabled ? " t-is-disabled" : ""}`}>
        {prefix && <span className="t-input__prefix t-input__prefix-icon">{prefix}</span>}
        <input className="t-input__inner" value={value} placeholder={placeholder} aria-label={ariaLabel || placeholder} type={type}
          autoFocus={autoFocus} disabled={disabled} spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => { setFocused(true); onFocus?.(); }}
          onBlur={() => { setFocused(false); onBlur?.(); }}
          onKeyDown={(e) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }} />
        {clearable && value && !disabled && (
          <span className="t-input__suffix t-input__suffix-clear" role="button" title="清空" aria-label="清空" onClick={() => onChange("")}>
            <TIcon name="close-circle-filled" size={15} />
          </span>
        )}
      </div>
    </div>
  );
}

export function WTextarea({ value, onChange, placeholder, rows = 6, className, disabled, autoFocus, style }: {
  value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; className?: string; disabled?: boolean; autoFocus?: boolean; style?: CSSProperties;
}) {
  return (
    <div className={`t-textarea${className ? ` ${className}` : ""}`} style={style}>
      <textarea className="t-textarea__inner" value={value} rows={rows} placeholder={placeholder} disabled={disabled} autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function WButton({ children, onClick, theme = "default", variant = "base", size = "medium", loading, icon, disabled, className, title, block, type = "button" }: {
  children?: ReactNode; onClick?: () => void; theme?: "default" | "primary" | "danger" | "warning" | "success";
  variant?: "base" | "outline" | "text" | "dashed"; size?: "small" | "medium" | "large"; loading?: boolean; icon?: ReactNode;
  disabled?: boolean; className?: string; title?: string; block?: boolean; type?: "button" | "submit";
}) {
  return (
    <button type={type} title={title} disabled={disabled || loading} onClick={onClick}
      className={`t-button t-button--variant-${variant} t-button--theme-${theme} t-size-${size}${block ? " t-button--block" : ""}${className ? ` ${className}` : ""}`}>
      {loading ? <TIcon name="loading" size={14} spin className="wk-btn-icon" /> : icon ? <span className="wk-btn-icon">{icon}</span> : null}
      {children != null && <span className="t-button__text">{children}</span>}
    </button>
  );
}

export function WCheckbox({ checked, onChange, label, disabled, indeterminate, className, title }: {
  checked: boolean; onChange: (checked: boolean) => void; label?: ReactNode; disabled?: boolean; indeterminate?: boolean; className?: string; title?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = Boolean(indeterminate); }, [indeterminate]);
  return (
    <label className={`t-checkbox${disabled ? " t-is-disabled" : ""}${checked ? " t-is-checked" : ""}${className ? ` ${className}` : ""}`} title={title}>
      <span className="t-checkbox__input-wrapper">
        <input ref={ref} type="checkbox" className="t-checkbox__input" checked={checked} disabled={disabled}
          onChange={(e) => onChange(e.target.checked)} />
        <span className="wk-check-box" aria-hidden="true">{indeterminate ? <span className="wk-check-dash" /> : checked ? <TIcon name="check" size={12} /> : null}</span>
      </span>
      {label != null && <span className="t-checkbox__label">{label}</span>}
    </label>
  );
}

export function WTag({ children, theme = "default", variant = "light", size = "small", className }: {
  children: ReactNode; theme?: "default" | "primary" | "success" | "warning" | "danger"; variant?: "light" | "light-outline" | "dark" | "outline"; size?: "small" | "medium"; className?: string;
}) {
  return <span className={`t-tag t-tag--theme-${theme} t-tag--variant-${variant} t-size-${size}${className ? ` ${className}` : ""}`}><span className="t-tag__text">{children}</span></span>;
}

export function WSpin({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <span className={`t-loading wk-loading${className ? ` ${className}` : ""}`} role="status" aria-label="加载中">
      <svg width={size} height={size} viewBox="0 0 24 24" className="wk-spin" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <circle cx="12" cy="12" r="8" opacity=".2" /><path d="M20 12a8 8 0 0 0-8-8" />
      </svg>
    </span>
  );
}

export function WPopup({ open, onClose, anchor, children, className, align = "right", width }: {
  open: boolean; onClose: () => void; anchor: ReactNode; children: ReactNode; className?: string; align?: "left" | "right"; width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("mousedown", onDown, true); document.removeEventListener("keydown", onKey, true); };
  }, [open, onClose]);
  return (
    <div className="wk-pop-anchor" ref={ref}>
      {anchor}
      {open && (
        <div className={`t-popup wk-popup ${className || ""}`} data-align={align} style={width ? { minWidth: width } : undefined}>
          <div className="t-popup__content">{children}</div>
        </div>
      )}
    </div>
  );
}

export function WToggle({ checked, onChange, label, disabled, className, title }: {
  checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; className?: string; title?: string;
}) {
  return (
    <label className={`wk-switch-wrap${className ? ` ${className}` : ""}`} title={title}>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled}
        className={`wk-switch${checked ? " is-on" : ""}`} onClick={() => onChange(!checked)}>
        <span className="wk-switch-dot" />
      </button>
      {label != null && <span className="wk-switch-label">{label}</span>}
    </label>
  );
}

export function WModal({ open, onClose, title, width = 520, children, footer }: {
  open: boolean; onClose: () => void; title?: ReactNode; width?: number; children: ReactNode; footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="wk-modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="t-dialog wk-dialog" role="dialog" aria-modal="true" style={{ width }}>
        <div className="wk-dialog-mask" />
        {title != null && (
          <header className="wk-dialog-head">
            <h3>{title}</h3>
            <button type="button" className="wk-dialog-close" title="关闭" aria-label="关闭" onClick={onClose}><TIcon name="close" size={16} /></button>
          </header>
        )}
        <div className="wk-dialog-body">{children}</div>
        {footer && <footer className="wk-dialog-foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function WSelect({ value, onChange, options, className, ariaLabel, placeholder, disabled }: {
  value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string; ariaLabel?: string; placeholder?: string; disabled?: boolean;
}) {
  return (
    <select className={`wk-select${className ? ` ${className}` : ""}`} value={value} aria-label={ariaLabel || placeholder} disabled={disabled}
      onChange={(e) => onChange(e.target.value)}>
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function boolClass(base: string, on: boolean, onClass: string) { return on ? `${base} ${onClass}` : base; }
