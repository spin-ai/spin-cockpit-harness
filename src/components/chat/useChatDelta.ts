/**
 * 聊天正文的流式增量（主进程 `harness:chat-delta`）。
 *
 * 主进程不再每段 delta 重发整份 state；这里把增量按 messageId 拼起来，
 * 每帧（requestAnimationFrame）最多触发一次渲染，交给消息行叠加到 state 的正文上。
 *
 * 增量带 `from`（写入前的正文长度）：
 *   新正文 = 去掉已包含的部分后，把还没进 state 的那段拼上去。
 * 所以无论 state 广播和 delta 谁先到，结果都一致。
 */
import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import type { Message } from "../../types";

export interface ChatDeltaItem {
  threadId: string;
  messageId: string;
  kind: "text" | "thought";
  from: number;
  delta: string;
}

interface Pending { from: number; text: string }

/** 纯函数：把一段待拼增量叠到 state 的正文上（导出给测试用） */
export function mergeStreamText(base: string, pending: Pending | undefined | null): string {
  if (!pending) return base;
  const end = pending.from + pending.text.length;
  if (base.length >= end) return base; // state 已追上
  if (base.length <= pending.from) return base + pending.text;
  return base + pending.text.slice(base.length - pending.from);
}

/** 合并增量到待拼表：连续的直接拼，重叠的保留更长的，跳号的重置 */
export function pushChatDelta(map: Map<string, Pending>, item: ChatDeltaItem) {
  const cur = map.get(item.messageId);
  if (cur && cur.from + cur.text.length === item.from) {
    map.set(item.messageId, { from: cur.from, text: cur.text + item.delta });
  } else if (cur && item.from < cur.from + cur.text.length) {
    // 重叠：说明中间有一帧丢了或重复了，取覆盖更远的那份
    if (item.from + item.delta.length > cur.from + cur.text.length) map.set(item.messageId, { from: item.from, text: item.delta });
  } else {
    map.set(item.messageId, { from: item.from, text: item.delta });
  }
}

export function useChatDelta(threadId: string | null) {
  const pendingRef = useRef(new Map<string, Pending>());
  const [version, setVersion] = useState(0);
  const rafRef = useRef(0);

  // 切会话：上一段的待拼增量不能串到另一个会话里
  useEffect(() => {
    pendingRef.current = new Map();
    setVersion((v) => v + 1);
  }, [threadId]);

  useEffect(() => {
    if (!threadId || typeof window === "undefined" || !window.harness?.onChatDelta) return;
    const off = window.harness.onChatDelta((payload) => {
      const items = payload?.items || [];
      let touched = false;
      for (const item of items) {
        if (item.threadId !== threadId) continue;
        pushChatDelta(pendingRef.current, item);
        touched = true;
      }
      if (!touched || rafRef.current) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        // 流式增量是低优先级：让输入法的按键 / 滚动先上屏，再合并这一帧正文
        startTransition(() => setVersion((v) => v + 1));
      });
    });
    return () => {
      off?.();
      if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; }
    };
  }, [threadId]);

  /** 把待拼增量叠到一条消息上；没变就返回原对象（memo 行不会重渲染） */
  const apply = useCallback((m: Message): Message => {
    const pending = pendingRef.current.get(m.id);
    if (!pending) return m;
    const base = m.content || "";
    const content = mergeStreamText(base, pending);
    if (content === base) return m;
    // rev 用大整数编码「基础 rev + 当前叠加长度」：和 state 广播的整数 rev 永不相等，
    // memo 的比较器只看 rev 就能判断「这一行变了」
    return { ...m, content, rev: (Number(m.rev) || 0) * 100000 + content.length };
  }, []);

  return { version, apply };
}
