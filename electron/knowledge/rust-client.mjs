/**
 * sagd 客户端：spawn + 一行一条 JSON 的 stdio 协议（不监听端口）。
 *
 * 边界（见 docs/arch/ARCH-sag2-rust.md §7.2）：
 *   - stdout 只走协议；stderr 由这里加 `[sagd]` 前缀转发；
 *   - 每次 IPC 都带超时；超时/崩溃都 reject 一个 `SagdError`，由调用方回退 Node；
 *   - 重启上限 3 次/60s，超过就保持 down，等下一次显式 start；
 *   - 父进程退出 / stdin EOF → 子进程自己退出；这里不注册进程级 hook，避免测试泄漏。
 *
 * 为什么不是 napi-rs：崩溃隔离 + 无 Electron ABI 矩阵（方案 §3.1）。IPC 1–3ms，检索是毫秒级，
 * 不是瓶颈。
 */

import fs from "node:fs";
import path from "node:path";
import { spawn as nodeSpawn } from "node:child_process";

export const PROTOCOL = "sagd/1";
export const SCHEMA_VERSION = 5;
export const DEFAULT_TIMEOUT_MS = 8000;
export const DEFAULT_START_TIMEOUT_MS = 4000;
export const DEFAULT_MAX_RESTARTS = 3;
export const DEFAULT_RESTART_WINDOW_MS = 60_000;
const MAX_LINE_BYTES = 8 * 1024 * 1024;

export class SagdError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SagdError";
    this.code = code;
  }
}

/** `darwin-arm64` / `linux-x64` / `win-x64`（与 scripts/build-sagd.mjs 的目录名一致）。 */
export function platformBinDir(platform = process.platform, arch = process.arch) {
  const os = platform === "win32" ? "win" : platform;
  return `${os}-${arch}`;
}

