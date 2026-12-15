/**
 * DeskDive pi extension：把 DeskDive 的能力暴露成一组扁平的 pi 工具。
 *
 * 为什么不再直接注册 `deskdive mcp` 给每个 pi 进程：
 *  - DeskDive 在本机只允许一个 mcp 实例（第二个会卡住），而 Cockpit 可能同时开多条会话；
 *  - 原始 MCP schema 的 envelope/action/update 嵌套很容易填错，模型会退回 bash 绕路。
 *
 * 现在由 DeskDive 插件主进程持有唯一一条 `deskdive mcp`，通过本机回环 HTTP 桥转发；
 * 这里只负责读桥文件、调简单的 deskdive_* 工具，并把权限错误翻译成中文提示。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function bridgePath(): string {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "DeskDive", "cockpit-bridge.json");
  }
  return path.join(os.homedir(), ".config", "deskdive", "cockpit-bridge.json");
}

type BridgeInfo = { url: string; token: string };

function readBridge(): BridgeInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(bridgePath(), "utf8"));
    if (raw && typeof raw.url === "string" && typeof raw.token === "string") return { url: raw.url, token: raw.token };
  } catch { /* not running */ }
  return null;
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((c: any) => c?.type === "text" && typeof c.text === "string")
    .map((c: any) => c.text)
    .join("\n")
    .trim();
}

function permissionHint(text: string): string {
  if (/CGPreflightPostEventAccess/.test(text)) {
    return "\n缺少辅助功能权限：到「系统设置 → 隐私与安全性 → 辅助功能」打开 Cockpit Harness，然后完全退出并重启应用。";
  }
  if (/CGPreflightScreenCaptureAccess/.test(text)) {
    return "\n缺少屏幕录制权限：到「系统设置 → 隐私与安全性 → 屏幕录制」打开 Cockpit Harness，然后完全退出并重启应用。";
  }
  return "";
}

function fail(tool: string, raw: string) {
  const text = `${raw}${permissionHint(raw)}`;
  return {
    content: [{ type: "text", text }],
    details: { tool, error: raw },
    isError: true,
  };
}

