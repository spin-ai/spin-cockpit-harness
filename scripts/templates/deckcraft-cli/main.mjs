/**
 * DeckCraft 原生 CLI 插件（macOS 先行）。
 * 插件包自带 bin/deckcraft-cli；App 不打包 35MB web 引擎。
 * UI 通过 host 的 pluginInvoke 调用这些方法；CLI 负责打开 / 检查 / 渲染 / 改字 / 保存。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

const execFileAsync = promisify(execFile);
let ctxRef = null;
let pluginDir = "";
let current = { full: "", rel: "" };
let slideIndex = 0;

function cliPath() {
  const exe = process.platform === "win32" ? "deckcraft-cli.exe" : "deckcraft-cli";
  const candidates = [path.join(pluginDir, "bin", exe), path.join(pluginDir, exe)];
  return candidates[0];
}

async function ensureCli() {
  const cli = cliPath();
  try { await fs.access(cli); } catch { throw new Error("插件包缺少 bin/deckcraft-cli"); }
  if (process.platform !== "win32") {
    try { await fs.chmod(cli, 0o755); } catch { /* ignore */ }
  }
  return cli;
}

async function run(args, { timeout = 120000 } = {}) {
  const cli = await ensureCli();
  return execFileAsync(cli, args, { timeout, maxBuffer: 32 * 1024 * 1024 });
}

function parseAfter(stdout, marker) {
  const line = String(stdout || "").split("\n").find((item) => item.startsWith(marker));
  if (!line) throw new Error(`CLI 没有返回 ${marker}`);
  return JSON.parse(line.slice(marker.length).trim());
}

async function resolveDeck(rel) {
  if (!rel) {
    const sample = path.join(pluginDir, "sample", "deck.pptx");
    try { await fs.access(sample); } catch { throw new Error(`样本 deck 不存在：${sample}（pluginDir=${pluginDir}）`); }
    return { full: sample, rel: "sample/deck.pptx" };
  }
  const root = await ctxRef.fs.projectRoot();
  const full = path.resolve(root, String(rel));
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("deck 路径越出项目目录");
  await fs.access(full);
  return { full, rel: String(rel) };
}

async function inspect(index) {
  const { stdout } = await run(["run", "--in", current.full, "--print", "--cmd", `slide.inspect={"index":${index}}`]);
  return parseAfter(stdout, "slide.inspect →");
}

async function render(index) {
  const out = path.join(ctxRef.dataDir, `preview-${Date.now()}.png`);
  await run(["render", current.full, "--slide", String(index), "--scale", "1", out]);
  const png = (await fs.readFile(out)).toString("base64");
  await fs.rm(out, { force: true }).catch(() => {});
  const info = await inspect(index);
  return { png, slide: index, rel: current.rel, inspect: info };
}

async function open({ rel = "", index = 0 } = {}) {
  const found = await resolveDeck(rel);
  current = found;
  slideIndex = Math.max(0, Number(index) || 0);
  return render(slideIndex);
}

async function setText({ id, text } = {}) {
  if (!current.full) throw new Error("先打开一份 deck");
  if (!id) throw new Error("缺少 shape id");
  const value = String(text ?? "");
  if (value.length > 4000) throw new Error("文本太长");
  const temp = path.join(ctxRef.dataDir, `edit-${Date.now()}.pptx`);
  const command = `text.set=${JSON.stringify({ id: Number(id), text: value })}`;
  await run(["run", "--in", current.full, "--cmd", command, "--save", temp]);
  const backup = `${current.full}.bak`;
  try { await fs.copyFile(current.full, backup); } catch { /* ignore */ }
  await fs.rename(temp, current.full);
  return render(slideIndex);
}

export async function activate(ctx) {
  ctxRef = ctx;
  pluginDir = process.env.COCKPIT_PLUGIN_DIR || moduleDir;
  try { await fs.mkdir(ctx.dataDir, { recursive: true }); } catch { /* dataDir 由宿主创建 */ }
  ctx.api.handle("deck.open", (params) => open(params || {}));
  ctx.api.handle("deck.page", async ({ index } = {}) => {
    slideIndex = Math.max(0, Number(index) || 0);
    return render(slideIndex);
  });
  ctx.api.handle("deck.setText", (params) => setText(params || {}));
  ctx.api.handle("deck.inspect", ({ index } = {}) => inspect(Number(index ?? slideIndex) || 0));
  ctx.api.handle("deck.replace", async ({ text = "", with: withText = "" } = {}) => {
    if (!current.full) throw new Error("先打开一份 deck");
    if (!String(text)) throw new Error("缺少要替换的文字");
    const temp = path.join(ctxRef.dataDir, `replace-${Date.now()}.pptx`);
    const command = `text.replace=${JSON.stringify({ text: String(text), with: String(withText) })}`;
    await run(["run", "--in", current.full, "--cmd", command, "--save", temp]);
    const backup = `${current.full}.bak`;
    try { await fs.copyFile(current.full, backup); } catch { /* ignore */ }
    await fs.rename(temp, current.full);
    return render(slideIndex);
  });
  ctx.api.handle("deck.save", async () => ({ ok: true, path: current.full, rel: current.rel }));
  ctx.api.handle("deck.info", async () => {
    const { stdout } = await run(["info", current.full]);
    return JSON.parse(stdout);
  });
  ctx.log?.info?.(`deckcraft-cli plugin · ${pluginDir}`);
}

export function deactivate() {}
