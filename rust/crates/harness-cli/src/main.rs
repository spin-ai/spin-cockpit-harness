//! `harness`：终端 / ACP agent 的窄回调 CLI（Rust 客户端）。
//!
//! - 和 Node 回退脚本 / MCP bridge 共用 `electron/agent-commands.mjs` 的命令协议；
//! - 只做 HTTP + token（loopback，无 TLS 依赖）；权限、归属、脱敏全在主进程；
//! - 不探索全量动作面：只有 whoami / note / report / ask / say / inbox。

use std::env;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::process;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const COMMANDS: &[&str] = &["whoami", "note", "report", "ask", "say", "inbox"];
const VALUE_FLAGS: &[(&str, &str)] = &[
    ("--text", "text"),
    ("--text-file", "textFile"),
    ("--timeout", "timeout"),
    ("--to", "to"),
    ("--limit", "limit"),
];

#[derive(Debug, Default, PartialEq)]
struct Parsed {
    command: String,
    text: String,
    text_file: String,
    timeout: String,
    to: String,
    limit: String,
    json: bool,
}

fn allowed_flags(command: &str) -> Option<&'static [&'static str]> {
    match command {
        "whoami" => Some(&[]),
        "note" | "report" => Some(&["text", "textFile"]),
        "ask" => Some(&["text", "textFile", "timeout"]),
        "say" => Some(&["text", "textFile", "to"]),
        "inbox" => Some(&["limit"]),
        _ => None,
    }
}

fn parse_args(args: &[String]) -> Result<Parsed, String> {
    let command = args.first().cloned().unwrap_or_default();
    let allowed = match allowed_flags(&command) {
        Some(flags) => flags,
        None => {
            return Err(format!(
                "用法：harness {} [--text \"...\"] [--text-file path]",
                COMMANDS.join(" | ")
            ))
        }
    };
    let mut out = Parsed { command: command.clone(), ..Parsed::default() };
    let mut i = 1;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--json" {
            out.json = true;
            i += 1;
            continue;
        }
        let key = match VALUE_FLAGS.iter().find(|(flag, _)| flag == arg) {
            Some((_, key)) => *key,
            None => return Err(format!("不认识参数：{arg}")),
        };
        if !allowed.iter().any(|item| *item == key) {
            return Err(format!("命令 {command} 不接受 {arg}"));
        }
        let value = args.get(i + 1).filter(|v| !v.is_empty());
        let value = match value {
            Some(v) if !VALUE_FLAGS.iter().any(|(flag, _)| flag == v) => v.clone(),
            _ => return Err(format!("{arg} 需要一个值")),
        };
        match key {
            "text" => out.text = value,
            "textFile" => out.text_file = value,
            "to" => {
                if value.trim().is_empty() {
                    return Err("--to 需要一个目标".into());
                }
                out.to = value;
            }
            "timeout" => {
                let seconds: f64 = value.parse().map_err(|_| "--timeout 需要正数秒".to_string())?;
                if !seconds.is_finite() || seconds <= 0.0 {
                    return Err("--timeout 需要正数秒".into());
                }
                out.timeout = format!("{:.0}", seconds.round());
            }
            "limit" => {
                let count: i64 = value.parse().map_err(|_| "--limit 需要正整数".to_string())?;
                if count <= 0 {
                    return Err("--limit 需要正整数".into());
                }
                out.limit = count.to_string();
            }
            _ => {}
        }
        i += 2;
    }
    let needs_text = matches!(command.as_str(), "note" | "report" | "ask" | "say");
    if needs_text && out.text.is_empty() && out.text_file.is_empty() {
        return Err(format!("{command} 需要 --text \"...\" 或 --text-file <path>"));
    }
    Ok(out)
}