function isExecutable(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 找 sagd 二进制。顺序：显式 env → 打包后的 `process.resourcesPath/bin` → 仓库 `resources/bin`。
 * 不接受用户可写目录（方案 §10.4）。
 */
export function resolveSagdBinary({ env = process.env, resourcesPath, root } = {}) {
  const exe = process.platform === "win32" ? "sagd.exe" : "sagd";
  const dirs = [];
  if (env.COCKPIT_SAGD_BIN) dirs.push(env.COCKPIT_SAGD_BIN);
  const resources = resourcesPath ?? (typeof process.resourcesPath === "string" ? process.resourcesPath : null);
  if (resources) dirs.push(path.join(resources, "bin", platformBinDir(), exe));
  const repoRoot = root || path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
  dirs.push(path.join(repoRoot, "resources/bin", platformBinDir(), exe));
  for (const candidate of dirs) {
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function splitLines(chunk) {
  return String(chunk).split("\n").filter((line) => line.trim().length > 0);
}

/**
 * @param {{
 *   binary?: string, db?: string, spawnImpl?: Function, logger?: Console,
 *   requestTimeoutMs?: number, startTimeoutMs?: number, maxRestarts?: number,
 *   restartWindowMs?: number, onCall?: (method: string, params: object) => Promise<any> | any,
 *   env?: Record<string, string>,
 * }} [options]
 */
export function createSagdClient({
  binary,
  db,
  spawnImpl = nodeSpawn,
  logger = console,
  requestTimeoutMs = DEFAULT_TIMEOUT_MS,
  startTimeoutMs = DEFAULT_START_TIMEOUT_MS,
  maxRestarts = DEFAULT_MAX_RESTARTS,
  restartWindowMs = DEFAULT_RESTART_WINDOW_MS,
  onCall,
  env,
} = {}) {
  let child = null;
  let buffer = "";
  let nextId = 1;
  let state = "idle"; // idle | starting | ready | down | closed
  let startPromise = null;
  let lastError = null;
  let helloInfo = null;
  let callHandler = onCall || null;
  const pending = new Map();
  const restarts = [];
  const stderrTail = [];
  let callSeq = 0;

  function log(message) {
    logger?.warn?.(`[sagd] ${message}`);
  }

  function rejectAll(error) {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  }

  function writeLine(value) {
    if (!child?.stdin?.writable) throw new SagdError("no-process", "sagd 不在运行");
    child.stdin.write(`${JSON.stringify(value)}\n`);
  }

  function handleMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "call") {
      const id = message.id ?? `c${++callSeq}`;
      const method = String(message.method || "");
      const params = message.params || {};
      Promise.resolve()
        .then(() => {
          if (!callHandler) throw new SagdError("no-callback", `未注册回调：${method}`);
          return callHandler(method, params);
        })
        .then((result) => writeLine({ type: "reply", id, ok: true, result }))
        .catch((error) => {
          writeLine({ type: "reply", id, ok: false, error: { code: error.code || "callback-failed", message: error.message } });
        });
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.ok) entry.resolve(message.result);
    else entry.reject(new SagdError(message.error?.code || "rpc-error", message.error?.message || "sagd 返回错误"));
  }

  function onData(chunk) {
    buffer += chunk;
    if (buffer.length > MAX_LINE_BYTES) {
      log("单条消息超过 8MB，断开并等待重启");
      kill(new SagdError("too-large", "sagd 输出超过 8MB"));
      buffer = "";
      return;
    }
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        handleMessage(JSON.parse(line));
      } catch {
        log(`忽略非法 JSON 行：${line.slice(0, 120)}`);
      }
    }
  }

  function onStderr(chunk) {
    for (const line of splitLines(chunk)) {
      stderrTail.push(line);
      if (stderrTail.length > 30) stderrTail.shift();
      log(line.replace(/^\[sagd\]\s*/, ""));
    }
  }

  function kill(error) {
    const target = child;
    child = null;
    state = "down";
    lastError = error || lastError;
    if (target && !target.killed) {
      try {
        target.kill();
      } catch {
        // 进程可能已经退出
      }
    }
    rejectAll(error || new SagdError("crash", "sagd 已退出"));
  }

  function request(method, params = {}, { timeoutMs = requestTimeoutMs } = {}) {
    if (state !== "ready") {
      return Promise.reject(new SagdError("not-ready", `sagd 未就绪（${state}）`));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new SagdError("timeout", `sagd ${method} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        writeLine({ id, method, params });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    }).catch((error) => {
      // 超时/写失败：把子进程收掉，下一次 start() 重启
      if (error instanceof SagdError && (error.code === "timeout" || error.code === "no-process")) {
        kill(error);
      }
      throw error;
    });
  }

  async function start() {
    if (state === "ready") return helloInfo;
    if (state === "closed") throw new SagdError("closed", "sagd 客户端已关闭");
    if (startPromise) return startPromise;
    if (!binary) throw new SagdError("no-binary", "找不到 sagd 二进制");
    const now = Date.now();
    while (restarts.length && now - restarts[0] > restartWindowMs) restarts.shift();
    if (restarts.length >= maxRestarts) {
      state = "down";
      throw new SagdError("restart-limit", `${restartWindowMs}ms 内已重启 ${restarts.length} 次`);
    }
    restarts.push(now);
    state = "starting";
    startPromise = (async () => {
      const argv = db ? [binary, "--db", db] : [binary];
      const spawned = spawnImpl(argv[0], argv.slice(1), {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...(env || {}) },
        windowsHide: true,
      });
      child = spawned;
      spawned.stdout?.setEncoding?.("utf8");
      spawned.stderr?.setEncoding?.("utf8");
      spawned.stdout?.on("data", onData);
      spawned.stderr?.on("data", onStderr);
      spawned.on("error", (error) => kill(new SagdError("spawn-error", error.message)));
      spawned.on("exit", (code, signal) => {
        if (child === spawned) kill(new SagdError("crash", `sagd 退出（code=${code}, signal=${signal}）`));
      });

      // 握手：协议版本 + FTS5
      const info = await new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new SagdError("start-timeout", `sagd 握手超时（${startTimeoutMs}ms）`));
        }, startTimeoutMs);
        pending.set(id, {
          resolve: (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
          timer,
        });
        writeLine({ id, method: "hello", params: {} });
      });
      if (!String(info?.protocol || "").startsWith("sagd/")) {
        throw new SagdError("bad-handshake", `协议不兼容：${info?.protocol}`);
      }
      if (!info.fts5) throw new SagdError("no-fts5", "sidecar 的 SQLite 没有 FTS5");
      if (Number(info.schema) > SCHEMA_VERSION) {
        throw new SagdError("schema-too-new", `sidecar schema ${info.schema} > ${SCHEMA_VERSION}`);
      }
      helloInfo = info;
      state = "ready";
      return info;
    })()
      .catch((error) => {
        lastError = error;
        kill(error);
        throw error;
      })
      .finally(() => {
        startPromise = null;
      });
    return startPromise;
  }

  function status() {
    return {
      state,
      pid: child?.pid || null,
      binary: binary || null,
      db: db || null,
      restarts: restarts.length,
      lastError: lastError ? { code: lastError.code, message: lastError.message } : null,
      stderrTail: [...stderrTail],
      hello: helloInfo,
    };
  }

  async function close() {
    const target = child;
    state = "closed";
    if (!target) return;
    try {
      writeLine({ id: nextId++, method: "shutdown", params: {} });
    } catch {
      // 已经断开
    }
    child = null;
    rejectAll(new SagdError("closed", "sagd 已关闭"));
    setTimeout(() => {
      if (!target.killed) {
        try {
          target.kill();
        } catch {
          // 忽略
        }
      }
    }, 200).unref?.();
  }

  return {
    start,
    request,
    status,
    close,
    setCallHandler(handler) {
      callHandler = handler;
    },
    get state() {
      return state;
    },
    get pid() {
      return child?.pid || null;
    },
  };
}
