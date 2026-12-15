/**
 * Agent Desktop pi extension.
 *
 * 注册 agent-desktop 的 MCP server，并把 75 个原始工具收成常用的扁平
 * `agentdesktop_*` 工具；原始 mcp__agent_desktop__* 声明用 prepareLoadout 隐藏，
 * 避免工具列表被几十个命令撑爆。默认 headless，不动鼠标不抢焦点。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";

const RAW_PREFIX = "mcp__agent_desktop__";

function isExecutable(file: string): boolean {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

function findAgentDesktop(): string {
  const win = process.platform === "win32";
  const names = win ? ["agent-desktop.exe", "agent-desktop.cmd", "agent-desktop"] : ["agent-desktop"];
  const candidates: string[] = [];
  if (process.env.AGENT_DESKTOP_BIN) candidates.push(process.env.AGENT_DESKTOP_BIN);
  if (win) {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    for (const name of names) candidates.push(path.join(appData, "npm", name));
    candidates.push(path.join(local, "Programs", "agent-desktop", "agent-desktop.exe"));
  } else {
    candidates.push(
      path.join(os.homedir(), ".local", "bin", "agent-desktop"),
      "/opt/homebrew/bin/agent-desktop",
      "/usr/local/bin/agent-desktop",
      path.join(os.homedir(), ".bun", "bin", "agent-desktop"),
    );
  }
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) candidates.push(path.join(dir, name));
  }
  return candidates.find(isExecutable) || "";
}

function hideRawDeclarations(loadout: { declared: readonly { name: string }[] }) {
  return {
    hiddenDeclarations: loadout.declared
      .filter((tool) => String(tool.name || "").startsWith(RAW_PREFIX))
      .map((tool) => tool.name),
  };
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c: any) => {
      if (c?.type === "text" && typeof c.text === "string") return c.text;
      return "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

function permissionHint(text: string): string {
  if (!/accessibility|permission|not granted|denied|辅助功能/i.test(text)) return "";
  if (process.platform === "darwin") {
    return "\n如果是权限问题：到「系统设置 → 隐私与安全性 → 辅助功能」打开 Cockpit Harness，然后完全退出并重启应用（也可以运行插件命令「打开 Agent Desktop 权限引导」）。";
  }
  if (process.platform === "win32") {
    return "\n如果是权限问题：确认 Cockpit Harness 有 UI Automation / 辅助功能权限，并重启应用。";
  }
  return "\n如果是权限问题：确认当前桌面会话允许 AT-SPI 辅助功能，并重启应用。";
}

async function callAgentDesktop(
  ctx: ExtensionToolContext,
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const outcome = await ctx.executeTool(`${RAW_PREFIX}${tool}`, args, { signal });
  const result: any = outcome.result || {};
  const content = Array.isArray(result.content) ? result.content : [];
  if (outcome.isError || result.isError) {
    const raw = textOf(content) || `agent-desktop ${tool} failed`;
    return {
      content: [{ type: "text", text: `${raw}${permissionHint(raw)}` }],
      details: { tool, error: raw },
      isError: true,
    };
  }
  return { content, details: { tool } };
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "agentdesktop_list_windows",
    label: "Agent Desktop: List Windows",
    description: "List visible desktop windows (app name, window id, bounds). Use windowId to target a specific window.",
    promptSnippet: "List visible desktop windows (agent-desktop)",
    promptGuidelines: [
      "Use agentdesktop_snapshot / agentdesktop_find to read desktop apps via the accessibility tree, then act on @ref IDs.",
      "Refs belong to one snapshot: re-snapshot after UI changes. Never spawn agent-desktop mcp via bash; the agentdesktop_* tools are wired.",
    ],
    parameters: Type.Object({
      app: Type.Optional(Type.String({ description: "Filter by exact application name (case-insensitive)" })),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_list_windows", params.app ? { app: params.app } : {}, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_snapshot",
    label: "Agent Desktop: Snapshot",
    description: "Read an app/window accessibility tree as JSON with @<snapshot>:eN refs. Defaults to interactive elements only, compact tree. Use app or windowId to scope; call list_windows first if unsure.",
    promptSnippet: "Snapshot desktop app accessibility tree (agent-desktop)",
    parameters: Type.Object({
      app: Type.Optional(Type.String({ description: "Application name to snapshot" })),
      windowId: Type.Optional(Type.String({ description: "Window ID from agentdesktop_list_windows" })),
      interactiveOnly: Type.Optional(Type.Boolean({ description: "Include interactive elements only (default true)" })),
      compact: Type.Optional(Type.Boolean({ description: "Collapse redundant unnamed nodes (default true)" })),
      skeleton: Type.Optional(Type.Boolean({ description: "Shallow overview with children_count on truncated branches" })),
      maxDepth: Type.Optional(Type.Number({ description: "Maximum tree depth (default 10)" })),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const args: Record<string, unknown> = {
        interactive_only: params.interactiveOnly !== false,
        compact: params.compact !== false,
      };
      if (params.app) args.app = params.app;
      if (params.windowId) args.window_id = params.windowId;
      if (params.skeleton) args.skeleton = true;
      if (Number.isFinite(Number(params.maxDepth))) args.max_depth = Math.max(1, Math.min(30, Math.floor(Number(params.maxDepth))));
      return callAgentDesktop(ctx, "desktop_snapshot", args, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_find",
    label: "Agent Desktop: Find",
    description: "Search elements in an app/window by role, name, text, or value; returns matching elements with refs.",
    promptSnippet: "Find desktop elements by role/name/text (agent-desktop)",
    parameters: Type.Object({
      app: Type.Optional(Type.String({ description: "Application name" })),
      windowId: Type.Optional(Type.String({ description: "Window ID" })),
      role: Type.Optional(Type.String({ description: "Accessibility role, e.g. button, textfield, checkbox" })),
      name: Type.Optional(Type.String({ description: "Accessible name/label" })),
      text: Type.Optional(Type.String({ description: "Text in name, value, title or description" })),
      exact: Type.Optional(Type.Boolean({ description: "Exact case-insensitive match" })),
      limit: Type.Optional(Type.Number({ description: "Maximum matches (default 50, 0 = all)" })),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const args: Record<string, unknown> = {};
      if (params.app) args.app = params.app;
      if (params.windowId) args.window_id = params.windowId;
      if (params.role) args.role = params.role;
      if (params.name) args.name = params.name;
      if (params.text) args.text = params.text;
      if (params.exact !== undefined) args.exact = Boolean(params.exact);
      if (params.limit !== undefined) args.limit = Math.max(0, Math.floor(Number(params.limit) || 0));
      return callAgentDesktop(ctx, "desktop_find", args, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_click",
    label: "Agent Desktop: Click",
    description: "Click an element by its qualified ref (@<snapshot_id>:eN). Headless by default (does not move the mouse).",
    promptSnippet: "Click desktop element by ref (agent-desktop headless)",
    parameters: Type.Object({
      ref: Type.String({ description: "Qualified ref from agentdesktop_snapshot / find, e.g. @s8f3k2p9:e12" }),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_click", { ref_id: params.ref }, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_type",
    label: "Agent Desktop: Type",
    description: "Type text into an element by ref (headless semantic insertion where supported).",
    promptSnippet: "Type into desktop element by ref (agent-desktop)",
    parameters: Type.Object({
      ref: Type.String({ description: "Qualified ref from snapshot" }),
      text: Type.String({ description: "Text to type" }),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_type", { ref_id: params.ref, text: String(params.text ?? "") }, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_set_value",
    label: "Agent Desktop: Set Value",
    description: "Set an element's value directly via accessibility attribute.",
    promptSnippet: "Set desktop element value by ref (agent-desktop)",
    parameters: Type.Object({
      ref: Type.String({ description: "Qualified ref from snapshot" }),
      value: Type.String({ description: "Value to set" }),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_set_value", { ref_id: params.ref, value: String(params.value ?? "") }, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_select",
    label: "Agent Desktop: Select",
    description: "Select an option in a list or dropdown by ref.",
    promptSnippet: "Select option in desktop control (agent-desktop)",
    parameters: Type.Object({
      ref: Type.String({ description: "Qualified ref from snapshot" }),
      value: Type.String({ description: "Option to select" }),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_select", { ref_id: params.ref, value: String(params.value ?? "") }, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_toggle",
    label: "Agent Desktop: Toggle",
    description: "Toggle a checkbox or switch by ref.",
    promptSnippet: "Toggle desktop checkbox/switch (agent-desktop)",
    parameters: Type.Object({
      ref: Type.String({ description: "Qualified ref from snapshot" }),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_toggle", { ref_id: params.ref }, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_press",
    label: "Agent Desktop: Press Key",
    description: "Send a key combo (e.g. \"cmd+c\", \"return\", \"escape\") to an app/window without focusing it by default.",
    promptSnippet: "Press key combo in desktop app (agent-desktop)",
    parameters: Type.Object({
      combo: Type.String({ description: "Key combo, e.g. cmd+c, return, escape, shift+tab" }),
      app: Type.Optional(Type.String({ description: "Target application name" })),
      windowId: Type.Optional(Type.String({ description: "Target window ID" })),
      force: Type.Optional(Type.Boolean({ description: "Send even if flagged dangerous" })),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const args: Record<string, unknown> = { combo: String(params.combo || "") };
      if (params.app) args.app = params.app;
      if (params.windowId) args.window_id = params.windowId;
      if (params.force) args.force = true;
      return callAgentDesktop(ctx, "desktop_press", args, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_focus_window",
    label: "Agent Desktop: Focus Window",
    description: "Bring an application window to front and confirm focus.",
    promptSnippet: "Focus desktop window (agent-desktop)",
    parameters: Type.Object({
      app: Type.Optional(Type.String({ description: "Application name" })),
      title: Type.Optional(Type.String({ description: "Window title (partial match)" })),
      windowId: Type.Optional(Type.String({ description: "Window ID from list_windows" })),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const args: Record<string, unknown> = {};
      if (params.app) args.app = params.app;
      if (params.title) args.title = params.title;
      if (params.windowId) args.window_id = params.windowId;
      return callAgentDesktop(ctx, "desktop_focus_window", args, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_launch",
    label: "Agent Desktop: Launch",
    description: "Launch an application and return once its process is running.",
    promptSnippet: "Launch desktop application (agent-desktop)",
    parameters: Type.Object({
      app: Type.String({ description: "Application name or bundle ID" }),
      activate: Type.Optional(Type.Boolean({ description: "Bring forward and wait for a window" })),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_launch", { app: params.app, ...(params.activate ? { activate: true } : {}) }, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_wait",
    label: "Agent Desktop: Wait",
    description: "Pause for a number of milliseconds (prefer element waits when possible).",
    promptSnippet: "Wait in desktop automation (agent-desktop)",
    parameters: Type.Object({
      ms: Type.Number({ description: "Milliseconds to wait (0-30000)" }),
    }),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_wait", { ms: Math.max(0, Math.min(30000, Math.floor(Number(params.ms) || 0))) }, signal);
    },
  });

  pi.registerTool({
    name: "agentdesktop_status",
    label: "Agent Desktop: Status",
    description: "Show Agent Desktop platform, permission state and supported surfaces.",
    promptSnippet: "Agent Desktop status and permissions",
    parameters: Type.Object({}),
    prepareLoadout: hideRawDeclarations,
    async execute(_id, _params, signal, _onUpdate, ctx) {
      return callAgentDesktop(ctx, "desktop_status", {}, signal);
    },
  });
}

export default function agentDesktopTools(pi: ExtensionAPI) {
  const bin = findAgentDesktop();
  if (!bin) return;
  pi.registerMcpServer("agent_desktop", {
    command: bin,
    args: ["mcp"],
    description: "Agent Desktop: operate desktop apps through the OS accessibility tree (headless by default).",
    exposure: "direct",
    timeout: 60,
  });
  registerTools(pi);
}
