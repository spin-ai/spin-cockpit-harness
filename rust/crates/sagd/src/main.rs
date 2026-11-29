//! `sagd`：SAG2 检索 sidecar。
//!
//! - 只走 stdio（UTF-8 一行一条 JSON），**不监听端口**、不常驻、父进程退出即退出；
//! - 日志只走 stderr，stdout 只有协议；
//! - v1 只接管「建索引（影子库）+ 检索 + SAG2 决策循环」，
//!   解析 / embedding / 问答生成 / safeStorage 仍在 Node（见 `docs/arch/ARCH-sag2-rust.md` §3.2）。
//! - `--calibrate` 是离线校准 CLI（写 `calibration/<provider>.json`），不启动服务、不联网。

mod calibrate;
mod server;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("sagd {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    let mut db: Option<String> = std::env::var("SAGD_DB").ok();
    let mut calibration: Option<calibrate::CalibrateArgs> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--db" => {
                i += 1;
                db = args.get(i).cloned();
            }
            "--calibrate" => {
                i += 1;
                let dataset = args
                    .get(i)
                    .cloned()
                    .unwrap_or_else(|| usage_error("--calibrate 需要校准集路径"));
                calibration = Some(calibrate::CalibrateArgs {
                    dataset,
                    out: String::new(),
                    db: None,
                    valid_ratio: 0.4,
                    fitted_at: None,
                });
            }
            "--out" => {
                i += 1;
                let out = args
                    .get(i)
                    .cloned()
                    .unwrap_or_else(|| usage_error("--out 需要产物路径"));
                match calibration.as_mut() {
                    Some(c) => c.out = out,
                    None => usage_error("--out 只在 --calibrate 模式下有效"),
                }
            }
            "--valid-ratio" => {
                i += 1;
                let value = args
                    .get(i)
                    .and_then(|v| v.parse::<f64>().ok())
                    .unwrap_or_else(|| usage_error("--valid-ratio 需要 0–1 的小数"));
                match calibration.as_mut() {
                    Some(c) => c.valid_ratio = value,
                    None => usage_error("--valid-ratio 只在 --calibrate 模式下有效"),
                }
            }
            "--fitted-at" => {
                i += 1;
                let value = args
                    .get(i)
                    .cloned()
                    .unwrap_or_else(|| usage_error("--fitted-at 需要时间戳"));
                match calibration.as_mut() {
                    Some(c) => c.fitted_at = Some(value),
                    None => usage_error("--fitted-at 只在 --calibrate 模式下有效"),
                }
            }
            "--help" | "-h" => {
                eprintln!("sagd [--db <path>] [--version]");
                eprintln!("     sagd --calibrate <dataset.jsonl> --out <artifact.json> --db <kb.db> [--valid-ratio 0.4] [--fitted-at <iso>]");
                eprintln!("协议：stdio，一行一条 JSON；stdout 只走协议；校准模式 stdout 只打一行摘要 JSON");
                return;
            }
            other => {
                eprintln!("[sagd] 未知参数：{other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    if let Some(mut calibration) = calibration {
        if calibration.out.is_empty() {
            usage_error("--calibrate 必须配 --out");
        }
        if calibration.db.is_none() {
            // 校准模式下 `--db` 指源语料索引（IDF 来源），不是 sidecar 的目标库
            calibration.db = db.clone();
        }
        match calibrate::run(&calibration) {
            Ok(summary) => {
                println!("{summary}");
                if summary["passed"] != serde_json::Value::Bool(true) {
                    eprintln!(
                        "[sagd] 校准未过闸门：ECE={} Brier={}（门槛 ECE≤0.10 / Brier≤0.20）；产物已写出但 passed=false，运行时拒绝加载",
                        summary["valid"]["ece"], summary["valid"]["brier"]
                    );
                    std::process::exit(3);
                }
            }
            Err(error) => {
                eprintln!("[sagd] 校准失败：{error}");
                std::process::exit(1);
            }
        }
        return;
    }

    if let Err(error) = server::serve(db) {
        eprintln!("[sagd] fatal: {error}");
        std::process::exit(1);
    }
}

fn usage_error(message: &str) -> ! {
    eprintln!("[sagd] {message}");
    std::process::exit(2);
}
