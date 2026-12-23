//! STDF V4 analyzer kernel for the Cockpit Harness STDF plugin (Rust → WASM).
//!
//! Decodes the binary record stream, applies yieldmind-app normalization rules
//! (FAR endian detection, PTR result scaling, TEST_FLG bit7, PART_FLG DUT
//! status, SBR/HBR bin names, standard and non-standard PIR/PRR ordering), and
//! emits a compact JSON payload for the React + chartkit plugin panel.
//! No external dependencies; works on wasm32-unknown-unknown.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

static RESULT_LEN: AtomicUsize = AtomicUsize::new(0);
const U4_MISSING: u32 = 0xffff_ffff;
const MAX_MAP_DIES: usize = 50_000;
const MAX_TREND_POINTS: usize = 4000;
const MAX_DIE_VALS: usize = 256;
const MAX_DATATEXTS: usize = 2000;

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

#[no_mangle]
pub extern "C" fn analyze(ptr: *const u8, len: usize, name_ptr: *const u8, name_len: usize) -> *mut u8 {
    let bytes = if ptr.is_null() || len == 0 { &[][..] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
    let name = if name_ptr.is_null() || name_len == 0 {
        "sample.stdf".to_string()
    } else {
        String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(name_ptr, name_len) }).to_string()
    };
    let out = match run(bytes, &name, true) {
        Ok(json) => format!("{{\"ok\":true,\"analysis\":{json}}}"),
        Err(err) => format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&err)),
    };
    put_result(out.into_bytes())
}

#[no_mangle]
pub extern "C" fn analyze_light(ptr: *const u8, len: usize, name_ptr: *const u8, name_len: usize) -> *mut u8 {
    let bytes = if ptr.is_null() || len == 0 { &[][..] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
    let name = if name_ptr.is_null() || name_len == 0 {
        "sample.stdf".to_string()
    } else {
        String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(name_ptr, name_len) }).to_string()
    };
    let out = match run(bytes, &name, false) {
        Ok(json) => format!("{{\"ok\":true,\"analysis\":{json}}}"),
        Err(err) => format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&err)),
    };
    put_result(out.into_bytes())
}

// ── streaming normalized rows (Rust parser → main DuckDB bulk load) ───────

struct StreamState {
    data: Vec<u8>, pos: usize, le: bool,
    die_seq: u64, meas_seq: u64,
    open_parts: HashMap<(u8, u8), Vec<(u32, f64, bool)>>,
    last_die: HashMap<(u8, u8), u64>,
    current_wafer: String,
    out: Vec<String>,
    done: bool,
}

static mut STREAM_STATE: Option<Box<StreamState>> = None;

fn tsv(s: &str) -> String {
    s.replace(['\t', '\r', '\n'], " ")
}

enum StreamRec {
    Wir(String),
    Pir(u8, u8),
    Prr { head: u8, site: u8, part_flg: u8, x: i16, y: i16, hard: u16, soft: u16, part_id: String },
    Meas { head: u8, site: u8, test_num: u32, value: Option<f64>, fail: bool },
    None,
}

fn decode_stream_record(typ: u8, sub: u8, r: &mut R, le: bool) -> StreamRec {
    match (typ, sub) {
        (2, 10) => {
            let _ = r.u8(); let _ = r.u8(); let _ = r.u32();
            StreamRec::Wir(clip(&r.cn().unwrap_or_default(), 80))
        }
        (5, 10) => {
            let head = r.u8().unwrap_or(0); let site = r.u8().unwrap_or(0);
            StreamRec::Pir(head, site)
        }
        (5, 20) => {
            let head = r.u8().unwrap_or(0); let site = r.u8().unwrap_or(0); let part_flg = r.u8().unwrap_or(0);
            let _ = r.u16(); let hard = r.u16().unwrap_or(0); let soft = r.u16().unwrap_or(0);
            let x = r.i16().unwrap_or(0); let y = r.i16().unwrap_or(0); let _ = r.u32();
            let part_id = clip(&r.cn().unwrap_or_default(), 80);
            StreamRec::Prr { head, site, part_flg, x, y, hard, soft, part_id }
        }
        (15, 10) => {
            if let Some(p) = decode_ptr(r) { StreamRec::Meas { head: p.head, site: p.site, test_num: p.test_num, value: p.result, fail: p.test_flg & 0x80 != 0 } } else { StreamRec::None }
        }
        (15, 15) => {
            if let Some(p) = decode_mpr(r) { StreamRec::Meas { head: p.head, site: p.site, test_num: p.test_num, value: p.result, fail: p.test_flg & 0x80 != 0 } } else { StreamRec::None }
        }
        (15, 20) => {
            if let Some(p) = decode_ftr(r) { StreamRec::Meas { head: p.head, site: p.site, test_num: p.test_num, value: p.result, fail: p.test_flg & 0x80 != 0 } } else { StreamRec::None }
        }
        (50, 15) => { let _ = decode_gdr(r, le); StreamRec::None }
        (50, 30) => { let _ = r.cn(); StreamRec::None }
        _ => StreamRec::None,
    }
}

