/**
 * Chat composer 的公共外壳：CHAT（任务 / 机器人会话）与配置助手共用。
 *
 * 只负责「输入 → 发送」这一段（一个区域一行 chrome）：
 *  - 自动长高（34–168px），不发蓝、只在 `:focus-within` 给 1px hairline（样式在 .ds-composer）；
 *  - 中文输入法：候选态的回车只上屏（composition + isComposing + keyCode 229 三重判断）；
 *  - Enter 发送 / Shift+Enter 换行；关掉「Enter 发送」后 ⌘Enter 才发；
 *  - 发送是 34px 圆形箭头，发送中显示 spinner。
 *
 * 各自不同的东西（附件、Agent / 模型选择、@ 提及、快捷键…）由 `before` / `chips` /
 * `actions` / `onKeyDown` 注入，不要在这里长分支。
 */
import { useEffect, type ReactNode, type RefObject } from "react";
import { SendIcon } from "../Icons";

export function ChatComposer({
  value, onChange, onSend, inputRef, placeholder, ariaLabel,
  enterToSend = true, sending = false, sendDisabled = false, sendTitle, sendLabel, sendClassName = "",
  before, chips, actions, note, onKeyDown, disabled = false, minHeight = 34, maxHeight = 168,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  placeholder?: string;
  ariaLabel?: string;
  enterToSend?: boolean;
  sending?: boolean;
  sendDisabled?: boolean;
  /** 按钮 title / aria-label：说明这次发送是什么（派活 / 纠偏 / 只聊） */
  sendTitle?: string;
  sendLabel?: string;
  /** 额外的发送按钮类（例如 mode-dispatch） */
  sendClassName?: string;
  /** textarea 上方的内容（@ 弹层、上下文 chip、警告） */
  before?: ReactNode;
  /** 左栏 chip（Agent / 作用域 / 模型 / 审批档） */
  chips?: ReactNode;
  /** 右栏次要动作（附件 / ⋯ 菜单），发送按钮由这里渲染 */
  actions?: ReactNode;
  /** 底下一行小字（助手：密钥只显示已配置 / 未配置） */
  note?: string;
  /** 额外键盘处理：返回 true 表示已经处理（不再走 Enter 发送） */
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean | void;
  disabled?: boolean;
  minHeight?: number;
  maxHeight?: number;
}) {
  // 输入框随内容自动长高
  useEffect(() => {
    const el = inputRef?.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, minHeight), maxHeight)}px`;
  }, [value, inputRef, minHeight, maxHeight]);

  return (
    <div className="ds-composer">
      {before}
      <textarea
        className="ds-composer-input"
        ref={inputRef}
        rows={1}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // 中文输入法：候选态的回车只上屏，不能顺手把半句话发出去
          if (event.nativeEvent.isComposing || (event.nativeEvent as KeyboardEvent).keyCode === 229) return;
          if (onKeyDown?.(event)) return;
          if (event.defaultPrevented) return;
          if (event.key !== "Enter" || event.shiftKey) return;
          const mod = event.metaKey || event.ctrlKey;
          if (!enterToSend && !mod) return;
          event.preventDefault();
          onSend();
        }}
      />
      <div className="ds-composer-bar">
        <div className="composer-chips">{chips}</div>
        <div className="composer-actions">
          {actions}
          <button
            className={`ds-send ${sendClassName}`.trim()}
            disabled={sendDisabled || sending}
            title={sendTitle}
            aria-label={sendLabel || sendTitle}
            onClick={onSend}
          >
            {sending ? <span className="ds-sending" aria-hidden /> : <SendIcon size={16} />}
          </button>
        </div>
      </div>
      {note && <div className="ds-composer-note">{note}</div>}
    </div>
  );
}
