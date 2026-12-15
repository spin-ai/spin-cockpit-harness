/**
 * pi 会话自愈：会话文件丢了（清过 ~/.pi / 换机器 / 旧记录）时别再撞一个不存在的会话。
 *
 *   npm test -- pi-session-heal
 *
 * 锁三件事：
 *   1) piSessionExists 按 cwd 目录 + 会话 id 找 `.jsonl`（认不出文件名就再看首行 id）；
 *   2) PiRpc 退出后请求带**退出原因**（stderr / 退出码），不是一句「pi rpc 已经退出」；
 *   3) 同一个 PiRpc 在 closed 之后 request 直接拒，并带上同一个原因。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { piSessionDir, piSessionExists } from "../electron/agent-session/pi-sessions.mjs";
import { PiRpc } from "../electron/agent-session/pi-rpc.mjs";

// ---- 1. 会话文件存在性 ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sess-"));
const agentDir = path.join(tmp, "agent");
const cwd = path.join(tmp, "workspace");
fs.mkdirSync(cwd, { recursive: true });
const sid = "0b7f3d2c-1111-4222-8333-944455556666";
assert.equal(piSessionExists(cwd, sid, { agentDir }), false, "目录都没有 → false");

const dir = piSessionDir(cwd, agentDir);
fs.mkdirSync(dir, { recursive: true });
assert.equal(dir.split(path.sep).slice(-1)[0], `--${fs.realpathSync(cwd).replace(/^[/\\]+/, "").replace(/[/\\:]/g, "-")}--`);
fs.writeFileSync(path.join(dir, `2026-12-11T00-00-00-000Z_${sid}.jsonl`), JSON.stringify({ type: "session", id: sid }) + "\n");
assert.equal(piSessionExists(cwd, sid, { agentDir }), true, "文件名里带 id → true");
assert.equal(piSessionExists(cwd, "另一个-id", { agentDir }), false);

// 文件名不带 id 时看首行
const other = "aaaa-bbbb-cccc";
fs.writeFileSync(path.join(dir, "2026-12-11T00-00-01-000Z_x.jsonl"), JSON.stringify({ type: "session", id: other }) + "\n");
assert.equal(piSessionExists(cwd, other, { agentDir }), true, "首行 id 匹配 → true");

// ---- 2. 退出原因带出去 ----
const fakeBin = path.join(tmp, "fake-pi");
fs.writeFileSync(fakeBin, "#!/bin/sh\necho 'boom: no such session' >&2\nexit 7\n");
fs.chmodSync(fakeBin, 0o755);
const failing = new PiRpc({ cwd: tmp, sessionId: "nope", create: true, bin: fakeBin });
failing.start();
await assert.rejects(() => failing.getState(), (err) => {
  assert.match(String(err.message), /退出/);
  assert.match(String(err.message), /boom: no such session/, "stderr 要进错误信息");
  return true;
});
await new Promise((r) => setTimeout(r, 60));
assert.equal(failing.closed, true);
assert.match(String(failing.exitReason), /boom: no such session/);
await assert.rejects(() => failing.getState(), (err) => {
  assert.match(String(err.message), /boom: no such session/, "关掉之后的请求也要带同一个原因");
  return true;
});

// ---- 3. 子进程 env：GUI 启动拿不到登录 shell PATH，调用方传进来的 env 必须真的生效 ----
const envOut = path.join(tmp, "env.txt");
const envBin = path.join(tmp, "fake-pi-env");
fs.writeFileSync(envBin, `#!/bin/sh\nprintf '%s' "$PATH" > ${JSON.stringify(envOut)}\nprintf '{"type":"response","id":"r1","success":true,"data":{"ok":true}}\\n'\nsleep 5\n`);
fs.chmodSync(envBin, 0o755);
const withEnv = new PiRpc({ cwd: tmp, sessionId: "s", create: true, bin: envBin, env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin" } });
withEnv.start();
const got = await withEnv.getState();
assert.deepEqual(got, { ok: true });
assert.equal(fs.readFileSync(envOut, "utf8"), "/opt/homebrew/bin:/usr/bin:/bin", "spawn 要带调用方给的 PATH");
withEnv.close();

// ---- 4. 找不到可执行文件：原因说人话，不只是一句 ENOENT ----
const missing = new PiRpc({ cwd: tmp, sessionId: "s", create: true, bin: "definitely-missing-pi-xyz", env: { PATH: "/nonexistent" } });
missing.start();
await assert.rejects(() => missing.getState(), (err) => {
  assert.match(String(err.message), /找不到可执行文件 definitely-missing-pi-xyz/);
  assert.match(String(err.message), /PATH/);
  return true;
});
await new Promise((r) => setTimeout(r, 60));
assert.match(String(missing.exitReason), /找不到可执行文件/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("pi session heal: ok");