impl StreamState {
    fn new(data: Vec<u8>) -> Self {
        let le = detect_endian(&data);
        Self { data, pos: 0, le, die_seq: 0, meas_seq: 0, open_parts: HashMap::new(), last_die: HashMap::new(), current_wafer: String::new(), out: Vec::new(), done: false }
    }
    fn push_meas(&mut self, die_seq: u64, test_num: u32, value: Option<f64>, fail: bool) {
        self.meas_seq += 1;
        let val = match value {
            Some(v) if v.is_finite() => format!("{:.12}", v).trim_end_matches('0').trim_end_matches('.').to_string(),
            _ => String::new(),
        };
        self.out.push(format!("m\t{}\t{}\t{}\t{}\t{}", die_seq, self.meas_seq, test_num, val, if fail { 1 } else { 0 }));
    }
    fn next_chunk(&mut self, max_rows: usize) -> Vec<u8> {
        while self.out.len() < max_rows && self.pos + 4 <= self.data.len() && !self.done {
            let rec_len = u16_at(&self.data, self.pos, self.le) as usize;
            let typ = self.data[self.pos + 2];
            let sub = self.data[self.pos + 3];
            let start = self.pos + 4;
            let end = start + rec_len;
            if end > self.data.len() { self.done = true; break; }
            self.pos = end;
            let rec = { let mut r = R::new(&self.data, start, end, self.le); decode_stream_record(typ, sub, &mut r, self.le) };
            match rec {
                StreamRec::Wir(w) => { self.current_wafer = if w.is_empty() { "?".to_string() } else { w }; }
                StreamRec::Pir(h, s) => { self.open_parts.insert((h, s), Vec::new()); }
                StreamRec::Prr { head, site, part_flg, x, y, hard, soft, part_id } => {
                    let status = dut_status(part_flg, soft);
                    if status == 2 { self.open_parts.remove(&(head, site)); continue; }
                    let pass = status == 1;
                    self.die_seq += 1;
                    let seq = self.die_seq;
                    let wid = if self.current_wafer.is_empty() { "?".to_string() } else { self.current_wafer.clone() };
                    self.out.push(format!("d\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
                        seq, tsv(&wid), tsv(&part_id), x, y, hard, soft, site, if pass { 1 } else { 0 }));
                    let pending = self.open_parts.remove(&(head, site)).unwrap_or_default();
                    for (test_num, value, fail) in pending { self.push_meas(seq, test_num, Some(value), fail); }
                    self.last_die.insert((head, site), seq);
                }
                StreamRec::Meas { head, site, test_num, value, fail } => {
                    if let Some(buf) = self.open_parts.get_mut(&(head, site)) {
                        buf.push((test_num, value.unwrap_or(0.0), fail));
                    } else if let Some(&seq) = self.last_die.get(&(head, site)) {
                        self.push_meas(seq, test_num, value, fail);
                    }
                }
                StreamRec::None => {}
            }
        }
        if self.pos + 4 > self.data.len() { self.done = true; }
        let mut bytes = Vec::new();
        let take = self.out.len().min(max_rows.max(1));
        if take > 0 {
            let tail = self.out.split_off(take);
            let lines = std::mem::replace(&mut self.out, tail);
            bytes = lines.join("\n").into_bytes();
            if !bytes.is_empty() { bytes.push(b'\n'); }
        }
        bytes
    }
}

#[no_mangle]
pub extern "C" fn rows_open(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len < 4 { return -1; }
    let data = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
    if detect_endian(&data) { /* little ok */ }
    unsafe { STREAM_STATE = Some(Box::new(StreamState::new(data))); }
    0
}

#[no_mangle]
pub extern "C" fn rows_next(max_rows: usize) -> *mut u8 {
    let bytes = unsafe {
        if let Some(st) = STREAM_STATE.as_mut() { st.next_chunk(max_rows.max(1)) } else { Vec::new() }
    };
    put_result(bytes)
}

#[no_mangle]
pub extern "C" fn rows_done() -> i32 {
    unsafe {
        if let Some(st) = STREAM_STATE.as_ref() {
            if st.done && st.out.is_empty() { 1 } else { 0 }
        } else { 1 }
    }
}

#[no_mangle]
pub extern "C" fn rows_close() {
    unsafe { STREAM_STATE = None; }
}

// ── binary helpers ────────────────────────────────────────────────────────

struct R<'a> { b: &'a [u8], pos: usize, end: usize, le: bool }

