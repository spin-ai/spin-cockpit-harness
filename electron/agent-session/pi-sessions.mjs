/**
 * pi 会话发现与历史读取（只读）。
 *
 * 为什么要它：ORCA 的「Resume in chat」先要能回答「这个目录里，终端跑的那个 agent 会话是哪一段」。
 * pi 把会话存成 `~/.pi/agent/sessions/--<cwd>--/<timestamp>_<session-id>.jsonl`，
 * 所以不需要解析终端输出，直接按目录读最新一段即可。
 *
 * 历史读取不改 pi 的会话文件；编辑重发时 forkPiSessionBefore 会新建一个 fork 文件，原文件不动。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function piAgentDir(agentDir) {
  return agentDir || process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
}

/**
 * pi 的目录编码：先解软链（macOS 的 /tmp → /private/tmp，pi 用 realpath 建目录），
 * 再删开头的分隔符、把 `/ \ :` 换成 `-`、两边补 `--`。
 */
export function piSessionDir(cwd, agentDir) {
  let base = String(cwd || "");
  try { base = fs.realpathSync(base); } catch { /* 目录不存在就用原样 */ }
  const tail = base.replace(/^[/\\]+/, "").replace(/[/\\:]/g, "-");
  return path.join(piAgentDir(agentDir), "sessions", `--${tail}--`);
}

function readHead(file) {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const line = buf.subarray(0, n).toString("utf8").split("\n")[0];
      const head = JSON.parse(line);
      return head && head.type === "session" ? head : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

/** 这个 pi 会话文件还在不在（按文件名里的 id 找，认不出来再看首行 id） */
export function piSessionExists(cwd, id, { agentDir } = {}) {
  const sid = String(id || "");
  if (!sid) return false;
  const dir = piSessionDir(cwd, agentDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")); } catch { return false; }
  if (names.some((n) => n.includes(sid))) return true;
  for (const name of names) {
    const head = readHead(path.join(dir, name));
    if (head?.id === sid) return true;
  }
  return false;
}

/** 按 session id 找 pi 会话文件（文件名带 id 或首行 id 匹配）；找不到返回 null */
export function findPiSessionFile(cwd, id, { agentDir } = {}) {
  const sid = String(id || "");
  if (!sid) return null;
  const dir = piSessionDir(cwd, agentDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")); } catch { return null; }
  for (const name of names) if (name.includes(sid)) return path.join(dir, name);
  for (const name of names) {
    const file = path.join(dir, name);
    if (readHead(file)?.id === sid) return file;
  }
  return null;
}

/**
 * 从 pi 会话里编辑某条用户消息：复制「这条消息之前」的树前缀到新的 fork 文件。
 * 原会话文件保持不动；返回新 session id/file，调用方切到新 id 后重发即可。
 */
export function forkPiSessionBefore({ cwd, id, beforeText, at = 0, agentDir } = {}) {
  const file = findPiSessionFile(cwd, id, { agentDir });
  if (!file) throw new Error("找不到 pi 会话文件，无法从这里编辑重发");
  const lines = fs.readFileSync(file, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error("pi 会话文件为空，无法编辑重发");
  let header;
  try { header = JSON.parse(lines[0]); } catch { throw new Error("pi 会话文件头损坏，无法编辑重发"); }
  if (header?.type !== "session") throw new Error("不是 pi 会话文件，无法编辑重发");
  const target = String(beforeText || "").trim();
  const candidates = [];
  for (let i = 1; i < lines.length; i += 1) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (entry?.type !== "message" || entry.message?.role !== "user") continue;
    const text = textOfContent(entry.message.content).trim();
    if (!target || (text !== target && !text.startsWith(`${target}\n\n[界面上下文]`))) continue;
    const ts = Date.parse(entry.timestamp || "") || Number(entry.message?.timestamp) || 0;
    candidates.push({ index: i, distance: Math.abs(ts - Number(at || 0)) });
  }
  if (!candidates.length) throw new Error("在 pi 会话里找不到这条用户消息，无法编辑重发");
  candidates.sort((a, b) => a.distance - b.distance);
  const cut = candidates[0].index;
  const newId = crypto.randomUUID();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = piSessionDir(cwd, agentDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const nextFile = path.join(dir, `${stamp}_${newId}.jsonl`);
  const nextHeader = { ...header, id: newId, timestamp: new Date().toISOString() };
  const kept = lines.slice(1, cut);
  fs.writeFileSync(nextFile, `${[JSON.stringify(nextHeader), ...kept].join("\n")}\n`, { mode: 0o600 });
  return { id: newId, file: nextFile, cwd: header.cwd || cwd, keptLines: kept.length };
}

/** 这个目录下的 pi 会话，最新在前。title 取第一条用户消息，没有就用文件名 */
export function listPiSessions(cwd, { agentDir, limit = 30 } = {}) {
  const dir = piSessionDir(cwd, agentDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")); } catch { return []; }
  names.sort().reverse();
  const out = [];
  for (const name of names.slice(0, limit)) {
    const file = path.join(dir, name);
    const head = readHead(file);
    let updatedAt = Date.parse(head?.timestamp || "") || 0;
    let size = 0;
    try { const st = fs.statSync(file); size = st.size; updatedAt = Math.max(updatedAt, st.mtimeMs); } catch { continue; }
    const id = head?.id || name.replace(/^.*?_/, "").replace(/\.jsonl$/, "");
    out.push({
      agent: "pi", id, file, size,
      cwd: head?.cwd || cwd,
      title: firstUserText(file) || name,
      updatedAt,
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

function firstUserText(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    for (const line of raw.split("\n")) {
      if (!line) continue;
      let entry; try { entry = JSON.parse(line); } catch { continue; }
      if (entry?.type !== "message" || entry?.message?.role !== "user") continue;
      const text = textOfContent(entry.message.content);
      if (text) return text.replace(/\s+/g, " ").slice(0, 60);
    }
  } catch { /* ignore */ }
  return "";
}

export function textOfContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b) => (b?.type === "text" ? String(b.text || "") : b?.type === "tool_result" ? "" : "")).join("").trim();
  }
  return "";
}

/**
 * 会话历史 → 对话面能直接渲染的消息。
 * 只取 user / assistant 的正文；工具调用不铺开（工具行由后续的 turn 事件补）。
 */
export function readPiMessages(file, { limit = 200 } = {}) {
  let raw = "";
  try { raw = fs.readFileSync(file, "utf8"); } catch { return []; }
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    let entry; try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.type !== "message") continue;
    const msg = entry.message || {};
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const text = textOfContent(msg.content);
    if (!text) continue;
    out.push({ role: msg.role, text, at: Number(msg.timestamp) || Date.parse(entry.timestamp || "") || Date.now() });
  }
  return out.slice(-limit);
}
