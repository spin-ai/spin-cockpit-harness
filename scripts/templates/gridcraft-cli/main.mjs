/**
 * GridCraft 原生 CLI 插件（与 deckcraft-cli 同一套做法）。
 * 插件包自带 bin/gridcraft-cli；App 不打包表格引擎。
 * UI 通过 host 的 pluginInvoke 调 gridcraft.*；CLI 负责渲染 / 取单元格 / 改单元格 / 保存。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
let ctxRef = null;
let pluginDir = "";
let current = { full: "", rel: "" };
let sheetIndex = 1;

function cliPath() {
  const exe = process.platform === "win32" ? "gridcraft-cli.exe" : "gridcraft-cli";
  return path.join(pluginDir, "bin", exe);
}

async function ensureCli() {
  const cli = cliPath();
  try { await fs.access(cli); } catch {
    throw new Error("插件包缺少 bin/gridcraft-cli：先用 scripts/build-gridcraft-cli-plugin.mjs --cli <gridcraft-cli> 打包安装");
  }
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

async function resolveWorkbook(rel) {
  if (!rel) throw new Error("请先在面板里选择项目内的 xlsx");
  const root = await ctxRef.fs.projectRoot();
  const full = path.resolve(root, String(rel));
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("路径越出项目目录");
  if (!/\.(xlsx|xlsm)$/i.test(full)) throw new Error("GridCraft 面板只接 xlsx / xlsm");
  await fs.access(full);
  return { full, rel: String(rel) };
}

async function info() {
  if (!current.full) throw new Error("先打开一份工作簿");
  const { stdout } = await run(["info", current.full]);
  return JSON.parse(stdout);
}

async function inspect(sheet) {
  const { stdout } = await run(["run", "--in", current.full, "--print", "--cmd", `sheet.inspect={"sheet":${sheet}}`]);
  return parseAfter(stdout, "sheet.inspect →");
}

async function render(sheet) {
  const out = path.join(ctxRef.dataDir, `sheet-${Date.now()}.png`);
  await run(["render", current.full, "--sheet", String(sheet), "--scale", "1", out]);
  const png = (await fs.readFile(out)).toString("base64");
  await fs.rm(out, { force: true }).catch(() => {});
  const cells = await inspect(sheet);
  return { png, sheet, rel: current.rel, inspect: cells };
}

async function open({ rel = "", sheet = 1 } = {}) {
  current = await resolveWorkbook(rel);
  sheetIndex = Math.max(1, Number(sheet) || 1);
  return render(sheetIndex);
}

async function setCell({ sheet = sheetIndex, ref = "", value = "" } = {}) {
  if (!current.full) throw new Error("先打开一份工作簿");
  if (!/^[A-Z]{1,3}\d{1,7}$/.test(String(ref))) throw new Error("单元格地址不对（例如 B3）");
  const text = String(value ?? "");
  if (text.length > 4000) throw new Error("单元格文本太长");
  const temp = path.join(ctxRef.dataDir, `edit-${Date.now()}.xlsx`);
  const command = `cell.set=${JSON.stringify({ sheet: Number(sheet) || 1, ref: String(ref), value: text })}`;
  await run(["run", "--in", current.full, "--cmd", command, "--save", temp]);
  try { await fs.copyFile(current.full, `${current.full}.bak`); } catch { /* ignore */ }
  await fs.rename(temp, current.full);
  sheetIndex = Math.max(1, Number(sheet) || 1);
  return render(sheetIndex);
}

export async function activate(ctx) {
  ctxRef = ctx;
  pluginDir = process.env.COCKPIT_PLUGIN_DIR || path.resolve(ctx.dataDir, "../..");
  ctx.api.handle("gridcraft.open", (params) => open(params || {}));
  ctx.api.handle("gridcraft.sheet", async ({ sheet } = {}) => {
    sheetIndex = Math.max(1, Number(sheet) || 1);
    return render(sheetIndex);
  });
  ctx.api.handle("gridcraft.inspect", ({ sheet } = {}) => inspect(Math.max(1, Number(sheet) || sheetIndex)));
  ctx.api.handle("gridcraft.setCell", (params) => setCell(params || {}));
  ctx.api.handle("gridcraft.info", () => info());
  ctx.api.handle("gridcraft.save", async () => ({ ok: true, path: current.full, rel: current.rel }));
  ctx.log?.info?.(`gridcraft-cli plugin · ${pluginDir}`);
}

export function deactivate() {}
