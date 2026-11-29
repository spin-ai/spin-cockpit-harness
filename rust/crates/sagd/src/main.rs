//! `sagd`：SAG2 检索 sidecar。
//!
//! - 只走 stdio（UTF-8 一行一条 JSON），**不监听端口**、不常驻、父进程退出即退出；
//! - 日志只走 stderr，stdout 只有协议；
//! - v1 只接管「建索引（影子库）+ 检索 + SAG2 决策循环」，
//!   解析 / embedding / 问答生成 / safeStorage 仍在 Node（见 `docs/arch/ARCH-sag2-rust.md` §3.2）。

mod server;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("sagd {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let mut db: Option<String> = std::env::var("SAGD_DB").ok();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--db" => {
                i += 1;
                db = args.get(i).cloned();
            }
            "--help" | "-h" => {
                eprintln!("sagd [--db <path>] [--version]");
                eprintln!("协议：stdio，一行一条 JSON；stdout 只走协议");
                return;
            }
            other => {
                eprintln!("[sagd] 未知参数：{other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    if let Err(error) = server::serve(db) {
        eprintln!("[sagd] fatal: {error}");
        std::process::exit(1);
    }
}
