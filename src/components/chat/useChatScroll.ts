/**
 * 会话滚动：CHAT / BOT / 小A同学共用一份。
 *
 * 三条规矩（抽出来之前三个面板各写一遍，行为全不一样）：
 *  - 贴底才跟随：距底 ≤24px 视为贴底，流式追加跟着走；用户一上翻就停跟随；
 *  - 上翻后新消息只计数（「N 条新消息 ↓」），不抢滚动位置；
 *  - 长会话窗口化：先画最近 40 块，「加载更早」时用 `scrollHeight - scrollTop`
 *    把阅读位置钉住，不然内容挂到顶上之后视口会跳。
 */
import { useCallback, useEffect, useRef, useState } from "react";

export const CHAT_WINDOW = 40;
/** 距底多少算「贴底」 */
export const NEAR_BOTTOM = 24;

export function useChatScroll({ count, contentKey, streamKey, resetKey, total }: {
  /** 消息条数（变化即判定有没有新消息） */
  count: number;
  /** 最后一条消息的正文：同条数下内容变了（编辑重发）也要跟到底 */
  contentKey?: string;
  /** 流式增量：每来一段也要跟着滚 */
  streamKey?: unknown;
  /** 会话切换：重置跟随、未读数与窗口 */
  resetKey?: string | null;
  /** 一共多少块（窗口化用）；不传则不窗口化 */
  total?: number;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const atBottomRef = useRef(true);
  const prevCount = useRef(0);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [windowCount, setWindowCount] = useState(CHAT_WINDOW);

  /** 用当前位置判定贴底 / 上翻（scroll 事件与键盘翻页共用） */
  const measure = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    stickRef.current = bottom;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
    if (bottom) setUnseen(0);
  }, []);

  const stickToBottom = useCallback(() => {
    stickRef.current = true;
    atBottomRef.current = true;
  }, []);

  const pauseStick = useCallback(() => {
    stickRef.current = false;
  }, []);

  const jumpToBottom = useCallback(() => {
    stickRef.current = true;
    atBottomRef.current = true;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setAtBottom(true);
    setUnseen(0);
  }, []);

  // 新消息 / 内容变化：贴底就跟，上翻就只计数
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    if (stickRef.current && atBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setAtBottom(true);
      setUnseen(0);
    } else if (count > prevCount.current) {
      setUnseen((n) => n + (count - prevCount.current));
    }
    prevCount.current = count;
  }, [count, contentKey]);

  // 流式增量：用户还在底部就继续跟
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [streamKey]);

  // 切会话：跟随、未读、窗口都回到初始
  useEffect(() => {
    stickRef.current = true;
    atBottomRef.current = true;
    setAtBottom(true);
    setUnseen(0);
    setWindowCount(CHAT_WINDOW);
    prevCount.current = 0;
  }, [resetKey]);

  const onWheel = useCallback((event: React.WheelEvent) => {
    if (event.deltaY < 0) stickRef.current = false;
  }, []);

  /** 窗口化：只画最近 N 块；追加一页时钉住阅读位置 */
  const totalCount = Number(total ?? count) || 0;
  const hidden = Math.max(0, totalCount - windowCount);
  const shownFrom = hidden;
  const loadEarlier = useCallback(() => {
    const el = bodyRef.current;
    const keep = el ? el.scrollHeight - el.scrollTop : 0;
    setWindowCount((n) => n + CHAT_WINDOW);
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - keep; });
  }, []);

  return {
    bodyRef, atBottom, unseen,
    measure, onScroll: measure, onWheel, jumpToBottom, stickToBottom, pauseStick,
    hidden, shownFrom, loadEarlier, windowCount,
  };
}
