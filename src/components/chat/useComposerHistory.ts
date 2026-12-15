import { useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";

/**
 * 输入框的 ↑/↓ 历史翻阅：空输入或光标在开头时 ↑ 取上一条已发送消息；
 * 浏览中 ↓ 回到更新的那条，到底部恢复原来的草稿。↑/↓ 在历史里循环边界不绕回。
 */
export function useComposerHistory(
  history: string[],
  value: string,
  apply: (value: string) => void,
  inputRef: RefObject<HTMLTextAreaElement | null>,
) {
  const [index, setIndex] = useState<number | null>(null);
  const draftRef = useRef("");
  const reset = () => { if (index !== null) setIndex(null); };

  const recall = (dir: -1 | 1, event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!history.length) return false;
    const el = inputRef.current;
    const atStart = !el || (el.selectionStart === 0 && el.selectionEnd === 0);
    if (dir === 1 && index === null) return false;
    if (dir === -1 && index === null) {
      if (!(value === "" || atStart)) return false;
      event.preventDefault();
      draftRef.current = value;
      const next = history.length - 1;
      setIndex(next);
      apply(history[next]);
    } else if (dir === -1) {
      event.preventDefault();
      if (index === 0) return true;
      const next = (index ?? history.length) - 1;
      setIndex(next);
      apply(history[next]);
    } else {
      event.preventDefault();
      if (index === null) return true;
      if (index < history.length - 1) {
        const next = index + 1;
        setIndex(next);
        apply(history[next]);
      } else {
        setIndex(null);
        apply(draftRef.current);
      }
    }
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    return true;
  };

  return { recall, reset, browsing: index !== null };
}
