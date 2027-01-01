//! cockpit-harness-tui —— Cockpit Harness 的 Rust 终端界面（TUI）。
//!
//! 设计：
//!  - 客户端无状态：通过本机 Unix socket 连接 headless core（Electron --headless 或桌面版），
//!    协议与 Node 版完全一致：GET /snapshot、POST /action；
//!  - 断线恢复：不在 tmux 里时自动 `tmux new-session -A -s <session>`，q 只 detach 客户端；
//!  - 只依赖标准库 + ratatui/crossterm/serde_json，不引入 Node 运行要求。

#![allow(dead_code)]

use std::collections::HashMap;
use std::env;
use std::io::{Read, Write};
#[cfg(windows)]
use std::net::TcpStream;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Sender};
use std::thread;
use std::time::{Duration, Instant};

use crossterm::event::{
    self, DisableBracketedPaste, EnableBracketedPaste, Event, KeyCode, KeyEventKind, KeyModifiers,
};
use crossterm::execute;
use crossterm::terminal::{self, EnterAlternateScreen, LeaveAlternateScreen};
use ratatui::backend::CrosstermBackend;
use ratatui::layout::{Constraint, Direction, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Clear, Paragraph, Wrap};
use ratatui::{Frame, Terminal};
use serde::Deserialize;
use serde_json::{json, Value};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

const RUST_LOG_PREFIX: &str = "[tui]";

// ────────────────────────────── 参数 / tmux ──────────────────────────────

#[derive(Clone, Debug)]
struct Args {
    session: String,
    no_tmux: bool,
    in_tmux: bool,
    kill: bool,
    socket: String,
    help: bool,
}

fn parse_args(raw: &[String]) -> Args {
    let mut out = Args {
        session: "cockpit-harness-tui".into(),
        no_tmux: false,
        in_tmux: false,
        kill: false,
        socket: String::new(),
        help: false,
    };
    let mut i = 0;
    while i < raw.len() {
        match raw[i].as_str() {
            "--session" | "-s" => {
                if let Some(v) = raw.get(i + 1) {
                    out.session = v.clone();
                    i += 1;
                }
            }
            "--no-tmux" => out.no_tmux = true,
            "--in-tmux" => out.in_tmux = true,
            "--kill" => out.kill = true,
            "--socket" => {
                if let Some(v) = raw.get(i + 1) {
                    out.socket = v.clone();
                    i += 1;
                }
            }
            "--help" | "-h" => out.help = true,
            _ => {}
        }
        i += 1;
    }
    out.session = out
        .session
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect::<String>()
        .chars()
        .take(60)
        .collect();
    if out.session.is_empty() {
        out.session = "cockpit-harness-tui".into();
    }
    out
}

fn print_help() {
    println!("cockpit-harness-tui — Cockpit Harness 终端界面\n\n用法:\n  cockpit-harness-tui [--session <name>] [--no-tmux] [--kill] [--socket <path>]\n\n选项:\n  --session <name>  tmux 会话名（默认 cockpit-harness-tui）\n  --no-tmux         不自动包 tmux（断线后不可恢复）\n  --kill            结束对应的 tmux 会话\n  --socket <path>   指定 core socket 路径\n  -h, --help        显示帮助\n\n快捷键:\n  j/k ↑/↓  选择 / 滚动    Tab 切页（任务/运行/机器人/飞书/对话/预览）\n  / 搜索  a 审批  s 停止  r 启动  n 新建  m 对话  c 飞书配置/复制回复\n  o 打开链接/预览目标  O 切换链接  v 预览链接  PgUp/PgDn 滚动历史\n  / 对话输入里输入 / 触发插件命令（Tab 补全 · Enter 执行）\n  i / Ctrl+I 执行插件卡片操作（选择文件 / 粘贴 / 打开面板）\n  [ 左栏  ] 右栏  ? 帮助  q 离开");
}

fn socket_path(args: &Args) -> String {
    if !args.socket.is_empty() {
        return args.socket.clone();
    }
    if let Ok(v) = env::var("COCKPIT_HARNESS_SOCKET") {
        if !v.trim().is_empty() {
            return v;
        }
    }
    if cfg!(windows) {
        return "\\\\.\\pipe\\cockpit-harness-tui".into();
    }
    let home = env::var("COCKPIT_HARNESS_HOME")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let base = home.map(PathBuf::from).unwrap_or_else(|| {
        PathBuf::from(env::var("HOME").unwrap_or_else(|_| ".".into())).join(".cockpit-harness")
    });
    base.join("core.sock").to_string_lossy().to_string()
}

/// 不在 tmux 里时自动包一层；返回 true 表示已经由 tmux 子会话接管（调用方应退出）。
fn wrap_tmux(args: &Args, tmux_available: &mut bool) -> bool {
    if args.no_tmux || args.in_tmux || env::var("TMUX").is_ok() {
        return false;
    }
    let probe = Command::new("tmux")
        .arg("-V")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if probe.map(|s| s.success()).unwrap_or(false) {
        let exe = env::current_exe().unwrap_or_else(|_| PathBuf::from("cockpit-harness-tui"));
        let mut child = Command::new("tmux");
        child
            .arg("new-session")
            .arg("-A")
            .arg("-s")
            .arg(&args.session)
            .arg(exe);
        child.arg("--in-tmux");
        if args.session != "cockpit-harness-tui" {
            child.arg("--session").arg(&args.session);
        }
        if !args.socket.is_empty() {
            child.arg("--socket").arg(&args.socket);
        }
        let status = child.status();
        std::process::exit(status.ok().and_then(|s| s.code()).unwrap_or(0));
    } else {
        *tmux_available = false;
        eprintln!(
            "{} 未找到 tmux：本次会话断线后不会保留（安装 tmux 后可自动恢复）",
            RUST_LOG_PREFIX
        );
        false
    }
}

