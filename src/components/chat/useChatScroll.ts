/**
 * 会话滚动：CHAT / BOT / 小A同学共用一份。
 *
 * 对齐 ZCode 的 bottom-lock 契约（`third-part/ZCode/docs/ui/chat-scroll-bottom-pinning.md`）：
 *  - **跟随是用户意图，不是几何瞬时值**：只有真实用户滚动能改变 FOLLOWING / DETACHED；
 *    自己贴底、补历史锚定、测高造成的 scrollTop 变化不改跟随态；
 *  - 贴底（≤48px）才跟随：流式追加 / 内容长高跟着走；用户一上翻就停跟随，
 *    新消息只计数（「N 条新消息 ↓」），绝不抢阅读位置；
 *  - 贴底写入合到 rAF 一帧一次，且用 instant（`scrollTop` 赋值）——smooth 的中间帧
 *    会被 scroll 判定误读为「离底」；
 *  - 长会话窗口化：先画最近 40 块，滚到顶部附近自动补一页并钉住阅读位置；
 *  - 切会话记住阅读位置（renderer 内存，LRU 200）：原来贴底的回来还是贴底。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { anchorActionAfterContentChange, resolveFollowingAfterScroll, type ScrollMetrics } from "./scrollAnchor";

export const CHAT_WINDOW = 40;
/** 距底多少算「贴底」（和 ZCode 同一取值；判定本身在 scrollAnchor.ts） */
export const NEAR_BOTTOM = 48;
/** 滚到离顶多近时自动补更早的内容 */
const AUTO_EARLIER_PX = 240;
/** 程序化写 scrollTop 之后这段时间内的 scroll 事件不算用户意图 */
const PROGRAMMATIC_GUARD_MS = 160;
const MEMORY_LIMIT = 200;

type ScrollMemory = { top: number; follow: boolean };
const scrollMemory = new Map<string, ScrollMemory>();

function rememberScroll(key: string, value: ScrollMemory) {
  if (!key) return;
  scrollMemory.delete(key);
  scrollMemory.set(key, value);
  while (scrollMemory.size > MEMORY_LIMIT) {
    const first = scrollMemory.keys().next().value;
    if (first === undefined) break;
    scrollMemory.delete(first);
  }
}

