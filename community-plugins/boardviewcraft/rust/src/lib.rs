//! BoardViewCraft WASM kernel for Cockpit Harness.
//! Dispatches OrCAD Capture schematic containers (`.DSN` / `.DCN`, OLE2/CFB)
//! and Cadence Allegro binary layouts (`.brd`) to the Rust parsers and returns
//! one compact JSON document for the native workbench panel.
//! No external dependencies; builds for wasm32-unknown-unknown.

mod brd;
mod cfb;
mod dsn;
mod util;

use std::sync::atomic::{AtomicUsize, Ordering};

static RESULT_LEN: AtomicUsize = AtomicUsize::new(0);

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut b = vec![0u8; len].into_boxed_slice();
    let p = b.as_mut_ptr();
    std::mem::forget(b);
    p
}

#[no_mangle]
pub extern "C" fn free(ptr: *mut u8, len: usize) {
    if ptr.is_null() { return; }
    unsafe {
        let slice = std::ptr::slice_from_raw_parts_mut(ptr, len);
        let _ = Box::from_raw(slice);
    }
}

fn put_result(mut bytes: Vec<u8>) -> *mut u8 {
    RESULT_LEN.store(bytes.len(), Ordering::SeqCst);
    let p = bytes.as_mut_ptr();
    std::mem::forget(bytes);
    p
}

#[no_mangle]
pub extern "C" fn result_len() -> usize {
    RESULT_LEN.load(Ordering::SeqCst)
}

fn run(bytes: &[u8], name: &str) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("文件为空".into());
    }
    let is_cfb = bytes.len() >= 8
        && bytes[0] == 0xD0 && bytes[1] == 0xCF && bytes[2] == 0x11 && bytes[3] == 0xE0
        && bytes[4] == 0xA1 && bytes[5] == 0xB1 && bytes[6] == 0x1A && bytes[7] == 0xE1;
    let lower = name.to_ascii_lowercase();
    let wants_sch = lower.ends_with(".dsn") || lower.ends_with(".dcn") || lower.ends_with(".sch.dsn") || lower.ends_with(".sch.dcn");
    if is_cfb {
        dsn::analyze(bytes, name, if wants_sch { "schematic" } else { "schematic" })
    } else if wants_sch {
        Err("不是 OrCAD Capture 的 OLE2/CFB 设计文件（缺少 D0 CF 11 E0 文件头）；请确认文件是 .DSN / .SCH.DCN 容器".into())
    } else {
        brd::analyze(bytes, name)
    }
}

#[no_mangle]
pub extern "C" fn analyze(ptr: *const u8, len: usize, name_ptr: *const u8, name_len: usize) -> *mut u8 {
    let bytes = if ptr.is_null() || len == 0 { &[][..] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
    let name = if name_ptr.is_null() || name_len == 0 {
        "design".to_string()
    } else {
        String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(name_ptr, name_len) }).to_string()
    };
    let out = match run(bytes, &name) {
        Ok(doc) => format!("{{\"ok\":true,\"doc\":{doc}}}"),
        Err(err) => format!("{{\"ok\":false,\"error\":\"{}\"}}", util::esc(&err)),
    };
    put_result(out.into_bytes())
}
