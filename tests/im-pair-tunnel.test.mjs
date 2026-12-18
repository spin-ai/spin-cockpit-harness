#!/usr/bin/env node
/** 公网配对隧道纯函数自测（不联网）：banner 解析 / 公网 URL 保留 path+token。 */
import assert from "node:assert/strict";
import { extractTunnelUrl, publicPairUrl, startLocalhostRunTunnel } from "../electron/im/pair-tunnel.mjs";
import { EventEmitter } from "node:events";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`✓ ${name}`); }
  catch (err) { console.error(`✗ ${name}\n  ${String(err?.message || err)}`); process.exitCode = 1; }
};

await test("banner 解析：从 stdout/stderr 里认出 lhr.life 地址", () => {
  assert.equal(extractTunnelUrl("... https://03ac17b5de2a36.app.lhr.life tunneled ..."), "https://03ac17b5de2a36.app.lhr.life");
  assert.equal(extractTunnelUrl("no url here"), "");
});

await test("公网 URL 保留本地 /pair 路径与一次性 token", () => {
  const local = "http://10.10.0.178:56107/pair?t=abc123";
  assert.equal(publicPairUrl("https://3d924fb332a445.app.lhr.life", local), "https://3d924fb332a445.app.lhr.life/pair?t=abc123");
  assert.equal(publicPairUrl("bad", local), "");
  assert.equal(publicPairUrl("https://x.app.lhr.life", "bad"), "");
});

await test("隧道启动：用 mock ssh 模拟输出 banner；退出/超时会失败而不是挂住", async () => {
  const fakeProc = () => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    p.kill = () => { p.killed = true; };
    return p;
  };
  let proc = fakeProc();
  const spawnImpl = () => proc;
  const pending = startLocalhostRunTunnel({ port: 1234, spawnImpl, timeoutMs: 500 });
  proc.stderr.emit("data", "Welcome\nhttps://abc-def.app.lhr.life tunneled\n");
  const res = await pending;
  assert.equal(res.url, "https://abc-def.app.lhr.life");
  res.kill();
  assert.equal(proc.killed, true);

  // 立刻退出 → reject
  const dead = fakeProc();
  const p2 = startLocalhostRunTunnel({ port: 1234, spawnImpl: () => dead, timeoutMs: 500 });
  dead.emit("exit", 255);
  await assert.rejects(() => p2, /公网隧道已退出/);

  // 没有任何输出 → 超时 reject（不会无限等）
  const silent = fakeProc();
  await assert.rejects(
    () => startLocalhostRunTunnel({ port: 1234, spawnImpl: () => silent, timeoutMs: 30 }),
    /建立超时/,
  );
});

console.log(`\nPair tunnel: ${passed} 项 · ${process.exitCode ? "failed" : "passed"}`);