export function useChatScroll({ count, contentKey, streamKey, resetKey, total, windowed = true }: {
  /** 消息条数（变化即判定有没有新消息） */
  count: number;
  /** 最后一条消息的正文：同条数下内容变了（编辑重发）也要跟到底 */
  contentKey?: string;
  /** 流式增量：每来一段也要跟着滚 */
  streamKey?: unknown;
  /** 会话切换：保存 / 恢复阅读位置，重置跟随、未读数与窗口 */
  resetKey?: string | null;
  /** 一共多少块（窗口化用）；不传则不窗口化 */
  total?: number;
  /** false = 外部自己做虚拟化（不裁最近 40 块窗口，hidden 永远为 0） */
  windowed?: boolean;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const rafRef = useRef(0);
  /** scrollTop 写入时间戳：判断随后的 scroll 事件是不是自己触发的 */
  const programmaticUntilRef = useRef(0);
  const prevCountRef = useRef(0);
  const prevKeyRef = useRef(resetKey ?? "");
  const pendingRestoreRef = useRef<ScrollMemory | null>(null);
  const autoloadRafRef = useRef(0);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [windowCount, setWindowCount] = useState(CHAT_WINDOW);
  const totalRef = useRef(0);
  const windowedRef = useRef(windowed);
  windowedRef.current = windowed;
  totalRef.current = windowed ? Math.max(0, Number(total ?? count) || 0) : 0;
  const hiddenRef = useRef(0);
  hiddenRef.current = windowed ? Math.max(0, totalRef.current - windowCount) : 0;

  const pinNow = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    programmaticUntilRef.current = performance.now() + PROGRAMMATIC_GUARD_MS;
    el.scrollTop = el.scrollHeight;
  }, []);
  /** 合到一帧一次：流式里每个 delta 都同步读 scrollHeight 会逼出多次布局 */
  const schedulePin = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      if (followRef.current) pinNow();
    });
  }, [pinNow]);

  /** 用当前位置判定贴底 / 上翻（只认用户滚动；键盘翻页后也会走到这里） */
  const measure = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const metrics: ScrollMetrics = { scrollTop: el.scrollTop, viewportHeight: el.clientHeight, contentHeight: el.scrollHeight };
    // 自己贴底 / 补历史锚定触发的 scroll 只更新几何账目，不改跟随意图
    const source = performance.now() < programmaticUntilRef.current ? "programmatic" : "user";
    const near = resolveFollowingAfterScroll({ following: followRef.current, metrics, source, epsilonPx: NEAR_BOTTOM });
    followRef.current = near;
    setAtBottom((prev) => (prev === near ? prev : near));
    if (near) setUnseen((prev) => (prev ? 0 : prev));
    // 滚到顶部附近自动补更早一页（ZCode 的连续历史，不用点按钮；按钮仍在）
    if (windowedRef.current && source === "user" && !near && hiddenRef.current > 0 && el.scrollTop < AUTO_EARLIER_PX && !autoloadRafRef.current) {
      autoloadRafRef.current = requestAnimationFrame(() => {
        autoloadRafRef.current = 0;
        loadEarlierRef.current?.();
      });
    }
  }, []);

  const stickToBottom = useCallback(() => {
    followRef.current = true;
    setAtBottom(true);
    setUnseen(0);
    schedulePin();
  }, [schedulePin]);

  const pauseStick = useCallback(() => {
    followRef.current = false;
  }, []);

  const jumpToBottom = useCallback(() => {
    followRef.current = true;
    setAtBottom(true);
    setUnseen(0);
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; }
    pinNow();
  }, [pinNow]);

  // 新消息 / 内容变化：贴底就跟，上翻就只计数。
  // 用 layout effect + instant 写 scrollTop：在绘制前贴底，不会先看到一帧「被顶下去再弹回」的抖动
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const metrics: ScrollMetrics = { scrollTop: el.scrollTop, viewportHeight: el.clientHeight, contentHeight: el.scrollHeight };
    const action = anchorActionAfterContentChange({ following: followRef.current, metrics });
    if (action === "stick") {
      followRef.current = true;
      pinNow();
      setAtBottom((prev) => (prev ? prev : true));
      setUnseen((prev) => (prev ? 0 : prev));
    } else {
      const delta = count - prevCountRef.current;
      if (delta > 0) setUnseen((n) => n + delta);
    }
    prevCountRef.current = count;
  }, [count, contentKey, pinNow]);

  // 流式增量（正文 delta / 机器人增量）：用户还在底部就继续跟，同样是绘制前贴底
  useLayoutEffect(() => {
    if (!followRef.current) return;
    pinNow();
  }, [streamKey, pinNow]);

  // 内容布局变化（展开/收起工具与思考、Markdown 长高、宽度变化换行）也要跟随：
  // 观察滚动容器和它的直接子块；只在 FOLLOWING 时贴底，用户已上翻时不抢阅读位置。
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (followRef.current) schedulePin(); });
    const watchChildren = () => {
      ro.disconnect();
      ro.observe(el);
      for (const child of Array.from(el.children)) ro.observe(child);
    };
    watchChildren();
    const mo = new MutationObserver(watchChildren);
    mo.observe(el, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [schedulePin]);

  // 切会话：先存旧会话的阅读位置，再恢复新会话的（贴底 → 贴底；离底 → 原像素位置）
  useLayoutEffect(() => {
    const key = resetKey ?? "";
    const prevKey = prevKeyRef.current;
    const el = bodyRef.current;
    if (prevKey && prevKey !== key && el) {
      rememberScroll(prevKey, { top: el.scrollTop, follow: followRef.current });
    }
    if (prevKey === key && el) { /* 首次挂载 / 同会话重渲染 */ }
    prevKeyRef.current = key;
    const mem = scrollMemory.get(key);
    if (mem && !mem.follow) {
      followRef.current = false;
      setAtBottom(false);
      pendingRestoreRef.current = mem;
    } else {
      followRef.current = true;
      setAtBottom(true);
      pendingRestoreRef.current = null;
    }
    setUnseen(0);
    setWindowCount(CHAT_WINDOW);
    prevCountRef.current = 0;
  }, [resetKey]);

  // 恢复阅读位置：先 layout 写一次，下一帧再校正一次（给动态测高留一拍）
  useLayoutEffect(() => {
    const pending = pendingRestoreRef.current;
    const el = bodyRef.current;
    if (!el) return;
    if (pending) {
      const apply = () => {
        if (followRef.current) return; // 用户已经回到底部 / 发新消息，让出写入权
        programmaticUntilRef.current = performance.now() + PROGRAMMATIC_GUARD_MS;
        el.scrollTop = Math.min(pending.top, Math.max(0, el.scrollHeight - el.clientHeight));
      };
      apply();
      const raf = requestAnimationFrame(apply);
      return () => cancelAnimationFrame(raf);
    }
    if (followRef.current) pinNow();
  }, [resetKey, count === 0 ? 0 : 1, pinNow]);

  const onWheel = useCallback((event: React.WheelEvent) => {
    // 上滚立即解除跟随（不等 scroll 事件，免得同一帧的流式贴底抢回滚动权）
    if (event.deltaY < 0) followRef.current = false;
  }, []);

  /** 窗口化：只画最近 N 块；追加一页时钉住阅读位置（外部虚拟化时关闭） */
  const totalCount = windowed ? Math.max(0, Number(total ?? count) || 0) : 0;
  const hidden = windowed ? Math.max(0, totalCount - windowCount) : 0;
  const shownFrom = hidden;
  const loadEarlier = useCallback(() => {
    const el = bodyRef.current;
    if (!el || !windowedRef.current) return;
    if (followRef.current) {
      setWindowCount((n) => n + CHAT_WINDOW);
      schedulePin();
      return;
    }
    const keep = el.scrollHeight - el.scrollTop;
    setWindowCount((n) => n + CHAT_WINDOW);
    requestAnimationFrame(() => {
      const box = bodyRef.current;
      if (!box) return;
      programmaticUntilRef.current = performance.now() + PROGRAMMATIC_GUARD_MS;
      box.scrollTop = Math.max(0, box.scrollHeight - keep);
    });
  }, [schedulePin]);
  const loadEarlierRef = useRef<(() => void) | null>(null);
  loadEarlierRef.current = loadEarlier;

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (autoloadRafRef.current) cancelAnimationFrame(autoloadRafRef.current);
  }, []);

  /** 查找 / 定位到屏幕外消息：把窗口扩到包含该块（不影响后续窗口策略） */
  const revealIndex = useCallback((index: number) => {
    if (!windowedRef.current) return;
    const totalNow = Math.max(0, Number(totalRef.current) || 0);
    if (index < 0 || index >= totalNow) return;
    setWindowCount((n) => Math.max(n, totalNow - index));
  }, []);

  return {
    bodyRef, atBottom, unseen,
    measure, onScroll: measure, onWheel, jumpToBottom, stickToBottom, pauseStick,
    hidden, shownFrom, loadEarlier, revealIndex, windowCount,
  };
}