fn clip_text(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn parse_url(url: &str) -> Result<(String, String), String> {
    let rest = url.strip_prefix("http://").ok_or_else(|| "只支持 http://127.0.0.1".to_string())?;
    let (hostport, path) = match rest.split_once('/') {
        Some((host, tail)) => (host, format!("/{tail}")),
        None => (rest, "/call".to_string()),
    };
    if hostport.is_empty() {
        return Err("COCKPIT_AGENT_URL 不合法".into());
    }
    let addr = if hostport.contains(':') {
        hostport.to_string()
    } else {
        format!("{hostport}:80")
    };
    let url_path = if path.is_empty() { "/".to_string() } else { path };
    Ok((addr, url_path.split('?').next().unwrap_or("/").to_string()))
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
        let size = usize::from_str_radix(size_str, 16).map_err(|_| "chunk 大小不合法".to_string())?;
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
    let raw_body = &raw[header_end + 4..];
    let body = if chunked {
        decode_chunked(raw_body)?
    } else if let Some(len) = content_length {
        raw_body[..len.min(raw_body.len())].to_vec()
    } else {
        raw_body.to_vec()
    };
    let data: Value = serde_json::from_slice(&body).map_err(|err| format!("响应不是 JSON：{err}"))?;
    Ok((status, data))
}

fn http_post(url: &str, token: &str, body: &Value) -> Result<(u16, Value), String> {
    let (addr, path) = parse_url(url)?;
    let payload = serde_json::to_string(body).map_err(|err| err.to_string())?;
    let mut stream = TcpStream::connect(&addr).map_err(|err| format!("连不上主进程：{err}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(35)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(request.as_bytes()).map_err(|err| format!("连不上主进程：{err}"))?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|err| format!("读响应失败：{err}"))?;
    parse_http_response(&raw)
}

fn call(url: &str, token: &str, body: &Value) -> Result<Value, (String, i32)> {
    let (status, data) = http_post(url, token, body).map_err(|err| (err, 1))?;
    let ok = data.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if !(200..300).contains(&status) || !ok {
        let error = data
            .get("error")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("HTTP {status}"));
        return Err((error, 1));
    }
    Ok(data)
}

fn run() -> Result<(), (String, i32)> {
    let args: Vec<String> = env::args().skip(1).collect();
    let parsed = parse_args(&args).map_err(|err| (err, 2))?;
    let url = env::var("COCKPIT_AGENT_URL").unwrap_or_default();
    let token = env::var("COCKPIT_AGENT_TOKEN").unwrap_or_default();
    if url.is_empty() || token.is_empty() {
        return Err(("这条终端不在受管 run 里（没有 COCKPIT_AGENT_URL / TOKEN）".into(), 2));
    }
    let mut text = parsed.text.clone();
    if !parsed.text_file.is_empty() {
        text = std::fs::read_to_string(&parsed.text_file)
            .map_err(|err| (format!("读不了 {}：{err}", parsed.text_file), 2))?;
    }
    let body = json!({
        "command": parsed.command,
        "text": clip_text(&text, 4000),
        "timeout": parsed.timeout,
        "to": parsed.to,
        "limit": parsed.limit,
    });
    let data = call(&url, &token, &body)?;
    if parsed.command == "ask" {
        let id = data.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if id.is_empty() {
            return Err(("审批响应缺少 id".into(), 1));
        }
        let timeout_secs: u64 = parsed.timeout.parse().unwrap_or(300);
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(timeout_secs) {
            std::thread::sleep(Duration::from_millis(800));
            let poll = call(&url, &token, &json!({"command": "ask_status", "id": id}))?;
            match poll.get("status").and_then(|v| v.as_str()).unwrap_or("") {
                "answered" => {
                    let allow = poll.get("allow").and_then(|v| v.as_bool()).unwrap_or(false);
                    if parsed.json {
                        println!("{}", poll);
                    } else if allow {
                        println!("✓ 允许");
                    } else {
                        println!("✗ 拒绝");
                    }
                    return if allow { Ok(()) } else { Err((String::new(), 1)) };
                }
                "expired" => return Err(("审批超时，没有等到人决定".into(), 2)),
                _ => {}
            }
        }
        return Err(("审批超时，没有等到人决定".into(), 2));
    }
    if parsed.json || matches!(parsed.command.as_str(), "whoami" | "inbox") {
        println!("{data}");
    } else if parsed.command == "note" {
        println!("✓ 已记录");
    } else if parsed.command == "say" {
        println!("✓ 已发送");
    } else {
        println!("✓ 已汇报");
    }
    Ok(())
}

fn main() {
    if let Err((message, code)) = run() {
        if !message.is_empty() {
            eprintln!("{message}");
        }
        process::exit(code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_all_commands() {
        assert_eq!(parse_args(&args(&["whoami"])).unwrap().command, "whoami");
        assert_eq!(parse_args(&args(&["note", "--text", "hi"])).unwrap().text, "hi");
        let ask = parse_args(&args(&["ask", "--text", "ok?", "--timeout", "120"])).unwrap();
        assert_eq!(ask.timeout, "120");
        let say = parse_args(&args(&["say", "--text", "hi", "--to", "bot:pm"])).unwrap();
        assert_eq!(say.to, "bot:pm");
        assert_eq!(parse_args(&args(&["inbox", "--limit", "5"])).unwrap().limit, "5");
    }

    #[test]
    fn rejects_bad_args() {
        assert!(parse_args(&args(&[])).is_err());
        assert!(parse_args(&args(&["run"])).is_err());
        assert!(parse_args(&args(&["note"])).is_err());
        assert!(parse_args(&args(&["ask", "--text", "x", "--timeout", "0"])).is_err());
        assert!(parse_args(&args(&["note", "--bogus", "x"])).is_err());
        assert!(parse_args(&args(&["whoami", "--text", "x"])).is_err());
        assert!(parse_args(&args(&["inbox", "--limit", "0"])).is_err());
    }

    #[test]
    fn clips_without_splitting_chars() {
        assert_eq!(clip_text("短", 10), "短");
        let clipped = clip_text(&"a".repeat(30), 10);
        assert_eq!(clipped.chars().count(), 10);
        assert!(clipped.ends_with('…'));
    }

    #[test]
    fn parses_http_chunked_and_length() {
        let raw = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{\"\r\n8\r\nok\":true\r\n1\r\n}\r\n0\r\n\r\n";
        let (status, data) = parse_http_response(raw).unwrap();
        assert_eq!(status, 200);
        assert_eq!(data["ok"], true);
        let raw2 = b"HTTP/1.1 400 Bad\r\nContent-Length: 12\r\n\r\n{\"ok\":false}";
        let (status2, data2) = parse_http_response(raw2).unwrap();
        assert_eq!(status2, 400);
        assert_eq!(data2["ok"], false);
    }

    #[test]
    fn parses_loopback_url() {
        assert_eq!(parse_url("http://127.0.0.1:1234").unwrap(), ("127.0.0.1:1234".into(), "/call".into()));
        assert_eq!(parse_url("http://127.0.0.1:9/x").unwrap(), ("127.0.0.1:9".into(), "/x".into()));
        assert!(parse_url("https://example.com").is_err());
    }
}
