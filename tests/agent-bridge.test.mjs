/**
 * 终端 Agent 窄通道：CLI 参数 / PATH 垫片 / 截断口径。
 * 真正的 token 授权与线程归属在主进程；这里守住「只接受三种命令、不吞错参数、垫片可执行」。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { test, report } from "./bot/_harness.mjs";
import {
  AGENT_CLI_COMMANDS,
  agentCliBinName,
  agentCliBinaryShimContent,
  agentCliShimContent,
  clipAgentText,
  parseAgentCliArgs,
  remoteAgentCliShimContent,
} from "../electron/agent-bridge.mjs";
import { agentCommandForMcpTool, agentMcpTools, parseAgentCliArgs as parseShared } from "../electron/agent-commands.mjs";

await test("CLI 参数：whoami 不需要正文；note / report / say / inbox 的 flags 正确", () => {
  assert.deepEqual(AGENT_CLI_COMMANDS, ["whoami", "note", "report", "ask", "say", "inbox"]);
  assert.deepEqual(parseAgentCliArgs(["whoami"]), { command: "whoami", text: "", textFile: "", timeout: "", to: "", limit: "", json: false });
  const note = parseAgentCliArgs(["note", "--text", "跑起来了"]);
  assert.equal(note.command, "note");
  assert.equal(note.text, "跑起来了");
  const file = parseAgentCliArgs(["report", "--text-file", "/tmp/out.txt", "--json"]);
  assert.equal(file.textFile, "/tmp/out.txt");
  assert.equal(file.json, true);
  const ask = parseAgentCliArgs(["ask", "--text", "能删临时目录吗", "--timeout", "120"]);
  assert.equal(ask.command, "ask");
  assert.equal(ask.timeout, "120");
  const say = parseAgentCliArgs(["say", "--text", "进展", "--to", "bot:PM"]);
  assert.equal(say.to, "bot:PM");
  assert.equal(say.text, "进展");
  const inbox = parseAgentCliArgs(["inbox", "--limit", "5"]);
  assert.equal(inbox.limit, "5");
  assert.equal(parseShared, parseAgentCliArgs);
});

await test("CLI 参数：未知命令 / 缺值 / note 没正文都要报错，不静默", () => {
  assert.match(parseAgentCliArgs([]).error, /用法/);
  assert.match(parseAgentCliArgs(["run"]).error, /用法/);
  assert.match(parseAgentCliArgs(["note", "--text"]).error, /需要一个值/);
  assert.match(parseAgentCliArgs(["note"]).error, /需要 --text/);
  assert.match(parseAgentCliArgs(["ask"]).error, /需要 --text/);
  assert.match(parseAgentCliArgs(["ask", "--text", "x", "--timeout", "0"]).error, /正数/);
  assert.match(parseAgentCliArgs(["note", "--bogus", "x"]).error, /不认识参数/);
  assert.match(parseAgentCliArgs(["inbox", "--limit", "0"]).error, /正整数/);
  assert.match(parseAgentCliArgs(["say", "--text", "x", "--to"]).error, /需要一个值/);
  assert.match(parseAgentCliArgs(["whoami", "--text", "x"]).error, /不接受/);
});

await test("正文截断：超长不产生半截代理对，末尾有省略号", () => {
  const text = clipAgentText("a".repeat(30), 10);
  assert.equal(text.length, 10);
  assert.ok(text.endsWith("…"));
  assert.equal(clipAgentText("短"), "短");
});

await test("PATH 垫片：Unix 用 node 模式跑脚本，路径被引号包住", () => {
  const shim = agentCliShimContent({ platform: "darwin", electronPath: "/Applications/Cockpit Harness.app/Contents/MacOS/Cockpit Harness", scriptPath: "/tmp/agent-cli.mjs" });
  assert.match(shim, /^#!\/bin\/sh/m);
  assert.match(shim, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(shim, /Cockpit Harness/);
  assert.match(shim, /"\$@"/);
  assert.equal(agentCliBinName("darwin"), "harness");
});

await test("PATH 垫片：Windows 生成 .cmd，保留 %*", () => {
  const shim = agentCliShimContent({ platform: "win32", electronPath: "C:\\Program Files\\Cockpit\\app.exe", scriptPath: "C:\\app\\agent-cli.mjs" });
  assert.match(shim, /@echo off/);
  assert.match(shim, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(shim, /%\\*/);
  assert.equal(agentCliBinName("win32"), "harness.cmd");
});

await test("PATH 垫片：有 Rust 二进制时直接 exec 二进制，不再绕 Electron-as-Node", () => {
  const shim = agentCliBinaryShimContent({ platform: "darwin", binaryPath: "/Applications/Cockpit Harness.app/Contents/Resources/bin/darwin-arm64/harness" });
  assert.match(shim, /^#!\/bin\/sh/m);
  assert.match(shim, /exec '/);
  assert.equal(shim.includes("ELECTRON_RUN_AS_NODE"), false);
  const win = agentCliBinaryShimContent({ platform: "win32", binaryPath: "C:\\app\\bin\\win-x64\\harness.exe" });
  assert.match(win, /@echo off/);
  assert.match(win, /harness\.exe" %\*/);
});

await test("远端 shim：POSIX 语法可过，正文走 base64，命令齐全", () => {
  const text = remoteAgentCliShimContent();
  assert.match(text, /textB64/);
  assert.match(text, /ask_status/);
  assert.match(text, /COCKPIT_AGENT_URL/);
  assert.match(text, /whoami/);
  assert.match(text, /say\|inbox|say\)/);
  if (process.platform !== "win32") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-remote-"));
    const file = path.join(dir, "harness");
    fs.writeFileSync(file, text, "utf8");
    fs.chmodSync(file, 0o755);
    execFileSync("sh", ["-n", file]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await test("CLI / MCP 脚本存在，主进程按 unpacked 路径能跑到", () => {
  const cli = path.join(process.cwd(), "electron", "agent-cli.mjs");
  assert.ok(fs.existsSync(cli), "electron/agent-cli.mjs 必须在仓库里");
  assert.match(fs.readFileSync(cli, "utf8"), /COCKPIT_AGENT_TOKEN/);
  const mcp = path.join(process.cwd(), "electron", "harness-mcp-bridge.mjs");
  assert.ok(fs.existsSync(mcp), "electron/harness-mcp-bridge.mjs 必须在仓库里");
  const text = fs.readFileSync(mcp, "utf8");
  assert.match(text, /agentMcpTools/);
  const tools = agentMcpTools();
  for (const name of ["harness_whoami", "harness_note", "harness_report", "harness_say", "harness_inbox", "meeting_import"]) {
    assert.ok(tools.some((t) => t.name === name), `MCP 工具表缺 ${name}`);
  }
  assert.equal(agentCommandForMcpTool("harness_say"), "say");
  assert.equal(agentCommandForMcpTool("harness_inbox"), "inbox");
  // Rust CLI 与共享协议用同一份命令清单（防止只改了一边）
  const rust = fs.readFileSync(path.join(process.cwd(), "rust", "crates", "harness-cli", "src", "main.rs"), "utf8");
  for (const command of AGENT_CLI_COMMANDS) assert.ok(rust.includes(`"${command}"`), `Rust CLI 缺命令 ${command}`);
});

report("AgentBridge");
