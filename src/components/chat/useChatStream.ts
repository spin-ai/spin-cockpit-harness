/**
 * 流式回复的订阅：CHAT 的机器人会话 / BOT 页 / 小龙共用一份。
 *
 * 主进程只往三条现有频道推：`harness:bot-delta`（增量）、`harness:bot-tool`
 * （正在调哪个工具）、`harness:bot-phase`（thinking / done）。都是按 `botId`
 * 分片的，所以这里只认自己的 id，别人的增量一律丢弃。
 *
 * 增量按帧合并（requestAnimationFrame）：每个 delta 都 setState 会把长会话
 * 拖成幻灯片。
 */
import { startTransition, useCallback, useEffect, useRef, useState } from "react";

export type ChatStreamPhase = "idle" | "thinking" | "tool" | "done";

export function useChatStream(botId: string | null) {
  const [stream, setStream] = useState("");
  const [tool, setTool] = useState<string | null>(null);
  const [phase, setPhase] = useState<ChatStreamPhase>("idle");
  const buf = useRef("");
  const raf = useRef(0);

  const reset = useCallback(() => {
    buf.current = "";
    if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0; }
    setStream("");
    setTool(null);
    setPhase("idle");
  }, []);

  useEffect(() => {
    reset();
    if (!botId) return;
    const offDelta = window.harness.onBotDelta?.((payload) => {
      if (payload.botId !== botId) return;
      buf.current += payload.delta;
      if (raf.current) return;
      raf.current = requestAnimationFrame(() => {
        raf.current = 0;
        const next = buf.current;
        buf.current = "";
        if (next) startTransition(() => setStream((prev) => prev + next));
      });
    });
    const offTool = window.harness.onBotTool?.((payload) => {
      if (payload.botId !== botId) return;
      setTool(payload.phase === "start" ? payload.name : null);
    });
    const offPhase = window.harness.onBotPhase?.((payload) => {
      if (payload.botId !== botId) return;
      setPhase(payload.phase);
    });
    return () => {
      offDelta?.(); offTool?.(); offPhase?.();
      if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0; }
      buf.current = "";
    };
  }, [botId, reset]);

  return { stream, tool, phase, reset };
}
