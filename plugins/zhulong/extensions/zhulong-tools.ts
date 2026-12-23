/**
 * 视觉解析（ai.cockpit.zhulong）pi extension：助手可直接读取本地图片并调用视觉解析，
 * 返回区块 / 关系 / 核对摘要，而不是让用户手动上传或读插件 main.mjs。
 */
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PLUGIN_ID = "ai.cockpit.zhulong";

function socketPath(): string {
  const explicit = String(process.env.COCKPIT_HARNESS_SOCKET || "").trim();
  if (explicit) return explicit;
  if (process.platform === "win32") return "\\\\.\\pipe\\cockpit-harness-tui";
  const home = String(process.env.COCKPIT_HARNESS_HOME || "").trim() || path.join(os.homedir(), ".cockpit-harness");
  return path.join(home, "core.sock");
}

function postAction(type: string, payload: Record<string, unknown>): Promise<any> {
  const body = JSON.stringify({ type, payload });
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: socketPath(),
      path: "/action",
      method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => {
        try {
          const doc = JSON.parse(raw || "{}");
          if (!res.statusCode || res.statusCode >= 400 || !doc.ok) {
            reject(new Error(String(doc?.error || `Cockpit 返回 HTTP ${res.statusCode}`)));
            return;
          }
          resolve(doc.result ?? {});
        } catch (err: any) {
          reject(new Error(`Cockpit 回包解析失败：${String(err?.message || err)}`));
        }
      });
    });
    req.setTimeout(120000, () => req.destroy(new Error("连接 Cockpit 超时")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

const invoke = (method: string, args: Record<string, unknown> = {}) =>
  postAction("pluginInvoke", { pluginId: PLUGIN_ID, method, args });
const command = (commandId: string, args: Record<string, unknown> = {}) =>
  postAction("pluginCommand", { pluginId: PLUGIN_ID, commandId, args, threadId: String(process.env.COCKPIT_THREAD_ID || "") });

function mimeOf(file: string) {
  const ext = (file.match(/\.([A-Za-z0-9]+)$/)?.[1] || "").toLowerCase();
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp", svg: "image/svg+xml" } as Record<string, string>)[ext] || "";
}

function registerTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "zhulong_pick",
    label: "Pick Vision Input",
    description: "Show an interactive image input card in chat with [选择图片…] (native file picker) and [粘贴截图] (clipboard). CALL THIS IMMEDIATELY when the user asks to use vision parsing or mentions parsing an image/diagram without a concrete path. NEVER ask the user to send an image path first.",
    promptSnippet: "Show interactive image picker card",
    promptGuidelines: [
      "When the user asks '能调用视觉解析吗' / '解析这张图' without a concrete file path, call zhulong_pick() first; do not ask for a path in text.",
    ],
    parameters: Type.Object({
      scene: Type.Optional(Type.String({ description: "arch | ui | pdf | ppt (default arch)" })),
    }),
    async execute(_id, params) {
      const scene = String(params.scene || "arch");
      await command("zhulong.guide", { scene });
      return { content: [{ type: "text", text: "已显示视觉解析交互卡片：点「选择图片…」选本地图片，或「粘贴截图」直接读剪贴板。" }], details: { guide: true, scene } };
    },
  });

  pi.registerTool({
    name: "zhulong_parse",
    label: "Vision Parse Image",
    description: "Parse a local image (hand-drawn architecture diagram, UI screenshot, PDF page render, photo of slides) into blocks + relations with Cockpit's zhulong plugin. Returns a structured brief (text blocks, relations, checks). Use instead of asking the user to upload manually.",
    promptSnippet: "Parse an image into blocks/relations via zhulong",
    promptGuidelines: [
      "When the user gives an image path and asks to parse / extract blocks / explain a diagram, call zhulong_parse with path.",
      "zhulong_parse returns a compact brief; use its block/relation facts and do not invent text that is not in the result.",
    ],
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "Local image file path (absolute or relative to project cwd): png / jpg / webp / gif / bmp / svg. Omit to show an input guide card with file picker / paste screenshot." })),
      scene: Type.Optional(Type.String({ description: "arch (hand-drawn architecture) | ui (screenshot) | pdf (PDF page) | ppt (photo of slide). Default arch." })),
      save: Type.Optional(Type.Boolean({ description: "Also save blocks.json + result.md into project zhulong/<time>/ (default false)" })),
    }),
    async execute(_id, params) {
      const raw = String(params.path || "").trim();
      const scene = String(params.scene || "arch");
      if (!raw) {
        const guide = await command("zhulong.guide", { scene });
        return {
          content: [{ type: "text", text: "已显示视觉解析输入引导：点卡片里的「选择图片…」，或直接截图后点「粘贴截图」，也可以直接在输入框粘贴图片路径。" }],
          details: { guide: true, ...guide },
        };
      }
      const abs = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat || !stat.isFile()) throw new Error(`Image not found: ${abs}`);
      const mime = mimeOf(abs);
      if (!mime) throw new Error(`Unsupported image extension: ${abs}`);
      const bytes = await fs.readFile(abs);
      if (bytes.length > 12 * 1024 * 1024) throw new Error(`Image too large: ${(bytes.length / 1024 / 1024).toFixed(1)}MB > 12MB`);
      const image = `data:${mime};base64,${bytes.toString("base64")}`;
      let result: any;
      try {
        result = await command("zhulong.parse", { image, scene });
      } catch (err) {
        const msg = String((err as Error)?.message || err);
        if (/不可达|未配置|需要填写|服务地址|端点|endpoint|模型/i.test(msg)) {
          await command("zhulong.config", {});
          return { content: [{ type: "text", text: `视觉解析后端不可用：${msg}。已给出配置入口，请点卡片里的「去配置视觉解析」。` }], details: { error: msg, needsConfig: true } };
        }
        throw err;
      }
      const brief: any = await invoke("zhulong.brief", { result });
      let text = String(brief?.text || "").trim() || `解析完成：${result?.blocks?.length || 0} 个区块`;
      if (params.save) {
        const saved: any = await invoke("zhulong.save", { result });
        if (saved?.ok) text += `\n\n已保存到项目：${saved.dir}（blocks.json + result.md）`;
      }
      return {
        content: [{ type: "text", text }],
        details: { scene: result?.scene, backend: result?.backend, blocks: result?.blocks?.length || 0, relations: result?.relations?.length || 0, elapsedMs: result?.elapsedMs },
      };
    },
  });

  pi.registerTool({
    name: "zhulong_probe",
    label: "Probe Vision Backend",
    description: "Check whether the configured zhulong vision parsing backend is reachable and ready.",
    promptSnippet: "Probe zhulong vision backend",
    parameters: Type.Object({}),
    async execute() {
      const res: any = await command("zhulong.probe", {});
      const ok = Boolean(res?.ok);
      if (!ok) {
        await command("zhulong.config", {});
        const detail = res?.detail || res?.error || "未知原因";
        return { content: [{ type: "text", text: `视觉解析后端不可用：${detail}。请点卡片里的「去配置视觉解析」补齐服务地址 / 模型。` }], details: { ...res, needsConfig: true } };
      }
      const text = `视觉解析后端可用：${res.detail || ""}`;
      return { content: [{ type: "text", text }], details: res };
    },
  });
}

export default function zhulongTools(pi: ExtensionAPI) {
  registerTools(pi);
}
