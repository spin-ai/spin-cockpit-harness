/**
 * Agent 窄通道的共享命令协议（唯一一份命令清单）。
 *
 * 三个入口共用这里的定义：
 *  - pty / 终端 agent：`harness` CLI（Rust 二进制，回退 Node 脚本）
 *  - ACP / Chat agent：MCP bridge（harness_* 工具）
 *  - 内置 bot：主进程工具循环，进程内调用同一份 handler（不 spawn 子进程）
 *
 * 真正执行与鉴权仍在 electron/main.mjs；这里只描述「有哪些命令、参数是什么」，
 * 避免 CLI / MCP / 工具表各写一份清单后漂移。
 */

const text = (description) => ({ type: "string", description });
const integer = (description) => ({ type: "integer", description });

export const AGENT_COMMAND_SPECS = [
  {
    name: "whoami",
    summary: "看当前这次运行：run / 任务 / agent / cwd",
    cli: true,
    flags: [],
    mcp: "harness_whoami",
    mcpDescription: "当前这次运行：run / 任务 / agent / cwd。用来确认你在替谁干活。",
  },
  {
    name: "note",
    summary: "把中途进度 / 疑问写进当前任务会话，也给盯着这条活的 bot 留一条背景",
    cli: true,
    flags: ["text", "textFile"],
    required: ["text"],
    mcp: "harness_note",
    mcpDescription: "中途进度 / 疑问写进当前任务会话（不会改任务状态，也不会通知所有人）。",
    mcpSchema: { text: text("要说的话") },
    mcpRequired: ["text"],
  },
  {
    name: "report",
    summary: "把这次运行的结论写进 run.result（不改变 run 状态）",
    cli: true,
    flags: ["text", "textFile"],
    required: ["text"],
    mcp: "harness_report",
    mcpDescription: "把这次运行的结论写进 run.result（不会把 run 标完成 / 失败）。",
    mcpSchema: { text: text("结论正文") },
    mcpRequired: ["text"],
  },
  {
    name: "ask",
    summary: "请人确认（弹桌面审批，等到决定或超时）",
    cli: true,
    flags: ["text", "textFile", "timeout"],
    required: ["text"],
    mcp: null,
  },
  {
    name: "say",
    summary: "在当前任务会话里说一句，或明确发给某个 bot（--to bot:<名字|id>）",
    cli: true,
    flags: ["text", "textFile", "to"],
    required: ["text"],
    mcp: "harness_say",
    mcpDescription: "在当前任务会话里说一句（署名是你）；--to bot:<名字|id> 可发给这条活相关的 bot。不打断运行，纠偏仍走主进程的 worker_send。",
    mcpSchema: { text: text("要说的话"), to: text("可选：bot:<名字|id> / thread:<id> / todo:<编号|id>；空 = 当前任务会话") },
    mcpRequired: ["text"],
  },
  {
    name: "inbox",
    summary: "读当前任务会话最近的可见消息（默认 10 条，最多 50 条）",
    cli: true,
    flags: ["limit"],
    mcp: "harness_inbox",
    mcpDescription: "读当前任务会话最近的可见消息（人 / bot / 其他 agent），用来确认有没有人回你。",
    mcpSchema: { limit: integer("返回条数，默认 10，最多 50") },
    mcpRequired: [],
  },
  {
    name: "meeting_import",
    summary: "把内容导入会议",
    cli: false,
    flags: [],
    mcp: "meeting_import",
    mcpDescription: "把内容导入会议（跨项目一屏）。text 支持 JSON 或 Markdown；mode=new 另起一份，merge 按项目/标题合并，replace 覆盖当前。用于把外部系统或脚本生成的会议内容一次写进去。",
    mcpSchema: {
      text: text("JSON 或 Markdown（格式同「导出 JSON」）"),
      mode: { type: "string", enum: ["new", "merge", "replace"], description: "默认 new" },
      title: text("会议标题（可选）"),
    },
    mcpRequired: ["text"],
  },
];

export const AGENT_COMMAND_BY_NAME = Object.freeze(
  Object.fromEntries(AGENT_COMMAND_SPECS.map((spec) => [spec.name, spec])),
);

export const AGENT_CLI_COMMANDS = AGENT_COMMAND_SPECS.filter((spec) => spec.cli).map((spec) => spec.name);

export const AGENT_COMMAND_NAMES = AGENT_COMMAND_SPECS.map((spec) => spec.name);

export function agentCommandSpec(name) {
  return AGENT_COMMAND_BY_NAME[String(name || "")] || null;
}

const CLI_FLAG_BY_KEY = {
  text: "--text",
  textFile: "--text-file",
  timeout: "--timeout",
  to: "--to",
  limit: "--limit",
};

/** argv → { command, text, textFile, timeout, to, limit, json, error }。不做 I/O，单测直接覆盖。 */
export function parseAgentCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const command = args[0] || "";
  const spec = agentCommandSpec(command);
  if (!spec || !spec.cli) {
    return { error: `用法：harness ${AGENT_CLI_COMMANDS.join(" | ")} [--text "..."] [--text-file path]` };
  }
  const allowed = new Set(["json", ...(spec.flags || [])]);
  const out = { command, text: "", textFile: "", timeout: "", to: "", limit: "", json: false };
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") { out.json = true; continue; }
    const key = Object.keys(CLI_FLAG_BY_KEY).find((k) => CLI_FLAG_BY_KEY[k] === arg);
    if (!key) return { error: `不认识参数：${arg}` };
    if (!allowed.has(key)) return { error: `命令 ${command} 不接受 ${arg}` };
    const value = args[i + 1];
    if (value === undefined || value === "" || Object.values(CLI_FLAG_BY_KEY).includes(value)) {
      return { error: `${arg} 需要一个值` };
    }
    if (key === "timeout") {
      const seconds = Number(value);
      if (!Number.isFinite(seconds) || seconds <= 0) return { error: "--timeout 需要正数秒" };
      out.timeout = String(Math.round(seconds));
    } else if (key === "limit") {
      const count = Number(value);
      if (!Number.isInteger(count) || count <= 0) return { error: "--limit 需要正整数" };
      out.limit = String(count);
    } else if (key === "to" && !String(value).trim()) {
      return { error: "--to 需要一个目标" };
    } else {
      out[key] = String(value);
    }
    i += 1;
  }
  const needsText = (spec.required || []).includes("text");
  if (needsText && !out.text && !out.textFile) {
    return { error: `${command} 需要 --text "..." 或 --text-file <path>` };
  }
  return out;
}

/** HTTP payload 里的字段：直传或 `*B64`（远端 shim 用 base64 避开 shell 引号） */
export function payloadField(payload = {}, key = "") {
  const direct = payload?.[key];
  if (direct !== undefined && direct !== null && String(direct) !== "") return String(direct);
  const b64 = payload?.[`${key}B64`];
  if (b64) return Buffer.from(String(b64), "base64").toString("utf8");
  return "";
}

/** MCP bridge 的工具清单：直接从共享协议生成，不再手写第二份 */
export function agentMcpTools() {
  return AGENT_COMMAND_SPECS
    .filter((spec) => spec.mcp)
    .map((spec) => ({
      name: spec.mcp,
      description: spec.mcpDescription,
      inputSchema: {
        type: "object",
        properties: spec.mcpSchema || {},
        ...(spec.mcpRequired?.length ? { required: spec.mcpRequired } : {}),
      },
    }));
}

/** MCP 工具名 → 共享命令名 */
export function agentCommandForMcpTool(name) {
  const spec = AGENT_COMMAND_SPECS.find((item) => item.mcp === name);
  return spec ? spec.name : "";
}
