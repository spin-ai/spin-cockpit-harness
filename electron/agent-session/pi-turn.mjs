/**
 * pi 的「一轮对话」：`pi --mode json --session <id> "<text>"`。
 *
 * 为什么要按轮起进程，而不是常驻 RPC：对话面是「问一句、答一轮」的节奏，
 * 每轮退出能保证崩溃 / 超时不会把会话卡在奇怪状态；会话本身在磁盘上，进程死了也不丢。
 * 代价是没有 token 级流式（要流式就换 RPC 模式，见 pi docs/rpc.md）。
 *
 * 事件格式（docs/json.md）：JSONL，`message_end` 是权威消息，`agent_settled` 表示这轮真的结束。
 */
import { spawn } from "node:child_process";

const MAX_OUTPUT = 256 * 1024;

/**
 * @param {object} opts
 * @param {string} opts.cwd
 * @param {string} opts.sessionId
 * @param {string} opts.text
 * @param {string} [opts.bin] 默认 pi
 * @param {AbortSignal} [opts.signal]
 * @param {(message: any) => void} [opts.onMessage] 每收到一条完整 message 回调一次
 */
export function runPiTurn({ cwd, sessionId, text, bin = "pi", signal, onMessage = null, onDelta = null, onSpawn = null, timeoutMs = 10 * 60 * 1000, extraArgs = [], create = false } = {}) {
  return new Promise((resolve) => {
    // create=true 用 --session-id（不存在就建）；默认 --session（续一段已存在的会话）
    const args = ["--mode", "json", ...extraArgs, create ? "--session-id" : "--session", String(sessionId || ""), "--", String(text || "")];
    let child;
    try {
      child = spawn(bin, args, {
        cwd: cwd || process.cwd(),
        env: { ...process.env, PI_OFFLINE: process.env.PI_OFFLINE || "" },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ ok: false, error: `启动 ${bin} 失败：${String(err?.message || err)}`, messages: [], assistantText: "", code: null });
      return;
    }
    let out = "";
    let err = "";
    let settled = false;
    const messages = [];
    const finish = (patch) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      resolve({ ok: true, code: child.exitCode, stderr: err.slice(-2000), messages, ...patch });
    };
    const timer = setTimeout(() => finish({ ok: false, error: `超过 ${Math.round(timeoutMs / 1000)}s 没有结束`, assistantText: lastAssistantText(messages) }), timeoutMs);
    const onAbort = () => finish({ ok: false, error: "已取消", assistantText: lastAssistantText(messages) });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    try { onSpawn?.(child); } catch { /* ignore */ }
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      if (out.length < MAX_OUTPUT) out += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let rec; try { rec = JSON.parse(line); } catch { continue; }
        // 流式：message_update 的 text_delta 是增量的，直接往前端推
        if (rec?.type === "message_update" && rec.assistantMessageEvent?.type === "text_delta") {
          const delta = rec.assistantMessageEvent.delta;
          if (delta) { try { onDelta?.(String(delta)); } catch { /* ignore */ } }
          continue;
        }
        if (rec?.type !== "message_end" || !rec.message) continue;
        const role = rec.message.role;
        if (role !== "assistant" && role !== "toolResult") continue;
        messages.push(rec.message);
        try { onMessage?.(rec.message); } catch { /* 回调失败不影响解析 */ }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { if (err.length < 64 * 1024) err += chunk; });
    child.on("error", (e) => finish({ ok: false, error: String(e?.message || e), assistantText: lastAssistantText(messages) }));
    child.on("exit", (code, sig) => {
      finish({
        ok: code === 0,
        code,
        signal: sig || null,
        assistantText: lastAssistantText(messages),
        error: code === 0 ? null : (err.trim().split("\n").pop() || `pi 退出 ${code ?? sig}`),
      });
      if (signal) signal.removeEventListener?.("abort", onAbort);
    });
  });
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b) => (b?.type === "text" ? String(b.text || "") : "")).join("").trim();
  }
  return "";
}

function lastAssistantText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "assistant") {
      const text = textOf(messages[i].content);
      if (text) return text;
    }
  }
  return "";
}

/** assistant 消息里的工具调用（pi：content 里 type === "toolCall"） */
export function toolCallsOf(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content
    .filter((block) => block?.type === "toolCall")
    .map((block) => ({ id: String(block.id || ""), name: String(block.name || "tool"), args: block.arguments || {} }));
}

/** 工具结果（pi：role === "toolResult"，content 是文本 / 图片块） */
export function toolResultOf(message) {
  if (message?.role !== "toolResult") return null;
  return {
    id: String(message.toolCallId || ""),
    name: String(message.toolName || "tool"),
    text: textOf(message.content),
    isError: Boolean(message.isError),
  };
}

export { textOf as textOfPiContent };