// ────────────────────────────── 协议类型 ──────────────────────────────

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Project {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    path: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Agent {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    alias: String,
    #[serde(default)]
    cli: String,
    #[serde(default)]
    host_id: Option<String>,
    #[serde(default)]
    role: String,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    cwd: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Todo {
    #[serde(default)]
    id: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    desc: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    confirmed: bool,
    #[serde(default)]
    agent_id: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    bot_id: Option<String>,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    mission_state: Option<String>,
    #[serde(default)]
    cwd: String,
    #[serde(default)]
    priority: String,
    #[serde(default)]
    last_run_failed: bool,
    #[serde(default)]
    updated_at: i64,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    acceptance: Vec<String>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Run {
    #[serde(default)]
    id: String,
    #[serde(default)]
    todo_id: Option<String>,
    #[serde(default)]
    thread_id: Option<String>,
    #[serde(default)]
    agent_id: Option<String>,
    #[serde(default)]
    status: String,
    #[serde(default)]
    trigger: String,
    #[serde(default)]
    started_at: Option<i64>,
    #[serde(default)]
    ended_at: Option<i64>,
    #[serde(default)]
    tokens: Option<i64>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    result: Option<String>,
    #[serde(default)]
    cwd: String,
    #[serde(default)]
    branch: Option<String>,
    #[serde(default)]
    runtime: Option<String>,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    created_at: i64,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Thread {
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    todo_id: Option<String>,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    bot_id: Option<String>,
    #[serde(default)]
    updated_at: i64,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginInfo {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    slug: String,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    version: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginCommand {
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    description: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginFile {
    #[serde(default)]
    path: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    title: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginActionCommand {
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    command_id: String,
    #[serde(default)]
    args: Option<Value>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginActionOpenView {
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    view_id: String,
    #[serde(default)]
    payload: Option<Value>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginActionPickFile {
    #[serde(default)]
    accept: String,
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    command_id: String,
    #[serde(default)]
    view_id: String,
    #[serde(default)]
    field: String,
    #[serde(default)]
    args: Option<Value>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginActionPaste {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    command_id: String,
    #[serde(default)]
    args: Option<Value>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginActionSettings {
    #[serde(default)]
    section: String,
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    key: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginAction {
    #[serde(default)]
    id: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    confirm: String,
    #[serde(default)]
    command: Option<PluginActionCommand>,
    #[serde(default)]
    open_view: Option<PluginActionOpenView>,
    #[serde(default)]
    pick_file: Option<PluginActionPickFile>,
    #[serde(default)]
    paste: Option<PluginActionPaste>,
    #[serde(default)]
    open_settings: Option<PluginActionSettings>,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginPreviewWafer {
    #[serde(default)]
    wafer_id: String,
    #[serde(default)]
    total: i64,
    #[serde(default)]
    pass: i64,
    #[serde(default)]
    fail: i64,
    #[serde(default)]
    yield_pct: Option<f64>,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginPreviewBin {
    #[serde(default)]
    bin: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    count: i64,
    #[serde(default)]
    pct: Option<f64>,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginPreviewTest {
    #[serde(default)]
    test_num: i64,
    #[serde(default)]
    test_txt: String,
    #[serde(default)]
    units: String,
    #[serde(default)]
    mean: Option<f64>,
    #[serde(default)]
    cpk: Option<f64>,
    #[serde(default)]
    fails: i64,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginPreview {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    wafers: Vec<PluginPreviewWafer>,
    #[serde(default)]
    bins: Vec<PluginPreviewBin>,
    #[serde(default)]
    tests: Vec<PluginPreviewTest>,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct PluginCard {
    #[serde(default)]
    id: String,
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    actions: Vec<PluginAction>,
    #[serde(default)]
    files: Vec<PluginFile>,
    #[serde(default)]
    preview: Option<PluginPreview>,
}

#[derive(Debug, Clone, Default)]
struct PluginActionCtx {
    plugin_id: String,
    thread_id: Option<String>,
    action: PluginAction,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct MessageMeta {
    #[serde(default)]
    title: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    input: String,
    #[serde(default)]
    output: String,
    #[serde(default)]
    plugin_id: String,
    #[serde(default)]
    plugin_card: Option<PluginCard>,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Message {
    #[serde(default)]
    id: String,
    #[serde(default)]
    todo_id: Option<String>,
    #[serde(default)]
    thread_id: Option<String>,
    #[serde(default)]
    run_id: Option<String>,
    #[serde(default)]
    role: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    meta: Option<MessageMeta>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BotFeishu {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    chat_id: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Bot {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    role: String,
    #[serde(default)]
    capability: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    channels: Vec<String>,
    #[serde(default)]
    mission: String,
    #[serde(default)]
    feishu: BotFeishu,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct BotTurn {
    #[serde(default)]
    id: String,
    #[serde(default)]
    bot_id: String,
    #[serde(default)]
    thread_id: Option<String>,
    #[serde(default)]
    decision: String,
    #[serde(default)]
    trigger: String,
    #[serde(default)]
    reply: String,
    #[serde(default)]
    input: String,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    created_at: i64,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ImRecent {
    #[serde(default)]
    at: i64,
    #[serde(default)]
    line: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ImStatusSummary {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    feishu: bool,
    #[serde(default)]
    webhook: bool,
    #[serde(default)]
    ws: bool,
    #[serde(default)]
    ws_ready: bool,
    #[serde(default)]
    ws_error: String,
    #[serde(default)]
    inbound: i64,
    #[serde(default)]
    recent: Vec<ImRecent>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ImAssistant {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ImInfo {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    configured: bool,
    #[serde(default)]
    app_id: String,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    allow_ids: String,
    #[serde(default)]
    assistant: Option<ImAssistant>,
    #[serde(default)]
    status: ImStatusSummary,
}

#[allow(dead_code)]
#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ApprovalOption {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    kind: String,
}

#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Approval {
    #[serde(default)]
    id: String,
    #[serde(default)]
    run_id: Option<String>,
    #[serde(default)]
    todo_id: Option<String>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    options: Vec<ApprovalOption>,
    #[serde(default)]
    created_at: i64,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct EventRow {
    #[serde(default)]
    id: String,
    #[serde(default)]
    ts: i64,
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    text: String,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    #[serde(default)]
    time: i64,
    #[serde(default)]
    active_project_id: Option<String>,
    #[serde(default)]
    projects: Vec<Project>,
    #[serde(default)]
    agents: Vec<Agent>,
    #[serde(default)]
    todos: Vec<Todo>,
    #[serde(default)]
    runs: Vec<Run>,
    #[serde(default)]
    threads: Vec<Thread>,
    #[serde(default)]
    messages: Vec<Message>,
    #[serde(default)]
    bots: Vec<Bot>,
    #[serde(default)]
    approvals: Vec<Approval>,
    #[serde(default)]
    events: Vec<EventRow>,
    #[serde(default)]
    bot_turns: Vec<BotTurn>,
    #[serde(default)]
    im: ImInfo,
    #[serde(default)]
    model: String,
    #[serde(default)]
    plugins: Vec<PluginInfo>,
    #[serde(default)]
    plugin_commands: Vec<PluginCommand>,
}

// ────────────────────────────── Unix socket HTTP ──────────────────────────────

fn parse_http_response(raw: &[u8]) -> Result<(u16, Value), String> {
    let header_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "HTTP 响应缺少头".to_string())?;
    let headers = String::from_utf8_lossy(&raw[..header_end]);
    let mut lines = headers.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| format!("HTTP 状态行不合法：{status_line}"))?;
    let mut chunked = false;
    let mut content_length: Option<usize> = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim();
            if name == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
                chunked = true;
            } else if name == "content-length" {
                content_length = value.parse().ok();
            }
        }
    }
    let body_raw = &raw[header_end + 4..];
    let body = if chunked {
        decode_chunked(body_raw)?
    } else if let Some(len) = content_length {
        body_raw[..len.min(body_raw.len())].to_vec()
    } else {
        body_raw.to_vec()
    };
    let data: Value = serde_json::from_slice(&body).map_err(|e| format!("响应不是 JSON：{e}"))?;
    Ok((status, data))
}

fn decode_chunked(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut i = 0;
    loop {
        let line_end = body[i..]
            .windows(2)
            .position(|w| w == b"\r\n")
            .map(|p| i + p)
            .ok_or_else(|| "chunked 响应缺少行尾".to_string())?;
        let line = String::from_utf8_lossy(&body[i..line_end]);
        let size_str = line.split(';').next().unwrap_or("").trim();
        let size =
            usize::from_str_radix(size_str, 16).map_err(|_| "chunk 大小不合法".to_string())?;
        i = line_end + 2;
        if size == 0 {
            break;
        }
        if i + size > body.len() {
            return Err("chunk 数据不完整".into());
        }
        out.extend_from_slice(&body[i..i + size]);
        i += size;
        if i + 2 <= body.len() && &body[i..i + 2] == b"\r\n" {
            i += 2;
        }
    }
    Ok(out)
}

fn http_request(
    socket: &str,
    method: &str,
    path: &str,
    body: Option<&Value>,
    timeout_ms: u64,
) -> Result<(u16, Value), String> {
    let payload = match body {
        Some(v) => serde_json::to_string(v).map_err(|e| e.to_string())?,
        None => String::new(),
    };
    let request = if payload.is_empty() {
        format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
    } else {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        )
    };
    let mut raw = Vec::new();
    #[cfg(windows)]
    {
        let addr = socket.replace("\\\\.\\pipe\\", "127.0.0.1:");
        let mut stream = TcpStream::connect(&addr).map_err(|e| format!("连不上 core：{e}"))?;
        let _ = stream.set_read_timeout(Some(Duration::from_millis(timeout_ms)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(2000)));
        stream
            .write_all(request.as_bytes())
            .map_err(|e| format!("写请求失败：{e}"))?;
        stream
            .read_to_end(&mut raw)
            .map_err(|e| format!("读响应失败：{e}"))?;
    }
    #[cfg(not(windows))]
    {
        let mut stream = UnixStream::connect(socket).map_err(|e| format!("连不上 core：{e}"))?;
        let _ = stream.set_read_timeout(Some(Duration::from_millis(timeout_ms)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(2000)));
        stream
            .write_all(request.as_bytes())
            .map_err(|e| format!("写请求失败：{e}"))?;
        stream
            .read_to_end(&mut raw)
            .map_err(|e| format!("读响应失败：{e}"))?;
    }
    parse_http_response(&raw)
}

fn api_get(socket: &str, path: &str, timeout_ms: u64) -> Result<Value, String> {
    let (status, data) = http_request(socket, "GET", path, None, timeout_ms)?;
    if !(200..300).contains(&status) || data.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        return Err(data
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("core 返回错误")
            .to_string());
    }
    Ok(data)
}

fn api_action(socket: &str, kind: &str, payload: Value) -> Result<Value, String> {
    let body = json!({ "type": kind, "payload": payload });
    let (status, data) = http_request(socket, "POST", "/action", Some(&body), 15000)?;
    if !(200..300).contains(&status) || data.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        return Err(data
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("操作失败")
            .to_string());
    }
    Ok(data.get("result").cloned().unwrap_or(Value::Null))
}

// ────────────────────────────── core 拉起 ──────────────────────────────

fn resolve_core() -> Option<(PathBuf, Vec<String>)> {
    if let Ok(explicit) = env::var("COCKPIT_HARNESS_CORE") {
        let p = PathBuf::from(explicit.trim());
        if p.exists() {
            return Some((p, vec!["--headless".into()]));
        }
    }
    let home = env::var("HOME").unwrap_or_else(|_| ".".into());
    if cfg!(target_os = "macos") {
        let tui_app = PathBuf::from(&home)
            .join(".cockpit-harness/app/Cockpit Harness.app/Contents/MacOS/Cockpit Harness");
        if tui_app.exists() {
            return Some((tui_app, vec!["--headless".into()]));
        }
        let gui_app =
            PathBuf::from("/Applications/Cockpit Harness.app/Contents/MacOS/Cockpit Harness");
        if gui_app.exists() {
            return Some((gui_app, vec!["--headless".into()]));
        }
    } else {
        let tui_bin = PathBuf::from(&home).join(".cockpit-harness/app/cockpit-harness");
        if tui_bin.exists() {
            return Some((tui_bin, vec!["--headless".into()]));
        }
    }
    // 开发态：编译时记下仓库根；在仓库里跑 cargo build 后可直接找到 Electron
    if let Some(repo) = option_env!("CARGO_MANIFEST_DIR") {
        let repo = Path::new(repo).ancestors().nth(3).map(|p| p.to_path_buf());
        if let Some(repo) = repo {
            if repo.join("electron/main.mjs").exists() {
                let bin = if cfg!(target_os = "macos") {
                    repo.join("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")
                } else if cfg!(windows) {
                    repo.join("node_modules/electron/dist/electron.exe")
                } else {
                    repo.join("node_modules/electron/dist/electron")
                };
                if bin.exists() {
                    return Some((
                        bin,
                        vec![repo.to_string_lossy().to_string(), "--headless".into()],
                    ));
                }
            }
        }
    }
    None
}

fn ensure_core(socket: &str) -> Result<(), String> {
    if api_get(socket, "/health", 800).is_ok() {
        return Ok(());
    }
    let (bin, args) = resolve_core().ok_or_else(|| {
        "找不到 Cockpit Harness core；请先安装 GUI 或运行 install-tui".to_string()
    })?;
    let mut cmd = Command::new(&bin);
    cmd.args(&args)
        .env("COCKPIT_HARNESS_SOCKET", socket)
        .env("COCKPIT_HEADLESS", "1")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("启动 core 失败：{e}（{}）", bin.display()))?;
    std::mem::forget(child);
    let deadline = Instant::now() + Duration::from_secs(25);
    let mut last = String::new();
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(350));
        match api_get(socket, "/health", 800) {
            Ok(_) => return Ok(()),
            Err(e) => last = e,
        }
    }
    Err(format!("core 启动超时：{last}（{}）", bin.display()))
}

// ────────────────────────────── 界面状态 / 渲染 ──────────────────────────────

#[derive(Clone, Copy, PartialEq)]
enum Tab {
    Tasks,
    Runs,
    Bots,
    Feishu,
    Chat,
    Wiki,
    Knowledge,
    Preview,
}

#[derive(Clone, Copy, PartialEq)]
enum InputMode {
    None,
    Search,
    Chat,
}

#[derive(Clone, Copy, PartialEq)]
enum Overlay {
    None,
    Help,
    Approval,
    FeishuSetup,
    NewTask,
    NewBot,
    ProjectPicker,
    AgentPicker,
    ConfirmCancel,
    ConfirmDelete,
    PreviewOpen,
    PluginActions,
    PluginInput,
    KnowledgeInput,
}

enum WorkerMsg {
    Snapshot(Result<Value, String>),
    Action {
        kind: String,
        ok_msg: String,
        result: Result<Value, String>,
    },
    Preview(Result<Value, String>),
}

#[derive(Clone, Default)]
struct WikiRow {
    id: String,
    title: String,
    kind: String,
    status: String,
    summary: String,
    uri: String,
}

#[derive(Clone, Default)]
struct KnowledgeHit {
    doc_id: String,
    page_no: i64,
    heading: String,
    text: String,
    score: f64,
    kind: String,
    source_id: String,
    title: String,
}

#[derive(Clone, Default)]
struct KnowledgeCitation {
    ref_no: i64,
    doc_id: String,
    page_id: String,
    title: String,
    locator: String,
    page_no: i64,
    quote: String,
    kind: String,
}

#[derive(Clone, Default)]
struct KnowledgeRow {
    id: String,
    title: String,
    status: String,
    pages: i64,
    engine: String,
    uri: String,
    error: String,
}

struct Ui {
    socket: String,
    session: String,
    tmux_in: bool,
    tmux_available: bool,
    tab: Tab,
    sel_todo: Option<String>,
    sel_run: Option<String>,
    sel_bot: Option<String>,
    filter: String,
    input_mode: InputMode,
    overlay: Overlay,
    approval: Option<Approval>,
    chat_text: String,
    overlay_input: String,
    overlay_items: Vec<(String, String)>,
    overlay_index: usize,
    chat_bot: Option<String>,
    detached: bool,
    left: bool,
    right: bool,
    snap: Snapshot,
    toast: String,
    toast_at: Instant,
    error: String,
    busy: bool,
    spin: usize,
    last_refresh: Instant,
    need_redraw: bool,
    // Chat：滚动（距底行数）、输入光标 / 历史 / 草稿、链接
    chat_scroll: usize,
    chat_cursor: usize,
    chat_history: Vec<String>,
    chat_hist_idx: Option<usize>,
    chat_history_draft: String,
    chat_active_key: String,
    chat_drafts: HashMap<String, String>,
    chat_links: Vec<String>,
    link_idx: usize,
    last_agent_text: String,
    // Preview tab
    preview_title: String,
    preview_target: String,
    preview_kind: String,
    preview_content: String,
    preview_scroll: usize,
    preview_loading: bool,
    // 插件：当前对话里的卡片动作、待输入动作、斜杠命令
    plugin_actions: Vec<PluginActionCtx>,
    pending_action: Option<PluginActionCtx>,
    pending_confirm: bool,
    overlay_title: String,
    slash_idx: usize,
    // Wiki / Knowledge 列表（按需从 core/插件加载）
    wiki_rows: Vec<WikiRow>,
    wiki_idx: usize,
    wiki_loaded: bool,
    knowledge_rows: Vec<KnowledgeRow>,
    knowledge_idx: usize,
    knowledge_loaded: bool,
    knowledge_mode: String,
    knowledge_query: String,
    knowledge_answer: String,
    knowledge_hits: Vec<KnowledgeHit>,
    knowledge_citations: Vec<KnowledgeCitation>,
    knowledge_input_kind: String,
    // 后台 worker
    tx: Sender<WorkerMsg>,
    refresh_inflight: bool,
    action_inflight: bool,
    pending_chat: Option<(String, String)>,
}

impl Ui {
    fn new(
        socket: String,
        session: String,
        tmux_in: bool,
        tmux_available: bool,
        tx: Sender<WorkerMsg>,
    ) -> Self {
        Self {
            socket,
            session,
            tmux_in,
            tmux_available,
            tab: Tab::Tasks,
            sel_todo: None,
            sel_run: None,
            sel_bot: None,
            filter: String::new(),
            input_mode: InputMode::None,
            overlay: Overlay::None,
            approval: None,
            chat_text: String::new(),
            overlay_input: String::new(),
            overlay_items: Vec::new(),
            overlay_index: 0,
            chat_bot: None,
            detached: false,
            left: true,
            right: true,
            snap: Snapshot::default(),
            toast: String::new(),
            toast_at: Instant::now() - Duration::from_secs(10),
            error: String::new(),
            busy: false,
            spin: 0,
            last_refresh: Instant::now() - Duration::from_secs(10),
            need_redraw: true,
            chat_scroll: 0,
            chat_cursor: 0,
            chat_history: Vec::new(),
            chat_hist_idx: None,
            chat_history_draft: String::new(),
            chat_active_key: String::new(),
            chat_drafts: HashMap::new(),
            chat_links: Vec::new(),
            link_idx: 0,
            last_agent_text: String::new(),
            preview_title: String::new(),
            preview_target: String::new(),
            preview_kind: String::new(),
            preview_content: String::new(),
            preview_scroll: 0,
            preview_loading: false,
            plugin_actions: Vec::new(),
            pending_action: None,
            pending_confirm: false,
            overlay_title: String::new(),
            slash_idx: 0,
            wiki_rows: Vec::new(),
            wiki_idx: 0,
            wiki_loaded: false,
            knowledge_rows: Vec::new(),
            knowledge_idx: 0,
            knowledge_loaded: false,
            knowledge_mode: "docs".into(),
            knowledge_query: String::new(),
            knowledge_answer: String::new(),
            knowledge_hits: Vec::new(),
            knowledge_citations: Vec::new(),
            knowledge_input_kind: String::new(),
            tx,
            refresh_inflight: false,
            action_inflight: false,
            pending_chat: None,
        }
    }

    fn toast(&mut self, msg: impl Into<String>) {
        self.toast = msg.into().chars().take(80).collect();
        self.toast_at = Instant::now();
        self.need_redraw = true;
    }

    fn refresh(&mut self) {
        match api_get(&self.socket, "/snapshot", 2000) {
            Ok(data) => {
                if let Ok(mut snap) = serde_json::from_value::<Snapshot>(data) {
                    ensure_selection(self, &mut snap);
                    self.snap = snap;
                    self.error.clear();
                }
            }
            Err(e) => self.error = format!("无法连接 core：{e}"),
        }
        self.last_refresh = Instant::now();
        self.need_redraw = true;
    }

    fn selected_todo(&self) -> Option<&Todo> {
        self.sel_todo
            .as_ref()
            .and_then(|id| self.snap.todos.iter().find(|t| &t.id == id))
    }
    fn selected_run(&self) -> Option<&Run> {
        self.sel_run
            .as_ref()
            .and_then(|id| self.snap.runs.iter().find(|r| &r.id == id))
    }
    fn selected_bot(&self) -> Option<&Bot> {
        self.sel_bot
            .as_ref()
            .and_then(|id| self.snap.bots.iter().find(|b| &b.id == id))
    }
    fn visible_todos(&self) -> Vec<&Todo> {
        let q = self.filter.trim().to_lowercase();
        let active = self.snap.active_project_id.as_deref();
        self.snap
            .todos
            .iter()
            .filter(|t| {
                active.is_none() || t.project_id.is_none() || t.project_id.as_deref() == active
            })
            .filter(|t| {
                q.is_empty()
                    || format!("{} {} {}", t.key, t.title, t.desc)
                        .to_lowercase()
                        .contains(&q)
            })
            .collect()
    }
    fn visible_runs(&self) -> Vec<&Run> {
        let q = self.filter.trim().to_lowercase();
        let active = self.snap.active_project_id.as_deref();
        self.snap
            .runs
            .iter()
            .filter(|r| {
                if let Some(a) = active {
                    if let Some(t) = self
                        .snap
                        .todos
                        .iter()
                        .find(|t| Some(&t.id) == r.todo_id.as_ref())
                    {
                        if let Some(pid) = t.project_id.as_deref() {
                            if pid != a {
                                return false;
                            }
                        }
                    }
                }
                if q.is_empty() {
                    return true;
                }
                let title = self
                    .snap
                    .todos
                    .iter()
                    .find(|t| Some(&t.id) == r.todo_id.as_ref())
                    .map(|t| t.title.clone())
                    .unwrap_or_default();
                format!("{} {} {}", r.id, r.status, title)
                    .to_lowercase()
                    .contains(&q)
            })
            .collect()
    }
    fn visible_bots(&self) -> Vec<&Bot> {
        let q = self.filter.trim().to_lowercase();
        self.snap
            .bots
            .iter()
            .filter(|b| {
                q.is_empty()
                    || format!("{} {}", b.name, b.mission)
                        .to_lowercase()
                        .contains(&q)
            })
            .collect()
    }
    fn latest_run_for(&self, todo_id: &str) -> Option<&Run> {
        self.snap
            .runs
            .iter()
            .find(|r| r.todo_id.as_deref() == Some(todo_id))
    }
    fn task_status(&self, t: &Todo) -> &'static str {
        let run = self.latest_run_for(&t.id);
        if t.confirmed || t.status == "done" {
            return "done";
        }
        if let Some(r) = run {
            match r.status.as_str() {
                "queued" | "running" => return "running",
                "waiting_input" | "waiting_plan" | "waiting_children" => return "waiting",
                "failed" | "error" | "interrupted" => return "failed",
                _ => {}
            }
        }
        if t.last_run_failed {
            return "failed";
        }
        if t.status == "cancelled" {
            return "stopped";
        }
        "todo"
    }
    fn todo_title(&self, id: Option<&str>) -> String {
        let Some(id) = id else {
            return String::new();
        };
        self.snap
            .todos
            .iter()
            .find(|t| t.id == id)
            .map(|t| t.title.clone())
            .unwrap_or_else(|| id.to_string())
    }
    fn todo_thread(&self, t: &Todo) -> Option<&Thread> {
        self.snap
            .threads
            .iter()
            .find(|x| x.todo_id.as_deref() == Some(&t.id) && x.kind != "mission")
            .or_else(|| {
                self.snap
                    .threads
                    .iter()
                    .find(|x| x.todo_id.as_deref() == Some(&t.id))
            })
    }
    fn messages_for_todo(&self, t: &Todo) -> Vec<&Message> {
        let thread_id = self.todo_thread(t).map(|x| x.id.clone());
        let mut rows: Vec<&Message> = self
            .snap
            .messages
            .iter()
            .filter(|m| {
                m.todo_id.as_deref() == Some(&t.id)
                    || (thread_id.is_some() && m.thread_id == thread_id)
            })
            .collect();
        rows.sort_by_key(|m| m.created_at);
        rows
    }
    fn approvals_for_todo(&self, t: &Todo) -> Vec<&Approval> {
        let run_id = self.latest_run_for(&t.id).map(|r| r.id.clone());
        self.snap
            .approvals
            .iter()
            .filter(|a| {
                a.todo_id.as_deref() == Some(&t.id) || (run_id.is_some() && a.run_id == run_id)
            })
            .collect()
    }
    fn bot_threads(&self, bot_id: &str) -> Vec<&Thread> {
        let mut rows: Vec<&Thread> = self
            .snap
            .threads
            .iter()
            .filter(|t| t.bot_id.as_deref() == Some(bot_id))
            .collect();
        rows.sort_by_key(|t| t.updated_at);
        rows
    }
    fn messages_for_bot(&self, bot_id: &str) -> Vec<&Message> {
        let ids: Vec<&str> = self
            .snap
            .threads
            .iter()
            .filter(|t| t.bot_id.as_deref() == Some(bot_id))
            .map(|t| t.id.as_str())
            .collect();
        let mut rows: Vec<&Message> = self
            .snap
            .messages
            .iter()
            .filter(|m| {
                m.thread_id
                    .as_deref()
                    .map(|id| ids.contains(&id))
                    .unwrap_or(false)
            })
            .collect();
        rows.sort_by_key(|m| m.created_at);
        rows
    }
    fn chat_bot(&self) -> Option<&Bot> {
        self.chat_bot
            .as_ref()
            .and_then(|id| self.snap.bots.iter().find(|b| &b.id == id))
    }
}

fn ensure_selection(ui: &mut Ui, snap: &mut Snapshot) {
    if ui
        .sel_todo
        .as_ref()
        .map(|id| !snap.todos.iter().any(|t| &t.id == id))
        .unwrap_or(true)
    {
        ui.sel_todo = snap.todos.first().map(|t| t.id.clone());
    }
    if ui
        .sel_run
        .as_ref()
        .map(|id| !snap.runs.iter().any(|r| &r.id == id))
        .unwrap_or(true)
    {
        ui.sel_run = snap.runs.first().map(|r| r.id.clone());
    }
    if ui
        .sel_bot
        .as_ref()
        .map(|id| !snap.bots.iter().any(|b| &b.id == id))
        .unwrap_or(true)
    {
        ui.sel_bot = snap.bots.first().map(|b| b.id.clone());
    }
}

fn char_count(s: &str) -> usize {
    s.chars().count()
}

fn byte_index(s: &str, char_idx: usize) -> usize {
    s.char_indices()
        .nth(char_idx)
        .map(|(i, _)| i)
        .unwrap_or(s.len())
}

fn extract_urls(text: &str, out: &mut Vec<String>) {
    for token in text.split_whitespace() {
        let start = token.find("http://").or_else(|| token.find("https://"));
        let Some(pos) = start else {
            continue;
        };
        let raw = &token[pos..];
        let url: String = raw
            .chars()
            .take_while(|c| {
                !matches!(
                    c,
                    ')' | ']' | '>' | '"' | '\'' | '，' | '。' | '；' | '、' | ',' | ';'
                )
            })
            .collect();
        if url.len() > 10 && !out.contains(&url) {
            out.push(url);
        }
    }
}

fn apply_snapshot(ui: &mut Ui, data: Value) {
    if let Ok(mut snap) = serde_json::from_value::<Snapshot>(data) {
        ensure_selection(ui, &mut snap);
        ui.snap = snap;
        ui.error.clear();
    }
    ui.last_refresh = Instant::now();
    ui.need_redraw = true;
}

/** 后台拉快照：不阻塞键盘/渲染 */
fn request_refresh(ui: &mut Ui) {
    if ui.refresh_inflight {
        return;
    }
    ui.refresh_inflight = true;
    let tx = ui.tx.clone();
    let socket = ui.socket.clone();
    thread::spawn(move || {
        let res = api_get(&socket, "/snapshot", 2000);
        let _ = tx.send(WorkerMsg::Snapshot(res));
    });
}

/** 把 action 放到后台线程：UI 不再被 15s 的 HTTP 请求冻住 */
fn spawn_action(ui: &mut Ui, kind: &str, payload: Value, ok_msg: &str) {
    if ui.action_inflight {
        ui.toast("上一条操作还在处理中…");
        return;
    }
    ui.action_inflight = true;
    ui.busy = true;
    ui.need_redraw = true;
    let tx = ui.tx.clone();
    let socket = ui.socket.clone();
    let kind = kind.to_string();
    let ok_msg = ok_msg.to_string();
    thread::spawn(move || {
        let result = api_action(&socket, &kind, payload);
        let _ = tx.send(WorkerMsg::Action {
            kind,
            ok_msg,
            result,
        });
    });
}

fn request_preview(ui: &mut Ui, target: String) {
    let target = target.trim().to_string();
    if target.is_empty() {
        ui.toast("先输入 URL 或文件路径");
        return;
    }
    ui.preview_loading = true;
    ui.preview_target = target.clone();
    ui.preview_title = format!("正在加载 {target}…");
    ui.need_redraw = true;
    let tx = ui.tx.clone();
    let socket = ui.socket.clone();
    thread::spawn(move || {
        let result = api_action(&socket, "preview", json!({ "target": target }));
        let _ = tx.send(WorkerMsg::Preview(result));
    });
}

fn handle_worker_msg(ui: &mut Ui, msg: WorkerMsg) {
    match msg {
        WorkerMsg::Snapshot(result) => {
            ui.refresh_inflight = false;
            match result {
                Ok(data) => apply_snapshot(ui, data),
                Err(e) => {
                    ui.error = format!("无法连接 core：{e}");
                    ui.need_redraw = true;
                }
            }
        }
        WorkerMsg::Action {
            kind,
            ok_msg,
            result,
        } => {
            ui.action_inflight = false;
            ui.busy = false;
            match result {
                Ok(_) => {
                    if !ok_msg.is_empty() {
                        ui.toast(ok_msg);
                    }
                    ui.pending_chat = None;
                    request_refresh(ui);
                    if ui.tab == Tab::Wiki {
                        refresh_wiki(ui);
                    } else if ui.tab == Tab::Knowledge {
                        refresh_knowledge(ui);
                    }
                }
                Err(e) => {
                    if (kind == "send" || kind == "botChat") && !e.is_empty() {
                        if let Some((_, text)) = ui.pending_chat.take() {
                            if ui.chat_text.is_empty() {
                                ui.chat_text = text;
                                ui.chat_cursor = char_count(&ui.chat_text);
                            }
                        }
                    }
                    ui.toast(e);
                }
            }
            ui.need_redraw = true;
        }
        WorkerMsg::Preview(result) => {
            ui.preview_loading = false;
            match result {
                Ok(data) => {
                    ui.preview_title = data
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("预览")
                        .to_string();
                    ui.preview_target = data
                        .get("target")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    ui.preview_kind = data
                        .get("kind")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    ui.preview_content = data
                        .get("content")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    ui.preview_scroll = 0;
                    ui.tab = Tab::Preview;
                    ui.input_mode = InputMode::None;
                }
                Err(e) => {
                    ui.toast(e);
                }
            }
            ui.need_redraw = true;
        }
    }
}

fn chat_key(ui: &Ui) -> String {
    if let Some(bot) = ui.chat_bot.as_ref() {
        return format!("bot:{bot}");
    }
    ui.selected_todo()
        .map(|t| format!("todo:{}", t.id))
        .unwrap_or_default()
}

fn save_chat_draft(ui: &mut Ui) {
    let key = if ui.chat_active_key.is_empty() {
        chat_key(ui)
    } else {
        ui.chat_active_key.clone()
    };
    if !key.is_empty() {
        ui.chat_drafts.insert(key, ui.chat_text.clone());
    }
}

fn restore_chat_draft(ui: &mut Ui) {
    ui.chat_active_key = chat_key(ui);
    ui.chat_text = ui
        .chat_drafts
        .get(&ui.chat_active_key)
        .cloned()
        .unwrap_or_default();
    ui.chat_cursor = char_count(&ui.chat_text);
    ui.chat_hist_idx = None;
    ui.chat_scroll = 0;
}

fn chat_insert(ui: &mut Ui, c: char) {
    let at = byte_index(&ui.chat_text, ui.chat_cursor);
    ui.chat_text.insert(at, c);
    ui.chat_cursor += 1;
    ui.need_redraw = true;
}

fn chat_insert_str(ui: &mut Ui, s: &str) {
    let at = byte_index(&ui.chat_text, ui.chat_cursor);
    ui.chat_text.insert_str(at, s);
    ui.chat_cursor += char_count(s);
    ui.need_redraw = true;
}

fn chat_backspace(ui: &mut Ui) {
    if ui.chat_cursor == 0 {
        return;
    }
    let from = byte_index(&ui.chat_text, ui.chat_cursor - 1);
    let to = byte_index(&ui.chat_text, ui.chat_cursor);
    ui.chat_text.replace_range(from..to, "");
    ui.chat_cursor -= 1;
    ui.need_redraw = true;
}

fn chat_delete(ui: &mut Ui) {
    let total = char_count(&ui.chat_text);
    if ui.chat_cursor >= total {
        return;
    }
    let from = byte_index(&ui.chat_text, ui.chat_cursor);
    let to = byte_index(&ui.chat_text, ui.chat_cursor + 1);
    ui.chat_text.replace_range(from..to, "");
    ui.need_redraw = true;
}

fn chat_history_step(ui: &mut Ui, delta: i32) {
    if ui.chat_history.is_empty() {
        return;
    }
    let len = ui.chat_history.len();
    match ui.chat_hist_idx {
        None if delta < 0 => {
            ui.chat_history_draft = ui.chat_text.clone();
            ui.chat_hist_idx = Some(len - 1);
        }
        Some(idx) => {
            let next = idx as i32 + delta;
            if next < 0 {
                ui.chat_hist_idx = Some(0);
            } else if next as usize >= len {
                ui.chat_hist_idx = None;
            } else {
                ui.chat_hist_idx = Some(next as usize);
            }
        }
        _ => return,
    }
    ui.chat_text = match ui.chat_hist_idx {
        Some(idx) => ui.chat_history[idx].clone(),
        None => ui.chat_history_draft.clone(),
    };
    ui.chat_cursor = char_count(&ui.chat_text);
    ui.need_redraw = true;
}

fn current_chat_link(ui: &Ui) -> Option<String> {
    if ui.chat_links.is_empty() {
        return None;
    }
    ui.chat_links
        .get(ui.link_idx.min(ui.chat_links.len() - 1))
        .cloned()
}

// ────────────────────────────── 颜色 / 文本辅助 ──────────────────────────────

const C_FG: Color = Color::Rgb(230, 232, 235);
const C_DIM: Color = Color::Rgb(125, 133, 144);
const C_FAINT: Color = Color::Rgb(77, 85, 97);
const C_BLUE: Color = Color::Rgb(110, 168, 254);
const C_AMBER: Color = Color::Rgb(229, 181, 103);
const C_GREEN: Color = Color::Rgb(127, 196, 127);
const C_RED: Color = Color::Rgb(224, 108, 117);
const C_PURPLE: Color = Color::Rgb(167, 139, 250);
const C_BORDER: Color = Color::Rgb(40, 46, 54);
const C_SEL_BG: Color = Color::Rgb(28, 33, 40);

fn status_color(s: &str) -> Color {
    match s {
        "running" | "queued" => C_BLUE,
        "waiting" | "waiting_input" | "waiting_plan" | "waiting_children" => C_AMBER,
        "done" | "completed" => C_GREEN,
        "failed" | "error" | "interrupted" | "stopped" => C_RED,
        _ => C_DIM,
    }
}

fn pad_right(s: &str, width: usize) -> String {
    let w = UnicodeWidthStr::width(s);
    if w >= width {
        return s.to_string();
    }
    format!("{}{}", s, " ".repeat(width - w))
}

fn trunc(s: &str, width: usize) -> String {
    if width == 0 {
        return String::new();
    }
    let mut out = String::new();
    let mut w = 0usize;
    let cleaned: String = s
        .chars()
        .map(|c| {
            if c == '\n' || c == '\r' || c == '\t' {
                ' '
            } else {
                c
            }
        })
        .collect();
    if UnicodeWidthStr::width(cleaned.as_str()) <= width {
        return cleaned;
    }
    for ch in cleaned.chars() {
        let cw = UnicodeWidthChar::width(ch).unwrap_or(1);
        if w + cw > width.saturating_sub(1) {
            break;
        }
        out.push(ch);
        w += cw;
    }
    out.push('…');
    out
}

fn wrap(s: &str, width: usize) -> Vec<String> {
    if width == 0 {
        return vec![];
    }
    let mut out = Vec::new();
    for para in s.split('\n') {
        if para.is_empty() {
            out.push(String::new());
            continue;
        }
        let mut line = String::new();
        let mut w = 0usize;
        for ch in para.chars() {
            let cw = UnicodeWidthChar::width(ch).unwrap_or(0);
            if w + cw > width {
                out.push(std::mem::take(&mut line));
                w = 0;
            }
            line.push(ch);
            w += cw;
        }
        if !line.is_empty() {
            out.push(line);
        }
    }
    out
}

fn two_col(left: Line<'static>, right: &str, width: usize, right_style: Style) -> Line<'static> {
    let lw = left.width();
    let rw = UnicodeWidthStr::width(right);
    let pad = width.saturating_sub(lw + rw);
    let mut spans = left.spans;
    if pad > 0 {
        spans.push(Span::raw(" ".repeat(pad)));
    }
    spans.push(Span::styled(right.to_string(), right_style));
    Line::from(spans)
}

fn fmt_dur(run: &Run) -> String {
    let Some(start) = run.started_at else {
        return String::new();
    };
    let end = run.ended_at.unwrap_or_else(|| now_ms());
    let ms = (end - start).max(0);
    let s = ms / 1000;
    if s < 60 {
        format!("{s}s")
    } else {
        format!("{}m{:02}s", s / 60, s % 60)
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ────────────────────────────── 绘制 ──────────────────────────────

fn fmt_time(ts: i64) -> String {
    if ts <= 0 {
        return String::new();
    }
    let local_min = ((ts / 1000 / 60) % (24 * 60) + 8 * 60) % (24 * 60);
    format!("{:02}:{:02}", local_min / 60, local_min % 60)
}

fn task_marker(ui: &Ui, status: &str) -> String {
    if status == "running" {
        const SPINS: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
        format!("{} running", SPINS[ui.spin % SPINS.len()])
    } else {
        match status {
            "waiting" => "◐ waiting".into(),
            "done" => "✓ done".into(),
            "failed" => "× failed".into(),
            "stopped" => "■ stopped".into(),
            _ => "○ todo".into(),
        }
    }
}

fn draw_left(f: &mut Frame, area: Rect, ui: &Ui) {
    let inner_w = area.width.saturating_sub(1) as usize;
    let mut lines: Vec<Line> = Vec::new();
    lines.push(Line::from(""));
    lines.push(Line::from(vec![
        Span::styled(
            "  cockpit",
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ),
        Span::styled(" tui", Style::default().fg(C_FAINT)),
    ]));
    let active_project = ui
        .snap
        .active_project_id
        .as_ref()
        .and_then(|id| ui.snap.projects.iter().find(|p| &p.id == id))
        .or_else(|| ui.snap.projects.first());
    lines.push(Line::from(vec![
        Span::styled("  ● ", Style::default().fg(C_GREEN)),
        Span::styled(
            trunc(
                active_project
                    .map(|p| p.name.as_str())
                    .unwrap_or("未选项目"),
                inner_w.saturating_sub(4),
            ),
            Style::default().fg(C_DIM),
        ),
    ]));
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled(
        "  工作区",
        Style::default().fg(C_FAINT),
    )));
    let nav = [
        ("tasks", "▸", "任务", ui.tab == Tab::Tasks),
        ("runs", "↻", "运行", ui.tab == Tab::Runs),
        ("bots", "◈", "机器人", ui.tab == Tab::Bots),
        ("feishu", "✈", "飞书", ui.tab == Tab::Feishu),
        ("chat", "…", "对话", ui.tab == Tab::Chat),
        ("wiki", "◫", "Wiki", ui.tab == Tab::Wiki),
        ("knowledge", "▤", "知识库", ui.tab == Tab::Knowledge),
        ("preview", "◩", "预览", ui.tab == Tab::Preview),
    ];
    for (_, ico, label, on) in nav {
        let content = format!("  {} {} {}", if on { "▌" } else { " " }, ico, label);
        let style = if on {
            Style::default()
                .fg(C_FG)
                .bg(C_SEL_BG)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default().fg(C_DIM)
        };
        lines.push(Line::from(Span::styled(
            pad_right(&content, inner_w),
            style,
        )));
    }
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled(
        "  项目",
        Style::default().fg(C_FAINT),
    )));
    for p in ui.snap.projects.iter().take(8) {
        let active = Some(&p.id)
            == ui
                .snap
                .active_project_id
                .as_ref()
                .or_else(|| ui.snap.projects.first().map(|x| &x.id));
        let text = format!("  {} {}", if active { "▸" } else { " " }, p.name);
        lines.push(Line::from(Span::styled(
            trunc(&text, inner_w),
            Style::default().fg(if active { C_FG } else { C_DIM }),
        )));
    }
    let fixed_bottom = 3usize;
    while lines.len() + fixed_bottom < area.height as usize {
        lines.push(Line::from(""));
    }
    lines.push(Line::from(Span::styled(
        trunc("  ─────────────────", inner_w),
        Style::default().fg(C_FAINT),
    )));
    lines.push(Line::from(vec![
        Span::styled("  tmux ", Style::default().fg(C_FAINT)),
        Span::styled(
            if ui.tmux_in {
                ui.session.clone()
            } else {
                "off".into()
            },
            Style::default().fg(C_DIM),
        ),
    ]));
    lines.push(Line::from(vec![
        Span::styled("  core ", Style::default().fg(C_FAINT)),
        Span::styled("running", Style::default().fg(C_GREEN)),
    ]));
    let block = Block::default()
        .borders(Borders::RIGHT)
        .border_style(Style::default().fg(C_BORDER));
    f.render_widget(Paragraph::new(lines).block(block), area);
}

fn draw_right(f: &mut Frame, area: Rect, ui: &Ui) {
    let inner_w = area.width.saturating_sub(2) as usize;
    let mut lines: Vec<Line> = Vec::new();
    let label = |lines: &mut Vec<Line>, s: &str| {
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            format!(" {}", s.to_uppercase()),
            Style::default().fg(C_FAINT),
        )));
    };
    let kv = |lines: &mut Vec<Line>, k: &str, v: &str, color: Color| {
        let mut spans = vec![Span::styled(
            format!(" {} ", k),
            Style::default().fg(C_FAINT),
        )];
        let val = trunc(v, inner_w.saturating_sub(k.width() + 3));
        spans.push(Span::styled(val, Style::default().fg(color)));
        lines.push(Line::from(spans));
    };
    if ui.tab == Tab::Chat {
        label(&mut lines, "对话");
        if let Some(b) = ui.chat_bot() {
            kv(
                &mut lines,
                "对象",
                &format!("{} · {}", b.name, b.role),
                C_FG,
            );
            kv(
                &mut lines,
                "状态",
                &b.status,
                if b.status == "paused" {
                    C_AMBER
                } else {
                    C_GREEN
                },
            );
            kv(
                &mut lines,
                "消息",
                &ui.messages_for_bot(&b.id).len().to_string(),
                C_DIM,
            );
        } else if let Some(t) = ui.selected_todo() {
            kv(&mut lines, "对象", &format!("{} {}", t.key, t.title), C_FG);
            kv(
                &mut lines,
                "消息",
                &ui.messages_for_todo(t).len().to_string(),
                C_DIM,
            );
        }
        label(&mut lines, "链接");
        if ui.chat_links.is_empty() {
            lines.push(Line::from(Span::styled(
                " 没有链接",
                Style::default().fg(C_FAINT),
            )));
        } else {
            for (i, url) in ui.chat_links.iter().take(8).enumerate() {
                let on = i == ui.link_idx.min(ui.chat_links.len() - 1);
                lines.push(Line::from(vec![
                    Span::styled(
                        format!(" {} ", if on { "▸" } else { " " }),
                        Style::default().fg(C_BLUE),
                    ),
                    Span::styled(
                        trunc(url, inner_w.saturating_sub(3)),
                        Style::default().fg(if on { C_FG } else { C_DIM }),
                    ),
                ]));
            }
            if ui.chat_links.len() > 8 {
                lines.push(Line::from(Span::styled(
                    format!(" … 共 {} 个链接", ui.chat_links.len()),
                    Style::default().fg(C_FAINT),
                )));
            }
        }
        if !ui.snap.approvals.is_empty() {
            label(&mut lines, "需要你处理");
            lines.push(Line::from(Span::styled(
                format!(" {} 项待确认 · 按 a 处理", ui.snap.approvals.len()),
                Style::default().fg(C_AMBER),
            )));
        }
        label(&mut lines, "操作");
        lines.push(Line::from(Span::styled(
            " o 打开浏览器",
            Style::default().fg(C_DIM),
        )));
        lines.push(Line::from(Span::styled(
            " O 切换链接",
            Style::default().fg(C_DIM),
        )));
        lines.push(Line::from(Span::styled(
            " v TUI 内预览",
            Style::default().fg(C_DIM),
        )));
        lines.push(Line::from(Span::styled(
            " c 复制最后回复",
            Style::default().fg(C_DIM),
        )));
        let block = Block::default()
            .borders(Borders::LEFT)
            .border_style(Style::default().fg(C_BORDER));
        f.render_widget(Paragraph::new(lines).block(block), area);
        return;
    } else if ui.tab == Tab::Preview {
        label(&mut lines, "预览");
        kv(
            &mut lines,
            "标题",
            if ui.preview_title.is_empty() {
                "—"
            } else {
                &ui.preview_title
            },
            C_FG,
        );
        kv(
            &mut lines,
            "类型",
            if ui.preview_kind.is_empty() {
                "—"
            } else {
                &ui.preview_kind
            },
            C_DIM,
        );
        kv(
            &mut lines,
            "目标",
            if ui.preview_target.is_empty() {
                "—"
            } else {
                &ui.preview_target
            },
            C_DIM,
        );
        let rows = ui.preview_content.lines().count();
        kv(&mut lines, "行数", &rows.to_string(), C_DIM);
        label(&mut lines, "操作");
        lines.push(Line::from(Span::styled(
            " o 输入 URL/路径",
            Style::default().fg(C_DIM),
        )));
        lines.push(Line::from(Span::styled(
            " r 重新加载",
            Style::default().fg(C_DIM),
        )));
        lines.push(Line::from(Span::styled(
            " b 外部打开",
            Style::default().fg(C_DIM),
        )));
        let block = Block::default()
            .borders(Borders::LEFT)
            .border_style(Style::default().fg(C_BORDER));
        f.render_widget(Paragraph::new(lines).block(block), area);
        return;
    }
    if ui.tab == Tab::Feishu {
        label(&mut lines, "飞书助手");
        if let Some(a) = &ui.snap.im.assistant {
            let bot = ui.snap.bots.iter().find(|b| b.id == a.id);
            kv(&mut lines, "名字", &a.name, C_FG);
            if let Some(b) = bot {
                kv(
                    &mut lines,
                    "状态",
                    &b.status,
                    if b.status == "paused" {
                        C_AMBER
                    } else {
                        C_GREEN
                    },
                );
                kv(&mut lines, "档位", &b.capability, C_DIM);
                kv(&mut lines, "通道", &b.channels.join(" · "), C_DIM);
                kv(
                    &mut lines,
                    "绑定会话",
                    if b.feishu.chat_id.is_empty() {
                        "自动接首个单聊"
                    } else {
                        &b.feishu.chat_id
                    },
                    C_DIM,
                );
            }
            label(&mut lines, "最近回合");
            let turns: Vec<&BotTurn> = ui
                .snap
                .bot_turns
                .iter()
                .filter(|t| t.bot_id == a.id)
                .rev()
                .take(4)
                .collect();
            if turns.is_empty() {
                lines.push(Line::from(Span::styled(
                    " 还没有回合",
                    Style::default().fg(C_FAINT),
                )));
            } else {
                for t in turns {
                    let label = match t.decision.as_str() {
                        "answered" => "说",
                        "silent" => "默",
                        "blocked" => "拦",
                        "replied" => "回",
                        "noted" => "记",
                        _ => "·",
                    };
                    let text = if t.reply.is_empty() {
                        &t.reason
                    } else {
                        &t.reply
                    };
                    lines.push(Line::from(vec![
                        Span::styled(
                            format!(" {} ", label),
                            Style::default().fg(if t.decision == "blocked" {
                                C_RED
                            } else {
                                C_DIM
                            }),
                        ),
                        Span::styled(
                            trunc(&text.replace('\n', " "), inner_w.saturating_sub(4)),
                            Style::default().fg(C_DIM),
                        ),
                    ]));
                }
            }
        } else {
            lines.push(Line::from(Span::styled(
                " 还没有飞书助手",
                Style::default().fg(C_FAINT),
            )));
            lines.push(Line::from(Span::styled(
                " 按 c 粘贴 App ID / Secret",
                Style::default().fg(C_DIM),
            )));
            lines.push(Line::from(Span::styled(
                " 会自动创建助手并启用通道",
                Style::default().fg(C_FAINT),
            )));
        }
        return;
    }
    if ui.tab == Tab::Bots {
        let Some(b) = ui.selected_bot() else {
            return;
        };
        label(&mut lines, "机器人信息");
        kv(&mut lines, "名字", &b.name, C_FG);
        kv(&mut lines, "角色", &b.role, C_DIM);
        kv(
            &mut lines,
            "状态",
            &b.status,
            if b.status == "paused" {
                C_AMBER
            } else {
                C_GREEN
            },
        );
        kv(&mut lines, "通道", &b.channels.join(" · "), C_DIM);
        label(&mut lines, "职责");
        for ln in wrap(
            if b.mission.is_empty() {
                "—"
            } else {
                &b.mission
            },
            inner_w.saturating_sub(2),
        )
        .into_iter()
        .take(8)
        {
            lines.push(Line::from(Span::styled(
                format!(" {}", ln),
                Style::default().fg(C_DIM),
            )));
        }
    } else if ui.tab == Tab::Runs {
        let Some(r) = ui.selected_run() else {
            return;
        };
        label(&mut lines, "运行信息");
        kv(
            &mut lines,
            "任务",
            &ui.todo_title(r.todo_id.as_deref()),
            C_FG,
        );
        kv(
            &mut lines,
            "执行体",
            r.agent_id.as_deref().unwrap_or("—"),
            C_DIM,
        );
        kv(&mut lines, "状态", &r.status, status_color(&r.status));
        kv(&mut lines, "用时", &fmt_dur(r), C_DIM);
        kv(
            &mut lines,
            "tokens",
            &r.tokens
                .map(|t| t.to_string())
                .unwrap_or_else(|| "—".into()),
            C_DIM,
        );
        kv(
            &mut lines,
            "分支",
            r.branch.as_deref().unwrap_or("—"),
            C_DIM,
        );
        kv(
            &mut lines,
            "工作区",
            if r.cwd.is_empty() { "—" } else { &r.cwd },
            C_DIM,
        );
    } else {
        let Some(t) = ui.selected_todo() else {
            return;
        };
        let run = ui.latest_run_for(&t.id);
        let agent = ui
            .snap
            .agents
            .iter()
            .find(|a| Some(&a.id) == t.agent_id.as_ref());
        let project = ui
            .snap
            .projects
            .iter()
            .find(|p| Some(&p.id) == t.project_id.as_ref());
        label(&mut lines, "上下文");
        let aname = agent
            .map(|a| {
                if a.alias.is_empty() {
                    a.name.clone()
                } else {
                    a.alias.clone()
                }
            })
            .unwrap_or_else(|| "未指派".into());
        kv(
            &mut lines,
            "执行体",
            &aname,
            if agent.is_some() { C_DIM } else { C_AMBER },
        );
        kv(
            &mut lines,
            "项目",
            project.map(|p| p.name.as_str()).unwrap_or("—"),
            C_DIM,
        );
        let cwd = run
            .map(|r| r.cwd.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(if t.cwd.is_empty() { "—" } else { &t.cwd });
        kv(&mut lines, "工作区", cwd, C_DIM);
        kv(
            &mut lines,
            "分支",
            run.and_then(|r| r.branch.as_deref()).unwrap_or("—"),
            C_DIM,
        );
        kv(
            &mut lines,
            "运行",
            run.map(|r| r.status.as_str()).unwrap_or("—"),
            run.map(|r| status_color(&r.status)).unwrap_or(C_FAINT),
        );
        kv(
            &mut lines,
            "用量",
            &run.and_then(|r| r.tokens)
                .map(|n| format!("{n} tok"))
                .unwrap_or_else(|| "—".into()),
            C_DIM,
        );
        let appr = ui.approvals_for_todo(t);
        label(&mut lines, "需要你处理");
        if appr.is_empty() {
            lines.push(Line::from(Span::styled(
                " 没有待处理项",
                Style::default().fg(C_FAINT),
            )));
        } else {
            lines.push(Line::from(Span::styled(
                format!(" {} 项待确认", appr.len()),
                Style::default().fg(C_AMBER),
            )));
            lines.push(Line::from(Span::styled(
                " 按 a 处理 →",
                Style::default().fg(C_DIM),
            )));
        }
        label(&mut lines, "最近消息");
        let msgs = ui.messages_for_todo(t);
        if let Some(last) = msgs.last() {
            for ln in wrap(&last.content, inner_w.saturating_sub(2))
                .into_iter()
                .take(4)
            {
                lines.push(Line::from(Span::styled(
                    format!(" {}", ln),
                    Style::default().fg(C_DIM),
                )));
            }
        } else {
            lines.push(Line::from(Span::styled(" —", Style::default().fg(C_FAINT))));
        }
    }
    let block = Block::default()
        .borders(Borders::LEFT)
        .border_style(Style::default().fg(C_BORDER));
    f.render_widget(Paragraph::new(lines).block(block), area);
}

fn draw_tasks(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let list = ui.visible_todos();
    let mut lines: Vec<Line> = Vec::new();
    lines.push(Line::from(vec![
        Span::styled(
            " 任务",
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ),
        Span::styled(format!(" {}", list.len()), Style::default().fg(C_FAINT)),
    ]));
    let list_h = ((h.saturating_sub(3)) * 42 / 100).clamp(3, 10);
    for row in 0..list_h {
        let Some(t) = list.get(row) else {
            lines.push(Line::from(""));
            continue;
        };
        let status = ui.task_status(t);
        let run = ui.latest_run_for(&t.id);
        let dur = if status == "running" {
            run.map(fmt_dur).unwrap_or_default()
        } else {
            String::new()
        };
        let label = task_marker(ui, status);
        let right = format!("{} {}", label, dur);
        let left = format!(
            "{} {} {}",
            if Some(&t.id) == ui.sel_todo.as_ref() {
                "▌"
            } else {
                " "
            },
            pad_right(&t.key, 4),
            t.title
        );
        let lw = UnicodeWidthStr::width(left.as_str());
        let rw = UnicodeWidthStr::width(right.as_str());
        let pad = w.saturating_sub(lw + rw + 2);
        let mut spans = vec![
            Span::styled(
                format!(
                    " {}",
                    if Some(&t.id) == ui.sel_todo.as_ref() {
                        "▌ "
                    } else {
                        "  "
                    }
                ),
                Style::default().fg(C_BLUE),
            ),
            Span::styled(pad_right(&t.key, 4), Style::default().fg(C_DIM)),
            Span::raw(" "),
            Span::styled(
                trunc(&t.title, w.saturating_sub(4 + 6 + rw + 4)),
                Style::default().fg(C_FG),
            ),
            Span::raw(" ".repeat(pad)),
            Span::styled(label, Style::default().fg(status_color(status))),
            Span::styled(
                format!(" {}", pad_right(&dur, 6)),
                Style::default().fg(C_FAINT),
            ),
        ];
        // 选中行铺底
        if Some(&t.id) == ui.sel_todo.as_ref() {
            spans = spans
                .into_iter()
                .map(|s| Span::styled(s.content.into_owned(), s.style.bg(C_SEL_BG)))
                .collect();
        }
        lines.push(Line::from(spans));
    }
    while lines.len() < 1 + list_h {
        lines.push(Line::from(""));
    }
    lines.push(Line::from(Span::styled(
        "─".repeat(w),
        Style::default().fg(C_BORDER),
    )));
    if let Some(t) = ui.selected_todo().cloned() {
        let status = ui.task_status(&t);
        lines.push(Line::from(vec![
            Span::styled(
                format!(" {}  {}", t.key, t.title),
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            ),
            Span::raw("  "),
            Span::styled(
                task_marker(ui, status),
                Style::default().fg(status_color(status)),
            ),
        ]));
        let mut acts: Vec<Span> = Vec::new();
        if !ui.approvals_for_todo(&t).is_empty() {
            acts.push(Span::styled("a 审批", Style::default().fg(C_AMBER)));
        }
        if status == "running" {
            acts.push(Span::styled("s 停止", Style::default().fg(C_DIM)));
        }
        if status == "todo" || status == "failed" {
            acts.push(Span::styled("r 启动", Style::default().fg(C_DIM)));
        }
        acts.push(Span::styled("m 对话", Style::default().fg(C_DIM)));
        let mut with_gap = Vec::new();
        for (i, a) in acts.into_iter().enumerate() {
            if i > 0 {
                with_gap.push(Span::raw("  "));
            }
            with_gap.push(a);
        }
        lines.push(Line::from(with_gap));
        lines.push(Line::from(""));
        let mut log_lines: Vec<(String, String)> = Vec::new();
        if !t.desc.is_empty() {
            log_lines.push((
                "goal".into(),
                t.desc.lines().next().unwrap_or("").to_string(),
            ));
        }
        if !t.acceptance.is_empty() {
            log_lines.push((
                "accept".into(),
                t.acceptance
                    .iter()
                    .take(4)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("；"),
            ));
        }
        for m in ui.messages_for_todo(&t).into_iter().rev().take(8).rev() {
            let who = match m.role.as_str() {
                "user" => "you",
                "agent" => "agent",
                "system" => "sys",
                _ => "log",
            };
            log_lines.push((who.into(), m.content.replace('\n', " ")));
        }
        if let Some(r) = ui.latest_run_for(&t.id) {
            if let Some(err) = &r.error {
                if !err.is_empty() {
                    log_lines.push(("error".into(), err.clone()));
                }
            }
            if let Some(result) = &r.result {
                for ln in result
                    .lines()
                    .filter(|x| !x.trim().is_empty())
                    .rev()
                    .take(4)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    log_lines.push(("result".into(), ln.to_string()));
                }
            }
        }
        if log_lines.is_empty() {
            let mut evs: Vec<&EventRow> = ui
                .snap
                .events
                .iter()
                .filter(|e| !t.key.is_empty() && e.text.contains(&t.key))
                .collect();
            evs = evs
                .into_iter()
                .rev()
                .take(5)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            for e in evs {
                log_lines.push(("event".into(), e.text.clone()));
            }
        }
        let avail = h.saturating_sub(lines.len());
        let start = log_lines.len().saturating_sub(avail);
        for (kind, text) in log_lines.into_iter().skip(start) {
            let kstyle = if kind == "error" {
                Style::default().fg(C_RED)
            } else {
                Style::default().fg(C_FAINT)
            };
            let tstyle = if kind == "error" {
                Style::default().fg(C_RED)
            } else if kind == "you" {
                Style::default().fg(C_FG)
            } else {
                Style::default().fg(C_DIM)
            };
            lines.push(Line::from(vec![
                Span::raw(" "),
                Span::styled(pad_right(&kind, 8), kstyle),
                Span::raw(" "),
                Span::styled(trunc(&text, w.saturating_sub(12)), tstyle),
            ]));
        }
    } else {
        lines.push(Line::from(Span::styled(
            "  还没有任务",
            Style::default().fg(C_DIM),
        )));
    }
    f.render_widget(Paragraph::new(lines), area);
}

fn draw_runs(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let list = ui.visible_runs();
    let mut lines: Vec<Line> = Vec::new();
    lines.push(Line::from(vec![
        Span::styled(
            " 运行",
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ),
        Span::styled(format!(" {}", list.len()), Style::default().fg(C_FAINT)),
    ]));
    let list_h = ((h.saturating_sub(3)) * 42 / 100).clamp(3, 10);
    for row in 0..list_h {
        let Some(r) = list.get(row) else {
            lines.push(Line::from(""));
            continue;
        };
        let title = ui.todo_title(r.todo_id.as_deref());
        let dur = fmt_dur(r);
        let right = format!("{} {}", r.status, dur);
        let lw = w.saturating_sub(UnicodeWidthStr::width(right.as_str()) + 18);
        let selected = Some(&r.id) == ui.sel_run.as_ref();
        let mut spans = vec![
            Span::styled(
                format!(" {} ", if selected { "▌" } else { " " }),
                Style::default().fg(C_BLUE),
            ),
            Span::styled(
                pad_right(
                    &r.id
                        .chars()
                        .rev()
                        .take(6)
                        .collect::<String>()
                        .chars()
                        .rev()
                        .collect::<String>(),
                    6,
                ),
                Style::default().fg(C_DIM),
            ),
            Span::raw(" "),
            Span::styled(trunc(&title, lw), Style::default().fg(C_FG)),
            Span::styled(
                format!(" {} ", r.status),
                Style::default().fg(status_color(&r.status)),
            ),
            Span::styled(pad_right(&dur, 6), Style::default().fg(C_FAINT)),
        ];
        if selected {
            spans = spans
                .into_iter()
                .map(|s| Span::styled(s.content.into_owned(), s.style.bg(C_SEL_BG)))
                .collect();
        }
        lines.push(Line::from(spans));
    }
    while lines.len() < 1 + list_h {
        lines.push(Line::from(""));
    }
    lines.push(Line::from(Span::styled(
        "─".repeat(w),
        Style::default().fg(C_BORDER),
    )));
    if let Some(r) = ui.selected_run().cloned() {
        lines.push(Line::from(vec![
            Span::styled(
                format!(" {}  {}", ui.todo_title(r.todo_id.as_deref()), r.id),
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            ),
            Span::raw("  "),
            Span::styled(
                format!("● {}", r.status),
                Style::default().fg(status_color(&r.status)),
            ),
        ]));
        lines.push(Line::from(vec![
            Span::styled(" 执行体 ", Style::default().fg(C_FAINT)),
            Span::styled(
                r.agent_id.clone().unwrap_or_else(|| "—".into()),
                Style::default().fg(C_DIM),
            ),
            Span::styled("  用量 ", Style::default().fg(C_FAINT)),
            Span::styled(
                r.tokens
                    .map(|t| format!("{t} tok"))
                    .unwrap_or_else(|| "—".into()),
                Style::default().fg(C_DIM),
            ),
            Span::styled("  分支 ", Style::default().fg(C_FAINT)),
            Span::styled(
                r.branch.clone().unwrap_or_else(|| "—".into()),
                Style::default().fg(C_DIM),
            ),
        ]));
        lines.push(Line::from(""));
        let avail = h.saturating_sub(lines.len());
        let mut out: Vec<Line> = Vec::new();
        if let Some(err) = &r.error {
            for ln in wrap(err, w.saturating_sub(12)) {
                out.push(Line::from(vec![
                    Span::styled(" error  ", Style::default().fg(C_RED)),
                    Span::styled(ln, Style::default().fg(C_RED)),
                ]));
            }
        }
        if let Some(result) = &r.result {
            for ln in result
                .lines()
                .filter(|x| !x.trim().is_empty())
                .collect::<Vec<_>>()
            {
                out.push(Line::from(vec![
                    Span::styled(" result ", Style::default().fg(C_FAINT)),
                    Span::styled(trunc(ln, w.saturating_sub(10)), Style::default().fg(C_DIM)),
                ]));
            }
        }
        let start = out.len().saturating_sub(avail);
        lines.extend(out.into_iter().skip(start));
    } else {
        lines.push(Line::from(Span::styled(
            "  还没有运行",
            Style::default().fg(C_DIM),
        )));
    }
    f.render_widget(Paragraph::new(lines), area);
}

fn draw_bots(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let list = ui.visible_bots();
    let mut lines: Vec<Line> = Vec::new();
    lines.push(Line::from(vec![
        Span::styled(
            " 机器人",
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ),
        Span::styled(format!(" {}", list.len()), Style::default().fg(C_FAINT)),
    ]));
    let list_h = ((h.saturating_sub(3)) * 42 / 100).clamp(3, 10);
    for row in 0..list_h {
        let Some(b) = list.get(row) else {
            lines.push(Line::from(""));
            continue;
        };
        let selected = Some(&b.id) == ui.sel_bot.as_ref();
        let right = format!("● {}  {}", b.status, b.role);
        let title_w = w.saturating_sub(UnicodeWidthStr::width(right.as_str()) + 16);
        let mut spans = vec![
            Span::styled(
                format!(" {} ", if selected { "▌" } else { " " }),
                Style::default().fg(C_BLUE),
            ),
            Span::styled(
                pad_right(
                    &b.id
                        .chars()
                        .rev()
                        .take(6)
                        .collect::<String>()
                        .chars()
                        .rev()
                        .collect::<String>(),
                    6,
                ),
                Style::default().fg(C_DIM),
            ),
            Span::raw(" "),
            Span::styled(trunc(&b.name, title_w), Style::default().fg(C_FG)),
            Span::styled(
                format!(" ● {}  {}", b.status, b.role),
                Style::default().fg(if b.status == "paused" {
                    C_AMBER
                } else {
                    C_GREEN
                }),
            ),
        ];
        if selected {
            spans = spans
                .into_iter()
                .map(|s| Span::styled(s.content.into_owned(), s.style.bg(C_SEL_BG)))
                .collect();
        }
        lines.push(Line::from(spans));
    }
    while lines.len() < 1 + list_h {
        lines.push(Line::from(""));
    }
    lines.push(Line::from(Span::styled(
        "─".repeat(w),
        Style::default().fg(C_BORDER),
    )));
    if let Some(b) = ui.selected_bot().cloned() {
        lines.push(Line::from(vec![
            Span::styled(
                format!(" {}", b.name),
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            ),
            Span::raw("  "),
            Span::styled(format!("● {}", b.status), Style::default().fg(C_GREEN)),
        ]));
        lines.push(Line::from(vec![
            Span::styled(" 职责 ", Style::default().fg(C_FAINT)),
            Span::styled(
                trunc(
                    if b.mission.is_empty() {
                        "—"
                    } else {
                        &b.mission
                    },
                    w.saturating_sub(8),
                ),
                Style::default().fg(C_DIM),
            ),
        ]));
        lines.push(Line::from(vec![
            Span::styled(" 通道 ", Style::default().fg(C_FAINT)),
            Span::styled(
                trunc(&b.channels.join(" · "), w.saturating_sub(20)),
                Style::default().fg(C_DIM),
            ),
            Span::styled("  档位 ", Style::default().fg(C_FAINT)),
            Span::styled(b.capability.clone(), Style::default().fg(C_DIM)),
        ]));
    } else {
        lines.push(Line::from(Span::styled(
            "  还没有机器人",
            Style::default().fg(C_DIM),
        )));
    }
    f.render_widget(Paragraph::new(lines), area);
}

fn draw_feishu(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let im = &ui.snap.im;
    let st = &im.status;
    let mut lines: Vec<Line> = Vec::new();
    lines.push(Line::from(vec![
        Span::styled(
            " 飞书",
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ),
        Span::raw("  "),
        if im.configured && {
            let _ = st;
            true
        } {
            Span::styled("已配置", Style::default().fg(C_GREEN))
        } else {
            Span::styled("未配置", Style::default().fg(C_AMBER))
        },
    ]));
    lines.push(Line::from(Span::styled(
        "─".repeat(w),
        Style::default().fg(C_BORDER),
    )));
    let mut kvline = |label: &str, value: String, color: Color| {
        lines.push(Line::from(vec![
            Span::styled(
                format!("  {}", pad_right(label, 10)),
                Style::default().fg(C_FAINT),
            ),
            Span::styled(
                trunc(&value, w.saturating_sub(14)),
                Style::default().fg(color),
            ),
        ]));
    };
    let ws_text = if st.ws_ready {
        "已就绪".to_string()
    } else if st.ws {
        "连接中".to_string()
    } else if !st.ws_error.is_empty() {
        format!("异常：{}", st.ws_error)
    } else {
        "未建立".to_string()
    };
    let ws_color = if st.ws_ready {
        C_GREEN
    } else if st.ws {
        C_AMBER
    } else if !st.ws_error.is_empty() {
        C_RED
    } else {
        C_DIM
    };
    kvline(
        "即时通信",
        if im.enabled {
            "已启用".into()
        } else {
            "未启用".into()
        },
        if im.enabled { C_GREEN } else { C_DIM },
    );
    kvline(
        "应用凭据",
        if im.configured {
            format!("{}…", im.app_id.chars().take(12).collect::<String>())
        } else {
            "未配置".into()
        },
        if im.configured { C_DIM } else { C_AMBER },
    );
    kvline(
        "长连接",
        format!(
            "{} · {}",
            ws_text,
            if im.mode.is_empty() { "ws" } else { &im.mode }
        ),
        ws_color,
    );
    kvline(
        "助手",
        im.assistant
            .as_ref()
            .map(|a| a.name.clone())
            .unwrap_or_else(|| "还没有".into()),
        if im.assistant.is_some() { C_FG } else { C_DIM },
    );
    if let Some(b) = im
        .assistant
        .as_ref()
        .and_then(|a| ui.snap.bots.iter().find(|b| b.id == a.id))
    {
        kvline(
            "绑定会话",
            if b.feishu.chat_id.is_empty() {
                "自动接首个单聊".into()
            } else {
                b.feishu.chat_id.clone()
            },
            C_DIM,
        );
    }
    kvline(
        "允许会话",
        if im.allow_ids.is_empty() {
            "自动接首个会话".into()
        } else {
            im.allow_ids.clone()
        },
        C_DIM,
    );
    lines.push(Line::from(""));
    if !im.configured {
        lines.push(Line::from(Span::styled(
            "  在飞书后台创建「企业自建应用」，复制 App ID 与 App Secret，按 c 粘贴。",
            Style::default().fg(C_DIM),
        )));
        lines.push(Line::from(Span::styled(
            "  需要权限 im:message / im:message:send_as_bot，事件订阅选长连接。",
            Style::default().fg(C_FAINT),
        )));
    } else if st.ws_error.is_empty() {
        lines.push(Line::from(Span::styled(
            "  长连接正常；在飞书里给助手发一句话即可开始对话。",
            Style::default().fg(C_FAINT),
        )));
    }
    lines.push(Line::from(""));
    let mut acts: Vec<Span> = vec![Span::styled("c 配置飞书", Style::default().fg(C_AMBER))];
    if im.assistant.is_some() {
        acts.push(Span::raw("   "));
        acts.push(Span::styled("m 打开助手对话", Style::default().fg(C_DIM)));
    }
    lines.push(Line::from(acts));
    if !st.recent.is_empty() {
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            "  最近事件",
            Style::default().fg(C_FAINT),
        )));
        for r in st.recent.iter().rev().take(6).rev() {
            lines.push(Line::from(vec![
                Span::styled(
                    format!("  {} ", fmt_time(r.at)),
                    Style::default().fg(C_FAINT),
                ),
                Span::styled(
                    trunc(&r.line, w.saturating_sub(12)),
                    Style::default().fg(C_DIM),
                ),
            ]));
        }
    }
    while lines.len() < h {
        lines.push(Line::from(""));
    }
    f.render_widget(Paragraph::new(lines), area);
}

fn plugin_name_of(ui: &Ui, id: &str) -> String {
    ui.snap
        .plugins
        .iter()
        .find(|p| p.id == id)
        .map(|p| p.name.clone())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| if id.is_empty() { "插件".into() } else { id.into() })
}

fn selected_thread_id(ui: &Ui) -> Option<String> {
    if let Some(bot) = ui.chat_bot() {
        return ui.bot_threads(&bot.id).last().map(|t| t.id.clone());
    }
    ui.selected_todo()
        .and_then(|t| ui.todo_thread(t).map(|x| x.id.clone()))
}

fn clipboard_read(ui: &Ui, kind: &str) -> Result<Value, String> {
    api_action(&ui.socket, "clipboardRead", json!({ "kind": kind }))
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn mime_of_path(path: &str) -> &'static str {
    let low = path.to_lowercase();
    if low.ends_with(".png") { "image/png" }
    else if low.ends_with(".jpg") || low.ends_with(".jpeg") { "image/jpeg" }
    else if low.ends_with(".webp") { "image/webp" }
    else if low.ends_with(".gif") { "image/gif" }
    else if low.ends_with(".svg") { "image/svg+xml" }
    else if low.ends_with(".bmp") { "image/bmp" }
    else if low.ends_with(".pdf") { "application/pdf" }
    else { "application/octet-stream" }
}

fn slash_matches(ui: &Ui) -> Vec<PluginCommand> {
    if ui.tab != Tab::Chat || ui.input_mode != InputMode::Chat {
        return Vec::new();
    }
    let text = ui.chat_text.as_str();
    if !text.starts_with('/') {
        return Vec::new();
    }
    let q = &text[1..];
    if q.chars().any(|c| c.is_whitespace()) {
        return Vec::new();
    }
    let ql = q.to_lowercase();
    ui.snap
        .plugin_commands
        .iter()
        .filter(|c| {
            ql.is_empty()
                || c.id.to_lowercase().contains(&ql)
                || c.title.to_lowercase().contains(&ql)
                || c.description.to_lowercase().contains(&ql)
        })
        .cloned()
        .collect()
}

fn spawn_plugin_command(
    ui: &mut Ui,
    plugin_id: &str,
    command_id: &str,
    args: Value,
    ok_msg: &str,
    echo: Option<&str>,
) {
    let mut map = match args {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    if let Some(tid) = selected_thread_id(ui) {
        map.insert("threadId".into(), json!(tid));
    }
    if let Some(t) = ui.selected_todo() {
        map.insert("todoId".into(), json!(t.id));
        if let Some(pid) = t.project_id.clone() {
            map.insert("projectId".into(), json!(pid));
        }
    }
    map.insert("chatCommand".into(), json!(true));
    if let Some(e) = echo {
        map.insert("echoCommand".into(), json!(e));
    }
    let payload = json!({
        "pluginId": plugin_id,
        "commandId": command_id,
        "args": Value::Object(map),
    });
    spawn_action(ui, "pluginCommand", payload, ok_msg);
}

fn run_plugin_action(ui: &mut Ui, ctx: EffectCtx, skip_confirm: bool) {
    let action = ctx.action.clone();
    if !skip_confirm && !action.confirm.is_empty() {
        ui.pending_action = Some(ctx);
        ui.pending_confirm = true;
        ui.overlay_title = format!("确认：{}", action.confirm);
        ui.overlay_input.clear();
        ui.overlay = Overlay::PluginInput;
        ui.need_redraw = true;
        return;
    }
    if let Some(pick) = &action.pick_file {
        ui.pending_action = Some(ctx);
        ui.pending_confirm = false;
        let hint = if pick.accept.is_empty() { "路径".to_string() } else { pick.accept.clone() };
        ui.overlay_title = format!("输入文件路径（{}）", hint);
        ui.overlay_input.clear();
        ui.overlay = Overlay::PluginInput;
        ui.need_redraw = true;
        return;
    }
    if let Some(cmd) = &action.command {
        let plugin_id = if cmd.plugin_id.is_empty() { ctx.plugin_id.clone() } else { cmd.plugin_id.clone() };
        let args = cmd.args.clone().unwrap_or_else(|| json!({}));
        spawn_plugin_command(ui, &plugin_id, &cmd.command_id, args, "插件命令已执行", None);
        return;
    }
    if let Some(paste) = &action.paste {
        let kind = paste.kind.clone();
        match clipboard_read(ui, &kind) {
            Ok(v) => {
                let mut args = match paste.args.clone().unwrap_or_else(|| json!({})) {
                    Value::Object(m) => m,
                    _ => serde_json::Map::new(),
                };
                if kind == "image" {
                    let data_url = v.get("dataUrl").and_then(|x| x.as_str()).unwrap_or("");
                    if data_url.is_empty() {
                        ui.toast(v.get("error").and_then(|x| x.as_str()).unwrap_or("剪贴板里没有图片"));
                        return;
                    }
                    args.insert("image".into(), json!(data_url));
                } else {
                    let text = v.get("text").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                    if text.is_empty() {
                        ui.toast("剪贴板是空的");
                        return;
                    }
                    if kind == "path" {
                        args.insert("path".into(), json!(text));
                    } else {
                        args.insert("text".into(), json!(text));
                    }
                }
                let plugin_id = if paste.plugin_id.is_empty() { ctx.plugin_id.clone() } else { paste.plugin_id.clone() };
                spawn_plugin_command(ui, &plugin_id, &paste.command_id, Value::Object(args), "插件操作已执行", None);
            }
            Err(e) => ui.toast(format!("读剪贴板失败：{e}")),
        }
        return;
    }
    if let Some(view) = &action.open_view {
        ui.toast(format!("插件面板「{}」需在桌面端打开（{}）", view.view_id, plugin_name_of(ui, &ctx.plugin_id)));
        return;
    }
    if let Some(settings) = &action.open_settings {
        ui.toast(format!("请在桌面端打开 设置 → 插件 → {}", settings.plugin_id));
    }
}

type EffectCtx = PluginActionCtx;

fn confirm_plugin_input(ui: &mut Ui) {
    let Some(ctx) = ui.pending_action.take() else {
        ui.overlay = Overlay::None;
        return;
    };
    let skip = ui.pending_confirm;
    let input = ui.overlay_input.trim().to_string();
    ui.overlay = Overlay::None;
    ui.overlay_input.clear();
    ui.pending_confirm = false;
    if skip {
        run_plugin_action(ui, ctx, true);
        return;
    }
    let action = ctx.action.clone();
    let Some(pick) = action.pick_file.clone() else {
        run_plugin_action(ui, ctx, true);
        return;
    };
    if input.is_empty() {
        ui.toast("路径不能为空");
        return;
    }
    let field = if pick.field.is_empty() { "path" } else { pick.field.as_str() };
    if !pick.command_id.is_empty() {
        let cmd = pick.command_id.clone();
        let mut args = match pick.args.clone().unwrap_or_else(|| json!({})) {
            Value::Object(m) => m,
            _ => serde_json::Map::new(),
        };
        let name = Path::new(&input)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| input.clone());
        if field == "image" {
            match std::fs::read(&input) {
                Ok(bytes) => {
                    let mime = mime_of_path(&input);
                    args.insert("image".into(), json!(format!("data:{};base64,{}", mime, base64_encode(&bytes))));
                    args.insert("name".into(), json!(name));
                }
                Err(e) => {
                    ui.toast(format!("读文件失败：{e}"));
                    return;
                }
            }
        } else if field == "text" {
            match std::fs::read_to_string(&input) {
                Ok(text) => {
                    args.insert("text".into(), json!(text));
                    args.insert("name".into(), json!(name));
                }
                Err(e) => {
                    ui.toast(format!("读文件失败：{e}"));
                    return;
                }
            }
        } else {
            args.insert("path".into(), json!(input));
            args.insert("name".into(), json!(name));
        }
        let plugin_id = if pick.plugin_id.is_empty() { ctx.plugin_id.clone() } else { pick.plugin_id.clone() };
        spawn_plugin_command(ui, &plugin_id, &cmd, Value::Object(args), "插件操作已执行", None);
        return;
    }
    if !pick.view_id.is_empty() {
        let view_id = pick.view_id.clone();
        let plugin_id = if pick.plugin_id.is_empty() { ctx.plugin_id.clone() } else { pick.plugin_id.clone() };
        spawn_action(
            ui,
            "pluginOpenFile",
            json!({ "path": input, "pluginId": plugin_id, "viewId": view_id, "noCard": true }),
            "已在面板打开",
        );
        return;
    }
    ui.toast("该插件动作缺少命令或面板目标");
}

fn plugin_invoke(ui: &Ui, method: &str, args: Value) -> Result<Value, String> {
    api_action(
        &ui.socket,
        "pluginInvoke",
        json!({ "pluginId": "ai.cockpit.notes", "method": method, "args": args }),
    )
}

fn jstr(v: &Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn refresh_wiki(ui: &mut Ui) {
    match plugin_invoke(ui, "wiki.list", json!({})) {
        Ok(v) => {
            let mut rows = Vec::new();
            for p in v.get("pages").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
                rows.push(WikiRow {
                    id: jstr(&p, "id"),
                    title: jstr(&p, "title"),
                    kind: "page".into(),
                    status: jstr(&p, "status"),
                    summary: jstr(&p, "summary"),
                    uri: jstr(&p, "slug"),
                });
            }
            for s in v.get("sources").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
                rows.push(WikiRow {
                    id: jstr(&s, "id"),
                    title: jstr(&s, "title"),
                    kind: "source".into(),
                    status: jstr(&s, "kind"),
                    summary: String::new(),
                    uri: jstr(&s, "uri"),
                });
            }
            for s in v.get("suggestions").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
                rows.push(WikiRow {
                    id: jstr(&s, "id"),
                    title: jstr(&s, "title"),
                    kind: "suggestion".into(),
                    status: jstr(&s, "kind"),
                    summary: jstr(&s, "status"),
                    uri: jstr(&s, "targetId"),
                });
            }
            ui.wiki_rows = rows;
            ui.wiki_loaded = true;
            if ui.wiki_idx >= ui.wiki_rows.len() {
                ui.wiki_idx = ui.wiki_rows.len().saturating_sub(1);
            }
            ui.error.clear();
        }
        Err(e) => {
            ui.wiki_loaded = true;
            ui.error = format!("Wiki 加载失败：{e}");
        }
    }
    ui.need_redraw = true;
}

fn refresh_knowledge(ui: &mut Ui) {
    match api_action(&ui.socket, "appAction", json!({ "name": "knowledgeList", "args": { "limit": 200 } })) {
        Ok(v) => {
            let rows: Vec<KnowledgeRow> = v
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .map(|d| KnowledgeRow {
                    id: jstr(&d, "id"),
                    title: jstr(&d, "title"),
                    status: jstr(&d, "status"),
                    pages: d.get("pages_total").and_then(|x| x.as_i64()).unwrap_or(0),
                    engine: jstr(&d, "engine"),
                    uri: jstr(&d, "uri"),
                    error: jstr(&d, "error_text"),
                })
                .collect();
            ui.knowledge_rows = rows;
            ui.knowledge_loaded = true;
            if ui.knowledge_idx >= ui.knowledge_rows.len() {
                ui.knowledge_idx = ui.knowledge_rows.len().saturating_sub(1);
            }
            ui.error.clear();
        }
        Err(e) => {
            ui.knowledge_loaded = true;
            ui.error = format!("知识库加载失败：{e}");
        }
    }
    ui.need_redraw = true;
}

fn open_preview_text(ui: &mut Ui, title: &str, target: &str, kind: &str, content: String) {
    ui.preview_title = title.to_string();
    ui.preview_target = target.to_string();
    ui.preview_kind = kind.to_string();
    ui.preview_content = content;
    ui.preview_scroll = 0;
    ui.preview_loading = false;
    ui.tab = Tab::Preview;
    ui.input_mode = InputMode::None;
    ui.need_redraw = true;
}

fn wiki_selected(ui: &Ui) -> Option<WikiRow> {
    let q = ui.filter.trim().to_lowercase();
    ui.wiki_rows
        .iter()
        .filter(|r| q.is_empty() || format!("{} {} {} {}", r.title, r.kind, r.status, r.uri).to_lowercase().contains(&q))
        .nth(ui.wiki_idx)
        .cloned()
}

fn knowledge_selected(ui: &Ui) -> Option<KnowledgeRow> {
    let q = ui.filter.trim().to_lowercase();
    ui.knowledge_rows
        .iter()
        .filter(|r| q.is_empty() || format!("{} {} {} {}", r.title, r.status, r.engine, r.uri).to_lowercase().contains(&q))
        .nth(ui.knowledge_idx)
        .cloned()
}

fn open_wiki_selected(ui: &mut Ui) {
    let Some(row) = wiki_selected(ui) else {
        ui.toast("先选一个 Wiki 条目");
        return;
    };
    if row.kind == "page" {
        match plugin_invoke(ui, "wiki.getPage", json!({ "id": row.id })) {
            Ok(page) => {
                let cites = page
                    .get("citations")
                    .and_then(|x| x.as_array())
                    .cloned()
                    .unwrap_or_default()
                    .iter()
                    .map(|c| {
                        let src = c.get("source").map(|s| jstr(s, "title")).unwrap_or_default();
                        let quote = jstr(c, "quote");
                        let loc = jstr(c, "locator");
                        format!("- {} {}{}", src, loc, if quote.is_empty() { String::new() } else { format!("：{quote}") })
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let content = format!(
                    "# {}\n状态 {} · id={}\n摘要：{}\n\n{}{}",
                    jstr(&page, "title"),
                    jstr(&page, "status"),
                    jstr(&page, "id"),
                    jstr(&page, "summary"),
                    jstr(&page, "content"),
                    if cites.is_empty() { String::new() } else { format!("\n\n## 引用\n{cites}") }
                );
                open_preview_text(ui, &row.title, &format!("wiki:{}", row.id), "wiki", content);
            }
            Err(e) => ui.toast(format!("打开页面失败：{e}")),
        }
    } else if row.kind == "source" {
        match plugin_invoke(ui, "wiki.source", json!({ "id": row.id })) {
            Ok(src) => {
                let content = format!(
                    "# {}\nkind {} · {}\n\n{}",
                    jstr(&src, "title"),
                    jstr(&src, "kind"),
                    jstr(&src, "uri"),
                    jstr(&src, "content")
                );
                open_preview_text(ui, &row.title, &format!("source:{}", row.id), "wiki-source", content);
            }
            Err(e) => ui.toast(format!("读取资料失败：{e}")),
        }
    } else {
        match plugin_invoke(ui, "wiki.suggestion", json!({ "id": row.id })) {
            Ok(sug) => {
                let target_id = jstr(&sug, "targetId");
                let before = plugin_invoke(ui, "wiki.getPage", json!({ "id": target_id }))
                    .map(|p| jstr(&p, "content"))
                    .unwrap_or_default();
                let after = jstr(&sug, "payload");
                let diff = render_line_diff(&before, &after);
                let content = format!(
                    "# 待审建议 · {}\n类型 {} · 目标 {} · 置信度 {}\n\n{}\n\n（返回 Wiki 页按 a 接受 / x 拒绝）",
                    jstr(&sug, "title"),
                    jstr(&sug, "kind"),
                    target_id,
                    jstr(&sug, "confidence"),
                    diff
                );
                open_preview_text(ui, &row.title, &format!("suggestion:{}", row.id), "wiki-suggestion", content);
            }
            Err(e) => ui.toast(format!("读取建议失败：{e}")),
        }
    }
}

fn start_knowledge_input(ui: &mut Ui, kind: &str, title: &str) {
    ui.knowledge_input_kind = kind.to_string();
    ui.overlay_title = title.to_string();
    ui.overlay_input.clear();
    ui.overlay = Overlay::KnowledgeInput;
    ui.input_mode = InputMode::None;
    ui.need_redraw = true;
}

fn open_knowledge_page(ui: &mut Ui, doc_id: &str, page_no: i64) {
    match api_action(&ui.socket, "appAction", json!({ "name": "knowledgePreview", "args": { "id": doc_id, "maxChars": 6000 } })) {
        Ok(res) => {
            let doc = res.get("doc").cloned().unwrap_or(Value::Null);
            let title = jstr(&doc, "title");
            let all_pages = res.get("pages").and_then(|x| x.as_array()).cloned().unwrap_or_default();
            let pages: Vec<Value> = if page_no > 0 {
                all_pages.iter().filter(|p| p.get("page_no").and_then(|x| x.as_i64()) == Some(page_no)).cloned().collect()
            } else {
                all_pages.clone()
            };
            let mut body = format!(
                "# {}{}\n状态 {} · {} 页 · 引擎 {} · {}\n{}",
                if title.is_empty() { doc_id.to_string() } else { title.clone() },
                if page_no > 0 { format!(" · 第 {page_no} 页") } else { String::new() },
                jstr(&doc, "status"),
                doc.get("pages_total").and_then(|x| x.as_i64()).unwrap_or(0),
                jstr(&doc, "engine"),
                jstr(&doc, "uri"),
                jstr(&doc, "error_text")
            );
            for pg in pages {
                let pno = pg.get("page_no").and_then(|x| x.as_i64()).unwrap_or(0);
                let heading = jstr(&pg, "heading");
                let text = jstr(&pg, "text");
                body.push_str(&format!(
                    "\n\n## p{pno}{}{}\n{}",
                    if heading.is_empty() { "" } else { " · " },
                    heading,
                    if text.trim().is_empty() { "（该页没有可抽取文本，可能是扫描页）" } else { text.as_str() }
                ));
            }
            open_preview_text(
                ui,
                &format!("{}{}", title, if page_no > 0 { format!(" · p{page_no}") } else { String::new() }),
                &format!("doc:{doc_id}:p{page_no}"),
                "document-page",
                body,
            );
        }
        Err(e) => ui.toast(format!("预览资料失败：{e}")),
    }
}

fn open_knowledge_hit(ui: &mut Ui, hit: &KnowledgeHit) {
    if !hit.doc_id.is_empty() {
        open_knowledge_page(ui, &hit.doc_id, hit.page_no);
    } else if !hit.source_id.is_empty() {
        match plugin_invoke(ui, "wiki.getPage", json!({ "id": hit.source_id })) {
            Ok(page) => {
                let content = format!("# {}\n\n{}", jstr(&page, "title"), jstr(&page, "content"));
                open_preview_text(ui, &jstr(&page, "title"), &format!("wiki:{}", hit.source_id), "wiki", content);
            }
            Err(e) => ui.toast(format!("打开命中失败：{e}")),
        }
    } else {
        ui.toast("该命中没有可跳转的资料或页面");
    }
}

fn open_knowledge_citation(ui: &mut Ui, c: &KnowledgeCitation) {
    if !c.doc_id.is_empty() {
        open_knowledge_page(ui, &c.doc_id, c.page_no);
    } else if !c.page_id.is_empty() {
        match plugin_invoke(ui, "wiki.getPage", json!({ "id": c.page_id })) {
            Ok(page) => {
                let content = format!("# {}\n\n{}", jstr(&page, "title"), jstr(&page, "content"));
                open_preview_text(ui, &jstr(&page, "title"), &format!("wiki:{}", c.page_id), "wiki", content);
            }
            Err(e) => ui.toast(format!("打开引用页面失败：{e}")),
        }
    } else {
        ui.toast("该引用没有可跳转的目标");
    }
}

fn submit_knowledge_input(ui: &mut Ui) {
    let kind = ui.knowledge_input_kind.clone();
    let value = ui.overlay_input.trim().to_string();
    ui.overlay = Overlay::None;
    ui.overlay_input.clear();
    if value.is_empty() {
        ui.toast("输入不能为空");
        return;
    }
    match kind.as_str() {
        "search" => {
            match api_action(&ui.socket, "appAction", json!({ "name": "knowledgeSearch", "args": { "query": value, "limit": 12 } })) {
                Ok(res) => {
                    let doc_titles: HashMap<String, String> = ui.knowledge_rows.iter().map(|d| (d.id.clone(), d.title.clone())).collect();
                    let hits: Vec<KnowledgeHit> = res
                        .get("hits")
                        .and_then(|x| x.as_array())
                        .cloned()
                        .unwrap_or_default()
                        .into_iter()
                        .map(|h| {
                            let doc_id = jstr(&h, "doc_id");
                            let title = jstr(&h, "title");
                            let source_id = jstr(&h, "source_id");
                            let fallback = doc_titles.get(&doc_id).cloned().unwrap_or_default();
                            KnowledgeHit {
                                title: if !title.is_empty() { title } else if !fallback.is_empty() { fallback } else { doc_id.clone() },
                                page_no: h.get("page_no").and_then(|x| x.as_i64()).unwrap_or(0),
                                heading: jstr(&h, "heading"),
                                text: jstr(&h, "text"),
                                score: h.get("score").and_then(|x| x.as_f64()).unwrap_or(0.0),
                                kind: jstr(&h, "kind"),
                                source_id,
                                doc_id,
                            }
                        })
                        .collect();
                    if hits.is_empty() {
                        ui.toast("没有命中资料；可以试试别的关键词");
                    } else {
                        ui.knowledge_query = value;
                        ui.knowledge_hits = hits;
                        ui.knowledge_mode = "search".into();
                        ui.knowledge_idx = 0;
                        ui.tab = Tab::Knowledge;
                    }
                }
                Err(e) => ui.toast(format!("搜索失败：{e}")),
            }
        }
        "ask" => {
            match api_action(&ui.socket, "appAction", json!({ "name": "knowledgeAsk", "args": { "question": value, "scope": "all", "limit": 6 } })) {
                Ok(res) => {
                    let answer = jstr(&res, "answer");
                    let mut cites = Vec::new();
                    for c in res.get("citations").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
                        cites.push(KnowledgeCitation {
                            ref_no: c.get("ref").and_then(|x| x.as_i64()).unwrap_or((cites.len() + 1) as i64),
                            doc_id: jstr(&c, "doc_id"),
                            page_id: jstr(&c, "page_id"),
                            title: jstr(&c, "title"),
                            locator: jstr(&c, "locator"),
                            page_no: c.get("page_no").and_then(|x| x.as_i64()).unwrap_or(0),
                            quote: jstr(&c, "quote"),
                            kind: jstr(&c, "kind"),
                        });
                    }
                    ui.knowledge_query = value;
                    ui.knowledge_answer = if answer.trim().is_empty() { "（无答案）".into() } else { answer };
                    ui.knowledge_citations = cites;
                    ui.knowledge_mode = "answer".into();
                    ui.knowledge_idx = 0;
                    ui.tab = Tab::Knowledge;
                }
                Err(e) => ui.toast(format!("提问失败：{e}")),
            }
        }
        "file" => {
            let abs = if Path::new(&value).is_absolute() { value.clone() } else { env::current_dir().map(|p| p.join(&value)).unwrap_or_else(|_| PathBuf::from(&value)).to_string_lossy().to_string() };
            match api_action(&ui.socket, "appAction", json!({ "name": "knowledgeIngestPath", "args": { "path": abs } })) {
                Ok(res) => {
                    let first = res.get("added").and_then(|x| x.as_array()).and_then(|a| a.first()).cloned().unwrap_or(Value::Null);
                    if !first.is_null() && first.get("error").is_some() {
                        ui.toast(format!("导入失败：{}", jstr(&first, "error")));
                    } else {
                        ui.toast(format!("已导入资料：{}", Path::new(&value).file_name().map(|x| x.to_string_lossy().to_string()).unwrap_or(value)));
                    }
                    ui.knowledge_mode = "docs".into();
                    refresh_knowledge(ui);
                }
                Err(e) => ui.toast(format!("导入失败：{e}")),
            }
        }
        "url" => {
            match api_action(&ui.socket, "appAction", json!({ "name": "knowledgeIngestUrl", "args": { "url": value } })) {
                Ok(res) => {
                    ui.toast(format!("已导入网页：{}", jstr(&res, "title")));
                    ui.knowledge_mode = "docs".into();
                    refresh_knowledge(ui);
                }
                Err(e) => ui.toast(format!("导入网页失败：{e}")),
            }
        }
        _ => {}
    }
    ui.need_redraw = true;
}

fn render_line_diff(before: &str, after: &str) -> String {
    let b: Vec<&str> = before.lines().collect();
    let a: Vec<&str> = after.lines().collect();
    let mut pre = 0;
    while pre < b.len() && pre < a.len() && b[pre] == a[pre] { pre += 1; }
    let mut suf = 0;
    while suf < b.len().saturating_sub(pre) && suf < a.len().saturating_sub(pre)
        && b[b.len() - 1 - suf] == a[a.len() - 1 - suf] { suf += 1; }
    let mut out = String::from("--- 当前页面\n+++ 建议内容\n");
    let ctx_start = pre.saturating_sub(2);
    for i in ctx_start..pre { out.push_str(&format!("  {}\n", b[i])); }
    for i in pre..b.len().saturating_sub(suf) { out.push_str(&format!("- {}\n", b[i])); }
    for i in pre..a.len().saturating_sub(suf) { out.push_str(&format!("+ {}\n", a[i])); }
    for i in b.len().saturating_sub(suf)..b.len() { out.push_str(&format!("  {}\n", b[i])); }
    out
}

fn open_knowledge_selected(ui: &mut Ui) {
    let Some(row) = knowledge_selected(ui) else {
        ui.toast("先选一份资料");
        return;
    };
    match api_action(&ui.socket, "appAction", json!({ "name": "knowledgePreview", "args": { "id": row.id, "maxChars": 6000 } })) {
        Ok(res) => {
            let doc = res.get("doc").cloned().unwrap_or(Value::Null);
            let mut body = format!(
                "# {}\n状态 {} · {} 页 · 引擎 {} · {}\n{}",
                jstr(&doc, "title"),
                jstr(&doc, "status"),
                doc.get("pages_total").and_then(|x| x.as_i64()).unwrap_or(row.pages),
                jstr(&doc, "engine"),
                jstr(&doc, "uri"),
                if row.error.is_empty() { String::new() } else { format!("\n错误：{}", row.error) }
            );
            for pg in res.get("pages").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
                let pno = pg.get("page_no").and_then(|x| x.as_i64()).unwrap_or(0);
                let heading = jstr(&pg, "heading");
                let text = jstr(&pg, "text");
                body.push_str(&format!("\n\n## p{pno}{}{}\n{}", if heading.is_empty() { "" } else { " · " }, heading, if text.trim().is_empty() { "（该页没有可抽取文本，可能是扫描页）" } else { text.as_str() }));
            }
            open_preview_text(ui, &row.title, &format!("doc:{}", row.id), "document", body);
        }
        Err(e) => ui.toast(format!("预览资料失败：{e}")),
    }
}

fn tui_visible_message(m: &Message) -> bool {
    let content = m.content.trim();
    if m.role == "system" && (m.kind == "system" || m.kind.is_empty()) {
        let started =
            content.starts_with("run ") && content.split_whitespace().nth(2) == Some("started");
        if started || content.starts_with("run 结束") || content.starts_with("自动批准 ") {
            return false;
        }
    }
    if content.is_empty() && m.kind != "approval" {
        if m.role == "tool" {
            if let Some(meta) = &m.meta {
                if !meta.title.trim().is_empty() || !meta.status.trim().is_empty() {
                    return true;
                }
            }
        }
        return false;
    }
    true
}

fn draw_chat(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let bot = ui.chat_bot().cloned();
    let todo = if bot.is_none() {
        ui.selected_todo().cloned()
    } else {
        None
    };
    if bot.is_none() && todo.is_none() {
        f.render_widget(
            Paragraph::new(Line::from(Span::styled(
                " 先选一个任务或机器人再对话",
                Style::default().fg(C_DIM),
            ))),
            area,
        );
        return;
    }
    let msgs: Vec<Message> = if let Some(b) = &bot {
        ui.messages_for_bot(&b.id).into_iter().cloned().collect()
    } else if let Some(t) = &todo {
        ui.messages_for_todo(t).into_iter().cloned().collect()
    } else {
        Vec::new()
    };
    let visible_count = msgs.iter().filter(|m| tui_visible_message(m)).count();
    let mut links: Vec<String> = Vec::new();
    let mut msg_lines: Vec<Line> = Vec::new();
    let mut last_agent_text = String::new();
    let mut card_actions: Vec<PluginActionCtx> = Vec::new();
    for m in msgs.iter() {
        if !tui_visible_message(m) {
            continue;
        }
        extract_urls(&m.content, &mut links);
        if let Some(meta) = &m.meta {
            extract_urls(&meta.output, &mut links);
            extract_urls(&meta.input, &mut links);
        }
        if m.role == "agent" && !m.content.trim().is_empty() {
            last_agent_text = m.content.clone();
        }
        if let Some(card) = m.meta.as_ref().and_then(|x| x.plugin_card.as_ref()) {
            let meta_pid = m.meta.as_ref().map(|x| x.plugin_id.clone()).unwrap_or_default();
            let plugin_id = if card.plugin_id.is_empty() { meta_pid } else { card.plugin_id.clone() };
            let pname = plugin_name_of(ui, &plugin_id);
            let status = card.status.as_str();
            let mut head = vec![
                Span::styled(" ▣ ", Style::default().fg(C_PURPLE)),
                Span::styled(pname, Style::default().fg(C_FG).add_modifier(Modifier::BOLD)),
                Span::raw(" · "),
                Span::styled(
                    trunc(if card.title.is_empty() { "插件卡片" } else { &card.title }, w.saturating_sub(24)),
                    Style::default().fg(C_FG),
                ),
            ];
            if !status.is_empty() {
                head.push(Span::raw("  "));
                head.push(Span::styled(
                    status.to_string(),
                    Style::default().fg(match status {
                        "failed" => C_RED,
                        "done" => C_GREEN,
                        "running" => C_BLUE,
                        _ => C_DIM,
                    }),
                ));
            }
            msg_lines.push(Line::from(head));
            if !card.summary.trim().is_empty() {
                for ln in wrap(card.summary.trim(), w.saturating_sub(8)) {
                    msg_lines.push(Line::from(vec![
                        Span::raw("   "),
                        Span::styled(ln, Style::default().fg(C_FG)),
                    ]));
                }
            }
            if let Some(pv) = &card.preview {
                if pv.kind == "stdf" {
                    let bins = pv
                        .bins
                        .iter()
                        .take(4)
                        .map(|b| format!("Bin{} {}", b.bin, b.count))
                        .collect::<Vec<_>>()
                        .join(" / ");
                    let tests = pv
                        .tests
                        .iter()
                        .take(4)
                        .map(|t| {
                            let cpk = t
                                .cpk
                                .map(|v| format!(" Cpk {v:.2}"))
                                .unwrap_or_default();
                            format!("{}{}", t.test_num, cpk)
                        })
                        .collect::<Vec<_>>()
                        .join(" · ");
                    let line = format!(
                        "   ▦ 晶圆 {} 片 · Bin {} 个 · 测试项 {} 个（桌面端可看晶圆图/Bin 图）",
                        pv.wafers.len(),
                        pv.bins.len(),
                        pv.tests.len()
                    );
                    msg_lines.push(Line::from(Span::styled(
                        trunc(&line, w.saturating_sub(2)),
                        Style::default().fg(C_PURPLE),
                    )));
                    if !bins.is_empty() {
                        msg_lines.push(Line::from(Span::styled(
                            trunc(&format!("     Bin：{bins}"), w.saturating_sub(2)),
                            Style::default().fg(C_DIM),
                        )));
                    }
                    if !tests.is_empty() {
                        msg_lines.push(Line::from(Span::styled(
                            trunc(&format!("     测试：{tests}"), w.saturating_sub(2)),
                            Style::default().fg(C_DIM),
                        )));
                    }
                }
            }
            if !card.body.trim().is_empty() {
                let body_lines = wrap(card.body.trim(), w.saturating_sub(8));
                let total = body_lines.len();
                for ln in body_lines.into_iter().take(6) {
                    msg_lines.push(Line::from(vec![
                        Span::raw("   "),
                        Span::styled(ln, Style::default().fg(C_DIM)),
                    ]));
                }
                if total > 6 {
                    msg_lines.push(Line::from(Span::styled(
                        format!("   … 还有 {} 行（详情在桌面端查看）", total - 6),
                        Style::default().fg(C_FAINT),
                    )));
                }
            }
            for f in &card.files {
                let path = if f.path.is_empty() { f.name.clone() } else { f.path.clone() };
                if path.is_empty() {
                    continue;
                }
                links.push(path.clone());
                let label = if !f.title.is_empty() {
                    format!("{} · {}", f.title, path)
                } else if !f.name.is_empty() {
                    format!("{} · {}", f.name, path)
                } else {
                    path
                };
                msg_lines.push(Line::from(vec![
                    Span::styled("   📎 ", Style::default().fg(C_DIM)),
                    Span::styled(trunc(&label, w.saturating_sub(8)), Style::default().fg(C_DIM)),
                ]));
            }
            if !card.actions.is_empty() {
                let labels = card
                    .actions
                    .iter()
                    .enumerate()
                    .map(|(i, a)| format!("{} {}", i + 1, a.label))
                    .collect::<Vec<_>>()
                    .join(" · ");
                msg_lines.push(Line::from(vec![
                    Span::styled("   i 操作  ", Style::default().fg(C_BLUE)),
                    Span::styled(trunc(&labels, w.saturating_sub(12)), Style::default().fg(C_DIM)),
                ]));
                let tid = m.thread_id.clone().or_else(|| selected_thread_id(ui));
                card_actions = card
                    .actions
                    .iter()
                    .map(|a| PluginActionCtx {
                        plugin_id: plugin_id.clone(),
                        thread_id: tid.clone(),
                        action: a.clone(),
                    })
                    .collect();
            }
            msg_lines.push(Line::from(""));
            continue;
        }
        if m.role == "plugin" || m.kind == "plugin-card" {
            let pid = m.meta.as_ref().map(|x| x.plugin_id.clone()).unwrap_or_default();
            let pname = plugin_name_of(ui, &pid);
            msg_lines.push(Line::from(vec![
                Span::styled(" ▣ ", Style::default().fg(C_PURPLE)),
                Span::styled(pname, Style::default().fg(C_FG).add_modifier(Modifier::BOLD)),
            ]));
            for ln in wrap(m.content.trim(), w.saturating_sub(8)) {
                msg_lines.push(Line::from(vec![
                    Span::raw("   "),
                    Span::styled(ln, Style::default().fg(C_DIM)),
                ]));
            }
            msg_lines.push(Line::from(""));
            continue;
        }
        let tool = matches!(m.role.as_str(), "tool" | "tool_result")
            || matches!(m.kind.as_str(), "tool" | "tool_call" | "tool_result");
        let thought = matches!(m.kind.as_str(), "thought" | "reasoning");
        if tool {
            let meta = m.meta.as_ref();
            let title = meta
                .map(|x| x.title.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("工具");
            let status = meta.map(|x| x.status.trim()).unwrap_or("");
            let mut head = vec![
                Span::styled(" ⚙ ", Style::default().fg(C_BLUE)),
                Span::styled(
                    trunc(title, w.saturating_sub(20)),
                    Style::default().fg(C_FG),
                ),
            ];
            if !status.is_empty() {
                head.push(Span::raw("  "));
                head.push(Span::styled(
                    status.to_string(),
                    Style::default().fg(if matches!(status, "failed" | "error") {
                        C_RED
                    } else {
                        C_DIM
                    }),
                ));
            }
            msg_lines.push(Line::from(head));
            let body = if !m.content.trim().is_empty() {
                m.content.as_str()
            } else {
                meta.map(|x| x.output.as_str()).unwrap_or("")
            };
            if !body.trim().is_empty() {
                for ln in wrap(body.trim(), w.saturating_sub(8)) {
                    msg_lines.push(Line::from(vec![
                        Span::raw("    "),
                        Span::styled(ln, Style::default().fg(C_FAINT)),
                    ]));
                }
            }
            msg_lines.push(Line::from(""));
            continue;
        }
        let (who, color) = if thought {
            ("思考", C_FAINT)
        } else {
            match m.role.as_str() {
                "user" => ("你", C_FG),
                "agent" => ("我", C_FG),
                "system" => ("系统", C_FAINT),
                _ => ("·", C_DIM),
            }
        };
        let body = if m.content.trim().is_empty() {
            "(空)"
        } else {
            m.content.as_str()
        };
        for (i, ln) in wrap(body.replace('\r', "").as_str(), w.saturating_sub(8))
            .into_iter()
            .enumerate()
        {
            let label = if i == 0 {
                pad_right(who, 4)
            } else {
                "    ".into()
            };
            msg_lines.push(Line::from(vec![
                Span::styled(format!(" {} ", label), Style::default().fg(C_FAINT)),
                Span::styled(ln, Style::default().fg(color)),
            ]));
        }
        msg_lines.push(Line::from(""));
    }
    ui.plugin_actions = card_actions;
    ui.chat_links = links;
    if !ui.chat_links.is_empty() {
        ui.link_idx = ui.link_idx.min(ui.chat_links.len() - 1);
    } else {
        ui.link_idx = 0;
    }
    ui.last_agent_text = last_agent_text;
    let input_h = if ui.input_mode == InputMode::Chat {
        let at = byte_index(&ui.chat_text, ui.chat_cursor);
        let mut marked = ui.chat_text.clone();
        marked.insert_str(at, "▌");
        wrap(&marked, w.saturating_sub(5)).len().clamp(1, 3)
    } else {
        1
    };
    let avail = h.saturating_sub(3 + input_h).max(1);
    let max_scroll = msg_lines.len().saturating_sub(avail);
    if ui.chat_scroll > max_scroll {
        ui.chat_scroll = max_scroll;
    }
    let end = msg_lines.len().saturating_sub(ui.chat_scroll);
    let start = end.saturating_sub(avail);
    let mut lines: Vec<Line> = Vec::new();
    let mut header = vec![];
    if let Some(b) = &bot {
        header.push(Span::styled(
            format!(
                " {}  {}",
                b.name,
                if b.role.is_empty() { "" } else { &b.role }
            ),
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ));
        header.push(Span::raw("  "));
        header.push(Span::styled(
            format!("● {}", b.status),
            Style::default().fg(if b.status == "paused" {
                C_AMBER
            } else {
                C_GREEN
            }),
        ));
    } else if let Some(t) = &todo {
        header.push(Span::styled(
            format!(" {}  {}", t.key, t.title),
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ));
        header.push(Span::raw("  "));
        header.push(Span::styled(
            ui.task_status(t),
            Style::default().fg(status_color(ui.task_status(t))),
        ));
    }
    header.push(Span::styled(
        format!("  {} 条", visible_count),
        Style::default().fg(C_FAINT),
    ));
    if ui.chat_scroll > 0 {
        header.push(Span::raw("  "));
        header.push(Span::styled(
            format!("↑ 历史 {} 行", ui.chat_scroll),
            Style::default().fg(C_AMBER),
        ));
    }
    if !ui.chat_links.is_empty() {
        header.push(Span::raw("  "));
        header.push(Span::styled(
            format!("链接 {}/{}", ui.link_idx + 1, ui.chat_links.len()),
            Style::default().fg(C_BLUE),
        ));
    }
    lines.push(Line::from(header));
    lines.push(Line::from(Span::styled(
        "─".repeat(w),
        Style::default().fg(C_BORDER),
    )));
    for line in msg_lines.into_iter().skip(start).take(avail) {
        lines.push(line);
    }
    while lines.len() < 2 + avail {
        lines.push(Line::from(""));
    }
    lines.push(Line::from(Span::styled(
        "─".repeat(w),
        Style::default().fg(C_BORDER),
    )));
    if ui.input_mode == InputMode::Chat {
        let at = byte_index(&ui.chat_text, ui.chat_cursor);
        let mut marked = ui.chat_text.clone();
        marked.insert_str(at, "▌");
        let wrapped = wrap(&marked, w.saturating_sub(5));
        let start_in = wrapped.len().saturating_sub(input_h);
        for ln in wrapped.into_iter().skip(start_in) {
            lines.push(Line::from(vec![
                Span::styled(" › ", Style::default().fg(C_DIM)),
                Span::styled(ln, Style::default().fg(C_FG)),
            ]));
        }
    } else {
        let hint = if !ui.plugin_actions.is_empty() {
            " m 开始输入…  i 插件操作 · o 打开链接 · v 预览 · c 复制".to_string()
        } else if ui.chat_links.is_empty() {
            " m 开始输入…  PgUp/PgDn 翻历史".to_string()
        } else {
            " m 开始输入…  o 打开链接 · O 切换 · v 预览 · c 复制".to_string()
        };
        lines.push(Line::from(Span::styled(
            format!(" {hint}"),
            Style::default().fg(C_FAINT),
        )));
    }
    f.render_widget(Paragraph::new(lines), area);
}

fn draw_preview(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let title = if ui.preview_title.is_empty() {
        "预览"
    } else {
        ui.preview_title.as_str()
    };
    let kind = if ui.preview_kind.is_empty() {
        "未加载"
    } else {
        ui.preview_kind.as_str()
    };
    let mut lines: Vec<Line> = Vec::new();
    lines.push(Line::from(vec![
        Span::styled(
            format!(" {} ", title),
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ),
        Span::styled(format!("· {kind}"), Style::default().fg(C_FAINT)),
    ]));
    lines.push(Line::from(Span::styled(
        format!(" {}", trunc(&ui.preview_target, w.saturating_sub(2))),
        Style::default().fg(C_DIM),
    )));
    lines.push(Line::from(Span::styled(
        "─".repeat(w),
        Style::default().fg(C_BORDER),
    )));
    let body_h = h.saturating_sub(5).max(1);
    let content = if ui.preview_loading {
        "正在加载…"
    } else if ui.preview_content.is_empty() {
        "还没有预览内容：按 o 输入 URL 或文件路径（相对当前项目根目录），按 Enter 加载。"
    } else {
        ui.preview_content.as_str()
    };
    let wrapped: Vec<String> = wrap(content, w.saturating_sub(2));
    let max_scroll = wrapped.len().saturating_sub(body_h);
    if ui.preview_scroll > max_scroll {
        ui.preview_scroll = max_scroll;
    }
    for ln in wrapped.iter().skip(ui.preview_scroll).take(body_h) {
        lines.push(Line::from(Span::styled(
            format!(" {ln}"),
            Style::default().fg(C_FG),
        )));
    }
    while lines.len() < 3 + body_h {
        lines.push(Line::from(""));
    }
    let pos = if wrapped.is_empty() {
        "0/0".to_string()
    } else {
        format!("{}/{}", ui.preview_scroll + 1, wrapped.len())
    };
    lines.push(Line::from(Span::styled(
        format!(" {pos}  o 打开目标 · r 重新加载 · b 外部打开 · PgUp/PgDn 滚动 · g/G 顶部/底部"),
        Style::default().fg(C_FAINT),
    )));
    f.render_widget(Paragraph::new(lines), area);
}

fn draw_wiki(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let q = ui.filter.trim().to_lowercase();
    let rows: Vec<&WikiRow> = ui
        .wiki_rows
        .iter()
        .filter(|r| q.is_empty() || format!("{} {} {} {}", r.title, r.kind, r.status, r.uri).to_lowercase().contains(&q))
        .collect();
    let pages = ui.wiki_rows.iter().filter(|r| r.kind == "page").count();
    let sources = ui.wiki_rows.iter().filter(|r| r.kind == "source").count();
    let pending = ui.wiki_rows.iter().filter(|r| r.kind == "suggestion").count();
    let mut lines: Vec<Line> = Vec::new();
    let mut header = vec![
        Span::styled(" Wiki", Style::default().fg(C_FG).add_modifier(Modifier::BOLD)),
        Span::styled(
            format!("  {pages} 页面 · {sources} 资料 · {pending} 待审"),
            Style::default().fg(C_DIM),
        ),
    ];
    if ui.input_mode == InputMode::Search {
        header.push(Span::styled("   / ", Style::default().fg(C_DIM)));
        header.push(Span::styled(ui.filter.clone(), Style::default().fg(C_FG)));
        header.push(Span::styled("▌", Style::default().fg(C_BLUE)));
    }
    lines.push(Line::from(header));
    lines.push(Line::from(Span::styled("─".repeat(w), Style::default().fg(C_BORDER))));
    let avail = h.saturating_sub(4).max(1);
    if !ui.wiki_loaded {
        lines.push(Line::from(Span::styled(" 加载中…", Style::default().fg(C_FAINT))));
    } else if rows.is_empty() {
        lines.push(Line::from(Span::styled(
            if ui.filter.trim().is_empty() { " 还没有 Wiki 页面 / 资料；按 r 刷新，或在桌面端添加" } else { " 没有匹配项" },
            Style::default().fg(C_FAINT),
        )));
    } else {
        let sel = ui.wiki_idx.min(rows.len() - 1);
        let start = sel.saturating_sub(avail.saturating_sub(1));
        for (i, row) in rows.iter().enumerate().skip(start).take(avail) {
            let on = i == sel;
            let tag = match row.kind.as_str() {
                "page" => match row.status.as_str() {
                    "reviewed" => "已审",
                    "stale" => "过期",
                    _ => "草稿",
                },
                "source" => "资料",
                _ => "建议",
            };
            let extra = if row.kind == "source" {
                row.uri.as_str()
            } else if row.kind == "suggestion" {
                row.status.as_str()
            } else {
                row.summary.as_str()
            };
            let text = format!(
                " {} {:<4} {:<28} {}",
                if on { "▌" } else { " " },
                tag,
                trunc(&row.title, 28),
                trunc(extra, w.saturating_sub(42))
            );
            let style = if on {
                Style::default().fg(C_FG).bg(C_SEL_BG).add_modifier(Modifier::BOLD)
            } else {
                Style::default().fg(C_DIM)
            };
            lines.push(Line::from(Span::styled(pad_right(&text, w), style)));
        }
    }
    while lines.len() < h.saturating_sub(1) {
        lines.push(Line::from(""));
    }
    lines.push(Line::from(Span::styled(
        " Enter 预览 · a 接受建议 · x 拒绝建议 · r 刷新 · / 筛选 · Tab 切页",
        Style::default().fg(C_FAINT),
    )));
    f.render_widget(Paragraph::new(lines), area);
}

fn draw_knowledge(f: &mut Frame, area: Rect, ui: &mut Ui) {
    let w = area.width as usize;
    let h = area.height as usize;
    let mut lines: Vec<Line> = Vec::new();
    if ui.knowledge_mode == "search" {
        let mut header = vec![
            Span::styled(" 知识库搜索", Style::default().fg(C_FG).add_modifier(Modifier::BOLD)),
            Span::styled(format!("  「{}」 · {} 命中", ui.knowledge_query, ui.knowledge_hits.len()), Style::default().fg(C_DIM)),
        ];
        header.push(Span::raw("  "));
        header.push(Span::styled("Esc 返回资料列表", Style::default().fg(C_FAINT)));
        lines.push(Line::from(header));
        lines.push(Line::from(Span::styled("─".repeat(w), Style::default().fg(C_BORDER))));
        let avail = h.saturating_sub(4).max(1);
        if ui.knowledge_hits.is_empty() {
            lines.push(Line::from(Span::styled(" 没有命中", Style::default().fg(C_FAINT))));
        } else {
            let sel = ui.knowledge_idx.min(ui.knowledge_hits.len() - 1);
            let start = sel.saturating_sub(avail.saturating_sub(1));
            for (i, hit) in ui.knowledge_hits.iter().enumerate().skip(start).take(avail) {
                let on = i == sel;
                let loc = format!("{} {} score {:.3}", if hit.title.is_empty() { &hit.doc_id } else { &hit.title }, if hit.page_no > 0 { format!("p{}", hit.page_no) } else { String::new() }, hit.score);
                let line1 = format!(" {} {:<6} {}", if on { "▌" } else { " " }, if hit.kind.is_empty() { "doc" } else { &hit.kind }, trunc(&loc, w.saturating_sub(12)));
                let style = if on {
                    Style::default().fg(C_FG).bg(C_SEL_BG).add_modifier(Modifier::BOLD)
                } else {
                    Style::default().fg(C_DIM)
                };
                lines.push(Line::from(Span::styled(pad_right(&line1, w), style)));
                let snippet = hit.text.replace('\n', " ");
                if !snippet.trim().is_empty() {
                    lines.push(Line::from(Span::styled(format!("      {}", trunc(&snippet, w.saturating_sub(8))), Style::default().fg(C_FAINT))));
                }
            }
        }
        while lines.len() < h.saturating_sub(1) { lines.push(Line::from("")); }
        lines.push(Line::from(Span::styled(" j/k 选择 · Enter 打开命中页 · Esc 返回", Style::default().fg(C_FAINT))));
        f.render_widget(Paragraph::new(lines), area);
        return;
    }
    if ui.knowledge_mode == "answer" {
        let mut header = vec![
            Span::styled(" 知识库问答", Style::default().fg(C_FG).add_modifier(Modifier::BOLD)),
            Span::styled(format!("  「{}」", ui.knowledge_query), Style::default().fg(C_DIM)),
        ];
        header.push(Span::raw("  "));
        header.push(Span::styled("Esc 返回资料列表", Style::default().fg(C_FAINT)));
        lines.push(Line::from(header));
        lines.push(Line::from(Span::styled("─".repeat(w), Style::default().fg(C_BORDER))));
        for ln in wrap(&ui.knowledge_answer, w.saturating_sub(2)) {
            lines.push(Line::from(Span::styled(format!(" {}", ln), Style::default().fg(C_FG))));
        }
        if !ui.knowledge_citations.is_empty() {
            lines.push(Line::from(""));
            let sel = ui.knowledge_idx.min(ui.knowledge_citations.len() - 1);
            for (i, c) in ui.knowledge_citations.iter().enumerate() {
                let on = i == sel;
                let text = format!(
                    " {} [{}] {} {} {}",
                    if on { "▌" } else { " " },
                    c.ref_no,
                    if c.kind.is_empty() { "doc" } else { &c.kind },
                    trunc(&c.title, 26),
                    c.locator
                );
                let style = if on {
                    Style::default().fg(C_FG).bg(C_SEL_BG).add_modifier(Modifier::BOLD)
                } else {
                    Style::default().fg(C_BLUE)
                };
                lines.push(Line::from(Span::styled(pad_right(&text, w), style)));
                if !c.quote.trim().is_empty() {
                    lines.push(Line::from(Span::styled(format!("     {}", trunc(&c.quote.replace('\n', " "), w.saturating_sub(8))), Style::default().fg(C_FAINT))));
                }
            }
        }
        while lines.len() < h.saturating_sub(1) { lines.push(Line::from("")); }
        lines.push(Line::from(Span::styled(" j/k 选择引用 · Enter 跳到引用页 · Esc 返回", Style::default().fg(C_FAINT))));
        f.render_widget(Paragraph::new(lines), area);
        return;
    }
    let q = ui.filter.trim().to_lowercase();
    let rows: Vec<&KnowledgeRow> = ui
        .knowledge_rows
        .iter()
        .filter(|r| q.is_empty() || format!("{} {} {} {}", r.title, r.status, r.engine, r.uri).to_lowercase().contains(&q))
        .collect();
    let ready = ui.knowledge_rows.iter().filter(|r| r.status == "ready").count();
    let attention = ui.knowledge_rows.iter().filter(|r| matches!(r.status.as_str(), "failed" | "stale")).count();
    let mut header = vec![
        Span::styled(" 知识库", Style::default().fg(C_FG).add_modifier(Modifier::BOLD)),
        Span::styled(
            format!("  {} 份 · {ready} 已就绪 · {attention} 需处理", ui.knowledge_rows.len()),
            Style::default().fg(C_DIM),
        ),
    ];
    if ui.input_mode == InputMode::Search {
        header.push(Span::styled("   / ", Style::default().fg(C_DIM)));
        header.push(Span::styled(ui.filter.clone(), Style::default().fg(C_FG)));
        header.push(Span::styled("▌", Style::default().fg(C_BLUE)));
    }
    lines.push(Line::from(header));
    lines.push(Line::from(Span::styled("─".repeat(w), Style::default().fg(C_BORDER))));
    let avail = h.saturating_sub(4).max(1);
    if !ui.knowledge_loaded {
        lines.push(Line::from(Span::styled(" 加载中…", Style::default().fg(C_FAINT))));
    } else if rows.is_empty() {
        lines.push(Line::from(Span::styled(
            if ui.filter.trim().is_empty() { " 还没有导入资料；i 导入文件 · u 导入网页 · s 搜索 · a 提问" } else { " 没有匹配项" },
            Style::default().fg(C_FAINT),
        )));
    } else {
        let sel = ui.knowledge_idx.min(rows.len() - 1);
        let start = sel.saturating_sub(avail.saturating_sub(1));
        for (i, row) in rows.iter().enumerate().skip(start).take(avail) {
            let on = i == sel;
            let st = match row.status.as_str() {
                "ready" => "就绪",
                "failed" => "失败",
                "stale" => "过期",
                "parsing" | "indexing" | "queued" => "解析中",
                other => other,
            };
            let text = format!(
                " {} {:<4} {:<28} {}页 · {} {}",
                if on { "▌" } else { " " },
                st,
                trunc(&row.title, 28),
                row.pages,
                trunc(&row.engine, 10),
                trunc(&row.error, w.saturating_sub(48))
            );
            let style = if on {
                Style::default().fg(C_FG).bg(C_SEL_BG).add_modifier(Modifier::BOLD)
            } else {
                Style::default().fg(C_DIM)
            };
            lines.push(Line::from(Span::styled(pad_right(&text, w), style)));
        }
    }
    while lines.len() < h.saturating_sub(1) {
        lines.push(Line::from(""));
    }
    lines.push(Line::from(Span::styled(
        " s 搜索 · a 提问 · i 导入文件 · u 导入网页 · Enter 预览 · R 重解析 · r 刷新 · / 筛选",
        Style::default().fg(C_FAINT),
    )));
    f.render_widget(Paragraph::new(lines), area);
}

fn draw_main(f: &mut Frame, area: Rect, ui: &mut Ui) {
    match ui.tab {
        Tab::Tasks => draw_tasks(f, area, ui),
        Tab::Runs => draw_runs(f, area, ui),
        Tab::Bots => draw_bots(f, area, ui),
        Tab::Feishu => draw_feishu(f, area, ui),
        Tab::Chat => draw_chat(f, area, ui),
        Tab::Wiki => draw_wiki(f, area, ui),
        Tab::Knowledge => draw_knowledge(f, area, ui),
        Tab::Preview => draw_preview(f, area, ui),
    }
}

fn draw_overlay(f: &mut Frame, area: Rect, ui: &Ui) {
    let slash_cmds = slash_matches(ui);
    let slash_open = ui.overlay == Overlay::None && !slash_cmds.is_empty();
    if ui.overlay == Overlay::None && !slash_open {
        return;
    }
    let width = area.width.min(72);
    let lines: Vec<Line> = if slash_open {
        let mut out = vec![
            Line::from(Span::styled(
                " 插件命令",
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                " 输入 / 直接执行；/id 加空格后可带参数；Tab 先补全",
                Style::default().fg(C_DIM),
            )),
            Line::from(""),
        ];
        for (i, c) in slash_cmds.iter().take(8).enumerate() {
            let on = i == ui.slash_idx.min(slash_cmds.len().saturating_sub(1));
            let plugin = plugin_name_of(ui, &c.plugin_id);
            let desc = if !c.description.is_empty() { c.description.as_str() } else { c.title.as_str() };
            let text = format!(
                " {} /{:<18} {} · {}",
                if on { "▌" } else { " " },
                c.id,
                plugin,
                desc
            );
            out.push(Line::from(Span::styled(
                trunc(&text, width.saturating_sub(2) as usize),
                if on {
                    Style::default().fg(C_FG).bg(C_SEL_BG).add_modifier(Modifier::BOLD)
                } else {
                    Style::default().fg(C_DIM)
                },
            )));
        }
        out.push(Line::from(""));
        out.push(Line::from(Span::styled(
            " ↑/↓ 选择 · Tab 补全 · enter 执行 · esc 退出输入",
            Style::default().fg(C_FAINT),
        )));
        out
    } else if ui.overlay == Overlay::PluginActions {
        let mut out = vec![
            Line::from(Span::styled(
                " 插件操作",
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(""),
        ];
        if ui.plugin_actions.is_empty() {
            out.push(Line::from(Span::styled(
                " 当前对话没有可执行的插件操作",
                Style::default().fg(C_FAINT),
            )));
        } else {
            for (i, ctx) in ui.plugin_actions.iter().enumerate() {
                let on = i == ui.overlay_index.min(ui.plugin_actions.len() - 1);
                let plugin = plugin_name_of(ui, &ctx.plugin_id);
                let text = format!(
                    " {} {}. {} · {}",
                    if on { "▌" } else { " " },
                    i + 1,
                    ctx.action.label,
                    plugin
                );
                out.push(Line::from(Span::styled(
                    trunc(&text, width.saturating_sub(2) as usize),
                    if on {
                        Style::default().fg(C_FG).bg(C_SEL_BG).add_modifier(Modifier::BOLD)
                    } else {
                        Style::default().fg(C_DIM)
                    },
                )));
            }
        }
        out.push(Line::from(""));
        out.push(Line::from(Span::styled(
            " j/k 选择 · enter 执行 · esc 取消",
            Style::default().fg(C_FAINT),
        )));
        out
    } else if ui.overlay == Overlay::PluginInput {
        let title = if ui.overlay_title.is_empty() { "插件输入".to_string() } else { ui.overlay_title.clone() };
        vec![
            Line::from(Span::styled(
                format!(" {title}"),
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(""),
            Line::from(vec![
                Span::styled(" › ", Style::default().fg(C_DIM)),
                Span::styled(
                    if ui.overlay_input.is_empty() {
                        "输入…".into()
                    } else {
                        trunc(
                            &ui.overlay_input.replace('\n', " "),
                            width.saturating_sub(8) as usize,
                        )
                    },
                    Style::default().fg(if ui.overlay_input.is_empty() {
                        C_FAINT
                    } else {
                        C_FG
                    }),
                ),
                Span::styled("▌", Style::default().fg(C_BLUE)),
            ]),
            Line::from(""),
            Line::from(Span::styled(
                " enter 确认 · esc 取消 · 支持终端粘贴",
                Style::default().fg(C_FAINT),
            )),
        ]
    } else if ui.overlay == Overlay::KnowledgeInput {
        let title = if ui.overlay_title.is_empty() { "知识库".to_string() } else { ui.overlay_title.clone() };
        vec![
            Line::from(Span::styled(
                format!(" {title}"),
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(""),
            Line::from(vec![
                Span::styled(" › ", Style::default().fg(C_DIM)),
                Span::styled(
                    if ui.overlay_input.is_empty() {
                        "输入…".into()
                    } else {
                        trunc(&ui.overlay_input.replace('\n', " "), width.saturating_sub(8) as usize)
                    },
                    Style::default().fg(if ui.overlay_input.is_empty() { C_FAINT } else { C_FG }),
                ),
                Span::styled("▌", Style::default().fg(C_BLUE)),
            ]),
            Line::from(""),
            Line::from(Span::styled(
                " enter 确认 · esc 取消 · 支持终端粘贴",
                Style::default().fg(C_FAINT),
            )),
        ]
    } else if ui.overlay == Overlay::PreviewOpen {
        vec![
            Line::from(Span::styled(
                " 预览文件 / 链接",
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                " 支持 http(s) 网页（转纯文本）或文件路径（相对当前项目根目录）",
                Style::default().fg(C_DIM),
            )),
            Line::from(""),
            Line::from(vec![
                Span::styled(" › ", Style::default().fg(C_DIM)),
                Span::styled(
                    if ui.overlay_input.is_empty() {
                        "输入 URL 或文件路径…".into()
                    } else {
                        trunc(
                            &ui.overlay_input.replace('\n', " "),
                            (width as usize).saturating_sub(6),
                        )
                    },
                    Style::default().fg(if ui.overlay_input.is_empty() {
                        C_FAINT
                    } else {
                        C_FG
                    }),
                ),
                Span::styled("▌", Style::default().fg(C_BLUE)),
            ]),
            Line::from(""),
            Line::from(Span::styled(
                " enter 加载预览 · esc 取消 · 支持粘贴",
                Style::default().fg(C_FAINT),
            )),
        ]
    } else if ui.overlay == Overlay::FeishuSetup {
        vec![
            Line::from(Span::styled(
                " 配置飞书助手",
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                " 在飞书后台 → 企业自建应用 → 凭证与基础信息，复制 App ID + App Secret",
                Style::default().fg(C_DIM),
            )),
            Line::from(Span::styled(
                " 粘贴到下面（可分行/空格分隔）；提交后自动验证、创建助手、启用长连接",
                Style::default().fg(C_FAINT),
            )),
            Line::from(""),
            Line::from(vec![
                Span::styled(" › ", Style::default().fg(C_DIM)),
                Span::styled(
                    if ui.overlay_input.is_empty() {
                        "等待粘贴 App ID + App Secret…".into()
                    } else {
                        trunc(
                            &ui.overlay_input.replace('\n', " "),
                            (width as usize).saturating_sub(6),
                        )
                    },
                    Style::default().fg(if ui.overlay_input.is_empty() {
                        C_FAINT
                    } else {
                        C_FG
                    }),
                ),
                Span::styled("▌", Style::default().fg(C_BLUE)),
            ]),
            Line::from(""),
            Line::from(Span::styled(
                " enter 保存并创建助手 · esc 取消 · 支持终端粘贴",
                Style::default().fg(C_FAINT),
            )),
        ]
    } else if ui.overlay == Overlay::NewTask {
        vec![
            Line::from(Span::styled(
                " 新建任务",
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                " 任务名会作为标题写进当前项目；执行体和起跑稍后在任务里指定",
                Style::default().fg(C_DIM),
            )),
            Line::from(""),
            Line::from(vec![
                Span::styled(" › ", Style::default().fg(C_DIM)),
                Span::styled(
                    if ui.overlay_input.is_empty() {
                        "输入任务标题…".into()
                    } else {
                        ui.overlay_input.clone()
                    },
                    Style::default().fg(if ui.overlay_input.is_empty() {
                        C_FAINT
                    } else {
                        C_FG
                    }),
                ),
                Span::styled("▌", Style::default().fg(C_BLUE)),
            ]),
            Line::from(""),
            Line::from(Span::styled(
                " enter 创建 · esc 取消",
                Style::default().fg(C_FAINT),
            )),
        ]
    } else if ui.overlay == Overlay::NewBot {
        vec![
            Line::from(Span::styled(
                " 新建机器人",
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                " 先给个名字，其余用默认人格 / 配额；创建后可再按 m 对话",
                Style::default().fg(C_DIM),
            )),
            Line::from(""),
            Line::from(vec![
                Span::styled(" › ", Style::default().fg(C_DIM)),
                Span::styled(
                    if ui.overlay_input.is_empty() {
                        "输入机器人名字…".into()
                    } else {
                        ui.overlay_input.clone()
                    },
                    Style::default().fg(if ui.overlay_input.is_empty() {
                        C_FAINT
                    } else {
                        C_FG
                    }),
                ),
                Span::styled("▌", Style::default().fg(C_BLUE)),
            ]),
            Line::from(""),
            Line::from(Span::styled(
                " enter 创建 · esc 取消",
                Style::default().fg(C_FAINT),
            )),
        ]
    } else if ui.overlay == Overlay::ProjectPicker || ui.overlay == Overlay::AgentPicker {
        let title = if ui.overlay == Overlay::ProjectPicker {
            "切换项目"
        } else {
            "指派执行体"
        };
        let mut out = vec![
            Line::from(Span::styled(
                format!(" {title}"),
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(""),
        ];
        if ui.overlay_items.is_empty() {
            out.push(Line::from(Span::styled(
                " 没有可选项",
                Style::default().fg(C_FAINT),
            )));
        } else {
            for (i, (_, label)) in ui.overlay_items.iter().enumerate() {
                let on = i == ui.overlay_index;
                let text = format!(" {} {}", if on { "▌" } else { " " }, label);
                let style = if on {
                    Style::default()
                        .fg(C_FG)
                        .bg(C_SEL_BG)
                        .add_modifier(Modifier::BOLD)
                } else {
                    Style::default().fg(C_DIM)
                };
                out.push(Line::from(Span::styled(
                    pad_right(&text, width.saturating_sub(4) as usize),
                    style,
                )));
            }
        }
        out.push(Line::from(""));
        out.push(Line::from(Span::styled(
            " j/k 选择 · enter 确认 · esc 取消",
            Style::default().fg(C_FAINT),
        )));
        out
    } else if ui.overlay == Overlay::ConfirmCancel || ui.overlay == Overlay::ConfirmDelete {
        let is_delete = ui.overlay == Overlay::ConfirmDelete;
        let subject = ui
            .selected_todo()
            .map(|t| format!("{}  {}", t.key, t.title))
            .unwrap_or_else(|| "当前任务".into());
        vec![
            Line::from(Span::styled(
                if is_delete {
                    " 删除任务？"
                } else {
                    " 取消任务？"
                },
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                format!(" {subject}"),
                Style::default().fg(if is_delete { C_RED } else { C_AMBER }),
            )),
            Line::from(""),
            Line::from(Span::styled(
                if is_delete {
                    " 删除任务记录（会话与运行保留）；enter 确认 · esc 取消"
                } else {
                    " 状态置为已取消并停掉正在跑的 run；enter 确认 · esc 取消"
                },
                Style::default().fg(C_FAINT),
            )),
        ]
    } else if ui.overlay == Overlay::Help {
        let rows = [
            ("j / k  ↑ / ↓", "移动选中行"),
            ("Tab", "切换 任务 / 运行 / 机器人 / 飞书 / 对话 / Wiki / 知识库 / 预览"),
            ("/", "搜索当前列表"),
            ("[  ]", "显示/隐藏 左侧栏 / 右侧栏"),
            ("a", "处理待审批"),
            ("s", "停止选中的运行"),
            ("r", "启动选中任务（需要执行体）"),
            ("n", "新建任务 / 新建机器人"),
            ("e", "指派执行体（任务页）"),
            ("d", "确认完成 / 撤销确认（任务页）"),
            ("x / X", "取消任务 / 删除任务（带确认）"),
            ("p", "切换项目"),
            ("b / t", "暂停/恢复机器人 · 手动跑一次决策"),
            ("c", "配置飞书助手（飞书页） / 复制最后回复（对话页）"),
            ("m", "打开当前任务 / 机器人对话"),
            ("/（对话输入）", "插件命令：/stdf.demo、/analytics.open …（Tab 补全，Enter 执行）"),
            ("i / Ctrl+I", "对话页 / 输入中：执行插件卡片操作（选择文件 / 粘贴 / 打开面板）"),
            ("Tab（Wiki / 知识库）", "Wiki 页面/资料/建议（a/x 处理，预览含 diff）；知识库 s 搜索 / a 提问 / i,u 导入 / Enter 跳页 / R 重解析"),
            (
                "o / O / v",
                "对话页：打开 / 切换 / TUI 预览链接；预览页：o 输入新目标",
            ),
            ("PgUp / PgDn", "对话与预览页滚动历史"),
            ("r / b", "预览页：重新加载 / 外部打开"),
            ("?", "打开本帮助"),
            ("q", "离开 TUI（tmux 留在远端）"),
            ("esc", "关闭弹层 / 清除搜索"),
        ];
        let mut out = vec![Line::from(Span::styled(
            " 快捷键",
            Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
        ))];
        for (k, v) in rows {
            out.push(Line::from(vec![
                Span::styled(format!("   {:<14}", k), Style::default().fg(C_FG)),
                Span::styled(v, Style::default().fg(C_DIM)),
            ]));
        }
        out.push(Line::from(Span::styled(
            "   按 esc / ? 关闭",
            Style::default().fg(C_FAINT),
        )));
        out
    } else if let Some(a) = &ui.approval {
        let mut out = vec![
            Line::from(Span::styled(
                " 需要你确认",
                Style::default().fg(C_FG).add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                format!(" {}  {}", a.description, a.title),
                Style::default().fg(C_DIM),
            )),
        ];
        for (i, opt) in a.options.iter().enumerate() {
            out.push(Line::from(vec![
                Span::styled(format!("   {}  ", i + 1), Style::default().fg(C_BLUE)),
                Span::styled(opt.name.clone(), Style::default().fg(C_FG)),
                Span::styled(format!("  {}", opt.kind), Style::default().fg(C_FAINT)),
            ]));
        }
        if a.options.is_empty() {
            out.push(Line::from(vec![
                Span::styled("   1  ", Style::default().fg(C_BLUE)),
                Span::styled("拒绝    ", Style::default().fg(C_FG)),
                Span::styled("2  ", Style::default().fg(C_BLUE)),
                Span::styled("允许", Style::default().fg(C_FG)),
            ]));
        }
        out.push(Line::from(Span::styled(
            "   数字选择 · esc 稍后处理",
            Style::default().fg(C_FAINT),
        )));
        out
    } else {
        vec![]
    };
    let height = (lines.len() as u16 + 2).min(area.height);
    let x = area.x + area.width.saturating_sub(width) / 2;
    let y = area.y + area.height.saturating_sub(height) / 2;
    let rect = Rect {
        x,
        y,
        width,
        height,
    };
    f.render_widget(Clear, rect);
    let block = Block::default()
        .borders(Borders::ALL)
        .border_style(Style::default().fg(C_BORDER))
        .style(Style::default().bg(Color::Rgb(17, 21, 27)));
    f.render_widget(
        Paragraph::new(lines)
            .block(block)
            .wrap(Wrap { trim: false }),
        rect,
    );
}

fn draw_footer(f: &mut Frame, area: Rect, ui: &Ui) {
    let width = area.width as usize;
    let h = |k: &str, l: &str| {
        vec![
            Span::styled(k.to_string(), Style::default().fg(C_DIM)),
            Span::raw(" "),
            Span::styled(l.to_string(), Style::default().fg(C_FAINT)),
        ]
    };
    let mut left_spans: Vec<Span> = Vec::new();
    if ui.input_mode == InputMode::Search {
        left_spans.push(Span::styled(" / ", Style::default().fg(C_DIM)));
        left_spans.push(Span::styled(ui.filter.clone(), Style::default().fg(C_FG)));
        left_spans.push(Span::styled("▌", Style::default().fg(C_BLUE)));
    } else if ui.toast_at.elapsed() < Duration::from_millis(2200) && !ui.toast.is_empty() {
        left_spans.push(Span::styled(
            format!(" {}", ui.toast),
            Style::default().fg(C_AMBER),
        ));
    } else if ui.input_mode == InputMode::Chat {
        left_spans.push(Span::styled(
            " Enter 发送 · Shift+Enter 换行 · / 插件命令 · Ctrl+I 插件操作 · ↑/↓ 历史 · Esc 退出输入",
            Style::default().fg(C_FAINT),
        ));
    } else if !ui.error.is_empty() && ui.snap.time == 0 {
        left_spans.push(Span::styled(
            format!(" {}", trunc(&ui.error, width.saturating_sub(40))),
            Style::default().fg(C_RED),
        ));
    } else {
        let mut add = |mut sp: Vec<Span<'static>>| {
            if !left_spans.is_empty() {
                left_spans.push(Span::raw("   "));
            }
            left_spans.append(&mut sp);
        };
        match ui.tab {
            Tab::Tasks => {
                if let Some(t) = ui.selected_todo() {
                    if !ui.approvals_for_todo(t).is_empty() {
                        add(h("a", "审批"));
                    }
                    if ui.task_status(t) == "running" {
                        add(h("s", "停止"));
                    }
                    if matches!(ui.task_status(t), "todo" | "failed") {
                        add(h("r", "启动"));
                    }
                }
                add(h("n", "新建"));
                add(h("e", "指派"));
                add(h("d", "完成"));
                add(h("m", "对话"));
                add(h("x", "取消"));
                add(h("/", "搜索"));
                add(h("?", "帮助"));
            }
            Tab::Runs => {
                add(h("s", "停止"));
                add(h("m", "对话"));
                add(h("/", "搜索"));
                add(h("?", "帮助"));
            }
            Tab::Bots => {
                add(h("m", "对话"));
                add(h("n", "新建"));
                add(h("b", "暂停/恢复"));
                add(h("t", "跑一次"));
                add(h("/", "搜索"));
                add(h("?", "帮助"));
            }
            Tab::Feishu => {
                add(h("c", "配置"));
                add(h("m", "助手对话"));
                add(h("p", "项目"));
                add(h("[ ]", "侧栏"));
                add(h("?", "帮助"));
            }
            Tab::Chat => {
                if !ui.snap.approvals.is_empty() {
                    add(h("a", "审批"));
                }
                add(h("m", "输入"));
                if !ui.plugin_actions.is_empty() {
                    add(h("i", "插件操作"));
                }
                if !ui.chat_links.is_empty() {
                    add(h("o", "打开链接"));
                    add(h("O", "切换"));
                    add(h("v", "预览"));
                }
                add(h("c", "复制"));
                add(h("PgUp/PgDn", "滚动"));
                add(h("esc", "返回"));
                add(h("?", "帮助"));
            }
            Tab::Wiki => {
                add(h("enter", "预览"));
                add(h("a", "接受建议"));
                add(h("x", "拒绝建议"));
                add(h("r", "刷新"));
                add(h("/", "筛选"));
                add(h("?", "帮助"));
            }
            Tab::Knowledge => {
                add(h("s", "搜索"));
                add(h("a", "提问"));
                add(h("i", "导文件"));
                add(h("u", "导网页"));
                add(h("R", "重解析"));
                add(h("/", "筛选"));
                add(h("?", "帮助"));
            }
            Tab::Preview => {
                add(h("o", "打开目标"));
                add(h("r", "刷新"));
                add(h("b", "外部打开"));
                add(h("PgUp/PgDn", "滚动"));
                add(h("g/G", "顶/底"));
                add(h("?", "帮助"));
            }
        }
    }
    let left = Line::from(left_spans);
    let tmux_state = if env::var("TMUX").is_ok() {
        ui.session.clone()
    } else if ui.tmux_available {
        "off".into()
    } else {
        "missing".into()
    };
    let right = format!("tmux {tmux_state}  q 离开");
    f.render_widget(
        Paragraph::new(two_col(
            left,
            &right,
            width.saturating_sub(1),
            Style::default().fg(C_FAINT),
        )),
        area,
    );
}

fn draw(f: &mut Frame, ui: &mut Ui) {
    let area = f.area();
    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Min(3), Constraint::Length(1)])
        .split(area);
    let main_area = chunks[0];
    let footer_area = chunks[1];
    let show_left = ui.left && area.width >= 76;
    let show_right = ui.right && area.width >= 92;
    let left_w: u16 = if show_left {
        if area.width >= 110 {
            22
        } else {
            18
        }
    } else {
        0
    };
    let right_w: u16 = if show_right {
        if area.width >= 130 {
            30
        } else {
            26
        }
    } else {
        0
    };
    let cols = Layout::default()
        .direction(Direction::Horizontal)
        .constraints([
            Constraint::Length(left_w),
            Constraint::Min(20),
            Constraint::Length(right_w),
        ])
        .split(main_area);
    if show_left {
        draw_left(f, cols[0], ui);
    }
    draw_main(f, cols[1], ui);
    if show_right {
        draw_right(f, cols[2], ui);
    }
    draw_overlay(f, main_area, ui);
    draw_footer(f, footer_area, ui);
}

// ────────────────────────────── 交互动作 ──────────────────────────────

fn refresh_silent(ui: &mut Ui) -> Result<(), String> {
    request_refresh(ui);
    Ok(())
}

fn run_action(ui: &mut Ui, kind: &str, payload: Value, ok_msg: &str) {
    spawn_action(ui, kind, payload, ok_msg);
}

fn start_selected(ui: &mut Ui) {
    let Some(t) = ui.selected_todo().cloned() else {
        return;
    };
    if let Some(r) = ui.latest_run_for(&t.id) {
        if matches!(
            r.status.as_str(),
            "queued" | "running" | "waiting_input" | "waiting_plan" | "waiting_children"
        ) {
            ui.toast("已经在运行");
            return;
        }
    }
    if t.confirmed {
        ui.toast("任务已完成");
        return;
    }
    let agent_id = if let Some(id) = t.agent_id.clone() {
        id
    } else if let Some(a) = ui
        .snap
        .agents
        .iter()
        .find(|a| {
            a.role != "supervisor"
                && (t.project_id.is_none()
                    || a.project_id.is_none()
                    || a.project_id == t.project_id)
        })
        .or_else(|| ui.snap.agents.iter().find(|a| a.role != "supervisor"))
    {
        a.id.clone()
    } else {
        ui.toast("没有可用的执行体");
        return;
    };
    run_action(
        ui,
        "run",
        json!({ "id": t.id, "agentId": agent_id }),
        "已启动任务",
    );
}

fn stop_selected(ui: &mut Ui) {
    let run_id = if ui.tab == Tab::Runs {
        ui.selected_run().map(|r| r.id.clone())
    } else {
        ui.selected_todo().and_then(|t| {
            let r = ui.latest_run_for(&t.id)?;
            if matches!(
                r.status.as_str(),
                "queued" | "running" | "waiting_input" | "waiting_plan" | "waiting_children"
            ) {
                Some(r.id.clone())
            } else {
                None
            }
        })
    };
    let Some(run_id) = run_id else {
        ui.toast("当前没有正在运行的运行");
        return;
    };
    run_action(ui, "stop", json!({ "runId": run_id }), "已停止运行");
}

fn open_approval(ui: &mut Ui) {
    if ui.overlay == Overlay::Approval {
        ui.overlay = Overlay::None;
        ui.approval = None;
        ui.need_redraw = true;
        return;
    }
    let appr = ui
        .selected_todo()
        .and_then(|t| ui.approvals_for_todo(t).into_iter().next().cloned())
        .or_else(|| ui.snap.approvals.first().cloned());
    match appr {
        Some(a) => {
            ui.approval = Some(a);
            ui.overlay = Overlay::Approval;
        }
        None => ui.toast("当前没有待审批"),
    }
    ui.need_redraw = true;
}

fn choose_approval(ui: &mut Ui, key: char) {
    let Some(a) = ui.approval.clone() else {
        return;
    };
    let opts = &a.options;
    let (allow, option_id) = if opts.is_empty() {
        match key {
            '1' => (false, None),
            '2' => (true, None),
            _ => return,
        }
    } else {
        let idx = match key.to_digit(10) {
            Some(d) if d >= 1 && (d as usize) <= opts.len() => (d as usize) - 1,
            _ => return,
        };
        let opt = &opts[idx];
        let allow = opt.kind.starts_with("allow")
            || opt.name.to_lowercase().contains("allow")
            || opt.name.contains("允许");
        (allow, Some(opt.id.clone()))
    };
    ui.overlay = Overlay::None;
    ui.approval = None;
    run_action(
        ui,
        "approval",
        json!({ "id": a.id, "allow": allow, "optionId": option_id }),
        "已处理审批",
    );
}

fn open_project_picker(ui: &mut Ui) {
    let active = ui.snap.active_project_id.clone();
    ui.overlay_items = ui
        .snap
        .projects
        .iter()
        .map(|p| {
            (
                p.id.clone(),
                format!(
                    "{} {}",
                    if Some(&p.id) == active.as_ref() {
                        "●"
                    } else {
                        "○"
                    },
                    p.name
                ),
            )
        })
        .collect();
    let idx = ui
        .snap
        .projects
        .iter()
        .position(|p| Some(&p.id) == active.as_ref())
        .unwrap_or(0);
    ui.overlay_index = idx.min(ui.overlay_items.len().saturating_sub(1));
    ui.overlay = Overlay::ProjectPicker;
    ui.need_redraw = true;
}

fn open_agent_picker(ui: &mut Ui) {
    if ui.selected_todo().is_none() {
        ui.toast("先选一个任务");
        return;
    }
    ui.overlay_items = ui
        .snap
        .agents
        .iter()
        .filter(|a| a.role != "supervisor")
        .map(|a| {
            let extra = [
                a.alias.clone(),
                a.cli.clone(),
                a.host_id.clone().unwrap_or_default(),
            ]
            .into_iter()
            .filter(|x| !x.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
            (a.id.clone(), format!("{}  {}", a.name, extra))
        })
        .collect();
    let current = ui.selected_todo().and_then(|t| t.agent_id.clone());
    ui.overlay_index = ui
        .snap
        .agents
        .iter()
        .position(|a| Some(&a.id) == current.as_ref())
        .unwrap_or(0)
        .min(ui.overlay_items.len().saturating_sub(1));
    ui.overlay = Overlay::AgentPicker;
    ui.need_redraw = true;
}

fn submit_new_bot(ui: &mut Ui) {
    let name = ui.overlay_input.trim().to_string();
    if name.is_empty() {
        ui.toast("先输入机器人名字");
        return;
    }
    if ui.busy {
        return;
    }
    ui.busy = true;
    match api_action(&ui.socket, "botSave", json!({ "name": name })) {
        Ok(result) => {
            ui.sel_bot = result
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            ui.toast("已创建机器人");
            ui.overlay = Overlay::None;
            ui.overlay_input.clear();
            let _ = refresh_silent(ui);
        }
        Err(e) => ui.toast(e),
    }
    ui.busy = false;
}

fn submit_picker(ui: &mut Ui) {
    let Some((id, label)) = ui.overlay_items.get(ui.overlay_index).cloned() else {
        ui.overlay = Overlay::None;
        return;
    };
    let kind = ui.overlay;
    ui.overlay = Overlay::None;
    ui.overlay_items.clear();
    ui.overlay_index = 0;
    match kind {
        Overlay::ProjectPicker => run_action(
            ui,
            "switchProject",
            json!({ "id": id }),
            &format!(
                "已切到项目 {}",
                label.split_once(' ').map(|x| x.1).unwrap_or(&label)
            ),
        ),
        Overlay::AgentPicker => {
            let Some(todo_id) = ui.sel_todo.clone() else {
                return;
            };
            run_action(
                ui,
                "assign",
                json!({ "id": todo_id, "agentId": id }),
                "已指派执行体",
            );
        }
        _ => {}
    }
}

fn confirm_todo_action(ui: &mut Ui, kind: Overlay) {
    let Some(t) = ui.selected_todo().cloned() else {
        return;
    };
    ui.overlay = Overlay::None;
    match kind {
        Overlay::ConfirmCancel => run_action(ui, "cancelTodo", json!({ "id": t.id }), "已取消任务"),
        Overlay::ConfirmDelete => run_action(ui, "removeTodo", json!({ "id": t.id }), "已删除任务"),
        _ => {}
    }
}

fn toggle_confirmed(ui: &mut Ui) {
    let Some(t) = ui.selected_todo().cloned() else {
        return;
    };
    if t.confirmed {
        run_action(ui, "unconfirm", json!({ "id": t.id }), "已撤销确认");
    } else {
        if t.status == "cancelled" {
            ui.toast("任务已取消");
            return;
        }
        run_action(ui, "confirm", json!({ "id": t.id }), "已确认完成");
    }
}

fn toggle_bot_paused(ui: &mut Ui) {
    let Some(b) = ui.selected_bot().cloned() else {
        ui.toast("先选一个机器人");
        return;
    };
    let next = if b.status == "paused" {
        "active"
    } else {
        "paused"
    };
    run_action(
        ui,
        "botStatus",
        json!({ "id": b.id, "status": next }),
        if next == "paused" {
            "已暂停机器人"
        } else {
            "已恢复机器人"
        },
    );
}

fn tick_selected_bot(ui: &mut Ui) {
    let Some(b) = ui.selected_bot().cloned() else {
        ui.toast("先选一个机器人");
        return;
    };
    run_action(
        ui,
        "botTick",
        json!({ "botId": b.id, "force": true }),
        "已跑一次决策",
    );
}

fn send_chat(ui: &mut Ui) {
    if ui.action_inflight {
        ui.toast("上一条消息还在发送中…");
        return;
    }
    let text = ui.chat_text.trim().to_string();
    if text.is_empty() {
        return;
    }
    if let Some(rest) = text.strip_prefix('/') {
        let mut parts = rest.splitn(2, char::is_whitespace);
        let name = parts.next().unwrap_or("").trim().to_string();
        let arg = parts.next().unwrap_or("").trim().to_string();
        if let Some(cmd) = ui.snap.plugin_commands.iter().find(|c| c.id == name).cloned() {
            ui.chat_text.clear();
            ui.chat_cursor = 0;
            ui.chat_hist_idx = None;
            ui.slash_idx = 0;
            if !ui.chat_active_key.is_empty() {
                ui.chat_drafts.remove(&ui.chat_active_key);
            }
            ui.chat_history.push(text.clone());
            if ui.chat_history.len() > 100 {
                ui.chat_history.remove(0);
            }
            let args = if arg.is_empty() { json!({}) } else { json!({ "text": arg }) };
            spawn_plugin_command(ui, &cmd.plugin_id, &cmd.id, args, "插件命令已执行", Some(&text));
            ui.need_redraw = true;
            return;
        }
    }
    let kind = if ui.chat_bot.is_some() {
        "botChat"
    } else if ui.selected_todo().is_some() {
        "send"
    } else {
        ui.toast("没有对话对象");
        return;
    };
    ui.chat_text.clear();
    ui.chat_cursor = 0;
    ui.chat_hist_idx = None;
    if !ui.chat_active_key.is_empty() {
        ui.chat_drafts.remove(&ui.chat_active_key);
    }
    ui.chat_history.push(text.clone());
    if ui.chat_history.len() > 100 {
        ui.chat_history.remove(0);
    }
    ui.pending_chat = Some((kind.to_string(), text.clone()));
    ui.need_redraw = true;
    if let Some(bot_id) = ui.chat_bot.clone() {
        let thread_id = ui.bot_threads(&bot_id).last().map(|t| t.id.clone());
        let mut payload = serde_json::Map::new();
        payload.insert("botId".into(), json!(bot_id));
        payload.insert("text".into(), json!(text));
        if let Some(tid) = thread_id {
            payload.insert("threadId".into(), json!(tid));
        }
        spawn_action(ui, "botChat", Value::Object(payload), "已发送给助手");
        return;
    }
    let Some(t) = ui.selected_todo().cloned() else {
        ui.toast("没有对话对象");
        return;
    };
    let thread_id = ui.todo_thread(&t).map(|x| x.id.clone());
    let mut payload = serde_json::Map::new();
    if let Some(tid) = thread_id {
        payload.insert("threadId".into(), json!(tid));
    }
    payload.insert("text".into(), json!(text));
    if let Some(aid) = t.agent_id.clone() {
        payload.insert("agentId".into(), json!(aid));
    }
    if let Some(pid) = t.project_id.clone() {
        payload.insert("projectId".into(), json!(pid));
    }
    spawn_action(ui, "send", Value::Object(payload), "已发送");
}

fn submit_feishu_setup(ui: &mut Ui) {
    let text = ui.overlay_input.trim().to_string();
    if text.is_empty() {
        ui.toast("先粘贴 App ID + App Secret");
        return;
    }
    if ui.busy {
        return;
    }
    ui.busy = true;
    match api_action(&ui.socket, "imFeishuSetup", json!({ "text": text })) {
        Ok(result) => {
            let bot_name = result
                .get("botName")
                .and_then(|v| v.as_str())
                .unwrap_or("飞书助手");
            let warning = result.get("warning").and_then(|v| v.as_str()).unwrap_or("");
            let msg = if warning.is_empty() {
                format!("飞书助手「{bot_name}」已配置")
            } else {
                format!("已创建「{bot_name}」；{warning}")
            };
            ui.toast(msg);
            ui.overlay = Overlay::None;
            ui.overlay_input.clear();
            let _ = refresh_silent(ui);
        }
        Err(e) => ui.toast(e),
    }
    ui.busy = false;
}

fn submit_new_task(ui: &mut Ui) {
    let title = ui.overlay_input.trim().to_string();
    if title.is_empty() {
        ui.toast("先输入任务标题");
        return;
    }
    if ui.busy {
        return;
    }
    ui.busy = true;
    match api_action(&ui.socket, "createTodo", json!({ "title": title })) {
        Ok(result) => {
            ui.sel_todo = result
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            ui.toast("已创建任务");
            ui.overlay = Overlay::None;
            ui.overlay_input.clear();
            let _ = refresh_silent(ui);
        }
        Err(e) => ui.toast(e),
    }
    ui.busy = false;
}

fn move_sel(ui: &mut Ui, delta: i32) {
    match ui.tab {
        Tab::Tasks => {
            let ids: Vec<String> = ui
                .visible_todos()
                .into_iter()
                .map(|t| t.id.clone())
                .collect();
            if ids.is_empty() {
                return;
            }
            let idx = ui
                .sel_todo
                .as_ref()
                .and_then(|id| ids.iter().position(|x| x == id))
                .unwrap_or(0) as i32;
            let next = (idx + delta).clamp(0, ids.len() as i32 - 1) as usize;
            ui.sel_todo = Some(ids[next].clone());
        }
        Tab::Runs => {
            let ids: Vec<String> = ui
                .visible_runs()
                .into_iter()
                .map(|r| r.id.clone())
                .collect();
            if ids.is_empty() {
                return;
            }
            let idx = ui
                .sel_run
                .as_ref()
                .and_then(|id| ids.iter().position(|x| x == id))
                .unwrap_or(0) as i32;
            let next = (idx + delta).clamp(0, ids.len() as i32 - 1) as usize;
            ui.sel_run = Some(ids[next].clone());
        }
        Tab::Bots => {
            let ids: Vec<String> = ui
                .visible_bots()
                .into_iter()
                .map(|b| b.id.clone())
                .collect();
            if ids.is_empty() {
                return;
            }
            let idx = ui
                .sel_bot
                .as_ref()
                .and_then(|id| ids.iter().position(|x| x == id))
                .unwrap_or(0) as i32;
            let next = (idx + delta).clamp(0, ids.len() as i32 - 1) as usize;
            ui.sel_bot = Some(ids[next].clone());
        }
        Tab::Chat => {
            ui.chat_scroll = (ui.chat_scroll as i32 - delta).max(0) as usize;
        }
        Tab::Preview => {
            ui.preview_scroll = (ui.preview_scroll as i32 + delta).max(0) as usize;
        }
        Tab::Wiki => {
            let q = ui.filter.trim().to_lowercase();
            let n = ui.wiki_rows.iter().filter(|r| q.is_empty() || format!("{} {} {} {}", r.title, r.kind, r.status, r.uri).to_lowercase().contains(&q)).count();
            if n > 0 {
                ui.wiki_idx = (ui.wiki_idx as i32 + delta).clamp(0, n as i32 - 1) as usize;
            }
        }
        Tab::Knowledge => {
            let n = if ui.knowledge_mode == "search" {
                ui.knowledge_hits.len()
            } else if ui.knowledge_mode == "answer" {
                ui.knowledge_citations.len()
            } else {
                let q = ui.filter.trim().to_lowercase();
                ui.knowledge_rows.iter().filter(|r| q.is_empty() || format!("{} {} {} {}", r.title, r.status, r.engine, r.uri).to_lowercase().contains(&q)).count()
            };
            if n > 0 {
                ui.knowledge_idx = (ui.knowledge_idx as i32 + delta).clamp(0, n as i32 - 1) as usize;
            }
        }
        Tab::Feishu => {}
    }
    ui.need_redraw = true;
}

fn switch_tab(ui: &mut Ui, delta: i32) {
    let tabs = [
        Tab::Tasks,
        Tab::Runs,
        Tab::Bots,
        Tab::Feishu,
        Tab::Chat,
        Tab::Wiki,
        Tab::Knowledge,
        Tab::Preview,
    ];
    if ui.tab == Tab::Chat {
        save_chat_draft(ui);
    }
    let idx = tabs.iter().position(|t| *t == ui.tab).unwrap_or(0) as i32;
    let next = ((idx + delta) % tabs.len() as i32 + tabs.len() as i32) % tabs.len() as i32;
    ui.tab = tabs[next as usize];
    ui.overlay = Overlay::None;
    ui.input_mode = InputMode::None;
    ui.filter.clear();
    if ui.tab == Tab::Chat {
        restore_chat_draft(ui);
    }
    if ui.tab == Tab::Wiki {
        refresh_wiki(ui);
    }
    if ui.tab == Tab::Knowledge {
        refresh_knowledge(ui);
    }
    ui.need_redraw = true;
}

fn handle_key(ui: &mut Ui, code: KeyCode, mods: KeyModifiers) {
    if mods.contains(KeyModifiers::CONTROL) && code == KeyCode::Char('c') {
        exit_clean();
    }
    if ui.overlay == Overlay::Help {
        if matches!(code, KeyCode::Esc) || code == KeyCode::Char('?') {
            ui.overlay = Overlay::None;
            ui.need_redraw = true;
        }
        return;
    }
    if ui.overlay == Overlay::Approval {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.approval = None;
                ui.need_redraw = true;
            }
            KeyCode::Char(c) if c.is_ascii_digit() => choose_approval(ui, c),
            KeyCode::Enter => choose_approval(ui, '1'),
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::FeishuSetup {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.overlay_input.clear();
                ui.need_redraw = true;
            }
            KeyCode::Enter => submit_feishu_setup(ui),
            KeyCode::Backspace => {
                ui.overlay_input.pop();
                ui.need_redraw = true;
            }
            KeyCode::Char(c) => {
                ui.overlay_input.push(c);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::PluginActions {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.need_redraw = true;
            }
            KeyCode::Char('j') | KeyCode::Down => {
                if !ui.plugin_actions.is_empty() {
                    ui.overlay_index = (ui.overlay_index + 1) % ui.plugin_actions.len();
                    ui.need_redraw = true;
                }
            }
            KeyCode::Char('k') | KeyCode::Up => {
                if !ui.plugin_actions.is_empty() {
                    let n = ui.plugin_actions.len();
                    ui.overlay_index = (ui.overlay_index + n - 1) % n;
                    ui.need_redraw = true;
                }
            }
            KeyCode::Enter => {
                let ctx = ui.plugin_actions.get(ui.overlay_index).cloned();
                ui.overlay = Overlay::None;
                if let Some(ctx) = ctx {
                    run_plugin_action(ui, ctx, false);
                }
                ui.need_redraw = true;
            }
            KeyCode::Char(c) if c.is_ascii_digit() => {
                let idx = c.to_digit(10).unwrap_or(0) as usize;
                if idx >= 1 && idx <= ui.plugin_actions.len() {
                    let ctx = ui.plugin_actions.get(idx - 1).cloned();
                    ui.overlay = Overlay::None;
                    if let Some(ctx) = ctx {
                        run_plugin_action(ui, ctx, false);
                    }
                    ui.need_redraw = true;
                }
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::PluginInput {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.overlay_input.clear();
                ui.pending_action = None;
                ui.pending_confirm = false;
                ui.need_redraw = true;
            }
            KeyCode::Enter => confirm_plugin_input(ui),
            KeyCode::Backspace => {
                ui.overlay_input.pop();
                ui.need_redraw = true;
            }
            KeyCode::Char(c) => {
                ui.overlay_input.push(c);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::KnowledgeInput {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.overlay_input.clear();
                ui.need_redraw = true;
            }
            KeyCode::Enter => submit_knowledge_input(ui),
            KeyCode::Backspace => {
                ui.overlay_input.pop();
                ui.need_redraw = true;
            }
            KeyCode::Char(c) => {
                ui.overlay_input.push(c);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::PreviewOpen {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.overlay_input.clear();
                ui.need_redraw = true;
            }
            KeyCode::Enter => {
                let target = ui.overlay_input.trim().to_string();
                ui.overlay = Overlay::None;
                ui.overlay_input.clear();
                request_preview(ui, target);
            }
            KeyCode::Backspace => {
                ui.overlay_input.pop();
                ui.need_redraw = true;
            }
            KeyCode::Char(c) => {
                ui.overlay_input.push(c);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::NewTask {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.overlay_input.clear();
                ui.need_redraw = true;
            }
            KeyCode::Enter => submit_new_task(ui),
            KeyCode::Backspace => {
                ui.overlay_input.pop();
                ui.need_redraw = true;
            }
            KeyCode::Char(c) => {
                ui.overlay_input.push(c);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::NewBot {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.overlay_input.clear();
                ui.need_redraw = true;
            }
            KeyCode::Enter => submit_new_bot(ui),
            KeyCode::Backspace => {
                ui.overlay_input.pop();
                ui.need_redraw = true;
            }
            KeyCode::Char(c) => {
                ui.overlay_input.push(c);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::ProjectPicker || ui.overlay == Overlay::AgentPicker {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.overlay_items.clear();
                ui.need_redraw = true;
            }
            KeyCode::Enter => submit_picker(ui),
            KeyCode::Char('j') | KeyCode::Down => {
                if !ui.overlay_items.is_empty() {
                    ui.overlay_index = (ui.overlay_index + 1).min(ui.overlay_items.len() - 1);
                    ui.need_redraw = true;
                }
            }
            KeyCode::Char('k') | KeyCode::Up => {
                ui.overlay_index = ui.overlay_index.saturating_sub(1);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.overlay == Overlay::ConfirmCancel || ui.overlay == Overlay::ConfirmDelete {
        match code {
            KeyCode::Esc => {
                ui.overlay = Overlay::None;
                ui.need_redraw = true;
            }
            KeyCode::Enter => confirm_todo_action(ui, ui.overlay),
            _ => {}
        }
        return;
    }
    if ui.input_mode == InputMode::Search {
        match code {
            KeyCode::Esc => {
                ui.filter.clear();
                ui.input_mode = InputMode::None;
                ui.need_redraw = true;
            }
            KeyCode::Enter => {
                ui.input_mode = InputMode::None;
                ui.need_redraw = true;
            }
            KeyCode::Backspace => {
                ui.filter.pop();
                ui.need_redraw = true;
            }
            KeyCode::Char(c) => {
                ui.filter.push(c);
                ui.need_redraw = true;
            }
            _ => {}
        }
        return;
    }
    if ui.input_mode == InputMode::Chat {
        if mods.contains(KeyModifiers::CONTROL)
            && matches!(code, KeyCode::Char('i') | KeyCode::Char('I'))
        {
            if ui.plugin_actions.is_empty() {
                ui.toast("当前对话没有插件操作");
            } else {
                ui.input_mode = InputMode::None;
                ui.overlay = Overlay::PluginActions;
                ui.overlay_index = 0;
                ui.need_redraw = true;
            }
            return;
        }
        let slash = slash_matches(ui);
        if !slash.is_empty() {
            match code {
                KeyCode::Up => {
                    let n = slash.len();
                    ui.slash_idx = if ui.slash_idx == 0 { n - 1 } else { ui.slash_idx - 1 };
                    ui.need_redraw = true;
                    return;
                }
                KeyCode::Down => {
                    ui.slash_idx = (ui.slash_idx + 1) % slash.len();
                    ui.need_redraw = true;
                    return;
                }
                KeyCode::Tab => {
                    let cmd = slash[ui.slash_idx.min(slash.len() - 1)].clone();
                    ui.chat_text = format!("/{} ", cmd.id);
                    ui.chat_cursor = char_count(&ui.chat_text);
                    ui.slash_idx = 0;
                    ui.need_redraw = true;
                    return;
                }
                KeyCode::Enter => {
                    let cmd = slash[ui.slash_idx.min(slash.len() - 1)].clone();
                    let echo = format!("/{}", cmd.id);
                    ui.chat_text.clear();
                    ui.chat_cursor = 0;
                    ui.slash_idx = 0;
                    ui.chat_history.push(echo.clone());
                    if ui.chat_history.len() > 100 {
                        ui.chat_history.remove(0);
                    }
                    spawn_plugin_command(ui, &cmd.plugin_id, &cmd.id, json!({}), "插件命令已执行", Some(&echo));
                    ui.need_redraw = true;
                    return;
                }
                _ => {}
            }
        }
        match code {
            KeyCode::Esc => {
                ui.input_mode = InputMode::None;
                ui.need_redraw = true;
            }
            KeyCode::Enter if mods.contains(KeyModifiers::SHIFT) => chat_insert(ui, '\n'),
            KeyCode::Enter => send_chat(ui),
            KeyCode::Backspace => chat_backspace(ui),
            KeyCode::Delete => chat_delete(ui),
            KeyCode::Left => {
                ui.chat_cursor = ui.chat_cursor.saturating_sub(1);
                ui.need_redraw = true;
            }
            KeyCode::Right => {
                ui.chat_cursor = (ui.chat_cursor + 1).min(char_count(&ui.chat_text));
                ui.need_redraw = true;
            }
            KeyCode::Home => {
                ui.chat_cursor = 0;
                ui.need_redraw = true;
            }
            KeyCode::End => {
                ui.chat_cursor = char_count(&ui.chat_text);
                ui.need_redraw = true;
            }
            KeyCode::Up => chat_history_step(ui, -1),
            KeyCode::Down => chat_history_step(ui, 1),
            KeyCode::PageUp => {
                ui.chat_scroll += 10;
                ui.need_redraw = true;
            }
            KeyCode::PageDown => {
                ui.chat_scroll = ui.chat_scroll.saturating_sub(10);
                ui.need_redraw = true;
            }
            KeyCode::Tab => { /* 保留 */ }
            KeyCode::Char(c) => {
                chat_insert(ui, c);
                ui.slash_idx = 0;
            }
            _ => {}
        }
        return;
    }
    match code {
        KeyCode::Char('q') => detach_or_quit(ui),
        KeyCode::Char('?') => {
            ui.overlay = Overlay::Help;
            ui.need_redraw = true;
        }
        KeyCode::Tab => switch_tab(ui, 1),
        KeyCode::BackTab => switch_tab(ui, -1),
        KeyCode::Char('j') | KeyCode::Down => move_sel(ui, 1),
        KeyCode::Char('k') | KeyCode::Up => move_sel(ui, -1),
        KeyCode::PageUp if ui.tab == Tab::Chat => {
            ui.chat_scroll += 10;
            ui.need_redraw = true;
        }
        KeyCode::PageDown if ui.tab == Tab::Chat => {
            ui.chat_scroll = ui.chat_scroll.saturating_sub(10);
            ui.need_redraw = true;
        }
        KeyCode::Home if ui.tab == Tab::Chat => {
            ui.chat_scroll = usize::MAX / 2;
            ui.need_redraw = true;
        }
        KeyCode::End if ui.tab == Tab::Chat => {
            ui.chat_scroll = 0;
            ui.need_redraw = true;
        }
        KeyCode::PageUp if ui.tab == Tab::Preview => {
            ui.preview_scroll = ui.preview_scroll.saturating_sub(10);
            ui.need_redraw = true;
        }
        KeyCode::PageDown if ui.tab == Tab::Preview => {
            ui.preview_scroll += 10;
            ui.need_redraw = true;
        }
        KeyCode::Home if ui.tab == Tab::Preview => {
            ui.preview_scroll = 0;
            ui.need_redraw = true;
        }
        KeyCode::End if ui.tab == Tab::Preview => {
            ui.preview_scroll = usize::MAX / 2;
            ui.need_redraw = true;
        }
        KeyCode::Enter if ui.tab == Tab::Wiki => {
            open_wiki_selected(ui);
        }
        KeyCode::Enter if ui.tab == Tab::Knowledge => {
            if ui.knowledge_mode == "search" {
                if let Some(hit) = ui.knowledge_hits.get(ui.knowledge_idx).cloned() {
                    open_knowledge_hit(ui, &hit);
                } else {
                    ui.toast("没有命中项");
                }
            } else if ui.knowledge_mode == "answer" {
                if let Some(c) = ui.knowledge_citations.get(ui.knowledge_idx).cloned() {
                    open_knowledge_citation(ui, &c);
                } else {
                    ui.toast("没有引用可跳转");
                }
            } else {
                open_knowledge_selected(ui);
            }
        }
        KeyCode::Esc if ui.tab == Tab::Knowledge && ui.knowledge_mode != "docs" => {
            ui.knowledge_mode = "docs".into();
            ui.knowledge_idx = 0;
            ui.filter.clear();
            ui.need_redraw = true;
        }
        KeyCode::Char('s') if ui.tab == Tab::Knowledge => start_knowledge_input(ui, "search", "搜索知识库"),
        KeyCode::Char('a') if ui.tab == Tab::Knowledge => start_knowledge_input(ui, "ask", "向知识库提问"),
        KeyCode::Char('i') if ui.tab == Tab::Knowledge => start_knowledge_input(ui, "file", "导入本地文件（路径）"),
        KeyCode::Char('u') if ui.tab == Tab::Knowledge => start_knowledge_input(ui, "url", "导入网页 URL"),
        KeyCode::Char('/') => {
            ui.input_mode = InputMode::Search;
            ui.filter.clear();
            ui.need_redraw = true;
        }
        KeyCode::Char('i') if ui.tab == Tab::Chat => {
            if ui.plugin_actions.is_empty() {
                ui.toast("当前对话没有插件操作；按 m 进入输入，输入 / 查看插件命令");
            } else {
                ui.overlay = Overlay::PluginActions;
                ui.overlay_index = 0;
                ui.need_redraw = true;
            }
        }
        KeyCode::Char('[') => {
            ui.left = !ui.left;
            ui.need_redraw = true;
        }
        KeyCode::Char(']') => {
            ui.right = !ui.right;
            ui.need_redraw = true;
        }
        KeyCode::Char('a') if ui.tab == Tab::Wiki => {
            if let Some(row) = wiki_selected(ui) {
                if row.kind == "suggestion" {
                    match plugin_invoke(ui, "wiki.suggestionResolve", json!({ "id": row.id, "decision": "accept" })) {
                        Ok(_) => {
                            ui.toast(format!("已接受建议：{}", row.title));
                            refresh_wiki(ui);
                        }
                        Err(e) => ui.toast(format!("接受失败：{e}")),
                    }
                } else {
                    ui.toast("只有待审建议可以接受 / 拒绝");
                }
            } else {
                ui.toast("先选一条建议");
            }
        }
        KeyCode::Char('x') if ui.tab == Tab::Wiki => {
            if let Some(row) = wiki_selected(ui) {
                if row.kind == "suggestion" {
                    match plugin_invoke(ui, "wiki.suggestionResolve", json!({ "id": row.id, "decision": "reject", "feedback": "rejected from TUI" })) {
                        Ok(_) => {
                            ui.toast(format!("已拒绝建议：{}", row.title));
                            refresh_wiki(ui);
                        }
                        Err(e) => ui.toast(format!("拒绝失败：{e}")),
                    }
                } else {
                    ui.toast("只有待审建议可以接受 / 拒绝");
                }
            } else {
                ui.toast("先选一条建议");
            }
        }
        KeyCode::Char('r') if ui.tab == Tab::Wiki => refresh_wiki(ui),
        KeyCode::Char('r') if ui.tab == Tab::Knowledge => refresh_knowledge(ui),
        KeyCode::Char('R') if ui.tab == Tab::Knowledge => {
            if let Some(row) = knowledge_selected(ui) {
                match api_action(&ui.socket, "appAction", json!({ "name": "knowledgeReparse", "args": { "id": row.id } })) {
                    Ok(res) => {
                        ui.toast(format!("已重新解析：{}（{} 页）", row.title, res.get("pages").or_else(|| res.get("pageCount")).and_then(|v| v.as_i64()).unwrap_or(0)));
                        refresh_knowledge(ui);
                    }
                    Err(e) => ui.toast(format!("重新解析失败：{e}")),
                }
            } else {
                ui.toast("先选一份资料");
            }
        }
        KeyCode::Char('a') => open_approval(ui),
        KeyCode::Char('s') => stop_selected(ui),
        KeyCode::Char('r') if matches!(ui.tab, Tab::Tasks | Tab::Runs | Tab::Bots) => start_selected(ui),
        KeyCode::Char('n') if ui.tab == Tab::Tasks => {
            ui.overlay = Overlay::NewTask;
            ui.overlay_input.clear();
            ui.need_redraw = true;
        }
        KeyCode::Char('n') if ui.tab == Tab::Bots => {
            ui.overlay = Overlay::NewBot;
            ui.overlay_input.clear();
            ui.need_redraw = true;
        }
        KeyCode::Char('p') => open_project_picker(ui),
        KeyCode::Char('e') if ui.tab == Tab::Tasks => open_agent_picker(ui),
        KeyCode::Char('d') if ui.tab == Tab::Tasks => toggle_confirmed(ui),
        KeyCode::Char('x') if ui.tab == Tab::Tasks => {
            if ui.selected_todo().is_some() {
                ui.overlay = Overlay::ConfirmCancel;
                ui.need_redraw = true;
            }
        }
        KeyCode::Char('X') if ui.tab == Tab::Tasks => {
            if ui.selected_todo().is_some() {
                ui.overlay = Overlay::ConfirmDelete;
                ui.need_redraw = true;
            }
        }
        KeyCode::Char('x') if ui.tab == Tab::Tasks && mods.contains(KeyModifiers::SHIFT) => {
            if ui.selected_todo().is_some() {
                ui.overlay = Overlay::ConfirmDelete;
                ui.need_redraw = true;
            }
        }
        KeyCode::Char('b') if ui.tab == Tab::Bots => toggle_bot_paused(ui),
        KeyCode::Char('t') if ui.tab == Tab::Bots => tick_selected_bot(ui),
        KeyCode::Char('c') if ui.tab == Tab::Feishu => {
            ui.overlay = Overlay::FeishuSetup;
            ui.overlay_input.clear();
            ui.need_redraw = true;
        }
        KeyCode::Char('c') if ui.tab == Tab::Chat => {
            if ui.last_agent_text.is_empty() {
                ui.toast("还没有可复制的回复");
            } else {
                let text = ui.last_agent_text.clone();
                run_action(
                    ui,
                    "copyText",
                    json!({ "text": text }),
                    "已复制最后一条回复",
                );
            }
        }
        KeyCode::Char('o') => {
            if ui.tab == Tab::Chat {
                match current_chat_link(ui) {
                    Some(url) => {
                        if url.starts_with("http://") || url.starts_with("https://") {
                            run_action(ui, "openUrl", json!({ "url": url }), "已在浏览器打开链接")
                        } else {
                            run_action(ui, "openPath", json!({ "path": url }), "已打开文件 / 目录")
                        }
                    }
                    None => ui.toast("对话里没有链接"),
                }
            } else if ui.tab == Tab::Preview {
                ui.overlay = Overlay::PreviewOpen;
                ui.overlay_input.clear();
                ui.need_redraw = true;
            } else if ui.tab == Tab::Tasks {
                let cwd = ui
                    .selected_todo()
                    .and_then(|t| {
                        let t_id = t.id.clone();
                        ui.latest_run_for(&t_id).map(|r| r.cwd.clone())
                    })
                    .unwrap_or_default();
                if !cwd.is_empty() {
                    ui.preview_target = cwd.clone();
                    ui.overlay = Overlay::PreviewOpen;
                    ui.overlay_input = cwd;
                    ui.need_redraw = true;
                    return;
                }
            }
        }
        KeyCode::Char('O') if ui.tab == Tab::Chat => {
            if ui.chat_links.is_empty() {
                ui.toast("对话里没有链接");
            } else {
                ui.link_idx = (ui.link_idx + 1) % ui.chat_links.len();
                ui.toast(format!(
                    "链接 {}/{}: {}",
                    ui.link_idx + 1,
                    ui.chat_links.len(),
                    ui.chat_links[ui.link_idx]
                ));
                ui.need_redraw = true;
            }
        }
        KeyCode::Char('v') if ui.tab == Tab::Chat => match current_chat_link(ui) {
            Some(url) => request_preview(ui, url),
            None => ui.toast("对话里没有链接"),
        },
        KeyCode::Char('r') if ui.tab == Tab::Preview => {
            if ui.preview_kind == "wiki" || ui.preview_kind == "wiki-source" || ui.preview_kind == "wiki-suggestion" || ui.preview_kind == "document" || ui.preview_kind == "document-page" {
                let back = if ui.preview_kind == "document" || ui.preview_kind == "document-page" { Tab::Knowledge } else { Tab::Wiki };
                ui.tab = back;
                if back == Tab::Wiki { refresh_wiki(ui); } else { refresh_knowledge(ui); }
            } else if !ui.preview_target.is_empty() {
                let target = ui.preview_target.clone();
                request_preview(ui, target);
            } else {
                ui.overlay = Overlay::PreviewOpen;
                ui.overlay_input.clear();
                ui.need_redraw = true;
            }
        }
        KeyCode::Char('g') if ui.tab == Tab::Preview => {
            ui.preview_scroll = 0;
            ui.need_redraw = true;
        }
        KeyCode::Char('G') if ui.tab == Tab::Preview => {
            ui.preview_scroll = usize::MAX / 2;
            ui.need_redraw = true;
        }
        KeyCode::Char('b') if ui.tab == Tab::Preview => {
            if matches!(ui.preview_kind.as_str(), "wiki" | "wiki-source" | "wiki-suggestion" | "document" | "document-page") {
                ui.toast("这是插件数据预览；按 r 回列表再选择");
            } else {
                let target = ui.preview_target.clone();
                if target.is_empty() {
                    ui.toast("先按 o 打开一个预览目标");
                } else if ui.preview_kind == "url" {
                    run_action(ui, "openUrl", json!({ "url": target }), "已在浏览器打开");
                } else {
                    run_action(
                        ui,
                        "openPath",
                        json!({ "path": target }),
                        "已用系统默认应用打开",
                    );
                }
            }
        }
        KeyCode::Char('m') => {
            if ui.tab == Tab::Feishu {
                if let Some(a) = ui.snap.im.assistant.clone() {
                    save_chat_draft(ui);
                    ui.chat_bot = Some(a.id);
                    ui.tab = Tab::Chat;
                    ui.input_mode = InputMode::Chat;
                    restore_chat_draft(ui);
                    ui.need_redraw = true;
                } else {
                    ui.toast("还没有飞书助手：按 c 配置");
                }
            } else if ui.tab == Tab::Bots {
                if let Some(bot_id) = ui.selected_bot().map(|b| b.id.clone()) {
                    save_chat_draft(ui);
                    ui.chat_bot = Some(bot_id);
                    ui.tab = Tab::Chat;
                    ui.input_mode = InputMode::Chat;
                    restore_chat_draft(ui);
                    ui.need_redraw = true;
                } else {
                    ui.toast("先选一个机器人");
                }
            } else if ui.tab == Tab::Chat {
                ui.input_mode = InputMode::Chat;
                ui.need_redraw = true;
            } else if ui.selected_todo().is_none() {
                ui.toast("先选一个任务");
            } else {
                save_chat_draft(ui);
                ui.chat_bot = None;
                ui.tab = Tab::Chat;
                ui.input_mode = InputMode::Chat;
                restore_chat_draft(ui);
                ui.need_redraw = true;
            }
        }
        KeyCode::Esc => {
            ui.filter.clear();
            ui.need_redraw = true;
        }
        _ => {}
    }
}

fn handle_paste(ui: &mut Ui, text: String) {
    let clean = text
        .replace("\r\n", " ")
        .replace('\r', " ")
        .replace('\n', " ");
    if ui.overlay == Overlay::FeishuSetup
        || ui.overlay == Overlay::NewTask
        || ui.overlay == Overlay::NewBot
        || ui.overlay == Overlay::PreviewOpen
        || ui.overlay == Overlay::PluginInput
        || ui.overlay == Overlay::KnowledgeInput
    {
        ui.overlay_input.push_str(clean.trim());
        ui.need_redraw = true;
        return;
    }
    if ui.input_mode == InputMode::Search {
        ui.filter.push_str(&clean);
        ui.need_redraw = true;
        return;
    }
    if ui.input_mode == InputMode::Chat {
        let multiline = text.replace("\r\n", "\n").replace('\r', "\n");
        chat_insert_str(ui, &multiline);
    }
}

// ────────────────────────────── 终端生命周期 ──────────────────────────────

fn exit_clean() -> ! {
    let _ = terminal::disable_raw_mode();
    let _ = execute!(
        std::io::stdout(),
        DisableBracketedPaste,
        LeaveAlternateScreen,
        crossterm::cursor::Show
    );
    std::process::exit(0);
}

fn detach_or_quit(ui: &Ui) {
    if env::var("TMUX").is_ok() {
        // 只断客户端；本进程继续留在 tmux pane 里（保持 alt-screen/raw 状态），下次 attach 接着画
        let _ = Command::new("tmux")
            .arg("detach-client")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        return;
    }
    let _ = terminal::disable_raw_mode();
    let _ = execute!(
        std::io::stdout(),
        DisableBracketedPaste,
        LeaveAlternateScreen,
        crossterm::cursor::Show
    );
    let _ = std::io::stdout().flush();
    if !ui.tmux_available {
        eprintln!("{} 已退出；没有 tmux，会话已结束", RUST_LOG_PREFIX);
    }
    std::process::exit(0);
}

fn main() {
    let raw: Vec<String> = env::args().skip(1).collect();
    let args = parse_args(&raw);
    if args.help {
        print_help();
        return;
    }
    if args.kill {
        let status = Command::new("tmux")
            .arg("kill-session")
            .arg("-t")
            .arg(&args.session)
            .status();
        std::process::exit(status.ok().and_then(|s| s.code()).unwrap_or(0));
    }
    let mut tmux_available = true;
    wrap_tmux(&args, &mut tmux_available);
    let socket = socket_path(&args);
    if let Err(e) = ensure_core(&socket) {
        eprintln!("{} {e}", RUST_LOG_PREFIX);
        std::process::exit(1);
    }
    if let Err(e) = terminal::enable_raw_mode() {
        eprintln!("{} 需要交互式终端：{e}", RUST_LOG_PREFIX);
        std::process::exit(1);
    }
    let mut stdout = std::io::stdout();
    let _ = execute!(
        stdout,
        EnterAlternateScreen,
        EnableBracketedPaste,
        crossterm::cursor::Hide
    );
    let backend = CrosstermBackend::new(stdout);
    let mut term = match Terminal::new(backend) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("{} 初始化终端失败：{e}", RUST_LOG_PREFIX);
            exit_clean();
        }
    };
    let _ = term.clear();
    let (tx, rx) = mpsc::channel::<WorkerMsg>();
    let mut ui = Ui::new(
        socket,
        args.session.clone(),
        env::var("TMUX").is_ok(),
        tmux_available,
        tx,
    );
    ui.refresh();
    let mut last_spin = Instant::now();
    loop {
        while let Ok(msg) = rx.try_recv() {
            handle_worker_msg(&mut ui, msg);
        }
        if ui.need_redraw || ui.toast_at.elapsed() < Duration::from_millis(2300) {
            let _ = term.draw(|f| draw(f, &mut ui));
            ui.need_redraw = false;
        }
        if last_spin.elapsed() >= Duration::from_millis(400) {
            last_spin = Instant::now();
            ui.spin = ui.spin.wrapping_add(1);
            ui.need_redraw = true;
        }
        if ui.last_refresh.elapsed() >= Duration::from_millis(400) {
            request_refresh(&mut ui);
        }
        match event::poll(Duration::from_millis(60)) {
            Ok(true) => match event::read() {
                Ok(Event::Key(k)) if k.kind == KeyEventKind::Press => {
                    handle_key(&mut ui, k.code, k.modifiers);
                    ui.need_redraw = true;
                }
                Ok(Event::Paste(text)) => handle_paste(&mut ui, text),
                Ok(Event::Resize(_, _)) => ui.need_redraw = true,
                _ => {}
            },
            Ok(false) => {}
            Err(_) => {
                exit_clean();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_args_and_session_sanitizes() {
        let a = parse_args(&["--session".into(), "my work/1".into(), "--no-tmux".into()]);
        assert_eq!(a.session, "my-work-1");
        assert!(a.no_tmux);
        assert!(parse_args(&["--in-tmux".into(), "--socket".into(), "/tmp/x.sock".into()]).in_tmux);
    }

    #[test]
    fn parses_http_json_response() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}";
        let (status, data) = parse_http_response(raw).unwrap();
        assert_eq!(status, 200);
        assert_eq!(data["ok"], true);
    }

    #[test]
    fn hides_runtime_noise_in_chat() {
        let mut m = Message {
            id: "m1".into(),
            role: "system".into(),
            kind: "system".into(),
            content: "run r1 started · pi".into(),
            ..Default::default()
        };
        assert!(!tui_visible_message(&m));
        m.content = "run 结束 · end_turn".into();
        assert!(!tui_visible_message(&m));
        m.content = "自动批准 3 次（审批策略：allow）".into();
        assert!(!tui_visible_message(&m));
        m.content = "run r1 已中断，可续跑".into();
        assert!(tui_visible_message(&m));
        m.role = "agent".into();
        m.kind = "text".into();
        m.content = "".into();
        assert!(!tui_visible_message(&m));
        m.role = "tool".into();
        m.kind = "tool".into();
        m.meta = Some(MessageMeta {
            title: "read".into(),
            status: "running".into(),
            ..Default::default()
        });
        assert!(tui_visible_message(&m));
    }

    #[test]
    fn wraps_and_truncates_wide_text() {
        assert_eq!(trunc("abcdef", 4), "abc…");
        let w = wrap("a\nbbb", 10);
        assert_eq!(w, vec!["a".to_string(), "bbb".to_string()]);
    }
}
