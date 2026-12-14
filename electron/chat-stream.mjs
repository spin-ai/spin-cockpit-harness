/**
 * 聊天流式增量的合帧器（主进程用；纯逻辑，可单测）。
 *
 * 每段模型 delta 都发一次 IPC 会被 IPC 序列化 + 渲染层调度放大成幻灯片；
 * 这里按 16ms（≈ 一帧）合并同一 messageId 的连续增量，再一次性发给渲染层。
 * 增量带 `from`（写入前的正文长度），渲染层按偏移拼到 state 上，乱序/丢帧都不会重复。
 */
export function createChatDeltaBatcher({ send, frameMs = 16, schedule = setTimeout, cancel = clearTimeout }) {
  let queue = [];
  let timer = 0;
  const flush = () => {
    if (timer) { cancel(timer); timer = 0; }
    if (!queue.length) return;
    const items = queue;
    queue = [];
    send(items);
  };
  return {
    push(item) {
      const last = queue.find((x) => x.messageId === item.messageId);
      if (last && last.from + last.delta.length === item.from) last.delta += item.delta;
      else queue.push({ ...item });
      if (timer) return;
      timer = schedule(() => {
        timer = 0;
        if (!queue.length) return;
        const items = queue;
        queue = [];
        send(items);
      }, frameMs);
    },
    flush,
    pending: () => queue.length,
  };
}
