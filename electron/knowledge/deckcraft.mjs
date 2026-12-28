/**
 * DeckCraft 原生 CLI 适配（知识库 / 页图 / 导出共用）。
 * 社区插件自带 bin/deckcraft-cli；找不到就返回空，不影响其他格式。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function deckcraftCliPath() {
  const candidates = [
    process.env.COCKPIT_DECKCRAFT_CLI,
    process.env.COCKPIT_DECKCRAFT_PLUGIN_DIR ? path.join(process.env.COCKPIT_DECKCRAFT_PLUGIN_DIR, "bin", "deckcraft-cli") : "",
    process.env.COCKPIT_HARNESS_USER_DATA ? path.join(process.env.COCKPIT_HARNESS_USER_DATA, "plugins", "com.artcraft.deckcraft", "bin", "deckcraft-cli") : "",
    path.join(os.homedir(), "Library", "Application Support", "spin-cockpit-harness", "plugins", "com.artcraft.deckcraft", "bin", "deckcraft-cli"),
    "/opt/homebrew/bin/deckcraft-cli",
    "/usr/local/bin/deckcraft-cli",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* 继续找 */ }
  }
  return "";
}

export async function runDeckcraft(args, { timeout = 120_000, maxBuffer = 32 * 1024 * 1024 } = {}) {
  const cli = deckcraftCliPath();
  if (!cli) {
    const err = new Error("没找到 deckcraft-cli：请安装 DeckCraft 插件");
    err.code = "deckcraft-missing";
    throw err;
  }
  return execFileAsync(cli, args, { timeout, maxBuffer });
}

export async function deckcraftInfo(file) {
  if (!deckcraftCliPath()) return null;
  const { stdout } = await runDeckcraft(["info", file]);
  return JSON.parse(String(stdout || "{}"));
}

/** 一次调用取多页 slide.inspect（每行 `slide.inspect → {json}`） */
export async function deckcraftInspectSlides(file, count) {
  if (!deckcraftCliPath() || !count) return [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deckcraft-inspect-"));
  const cmdFile = path.join(dir, "cmds.txt");
  try {
    fs.writeFileSync(cmdFile, Array.from({ length: count }, (_, index) => `slide.inspect={"index":${index}}`).join("\n"), "utf8");
    const { stdout } = await runDeckcraft(["run", "--in", file, "--print", "--cmd-file", cmdFile], { maxBuffer: 128 * 1024 * 1024 });
    const entries = [];
    for (const line of String(stdout || "").split("\n")) {
      if (!line.startsWith("slide.inspect →")) continue;
      try { entries.push(JSON.parse(line.slice("slide.inspect →".length).trim())); } catch { /* skip bad line */ }
    }
    return entries;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function deckcraftConvert(file, outPath) {
  await runDeckcraft(["convert", file, outPath]);
  return outPath;
}
