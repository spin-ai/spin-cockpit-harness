/**
 * 手机上打不开局域网配对页（ERR_ADDRESS_UNREACHABLE：不同 Wi-Fi / 访客网络隔离 / 电脑开着 VPN）
 * 时的兜底：用 localhost.run 的一次性 SSH 反向隧道把本机配对页临时映射到公网 HTTPS。
 *
 * 约束：
 *  - 只在扫码弹窗打开 / 配对期间存活；关闭弹窗、配对成功或 TTL 到期即 kill ssh；
 *  - 隧道只转发到本机配对端口；页面仍要求 128-bit 一次性 token，TTL 10 分钟；
 *  - 需要系统有 /usr/bin/ssh（macOS 自带）；连不上就明确失败并退回局域网地址，不假装可用。
 */
import { spawn } from "node:child_process";

export const LOCALHOST_RUN_TARGET = "nokey@localhost.run";
const DEFAULT_TIMEOUT_MS = 15_000;

/** 从 ssh 输出（banner 可能在 stdout 或 stderr）识别隧道地址 */
export function extractTunnelUrl(text = "") {
  const m = String(text || "").match(/https:\/\/[a-z0-9.-]+\.lhr\.life/i);
  return m ? m[0] : "";
}

/** 公网入口 + 本地配对链接的路径与一次性 token → 手机要扫的公网 URL */
export function publicPairUrl(tunnelUrl = "", localPairUrl = "") {
  let tunnel;
  let local;
  try { tunnel = new URL(tunnelUrl); local = new URL(localPairUrl); } catch { return ""; }
  if (!/^https?:$/.test(tunnel.protocol)) return "";
  return `${tunnel.origin}${local.pathname}${local.search}`;
}

/**
 * 启动 localhost.run 反向隧道并等到分配公网地址。
 * 返回 { url, kill }；失败抛错（调用方退回局域网二维码）。
 */
export function startLocalhostRunTunnel({ port, sshBin = "/usr/bin/ssh", spawnImpl = spawn, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    if (!port) { reject(new Error("缺少本地配对端口")); return; }
    const args = [
      "-o", "StrictHostKeyChecking=no",
      "-o", "UserKnownHostsFile=/dev/null",
      "-o", "ServerAliveInterval=15",
      "-o", "ConnectTimeout=8",
      "-o", "ExitOnForwardFailure=yes",
      "-R", `80:localhost:${port}`,
      LOCALHOST_RUN_TARGET,
    ];
    let proc;
    try {
      proc = spawnImpl(sshBin, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      reject(new Error(`ssh 启动失败：${String(err?.message || err)}`));
      return;
    }
    let buf = "";
    let settled = false;
    let timer = null;
    const kill = () => { try { proc.kill("SIGTERM"); } catch { /* ignore */ } };
    const fail = (msg) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      kill();
      reject(new Error(msg));
    };
    const onData = (chunk) => {
      if (settled) return;
      buf += String(chunk || "");
      const url = extractTunnelUrl(buf);
      if (!url) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ url, kill });
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.on?.("error", (err) => fail(`ssh 启动失败：${String(err?.message || err)}`));
    proc.on?.("exit", (code) => {
      if (settled) return;
      const tail = buf.trim().split("\n").slice(-1)[0] || "";
      fail(`公网隧道已退出（${code ?? "?"}）：${tail.slice(0, 120)}`);
    });
    timer = setTimeout(() => fail(`公网隧道建立超时（${Math.round(timeoutMs / 1000)} 秒）`), timeoutMs);
  });
}
