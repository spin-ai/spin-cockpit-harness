/**
 * pi 的常驻 RPC 客户端（`pi --mode rpc`）。
 *
 * 为什么要它：JSON 模式是「一轮一个进程」，发一句话要等进程起、等模型、再等退出，
 * 对话体验比 ZCode / 终端里的 CLI 差一截，也做不了运行中纠偏（steer）和中途停止。
 * RPC 模式是一个长驻进程 + JSONL 命令/事件，和 CLI 里打字一样顺。
 *
 * 协议：docs/rpc.md、docs/rpc-commands.md、docs/json.md（事件与 JSON 模式同形状）。
 */
import { spawn } from "node:child_process";

export class PiRpc {
  constructor({ cwd, sessionId, create = false, bin = "pi", binArgs = [], extraArgs = [], env = null, onEvent = () => {}, onExit = () => {} } = {}) {
    this.cwd = cwd || process.cwd();
    this.sessionId = sessionId || "";
    this.create = create;
    this.bin = bin;
    /** 放在命令行最前面的参数：用 Electron-as-node 跑内置 pi bundle 时是 cli.js 的路径 */
    this.binArgs = Array.isArray(binArgs) ? binArgs : [];
    this.extraArgs = extraArgs;
    /** 子进程环境：GUI 启动的 Electron 拿不到登录 shell 的 PATH，调用方要传补过 PATH 的 env */
    this.env = env;
    this.onEvent = onEvent;
    this.onExit = onExit;
    this.seq = 0;
    this.pending = new Map();
    this.child = null;
    this.buf = "";
    this.closed = false;
    /** 退出原因（stderr 最后一行等）：request 在 closed 上失败时带出去，别只说「已退出」 */
    this.exitReason = "";
  }

  start() {
    if (this.child) return this;
    const args = [...this.binArgs, "--mode", "rpc", ...this.extraArgs, this.create ? "--session-id" : "--session", String(this.sessionId || "")];
    this.child = spawn(this.bin, args, { cwd: this.cwd, env: this.env || process.env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this._read(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => { this.stderr = `${this.stderr || ""}${chunk}`.slice(-8000); });
    this.child.on("error", (err) => this._die(err));
    this.child.on("exit", (code, signal) => this._die(null, { code, signal }));
    // 子进程在 request 写入前就退了 → stdin 会异步抛 EPIPE。没有这个监听，
    // 未处理的 'error' 事件会直接把主进程带走（测试里 fake-pi 立刻 exit 就能复现）。
    // 原因交给 exit 事件（退出码 + stderr 尾行）；万一来不及，下一拍自己收尾。
    this.child.stdin.on("error", () => {
      if (this.closed) return;
      setImmediate(() => { if (!this.closed) this._die(null, {}); });
    });
    return this;
  }

  _read(chunk) {
    this.buf += chunk;
    let nl;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl).replace(/\r$/, "");
      this.buf = this.buf.slice(nl + 1);
      if (!line.trim()) continue;
      let rec; try { rec = JSON.parse(line); } catch { continue; }
      if (rec?.type === "response" && rec.id && this.pending.has(rec.id)) {
        const { resolve } = this.pending.get(rec.id);
        this.pending.delete(rec.id);
        resolve(rec);
        continue;
      }
      try { this.onEvent(rec); } catch { /* 事件消费失败不影响协议 */ }
    }
  }

  _die(error, info = {}) {
    if (this.closed) return;
    this.closed = true;
    const reason = error?.code === "ENOENT"
      ? `找不到可执行文件 ${this.bin}（PATH 里没有；从 Dock / Finder 启动时读不到登录 shell 的 PATH）`
      : error?.message || `pi rpc 退出（${info.code ?? info.signal ?? "unknown"}）${this.stderr ? `：${String(this.stderr).trim().split("\n").pop()}` : ""}`;
    this.exitReason = reason;
    for (const { reject } of this.pending.values()) reject(new Error(reason));
    this.pending.clear();
    try { this.onExit(info); } catch { /* ignore */ }
  }

  request(command, extra = {}) {
    if (this.closed) return Promise.reject(new Error(this.exitReason || "pi rpc 已经退出"));
    if (!this.child) this.start();
    const id = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.child.stdin.write(`${JSON.stringify({ id, type: command, ...extra })}\n`);
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    }).then((res) => {
      if (res.success === false) throw new Error(res.error || `${command} 失败`);
      return res.data ?? {};
    });
  }

  prompt(message, { streamingBehavior = "steer" } = {}) {
    return this.request("prompt", { message, ...(streamingBehavior ? { streamingBehavior } : {}) });
  }

  steer(message) { return this.request("steer", { message }); }
  setSessionName(name) { return this.request("set_session_name", { name }); }

  /**
   * 原始记录：扩展 UI 的应答（extension_ui_response）没有命令 id 语义，不能走 request。
   * 不回包的话 pi 会一直阻塞等这个 dialog。
   */
  send(record) {
    if (!this.child || this.closed) return false;
    try { this.child.stdin.write(`${JSON.stringify(record)}\n`); return true; } catch { return false; }
  }
  abort() { return this.request("abort"); }
  getState() { return this.request("get_state"); }

  close() {
    if (!this.child) return;
    try { this.child.kill("SIGTERM"); } catch { /* ignore */ }
    this.child = null;
    this.closed = true;
  }
}

/** 从 pi 的 message 内容里取正文（和 pi-turn 同一口径） */
export function textOfPiContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (b?.type === "text" ? String(b.text || "") : "")).join("").trim();
  return "";
}