async function callDeskdive(tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const info = readBridge();
  if (!info) {
    return fail(tool, "DeskDive 插件桥未启动：确认 DeskDive 插件已启用并重启 Cockpit Harness（或运行命令「DeskDive 环境体检」）。");
  }
  let res: Response;
  try {
    res = await fetch(`${info.url}/call`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${info.token}` },
      body: JSON.stringify({ tool, args }),
      signal,
    });
  } catch (err: any) {
    return fail(tool, `无法连接 DeskDive 插件桥：${String(err?.message || err)}。确认 DeskDive 插件运行正常后重启 Cockpit Harness。`);
  }
  const payload: any = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    return fail(tool, String(payload?.error || `DeskDive 桥返回 HTTP ${res.status}`));
  }
  const result: any = payload.result || {};
  const content = Array.isArray(result.content) ? result.content : [];
  if (result.isError) return fail(tool, textOf(content) || `DeskDive ${tool} failed`);
  return {
    content,
    details: { tool, structuredContent: result.structuredContent },
  };
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function clampPoint(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.5;
  return Math.min(1, Math.max(0, n));
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "deskdive_observe",
    label: "DeskDive Observe",
    description: "Capture the current screen (without the DeskDive HUD) and return a PNG plus display/window geometry. Call this before clicking so coordinates match the latest screen.",
    promptSnippet: "Observe current screen via DeskDive (PNG + geometry)",
    promptGuidelines: [
      "Use deskdive_observe to see the screen; use deskdive_open / deskdive_click / deskdive_type / deskdive_key / deskdive_scroll to act.",
      "Do not spawn deskdive mcp or write temporary MCP clients with bash; the deskdive_* tools are already wired.",
    ],
    parameters: Type.Object({
      maxWidth: Type.Optional(Type.Number({ description: "Capture width cap in pixels (default 1600)" })),
      maxHeight: Type.Optional(Type.Number({ description: "Capture height cap in pixels (default 1000)" })),
    }),
    async execute(_id, params, signal) {
      return callDeskdive("desktop_observe", {
        max_size: [
          clamp(params.maxWidth, 320, 3024, 1600),
          clamp(params.maxHeight, 240, 1964, 1000),
        ],
      }, signal);
    },
  });

  pi.registerTool({
    name: "deskdive_open",
    label: "DeskDive Open",
    description: "Open a URL in the default browser, launch an app, or focus a window. Provide exactly one of url / app / window. Prefer this over osascript or bash `open` for DeskDive tasks.",
    promptSnippet: "Open URL / launch app / focus window via DeskDive",
    parameters: Type.Object({
      url: Type.Optional(Type.String({ description: "URL to open in the default browser (intent open_url)" })),
      app: Type.Optional(Type.String({ description: "Application name to launch (intent launch_app)" })),
      window: Type.Optional(Type.String({ description: "Window title to focus (intent focus_window)" })),
      expectedEffect: Type.Optional(Type.String({ description: "What should happen after the action" })),
    }),
    async execute(_id, params, signal) {
      const options = [
        params.url ? { intent: "open_url", target: params.url } : null,
        params.app ? { intent: "launch_app", target: params.app } : null,
        params.window ? { intent: "focus_window", target: params.window } : null,
      ].filter(Boolean) as { intent: string; target: string }[];
      if (options.length !== 1) throw new Error("deskdive_open requires exactly one of url, app, window");
      const pick = options[0];
      return callDeskdive("desktop_act", {
        update: {
          semantic_action: {
            intent: pick.intent,
            target: pick.target,
            expected_effect: params.expectedEffect || `Perform ${pick.intent}: ${pick.target}`,
          },
        },
      }, signal);
    },
  });

  pi.registerTool({
    name: "deskdive_click",
    label: "DeskDive Click",
    description: "Click on the screen. x/y are normalized 0..1 relative to the captured screen (0,0 top-left; 1,1 bottom-right). Call deskdive_observe first to locate the target.",
    promptSnippet: "Click at normalized screen coordinates via DeskDive",
    parameters: Type.Object({
      x: Type.Number({ description: "Normalized x (0..1) relative to screen width" }),
      y: Type.Number({ description: "Normalized y (0..1) relative to screen height" }),
      button: Type.Optional(Type.String({ description: "left | right | middle (default left)" })),
      count: Type.Optional(Type.Number({ description: "Click count (default 1)" })),
    }),
    async execute(_id, params, signal) {
      const button = ["left", "right", "middle"].includes(String(params.button || "")) ? String(params.button) : "left";
      const count = clamp(params.count, 1, 10, 1);
      return callDeskdive("desktop_act", {
        action: {
          click: {
            target: { point: { x: clampPoint(params.x), y: clampPoint(params.y) } },
            button,
            count,
          },
        },
      }, signal);
    },
  });

  pi.registerTool({
    name: "deskdive_type",
    label: "DeskDive Type",
    description: "Type text into the focused control.",
    promptSnippet: "Type text via DeskDive",
    parameters: Type.Object({
      text: Type.String({ description: "Text to type" }),
    }),
    async execute(_id, params, signal) {
      return callDeskdive("desktop_act", { action: { text: String(params.text || "") } }, signal);
    },
  });

  pi.registerTool({
    name: "deskdive_key",
    label: "DeskDive Key",
    description: "Press a key chord. Example: [\"CMD\", \"SPACE\"], [\"ENTER\"], [\"CMD\", \"L\"]. Key names are uppercase.",
    promptSnippet: "Press a key chord via DeskDive",
    parameters: Type.Object({
      chord: Type.Array(Type.String(), { description: "Keys pressed together, e.g. [\"CMD\", \"SPACE\"]", minItems: 1 }),
    }),
    async execute(_id, params, signal) {
      const chord = (Array.isArray(params.chord) ? params.chord : []).map((k) => String(k || "").trim().toUpperCase()).filter(Boolean);
      if (!chord.length) throw new Error("deskdive_key requires at least one key");
      return callDeskdive("desktop_act", { action: { key: { chord } } }, signal);
    },
  });

  pi.registerTool({
    name: "deskdive_scroll",
    label: "DeskDive Scroll",
    description: "Scroll at normalized screen coordinates. delta is in scroll units (negative usually scrolls down).",
    promptSnippet: "Scroll at normalized coordinates via DeskDive",
    parameters: Type.Object({
      x: Type.Number({ description: "Normalized x (0..1)" }),
      y: Type.Number({ description: "Normalized y (0..1)" }),
      delta: Type.Number({ description: "Scroll delta (integer; negative = down)" }),
    }),
    async execute(_id, params, signal) {
      return callDeskdive("desktop_act", {
        action: {
          scroll: {
            target: { point: { x: clampPoint(params.x), y: clampPoint(params.y) } },
            delta: Math.round(Number(params.delta) || 0),
          },
        },
      }, signal);
    },
  });

  pi.registerTool({
    name: "deskdive_status",
    label: "DeskDive Status",
    description: "Read DeskDive session state and counters.",
    parameters: Type.Object({}),
    async execute(_id, _params, signal) {
      return callDeskdive("session_status", {}, signal);
    },
  });

  pi.registerTool({
    name: "deskdive_stop",
    label: "DeskDive Stop",
    description: "Emergency stop: stop automation and release held input.",
    parameters: Type.Object({}),
    async execute(_id, _params, signal) {
      return callDeskdive("session_stop", {}, signal);
    },
  });
}

export default function deskdiveTools(pi: ExtensionAPI) {
  registerTools(pi);
}