#[allow(dead_code)]
impl<'a> R<'a> {
    fn new(b: &'a [u8], start: usize, end: usize, le: bool) -> Self { Self { b, pos: start, end, le } }
    fn left(&self) -> usize { self.end.saturating_sub(self.pos) }
    fn u8(&mut self) -> Option<u8> {
        if self.pos + 1 > self.end { return None; }
        let v = self.b[self.pos]; self.pos += 1; Some(v)
    }
    fn i8(&mut self) -> Option<i8> { self.u8().map(|v| v as i8) }
    fn slice(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.pos + n > self.end { return None; }
        let s = &self.b[self.pos..self.pos + n]; self.pos += n; Some(s)
    }
    fn u16(&mut self) -> Option<u16> { let s = self.slice(2)?; Some(if self.le { u16::from_le_bytes([s[0], s[1]]) } else { u16::from_be_bytes([s[0], s[1]]) }) }
    fn u32(&mut self) -> Option<u32> { let s = self.slice(4)?; Some(if self.le { u32::from_le_bytes([s[0], s[1], s[2], s[3]]) } else { u32::from_be_bytes([s[0], s[1], s[2], s[3]]) }) }
    fn i16(&mut self) -> Option<i16> { let s = self.slice(2)?; Some(if self.le { i16::from_le_bytes([s[0], s[1]]) } else { i16::from_be_bytes([s[0], s[1]]) }) }
    fn f32(&mut self) -> Option<f32> { let v = self.u32()?; let f = f32::from_bits(v); if f.is_finite() { Some(f) } else { None } }
    fn cn(&mut self) -> Option<String> {
        let n = self.u8()? as usize;
        let s = self.slice(n)?;
        let mut out = String::new();
        for &c in s { if c != 0 { out.push(c as char); } }
        Some(out.trim_end_matches(|c: char| c == ' ' || c == '\0').to_string())
    }
    fn rest(&mut self) -> &'a [u8] { let s = &self.b[self.pos..self.end]; self.pos = self.end; s }
}

fn u16_at(b: &[u8], p: usize, le: bool) -> u16 {
    if le { u16::from_le_bytes([b[p], b[p + 1]]) } else { u16::from_be_bytes([b[p], b[p + 1]]) }
}

fn detect_endian(b: &[u8]) -> bool {
    if b.len() >= 4 && b[2] == 0 && b[3] == 10 {
        let le = (b[0] as u16) | ((b[1] as u16) << 8);
        let be = ((b[0] as u16) << 8) | b[1] as u16;
        if le == 2 && be != 2 { return true; }
        if be == 2 && le != 2 { return false; }
    }
    b.len() > 4 && b[4] == 2
}

// ── model ─────────────────────────────────────────────────────────────────

#[derive(Clone)]
struct DieVal { num: u32, value: f64, fail: bool }

#[derive(Clone)]
struct Die { x: i16, y: i16, hard: u16, soft: u16, pass: bool, part_id: String, site: u8, vals: Vec<DieVal> }

#[derive(Default)]
struct BinRow { bin: u16, name: String, pf: String, count: u32 }

struct Wafer {
    id: String, total: u32, pass: u32, fail: u32,
    start_t: Option<u32>, finish_t: Option<u32>, part_cnt: Option<u32>, good_cnt: Option<u32>,
    dies: Vec<Die>,
}

struct TrendPoint { i: u32, v: f64, fail: bool, wafer: String, part: String, x: i16, y: i16, site: u8 }

struct TestAgg {
    num: u32, txt: String, units: String, lo: Option<f64>, hi: Option<f64>,
    n: u32, fails: u32, sum: f64, sum_sq: f64, min: Option<f64>, max: Option<f64>, samples: Vec<f64>,
    points: Vec<TrendPoint>,
}

struct Lot {
    lot_id: String, part_typ: String, family_id: String, node_nam: String,
    tstr_typ: String, job_nam: String, oper_nam: String, finish_t: Option<u32>,
}

impl Default for Lot {
    fn default() -> Self {
        Self { lot_id: String::new(), part_typ: String::new(), family_id: String::new(), node_nam: String::new(),
            tstr_typ: String::new(), job_nam: String::new(), oper_nam: String::new(), finish_t: None }
    }
}

struct DataText { record: &'static str, before_prr: bool, wafer: String, part: String, text: String }

fn dut_status(part_flg: u8, soft_bin: u16) -> u8 {
    if part_flg & 0x01 != 0 { return 2; }
    if part_flg & 0x18 == 0x08 { return 0; }
    if part_flg & 0x18 == 0x10 { return 0; }
    if part_flg != 0 { return 1; }
    if soft_bin == 1 { 1 } else { 0 }
}

fn clip(s: &str, n: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    t.chars().take(n).collect()
}

fn scale(v: f32, s: i8) -> f64 { (v as f64) * 10f64.powi(s as i32) }

// ── decode ────────────────────────────────────────────────────────────────

struct PtrDec {
    test_num: u32, test_txt: String, test_flg: u8, result: Option<f64>,
    lo: Option<f64>, hi: Option<f64>, units: String, head: u8, site: u8,
}

fn expect_u8(v: Option<u8>) -> u8 { v.unwrap_or(0) }

fn decode_ptr(r: &mut R) -> Option<PtrDec> {
    let test_num = r.u32()?;
    let head = expect_u8(r.u8());
    let site = expect_u8(r.u8());
    let test_flg = expect_u8(r.u8());
    let _parm = r.u8()?;
    let result = r.f32()?;
    let test_txt = r.cn().unwrap_or_default();
    let _alarm = r.cn().unwrap_or_default();
    let mut out = PtrDec { test_num, test_txt: test_txt.clone(), test_flg, result: Some(result as f64), lo: None, hi: None, units: String::new(), head, site };
    if out.test_txt.is_empty() { out.test_txt = format!("#{test_num}"); }
    let opt = match r.u8() { Some(v) => v, None => return Some(out) };
    // 注意：OPT_FLAG 只表示字段「无效」，字节仍必须在流里消费掉，否则后续字段全部错位
    let raw_res = r.i8().unwrap_or(0);
    let raw_llm = r.i8().unwrap_or(0);
    let raw_hlm = r.i8().unwrap_or(0);
    let res_scal = if opt & 0x01 != 0 { 0 } else { raw_res };
    let llm_scal = if opt & 0x02 != 0 { 0 } else { raw_llm };
    let hlm_scal = if opt & 0x04 != 0 { 0 } else { raw_hlm };
    out.result = Some(scale(result, res_scal));
    let lo = match r.f32() { Some(v) => Some(scale(v, llm_scal)), None => return Some(out) };
    let hi = match r.f32() { Some(v) => Some(scale(v, hlm_scal)), None => return Some(out) };
    out.lo = if opt & 0x20 != 0 { None } else { lo };
    out.hi = if opt & 0x40 != 0 { None } else { hi };
    if let Some(u) = r.cn() { out.units = if opt & 0x80 != 0 { String::new() } else { u }; }
    Some(out)
}

fn decode_ftr(r: &mut R) -> Option<PtrDec> {
    let test_num = r.u32().unwrap_or(0);
    let head = r.u8().unwrap_or(0);
    let site = r.u8().unwrap_or(0);
    let test_flg = r.u8().unwrap_or(0);
    let _opt = r.u8().unwrap_or(0);
    let _cycl = r.u32().unwrap_or(0);
    let _rel_v = r.u32().unwrap_or(0);
    let _rel_h = r.u32().unwrap_or(0);
    let _pgm = r.u8().unwrap_or(0);
    let rtn_icnt = r.u16().unwrap_or(0);
    let _pins = r.u16().unwrap_or(0);
    let _vectors = r.u32().unwrap_or(0);
    let _spin = r.u16().unwrap_or(0);
    let _ = r.slice(rtn_icnt as usize);
    let test_txt = r.cn().unwrap_or_default();
    let _alarm = r.cn().unwrap_or_default();
    let vect = r.cn().unwrap_or_default();
    let _time = r.cn();
    let txt = if !test_txt.is_empty() { test_txt } else if !vect.is_empty() { vect } else { format!("#{test_num}") };
    Some(PtrDec { test_num, test_txt: txt, test_flg, result: Some(if test_flg & 0x80 != 0 { 0.0 } else { 1.0 }), lo: None, hi: None, units: String::new(), head, site })
}

fn decode_mpr(r: &mut R) -> Option<PtrDec> {
    let test_num = r.u32().unwrap_or(0);
    let head = r.u8().unwrap_or(0);
    let site = r.u8().unwrap_or(0);
    let mut test_flg = r.u8().unwrap_or(0);
    let _parm = r.u8().unwrap_or(0);
    let rtn_icnt = r.u16().unwrap_or(0) as usize;
    let rslt_icnt = r.u16().unwrap_or(0) as usize;
    let n = rtn_icnt.saturating_mul(rslt_icnt).min(4096);
    let mut first: Option<f32> = None;
    for i in 0..n {
        if let Some(v) = r.f32() { if i == 0 { first = Some(v); } } else { break; }
    }
    let mut pin_fail = false;
    for _ in 0..rtn_icnt.min(4096) {
        if let Some(s) = r.u8() { if s >= 5 { pin_fail = true; } } else { break; }
    }
    if pin_fail { test_flg |= 0x80; }
    let test_txt = r.cn().unwrap_or_default();
    let _alarm = r.cn();
    let opt = r.u8().unwrap_or(0);
    let raw_res = r.i8().unwrap_or(0);
    let _llm = r.i8().unwrap_or(0); let _hlm = r.i8().unwrap_or(0);
    let res_scal = if opt & 0x01 != 0 { 0 } else { raw_res };
    let lo_raw = r.f32().map(|v| v as f64);
    let hi_raw = r.f32().map(|v| v as f64);
    let lo = if opt & 0x20 != 0 { None } else { lo_raw };
    let hi = if opt & 0x40 != 0 { None } else { hi_raw };
    let units = r.cn().unwrap_or_default();
    let val = match first {
        Some(v) => scale(v, res_scal),
        None => { test_flg |= 0x02; 0.0 }
    };
    let txt = if test_txt.is_empty() { format!("#{test_num}") } else { test_txt };
    Some(PtrDec { test_num, test_txt: txt, test_flg, result: Some(val), lo, hi, units: if opt & 0x80 != 0 { String::new() } else { units }, head, site })
}

fn decode_gdr(r: &mut R, le: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut idx = 0;
    while r.left() > 0 && out.len() < 200 {
        let code = match r.u8() { Some(c) => c, None => break };
        let (name, txt) = match code {
            0 => ("B0", "".to_string()),
            1 => ("U1", r.u8().map(|v| v.to_string()).unwrap_or_default()),
            2 => ("U2", r.u16().map(|v| v.to_string()).unwrap_or_default()),
            3 => ("U4", r.u32().map(|v| v.to_string()).unwrap_or_default()),
            4 => ("I1", r.i8().map(|v| v.to_string()).unwrap_or_default()),
            5 => ("I2", r.slice(2).map(|s| if le { i16::from_le_bytes([s[0], s[1]]) } else { i16::from_be_bytes([s[0], s[1]]) }.to_string()).unwrap_or_default()),
            6 => ("I4", r.u32().map(|v| (v as i32).to_string()).unwrap_or_default()),
            7 => ("R4", r.f32().map(|v| format!("{v}")).unwrap_or_default()),
            8 => ("R8", r.slice(8).map(|s| f64::from_bits(if le { u64::from_le_bytes([s[0],s[1],s[2],s[3],s[4],s[5],s[6],s[7]]) } else { u64::from_be_bytes([s[0],s[1],s[2],s[3],s[4],s[5],s[6],s[7]]) }).to_string()).unwrap_or_default()),
            9 => ("Cn", r.cn().unwrap_or_default()),
            10 => { let n = r.u8().unwrap_or(0) as usize; ("Bn", r.slice(n).map(hex_up).unwrap_or_default()) }
            11 => { let n = r.u8().unwrap_or(0) as usize; ("Dn", r.slice(n).map(hex_up).unwrap_or_default()) }
            12 => ("N1", r.u8().map(|v| v.to_string()).unwrap_or_default()),
            _ => ("V?", "<unknown type>".to_string()),
        };
        out.push(format!("{idx} {name}: {txt}"));
        idx += 1;
        if !(0..=12).contains(&code) { break; }
    }
    out
}

fn hex_up(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes { s.push_str(&format!("{:02X}", b)); }
    s
}

// ── JSON helpers ──────────────────────────────────────────────────────────

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn num(v: f64) -> String {
    if !v.is_finite() { return "null".to_string(); }
    let s = format!("{:.6}", v);
    let s = s.trim_end_matches('0').trim_end_matches('.').to_string();
    if s == "-0" { "0".to_string() } else { s }
}

fn opt_num(v: Option<f64>) -> String { v.map(num).unwrap_or_else(|| "null".to_string()) }
fn opt_i(v: Option<u32>) -> String { v.map(|x| x.to_string()).unwrap_or_else(|| "null".to_string()) }

fn median_of(samples: &[f64]) -> Option<f64> {
    if samples.is_empty() { return None; }
    let mut v: Vec<f64> = samples.iter().copied().filter(|x| x.is_finite()).collect();
    if v.is_empty() { return None; }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = v.len();
    Some(if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 })
}

// ── aggregate + JSON ──────────────────────────────────────────────────────

fn run(bytes: &[u8], name: &str, detailed: bool) -> Result<String, String> {
    if bytes.len() < 4 { return Err("STDF 文件为空或过短（至少需要 FAR 记录）".to_string()); }
    let le = detect_endian(bytes);
    let mut pos = 0usize;
    let mut records: u32 = 0;
    let mut unknown: u32 = 0;
    let mut ptr_count: u32 = 0;
    let mut superseded: u32 = 0;
    let mut die_total: u32 = 0;
    let mut die_pass: u32 = 0;
    let mut map_truncated = false;
    let mut map_dies: usize = 0;
    let mut lot = Lot::default();
    let mut wafers: Vec<Wafer> = Vec::new();
    let mut current_wafer: String = String::new();
    let mut bins_soft: Vec<BinRow> = Vec::new();
    let mut bins_hard: Vec<BinRow> = Vec::new();
    let mut tests: Vec<TestAgg> = Vec::new();
    let mut datatexts: Vec<DataText> = Vec::new();
    let mut open_parts: HashMap<(u8, u8), Vec<DieVal>> = HashMap::new();
    let mut last_die: HashMap<(u8, u8), (usize, usize)> = HashMap::new();
    let mut before_prr = false;
    let mut last_part_id = String::new();
    let mut current_wafer_idx: Option<usize> = None;
    let mut site_map: HashMap<u8, (u32, u32, u32)> = HashMap::new();

    let ensure_wafer = |wafers: &mut Vec<Wafer>, id: &str, start: Option<u32>| -> usize {
        if let Some(i) = wafers.iter().position(|w| w.id == id) { return i; }
        wafers.push(Wafer { id: id.to_string(), total: 0, pass: 0, fail: 0, start_t: start, finish_t: None, part_cnt: None, good_cnt: None, dies: Vec::new() });
        wafers.len() - 1
    };

    let ensure_test = |tests: &mut Vec<TestAgg>, p: &PtrDec| -> usize {
        if let Some(i) = tests.iter().position(|t| t.num == p.test_num && t.txt == p.test_txt) { return i; }
        tests.push(TestAgg {
            num: p.test_num, txt: p.test_txt.clone(), units: p.units.clone(), lo: p.lo, hi: p.hi,
            n: 0, fails: 0, sum: 0.0, sum_sq: 0.0, min: None, max: None, samples: Vec::new(), points: Vec::new(),
        });
        tests.len() - 1
    };

    while pos < bytes.len() {
        if pos + 4 > bytes.len() { return Err(format!("STDF 在第 {pos} 字节处截断：record 头不完整")); }
        let rec_len = u16_at(bytes, pos, le) as usize;
        let typ = bytes[pos + 2];
        let sub = bytes[pos + 3];
        let start = pos + 4;
        let end = start + rec_len;
        if end > bytes.len() {
            return Err(format!("STDF 在第 {pos} 字节处截断：record ({typ},{sub}) 声明 {rec_len} 字节，只剩 {}", bytes.len().saturating_sub(start)));
        }
        records += 1;
        pos = end;
        let mut r = R::new(bytes, start, end, le);

        match (typ, sub) {
            (1, 10) => {
                let _ = r.u32(); let _ = r.u32(); let _ = r.u8();
                let _ = r.u8(); let _ = r.u8(); let _ = r.u8(); let _ = r.u16(); let _ = r.u8();
                let names = ["lot_id", "part_typ", "node_nam", "tstr_typ", "job_nam", "job_rev", "sblot_id", "oper_nam", "exec_typ", "exec_ver",
                    "test_cod", "tst_temp", "user_txt", "aux_file", "pkg_typ", "family_id", "date_cod", "facil_id", "floor_id", "proc_id",
                    "oper_frq", "spec_nam", "spec_ver", "flow_id", "setup_id", "dsgn_rev", "eng_id", "rom_cod", "serl_num", "supr_nam"];
                for (i, _key) in names.iter().enumerate() {
                    let val = r.cn().unwrap_or_default();
                    match i {
                        0 => lot.lot_id = clip(&val, 80),
                        1 => lot.part_typ = clip(&val, 80),
                        2 => lot.node_nam = clip(&val, 80),
                        3 => lot.tstr_typ = clip(&val, 80),
                        4 => lot.job_nam = clip(&val, 80),
                        7 => lot.oper_nam = clip(&val, 80),
                        15 => lot.family_id = clip(&val, 80),
                        _ => {}
                    }
                }
            }
            (1, 20) => {
                let finish = r.u32();
                lot.finish_t = finish;
                let _ = r.u8(); let _ = r.cn(); let _ = r.cn();
            }
            (2, 10) => {
                let _ = r.u8(); let _ = r.u8(); let start_t = r.u32();
                current_wafer = clip(&r.cn().unwrap_or_default(), 80);
                if current_wafer.is_empty() { current_wafer = "?".to_string(); }
                current_wafer_idx = Some(ensure_wafer(&mut wafers, &current_wafer, start_t));
            }
            (2, 20) => {
                let _ = r.u8(); let _ = r.u8(); let finish_t = r.u32(); let _ = r.u32(); let _ = r.u32(); let _ = r.u32(); let part_cnt = r.u32(); let good_cnt = r.u32(); let _ = r.u32();
                let id_raw = clip(&r.cn().unwrap_or_default(), 80);
                let id = if id_raw.is_empty() { current_wafer.clone() } else { id_raw };
                let _ = r.cn(); let _ = r.cn(); let _ = r.cn(); let _ = r.cn(); let _ = r.cn();
                if let Some(wi) = wafers.iter().position(|w| w.id == id) {
                    let w = &mut wafers[wi];
                    w.finish_t = finish_t;
                    w.part_cnt = part_cnt.filter(|v| *v != U4_MISSING);
                    w.good_cnt = good_cnt.filter(|v| *v != U4_MISSING);
                }
            }
            (1, 50) | (1, 40) => {
                let is_soft = sub == 50;
                let _ = r.u8(); let _ = r.u8();
                let num = r.u16().unwrap_or(0); let _cnt = r.u32();
                let pf = r.u8().map(|v| String::from_utf8_lossy(&[v]).to_string()).unwrap_or_default();
                let name = clip(&r.cn().unwrap_or_default(), 80);
                let list = if is_soft { &mut bins_soft } else { &mut bins_hard };
                if let Some(row) = list.iter_mut().find(|b| b.bin == num) { row.name = name; row.pf = pf; }
                else { list.push(BinRow { bin: num, name, pf, count: 0 }); }
            }
            (5, 10) => {
                let head = expect_u8(r.u8()); let site = expect_u8(r.u8());
                open_parts.insert((head, site), Vec::new());
                before_prr = true;
            }
            (5, 20) => {
                let head = expect_u8(r.u8()); let site = expect_u8(r.u8());
                let part_flg = expect_u8(r.u8());
                let _num_test = r.u16(); let hard = r.u16().unwrap_or(0); let soft = r.u16().unwrap_or(0);
                let x = r.i16().unwrap_or(0); let y = r.i16().unwrap_or(0); let _test_t = r.u32();
                let part_id = clip(&r.cn().unwrap_or_default(), 60);
                let status = dut_status(part_flg, soft);
                if status == 2 {
                    superseded += 1;
                    open_parts.remove(&(head, site));
                    before_prr = false;
                    last_part_id = part_id;
                    continue;
                }
                let pass = status == 1;
                {
                    let e = site_map.entry(site).or_insert((0, 0, 0));
                    e.0 += 1; if pass { e.1 += 1; } else { e.2 += 1; }
                }
                let wid = if current_wafer.is_empty() { "?".to_string() } else { current_wafer.clone() };
                let wi = match current_wafer_idx {
                    Some(i) if wafers.get(i).map(|w| w.id == wid).unwrap_or(false) => i,
                    _ => ensure_wafer(&mut wafers, &wid, None),
                };
                current_wafer_idx = Some(wi);
                let pending = open_parts.remove(&(head, site)).unwrap_or_default();
                let vals = pending.into_iter().take(MAX_DIE_VALS).collect();
                let w = &mut wafers[wi];
                w.total += 1; if pass { w.pass += 1; } else { w.fail += 1; }
                die_total += 1; if pass { die_pass += 1; }
                let bump = |list: &mut Vec<BinRow>, bin: u16| {
                    if let Some(row) = list.iter_mut().find(|b| b.bin == bin) { row.count += 1; }
                    else { list.push(BinRow { bin, name: String::new(), pf: String::new(), count: 1 }); }
                };
                bump(&mut bins_soft, soft); bump(&mut bins_hard, hard);
                if map_dies < MAX_MAP_DIES {
                    w.dies.push(Die { x, y, hard, soft, pass, part_id: part_id.clone(), site, vals });
                    let di = w.dies.len() - 1;
                    last_die.insert((head, site), (wi, di));
                    map_dies += 1;
                } else { map_truncated = true; }
                before_prr = false;
                last_part_id = part_id;
            }
            (15, 10) | (15, 15) | (15, 20) => {
                let p = if sub == 10 { decode_ptr(&mut r) } else if sub == 15 { decode_mpr(&mut r) } else { decode_ftr(&mut r) };
                if let Some(p) = p {
                    ptr_count += 1;
                    let ti = ensure_test(&mut tests, &p);
                    {
                        let t = &mut tests[ti];
                        if t.units.is_empty() && !p.units.is_empty() { t.units = p.units.clone(); }
                        if t.lo.is_none() && p.lo.is_some() { t.lo = p.lo; }
                        if t.hi.is_none() && p.hi.is_some() { t.hi = p.hi; }
                        t.n += 1;
                        let fail = p.test_flg & 0x80 != 0;
                        if fail { t.fails += 1; }
                        if let Some(v) = p.result {
                            if v.is_finite() {
                                t.sum += v; t.sum_sq += v * v;
                                t.min = Some(t.min.map(|m| m.min(v)).unwrap_or(v));
                                t.max = Some(t.max.map(|m| m.max(v)).unwrap_or(v));
                                if t.samples.len() < 5000 { t.samples.push(v); }
                            }
                        }
                    }
                    let val = p.result.unwrap_or(0.0);
                    let fail = p.test_flg & 0x80 != 0;
                    let dv = DieVal { num: p.test_num, value: val, fail };
                    let key = (p.head, p.site);
                    if let Some(buf) = open_parts.get_mut(&key) {
                        if buf.len() < MAX_DIE_VALS { buf.push(dv); }
                    } else if let Some(&(wi, di)) = last_die.get(&key) {
                        if let Some(die) = wafers.get_mut(wi).and_then(|w| w.dies.get_mut(di)) {
                            if die.vals.len() < MAX_DIE_VALS { die.vals.push(dv); }
                        }
                    }
                }
            }
            (50, 30) => {
                let text = clip(&r.cn().unwrap_or_default(), 2000);
                if !text.is_empty() && datatexts.len() < MAX_DATATEXTS {
                    datatexts.push(DataText { record: "DTR", before_prr, wafer: current_wafer.clone(), part: if before_prr { String::new() } else { last_part_id.clone() }, text });
                }
            }
            (50, 15) => {
                let lines = decode_gdr(&mut r, le);
                let text = clip(&lines.join("\n"), 2000);
                if !text.is_empty() && datatexts.len() < MAX_DATATEXTS {
                    datatexts.push(DataText { record: "GDR", before_prr, wafer: current_wafer.clone(), part: if before_prr { String::new() } else { last_part_id.clone() }, text });
                }
            }
            (0, 10) | (0, 20) | (1, 30) => {}
            _ => { unknown += 1; }
        }
    }

    if lot.lot_id.is_empty() && wafers.is_empty() && tests.is_empty() {
        return Err("文件里没有可识别的 STDF 记录（可能不是 STDF V4 文件）".to_string());
    }

    // 逐 DUT 趋势点（按 wafer / die 顺序；每测试最多 4000 点）
    if detailed {
        let mut by_num: HashMap<u32, usize> = HashMap::new();
        for (i, t) in tests.iter().enumerate() {
            by_num.entry(t.num).or_insert(i);
        }
        let mut seqs: Vec<u32> = vec![0; tests.len()];
        for w in wafers.iter() {
            for d in w.dies.iter() {
                for v in d.vals.iter() {
                    if let Some(&ti) = by_num.get(&v.num) {
                        let t = &mut tests[ti];
                        if t.points.len() < MAX_TREND_POINTS {
                            let i = seqs[ti];
                            seqs[ti] += 1;
                            t.points.push(TrendPoint { i, v: v.value, fail: v.fail, wafer: w.id.clone(), part: d.part_id.clone(), x: d.x, y: d.y, site: d.site });
                        }
                    }
                }
            }
        }
    }

    // sites 汇总（在 PRR 时累计，超过 wafer map die 上限也不丢）
    let mut sites: Vec<(u8, u32, u32, u32)> = site_map.into_iter().map(|(s, (t, p, f))| (s, t, p, f)).collect();
    sites.sort_by_key(|x| x.0);

    let mut out = String::new();
    out.push_str("{\"file\":{");
    out.push_str(&format!("\"name\":\"{}\",\"bytes\":{},\"records\":{},\"endian\":\"{}\",\"stdfVer\":{},\"parsedAt\":0",
        esc(name), bytes.len(), records, if le { "little" } else { "big" }, if bytes.len() > 5 { bytes[5] } else { 0 }));
    out.push_str("},\"meta\":{");
    out.push_str(&format!("\"lotId\":\"{}\",\"partTyp\":\"{}\",\"familyId\":\"{}\",\"nodeNam\":\"{}\",\"tstrTyp\":\"{}\",\"jobNam\":\"{}\",\"operNam\":\"{}\",\"setupT\":null,\"startT\":null,\"finishT\":{}",
        esc(&lot.lot_id), esc(&lot.part_typ), esc(&lot.family_id), esc(&lot.node_nam), esc(&lot.tstr_typ), esc(&lot.job_nam), esc(&lot.oper_nam), opt_i(lot.finish_t)));
    out.push_str("},\"summary\":{");
    let yield_pct = if die_total > 0 { Some((die_pass as f64 / die_total as f64) * 100.0) } else { None };
    out.push_str(&format!("\"total\":{},\"pass\":{},\"fail\":{},\"yieldPct\":{},\"wafers\":{},\"tests\":{},\"measurements\":{},\"superseded\":{},\"unknownRecords\":{},\"mapTruncated\":{}",
        die_total, die_pass, die_total - die_pass, opt_num(yield_pct), wafers.len(), tests.len(), ptr_count, superseded, unknown, if map_truncated { "true" } else { "false" }));
    out.push_str("},\"wafers\":[");
    wafers.sort_by(|a, b| a.id.cmp(&b.id));
    for (wi, w) in wafers.iter().enumerate() {
        if wi > 0 { out.push(','); }
        let yp = if w.total > 0 { Some(w.pass as f64 / w.total as f64 * 100.0) } else { None };
        out.push_str(&format!("{{\"waferId\":\"{}\",\"total\":{},\"pass\":{},\"fail\":{},\"yieldPct\":{},\"startT\":{},\"finishT\":{},\"partCnt\":{},\"goodCnt\":{},\"dies\":[",
            esc(&w.id), w.total, w.pass, w.fail, opt_num(yp), opt_i(w.start_t), opt_i(w.finish_t), opt_i(w.part_cnt), opt_i(w.good_cnt)));
        for (di, d) in w.dies.iter().enumerate() {
            if di > 0 { out.push(','); }
            out.push_str(&format!("{{\"x\":{},\"y\":{},\"hard\":{},\"soft\":{},\"pass\":{},\"partId\":\"{}\",\"site\":{},\"vals\":[",
                d.x, d.y, d.hard, d.soft, if d.pass { "true" } else { "false" }, esc(&d.part_id), d.site));
            if detailed {
                for (vi, v) in d.vals.iter().enumerate() {
                    if vi > 0 { out.push(','); }
                    out.push_str(&format!("[{},{},{}]", v.num, num(v.value), if v.fail { 1 } else { 0 }));
                }
            }
            out.push_str("]}");
        }
        out.push_str("]}");
    }
    out.push_str("],\"bins\":{\"soft\":[");
    let write_bins = |list: &mut Vec<BinRow>, out: &mut String| {
        list.sort_by(|a, b| b.count.cmp(&a.count));
        let mut first = true;
        for b in list.iter() {
            if !first { out.push(','); } first = false;
            let pct = if die_total > 0 { b.count as f64 / die_total as f64 * 100.0 } else { 0.0 };
            let name = if b.name.is_empty() { format!("{}Bin {}", b.pf, b.bin) } else { b.name.clone() };
            out.push_str(&format!("{{\"bin\":\"{}\",\"binNum\":{},\"name\":\"{}\",\"pf\":\"{}\",\"count\":{},\"pct\":{}}}",
                b.bin, b.bin, esc(&name.trim()), esc(&b.pf), b.count, num(pct)));
        }
    };
    write_bins(&mut bins_soft, &mut out);
    out.push_str("],\"hard\":[");
    write_bins(&mut bins_hard, &mut out);
    out.push_str("]},\"sites\":[");
    for (si, s) in sites.iter().enumerate() {
        if si > 0 { out.push(','); }
        let yp = if s.1 > 0 { Some(s.2 as f64 / s.1 as f64 * 100.0) } else { None };
        out.push_str(&format!("{{\"site\":{},\"total\":{},\"pass\":{},\"fail\":{},\"yieldPct\":{}}}", s.0, s.1, s.2, s.3, opt_num(yp)));
    }
    out.push_str("],\"tests\":[");
    tests.sort_by_key(|t| t.num);
    for (ti, t) in tests.iter().enumerate() {
        if ti > 0 { out.push(','); }
        let mean = if t.n > 0 { t.sum / t.n as f64 } else { 0.0 };
        let var = if t.n > 1 { (t.sum_sq / t.n as f64 - mean * mean).max(0.0) } else { 0.0 };
        let std = var.sqrt();
        let cpk = if std > 0.0 { match (t.lo, t.hi) { (Some(lo), Some(hi)) => Some(((hi - mean) / (3.0 * std)).min((mean - lo) / (3.0 * std))), _ => None } } else { None };
        let med = median_of(&t.samples);
        let (hmin, hmax, edges, counts) = histogram(&t.samples, 16);
        out.push_str(&format!("{{\"testNum\":{},\"testTxt\":\"{}\",\"units\":\"{}\",\"loLimit\":{},\"hiLimit\":{},\"n\":{},\"fails\":{},\"min\":{},\"max\":{},\"mean\":{},\"median\":{},\"std\":{},\"cpk\":{},\"hist\":{{\"bins\":16,\"min\":{},\"max\":{},\"edges\":[",
            t.num, esc(&t.txt), esc(&t.units), opt_num(t.lo), opt_num(t.hi), t.n, t.fails, opt_num(t.min), opt_num(t.max), if t.n > 0 { num(mean) } else { "null".to_string() }, opt_num(med), num(std), opt_num(cpk), opt_num(hmin), opt_num(hmax)));
        for (i, e) in edges.iter().enumerate() { if i > 0 { out.push(','); } out.push_str(&num(*e)); }
        out.push_str("],\"counts\":[");
        for (i, c) in counts.iter().enumerate() { if i > 0 { out.push(','); } out.push_str(&c.to_string()); }
        out.push_str("]},\"points\":[");
        if detailed {
            for (pi, p) in t.points.iter().enumerate() {
                if pi > 0 { out.push(','); }
                out.push_str(&format!("{{\"i\":{},\"v\":{},\"fail\":{},\"wafer\":\"{}\",\"part\":\"{}\",\"x\":{},\"y\":{},\"site\":{}}}",
                    p.i, num(p.v), if p.fail { "true" } else { "false" }, esc(&p.wafer), esc(&p.part), p.x, p.y, p.site));
            }
        }
        out.push_str("]}");
    }
    out.push_str("],\"datatexts\":[");
    for (di, d) in datatexts.iter().enumerate() {
        if di > 0 { out.push(','); }
        out.push_str(&format!("{{\"record\":\"{}\",\"beforePrr\":{},\"wafer\":\"{}\",\"part\":\"{}\",\"text\":\"{}\"}}",
            d.record, if d.before_prr { "true" } else { "false" }, esc(&d.wafer), esc(&d.part), esc(&d.text)));
    }
    out.push_str("],\"warnings\":[]}");
    Ok(out)
}

fn histogram(samples: &[f64], bins: usize) -> (Option<f64>, Option<f64>, Vec<f64>, Vec<u32>) {
    if samples.is_empty() { return (None, None, Vec::new(), Vec::new()); }
    let mut min = f64::INFINITY; let mut max = f64::NEG_INFINITY;
    for &v in samples { if v < min { min = v; } if v > max { max = v; } }
    let span = if (max - min).abs() < f64::EPSILON { 1.0 } else { max - min };
    let mut counts = vec![0u32; bins];
    for &v in samples {
        let idx = (((v - min) / span) * bins as f64).floor() as isize;
        let idx = idx.clamp(0, bins as isize - 1) as usize;
        counts[idx] += 1;
    }
    let edges = (0..=bins).map(|i| (min + span * i as f64 / bins as f64 * 1_000_000.0).round() / 1_000_000.0).collect();
    (Some(min), Some(max), edges, counts)
}
