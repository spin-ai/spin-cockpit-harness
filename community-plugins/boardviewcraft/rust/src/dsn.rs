//! OrCAD Capture .DSN/.DCN schematic reader (Rust port of the format reference
//! in ecad-viewer docs/dsn-format.md): CFB streams -> pages -> wires / net names /
//! placed parts / pins / graphics / dangling port flags -> compact JSON.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write;

use crate::cfb;
use crate::util::{esc, ri32, ri16, ru16, ru32};

const MAX_STREAM: usize = 64 * 1024 * 1024;
const PREAMBLE: [u8; 4] = [0xFF, 0xE4, 0x5C, 0x39];
const REFDES_OK: &[u8] = b"URCLDQJXYTFKPWVAS";

#[derive(Clone)]
struct Wire { nid: u32, x1: i32, y1: i32, x2: i32, y2: i32 }

#[derive(Clone)]
struct Text { x: i32, y: i32, h: i32, s: String }

#[derive(Default, Clone)]
struct Graphics {
    lines: Vec<[i32; 4]>,
    rects: Vec<[i32; 4]>,
    texts: Vec<Text>,
    polys: Vec<Vec<[i32; 2]>>,
}

#[derive(Clone, Debug)]
struct Pin { idx: u16, x: i32, y: i32 }

#[derive(Clone)]
struct Instance { designator: String, package: String, pins: Vec<Pin> }

#[derive(Clone)]
struct SymPin { name: String, x: i32, y: i32 }

#[derive(Clone)]
struct Connector { x: i32, y: i32, kind: &'static str, orient: &'static str, net: String, key: String, dir: String }

#[derive(Clone)]
struct OutPin { x: i32, y: i32, key: String, idx: String, name: String }

#[derive(Clone)]
struct OutPart { des: String, pkg: String, sym: String, box_: Option<[i32; 4]>, pins: Vec<OutPin> }

struct Sheet {
    id: String,
    view: String,
    page: String,
    bbox: [i32; 4],
    frame: Option<[i32; 4]>,
    wires: Vec<[i32; 4]>,
    wire_keys: Vec<String>,
    parts: Vec<OutPart>,
    labels: Vec<(i32, i32, String, String)>,
    graphics: Graphics,
    junctions: Vec<[i32; 2]>,
    connectors: Vec<Connector>,
    nets: BTreeMap<String, String>,
    heading: String,
}

fn sane4(a: i32, b: i32, c: i32, d: i32) -> bool { (a, b, c, d).0 >= -5000 && a <= 80000 && b >= -5000 && b <= 80000 && c >= -5000 && c <= 80000 && d >= -5000 && d <= 80000 }

fn find_sub(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= hay.len() || needle.len() > hay.len() - from { return None; }
    let first = needle[0];
    let mut i = from;
    let last = hay.len() - needle.len();
    while i <= last {
        if hay[i] == first && &hay[i..i + needle.len()] == needle {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn detect_net_window(data: &[u8]) -> Option<u16> {
    let n = data.len();
    if n < 32 { return None; }
    let mut counts: HashMap<u16, usize> = HashMap::new();
    for o in 0..n.saturating_sub(28) {
        if ru32(data, o + 8) != 0x30 { continue; }
        let nid = ru32(data, o + 4);
        let hi = (nid >> 16) as u16;
        if hi == 0 { continue; }
        let x1 = ri32(data, o + 12);
        let y1 = ri32(data, o + 16);
        let x2 = ri32(data, o + 20);
        let y2 = ri32(data, o + 24);
        if (x1, y1) == (x2, y2) { continue; }
        if [x1, y1, x2, y2].iter().all(|v| v.abs() < 100000) {
            *counts.entry(hi).or_insert(0) += 1;
        }
    }
    counts.into_iter().max_by_key(|(_, c)| *c).map(|(k, _)| k)
}

fn parse_net_names(data: &[u8], net_win: u16) -> HashMap<u32, String> {
    let mut names = HashMap::new();
    let n = data.len();
    let mut o = 0usize;
    while o + 7 < n {
        let vid = ru32(data, o);
        if (vid >> 16) as u16 == net_win {
            let ln = ru16(data, o + 4) as usize;
            if ln > 0 && ln < 64 && o + 6 + ln < n {
                let s = &data[o + 6..o + 6 + ln];
                if !s.is_empty() && s.iter().all(|&c| (32..127).contains(&c)) && data[o + 6 + ln] == 0 {
                    names.entry(vid).or_insert_with(|| s.iter().map(|&b| b as char).collect());
                    o += 6 + ln + 1;
                    continue;
                }
            }
        }
        o += 1;
    }
    names
}

fn parse_wires(data: &[u8], net_win: u16) -> (Vec<Wire>, HashSet<u16>) {
    let mut wires = Vec::new();
    let mut objhi: HashMap<u16, usize> = HashMap::new();
    let n = data.len();
    for o in 0..n.saturating_sub(28) {
        let nid = ru32(data, o + 4);
        if (nid >> 16) as u16 != net_win { continue; }
        if ru32(data, o + 8) != 0x30 { continue; }
        let x1 = ri32(data, o + 12);
        let y1 = ri32(data, o + 16);
        let x2 = ri32(data, o + 20);
        let y2 = ri32(data, o + 24);
        if (x1, y1) == (x2, y2) { continue; }
        if !(x1.abs() < 100000 && y1.abs() < 100000 && x2.abs() < 100000 && y2.abs() < 100000) { continue; }
        wires.push(Wire { nid, x1, y1, x2, y2 });
        let h = (ru32(data, o) >> 16) as u16;
        if h != 0 { *objhi.entry(h).or_insert(0) += 1; }
    }
    let obj_wins = objhi.into_iter().filter(|(_, c)| *c >= 2).map(|(k, _)| k).collect();
    (wires, obj_wins)
}

fn parse_graphics(data: &[u8]) -> Graphics {
    let mut g = Graphics::default();
    let n = data.len();
    let mut o = 0usize;
    while o + 12 < n {
        let t = data[o];
        if data[o + 1] == t && (0x28..=0x2e).contains(&t) {
            let ln = ru32(data, o + 2) as usize;
            if ln > 0 && ln < 20000
                && data.get(o + 6..o + 10).map(|s| s == [0, 0, 0, 0]).unwrap_or(false)
                && o + 10 + ln <= n
            {
                let body = o + 10;
                let mut ok = true;
                match t {
                    0x29 if ln >= 16 => {
                        let x1 = ri32(data, body); let y1 = ri32(data, body + 4);
                        let x2 = ri32(data, body + 8); let y2 = ri32(data, body + 12);
                        if sane4(x1, y1, x2, y2) { g.lines.push([x1, y1, x2, y2]); } else { ok = false; }
                    }
                    0x28 if ln >= 16 => {
                        let x1 = ri32(data, body); let y1 = ri32(data, body + 4);
                        let x2 = ri32(data, body + 8); let y2 = ri32(data, body + 12);
                        if sane4(x1, y1, x2, y2) { g.rects.push([x1, y1, x2, y2]); } else { ok = false; }
                    }
                    0x2e if ln >= 30 => {
                        let x1 = ri32(data, body); let y1 = ri32(data, body + 4);
                        let x2 = ri32(data, body + 8); let y2 = ri32(data, body + 12);
                        let px = ri32(data, body + 16); let py = ri32(data, body + 20);
                        let sb = body + 30;
                        let mut e = sb;
                        let end = body + ln;
                        while e < end && data[e] != 0 { e += 1; }
                        if sane4(x1, y1, x2, y2) && e > sb {
                            let s: String = data[sb..e].iter().map(|&b| b as char).collect();
                            g.texts.push(Text { x: px, y: py, h: (y2 - y1).abs().max(8), s });
                        } else { ok = false; }
                    }
                    0x2d if ln >= 6 => {
                        let cnt = ru16(data, body) as usize;
                        let mut pts = Vec::new();
                        for k in 0..cnt {
                            let po = body + 2 + k * 8;
                            if po + 8 > body + ln { break; }
                            let px = ri32(data, po); let py = ri32(data, po + 4);
                            if !sane4(px, py, px, py) { pts.clear(); break; }
                            pts.push([px, py]);
                        }
                        if pts.len() >= 2 { g.polys.push(pts); } else { ok = false; }
                    }
                    _ => { ok = false; }
                }
                if ok { o += 10 + ln; continue; }
            }
        }
        o += 1;
    }
    g
}

fn parse_pins_in(data: &[u8], a: usize, b: usize, endpoints: &HashMap<(i32, i32), u32>, obj_wins: &HashSet<u16>, bound: (i32, i32, i32, i32)) -> Vec<Pin> {
    let (lo_x, lo_y, hi_x, hi_y) = bound;
    let mut pins: HashMap<u32, Pin> = HashMap::new();
    let mut o = a;
    while o + 14 < b {
        let idx = ru16(data, o);
        let x = ru16(data, o + 2) as i32;
        let y = ru16(data, o + 4) as i32;
        let h = ru32(data, o + 6);
        let z = ru32(data, o + 10);
        let on_wire = endpoints.contains_key(&(x, y));
        let in_win = h != 0 && obj_wins.contains(&((h >> 16) as u16)) && lo_x <= x && x <= hi_x && lo_y <= y && y <= hi_y;
        if (1..=200).contains(&idx) && h != 0 && z == 0 && x > 0 && x < 60000 && y > 0 && y < 60000 && (on_wire || in_win) {
            pins.insert(h, Pin { idx, x, y });
            o += 14;
            continue;
        }
        o += 1;
    }
    let mut out: Vec<Pin> = pins.into_values().collect();
    out.sort_by_key(|p| (p.idx, p.x, p.y));
    out
}

fn parse_length_strings(data: &[u8], a: usize, b: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut o = a;
    while o + 2 < b {
        let ln = ru16(data, o) as usize;
        if ln > 0 && ln < 48 && o + 2 + ln < b {
            let s = &data[o + 2..o + 2 + ln];
            if s.iter().all(|&c| (32..127).contains(&c)) && data[o + 2 + ln] == 0 {
                out.push(s.iter().map(|&b| b as char).collect());
                o += 2 + ln + 1;
                continue;
            }
        }
        o += 1;
    }
    out
}

fn normal_headers(data: &[u8], min_len: usize) -> Vec<(usize, usize, String)> {
    let mut out = Vec::new();
    let needle = b".Normal\0";
    let mut from = 0usize;
    while let Some(pos) = find_sub(data, needle, from) {
        let end = pos + needle.len();
        let mut start = pos;
        let lower = pos.saturating_sub(48);
        while start > lower && (32..=126).contains(&data[start - 1]) {
            start -= 1;
        }
        let len = pos - start;
        if len >= min_len && len <= 48 {
            let name: String = data[start..pos].iter().map(|&b| b as char).collect();
            out.push((start, end, name));
        }
        from = end;
    }
    out
}

fn parse_instances(data: &[u8], endpoints: &HashMap<(i32, i32), u32>, obj_wins: &HashSet<u16>, bound: (i32, i32, i32, i32)) -> Vec<Instance> {
    let refs = normal_headers(data, 1);
    let bounds: Vec<usize> = refs.iter().map(|r| r.0).chain(std::iter::once(data.len())).collect();
    let mut insts = Vec::new();
    for (i, (_off, he, pkg)) in refs.iter().enumerate() {
        let end = bounds[i + 1];
        let after = *he;
        let strs = parse_length_strings(data, after, end);
        let real: Vec<&String> = strs.iter().filter(|s| s.as_str() != "'\"").collect();
        let designator = real.first().map(|s| (*s).clone()).unwrap_or_else(|| format!("?{i}"));
        let pins = parse_pins_in(data, after, end, endpoints, obj_wins, bound);
        insts.push(Instance { designator, package: pkg.clone(), pins });
    }
    insts
}

fn looks_passive(pkg: &str, des: &str) -> bool {
    let p = pkg.to_ascii_uppercase();
    if !p.is_empty() {
        return p.starts_with("RES") || p.starts_with("CAP") || p.starts_with("CAPP") || p.starts_with("IND")
            || p.starts_with("DIO") || p.starts_with("LED") || p.contains("CAPPOL");
    }
    matches!(des.chars().next().map(|c| c.to_ascii_uppercase()), Some('R' | 'C' | 'L' | 'D'))
}

fn two_terminals(mut pins: Vec<Pin>, pkg: &str, point_nets: &HashMap<(i32, i32), u32>) -> Vec<Pin> {
    if pins.len() == 2 || pins.is_empty() { return pins; }
    if pins.len() > 2 {
        pins.sort_by_key(|p| (p.idx, p.x, p.y));
        pins.truncate(2);
        return pins;
    }
    let p = pins[0].clone();
    let span = 40;
    let cands = if pkg.to_ascii_uppercase().ends_with('H') {
        [(p.x + span, p.y), (p.x - span, p.y)]
    } else {
        [(p.x, p.y + span), (p.x, p.y - span)]
    };
    let (tx, ty) = cands.iter().copied().find(|pt| !point_nets.contains_key(pt)).unwrap_or(cands[0]);
    let idx = if p.idx != 1 { 1 } else { 2 };
    vec![p, Pin { idx, x: tx, y: ty }]
}

fn classify(pkg: &str, des: &str, npins: usize) -> &'static str {
    let p = pkg.to_ascii_uppercase();
    let d = des.to_ascii_uppercase();
    if npins == 2 {
        if p.starts_with("RES") || p == "R" || d.starts_with('R') { return "res"; }
        if p.contains("CAPPOL") || p.contains("POL") || p.starts_with("CAPP") { return "cape"; }
        if p.starts_with("CAP") || p == "C" || d.starts_with('C') { return "cap"; }
        if p.starts_with("IND") || p == "L" || d.starts_with('L') { return "ind"; }
        if p.starts_with("DIO") || p.contains("LED") || d.starts_with('D')
            || p.starts_with("MBR") || p.starts_with("MUR") || p.starts_with("REC")
            || p.starts_with("BAV") || p.starts_with("BAT") || p.starts_with("1N") { return "diode"; }
    }
    "box"
}

fn parse_cache_symbols(cache: &[u8]) -> HashMap<String, Vec<SymPin>> {
    let hdrs = normal_headers(cache, 2);
    let mut out: HashMap<String, Vec<SymPin>> = HashMap::new();
    for (i, (_hs, he, name)) in hdrs.iter().enumerate() {
        let blk_end = if i + 1 < hdrs.len() { hdrs[i + 1].0 } else { cache.len() };
        let pins = symbol_pins(cache, *he, blk_end);
        if !pins.is_empty() && pins.len() >= out.get(name).map(|v| v.len()).unwrap_or(0) {
            out.insert(name.clone(), pins);
        }
    }
    out
}

fn symbol_pins(data: &[u8], a: usize, b: usize) -> Vec<SymPin> {
    let mut pins = Vec::new();
    let mut magic = PREAMBLE.to_vec();
    magic.extend_from_slice(&[0, 0, 0, 0]);
    let mut o = a;
    while let Some(k) = find_sub(data, &magic, o) {
        if k >= b { break; }
        let p = k + 8;
        if p + 2 > b { break; }
        let ln = ru16(data, p) as usize;
        let nm_end = p + 2 + ln;
        if ln > 0 && ln < 18 && nm_end + 13 <= b && data[nm_end] == 0 {
            let nm = &data[p + 2..nm_end];
            if nm.iter().all(|&x| (33..127).contains(&x) && x != b'/' && x != b'\\') {
                let q = nm_end + 1;
                let sx = ri32(data, q + 4);
                let sy = ri32(data, q + 8);
                if sx.abs() < 5000 && sy.abs() < 5000 {
                    pins.push(SymPin { name: nm.iter().map(|&b| b as char).collect(), x: sx, y: sy });
                }
            }
        }
        o = k + 8;
    }
    pins
}

fn assign_pin_names(placed: &[(u16, i32, i32)], sym_pins: &[SymPin]) -> HashMap<u16, String> {
    let mut out = HashMap::new();
    if sym_pins.is_empty() || placed.is_empty() { return out; }
    let s: Vec<(i32, i32)> = sym_pins.iter().map(|p| (p.x, p.y)).collect();
    let p: Vec<(i32, i32)> = placed.iter().map(|x| (x.1, x.2)).collect();
    let tol = 12i32;
    let qk = |x: f64, y: f64| -> (i32, i32) { ((x / tol as f64).round() as i32, (y / tol as f64).round() as i32) };
    let mut pgrid: HashMap<(i32, i32), Vec<usize>> = HashMap::new();
    for (pi, &(px, py)) in p.iter().enumerate() {
        pgrid.entry(qk(px as f64, py as f64)).or_default().push(pi);
    }
    let xf = |pt: (i32, i32), r: u8, mir: bool| -> (i32, i32) {
        let (mut x, mut y) = pt;
        if mir { x = -x; }
        for _ in 0..r { let nx = -y; let ny = x; x = nx; y = ny; }
        (x, y)
    };
    let match_at = |t: &[(i32, i32)], tx: i32, ty: i32| -> HashMap<usize, usize> {
        let mut used: HashSet<usize> = HashSet::new();
        let mut m = HashMap::new();
        for (si, &(x, y)) in t.iter().enumerate() {
            let sx = x + tx; let sy = y + ty;
            let (kx, ky) = qk(sx as f64, sy as f64);
            let mut hit = None;
            'outer: for dx in -1..=1 {
                for dy in -1..=1 {
                    if let Some(list) = pgrid.get(&(kx + dx, ky + dy)) {
                        for &pi in list {
                            if !used.contains(&pi) && (p[pi].0 - sx).abs() < tol && (p[pi].1 - sy).abs() < tol {
                                hit = Some(pi);
                                break 'outer;
                            }
                        }
                    }
                }
            }
            if let Some(pi) = hit {
                used.insert(pi);
                m.insert(pi, si);
            }
        }
        m
    };
    let mut anchors: Vec<usize> = vec![0, p.len() / 2, p.len() - 1];
    anchors.sort_unstable(); anchors.dedup();
    let mut best: (usize, HashMap<usize, usize>) = (0, HashMap::new());
    'done: for r in 0..4u8 {
        for mir in [false, true] {
            let t: Vec<(i32, i32)> = s.iter().map(|&pt| xf(pt, r, mir)).collect();
            for &ai in &anchors {
                let (ax, ay) = p[ai];
                for &(tsx, tsy) in &t {
                    let m = match_at(&t, ax - tsx, ay - tsy);
                    if m.len() > best.0 {
                        best = (m.len(), m);
                        if best.0 == p.len() { break 'done; }
                    }
                }
            }
        }
    }
    if best.0 >= 2.max((placed.len() as f64 * 0.5) as usize) {
        for (pi, si) in best.1 {
            if let Some(name) = sym_pins.get(si).map(|x| x.name.clone()) {
                out.insert(placed[pi].0, name);
            }
        }
    }
    out
}

fn net_key(pageid: &str, nid: Option<u32>, names: &HashMap<u32, String>) -> String {
    if let Some(id) = nid {
        if let Some(n) = names.get(&id) {
            if !n.is_empty() { return n.clone(); }
        }
        format!("N${}:{:08x}", pageid, id)
    } else {
        String::new()
    }
}

fn part_box(pins: &[Pin]) -> Option<[i32; 4]> {
    if pins.is_empty() { return None; }
    let x0 = pins.iter().map(|p| p.x).min().unwrap_or(0);
    let x1 = pins.iter().map(|p| p.x).max().unwrap_or(0);
    let y0 = pins.iter().map(|p| p.y).min().unwrap_or(0);
    let y1 = pins.iter().map(|p| p.y).max().unwrap_or(0);
    let pad = 8;
    let w = (x1 - x0).max(16);
    let h = (y1 - y0).max(16);
    Some([x0 - pad, y0 - pad, w + 2 * pad, h + 2 * pad])
}

fn flag_kind(net: &str) -> &'static str {
    let u = net.to_ascii_uppercase();
    if u.is_empty() { return "port"; }
    if matches!(u.as_str(), "GND" | "DGND" | "AGND" | "PGND" | "GND_IN" | "GND_PE" | "VSS" | "0V")
        || u.starts_with("GND") || u.ends_with("GND") { return "gnd"; }
    if u.starts_with("VCC") || u.starts_with("VDD") || matches!(u.as_str(), "VCC" | "VDD" | "VEE" | "VTT" | "VREF" | "VBAT")
        || u.contains("VREF") || u.contains("VTT") { return "pwr"; }
    // leading signed number + V
    let bytes = u.as_bytes();
    let mut i = 0;
    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') { i += 1; }
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() { i += 1; }
    if i > start {
        if i < bytes.len() && bytes[i] == b'.' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_digit() { i += 1; }
        }
        if i < bytes.len() && bytes[i] == b'V' { return "pwr"; }
    }
    "port"
}

fn is_bus(key: &str) -> bool {
    let b = key.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'[' {
            let mut j = i + 1;
            let s = j;
            while j < b.len() && b[j].is_ascii_digit() { j += 1; }
            if j > s && j + 1 < b.len() && b[j] == b'.' && b[j + 1] == b'.' {
                j += 2;
                let s2 = j;
                while j < b.len() && b[j].is_ascii_digit() { j += 1; }
                if j > s2 && j < b.len() && b[j] == b']' { return true; }
            }
        }
        i += 1;
    }
    false
}

fn dangling_flags(wires: &[Wire], pins: &HashSet<(i32, i32)>, point_nets: &HashMap<(i32, i32), u32>, names: &HashMap<u32, String>, pageid: &str) -> Vec<Connector> {
    let mut deg: HashMap<(i32, i32), usize> = HashMap::new();
    let mut other: HashMap<(i32, i32), (i32, i32)> = HashMap::new();
    for w in wires {
        *deg.entry((w.x1, w.y1)).or_insert(0) += 1;
        *deg.entry((w.x2, w.y2)).or_insert(0) += 1;
        other.entry((w.x1, w.y1)).or_insert((w.x2, w.y2));
        other.entry((w.x2, w.y2)).or_insert((w.x1, w.y1));
    }
    let mut flags = Vec::new();
    for (&(dx, dy), &c) in &deg {
        if c != 1 || pins.contains(&(dx, dy)) { continue; }
        let nid = point_nets.get(&(dx, dy)).copied();
        let net = nid.and_then(|id| names.get(&id).cloned()).unwrap_or_default();
        let kind = flag_kind(&net);
        let (ox, oy) = other.get(&(dx, dy)).copied().unwrap_or((dx, dy));
        let vx = dx - ox; let vy = dy - oy;
        let orient = if vx.abs() >= vy.abs() { if vx > 0 { "r" } else { "l" } } else if vy > 0 { "d" } else { "u" };
        let key = net_key(pageid, nid, names);
        flags.push(Connector { x: dx, y: dy, kind, orient, net, key, dir: String::new() });
    }
    flags.sort_by_key(|f| (f.x, f.y));
    flags
}

fn port_directions(data: &[u8], flags: &[Connector]) -> HashMap<String, String> {
    let mut coords: HashMap<(i32, i32), &Connector> = HashMap::new();
    for f in flags { coords.insert((f.x, f.y), f); }
    // find (PORTxxx|OFFPAGExxx)-[LR]\0
    let mut groups: HashMap<String, Vec<(String, i32, i32)>> = HashMap::new();
    let n = data.len();
    let mut i = 0usize;
    while i + 8 < n {
        let rest = &data[i..];
        let is_port = rest.starts_with(b"PORT") || rest.starts_with(b"OFFPAGE");
        if is_port {
            // consume [A-Z]+ then -[LR]\0
            let mut j = i;
            if rest.starts_with(b"OFFPAGE") { j += 7; } else { j += 4; }
            while j < n && data[j].is_ascii_uppercase() { j += 1; }
            if j + 3 < n && data[j] == b'-' && (data[j + 1] == b'L' || data[j + 1] == b'R') && data[j + 2] == 0 {
                let full = String::from_utf8_lossy(&data[i..j + 2]).into_owned();
                let base = String::from_utf8_lossy(&data[i..j]).into_owned();
                let k = j + 3 + 6;
                if k + 4 <= n {
                    let x = ri16(data, k) as i32;
                    let y = ri16(data, k + 2) as i32;
                    groups.entry(full).or_default().push((base, x, y));
                }
                i = j + 3;
                continue;
            }
        }
        i += 1;
    }
    let dir_of = |base: &str| -> &'static str {
        match base {
            "PORTRIGHT" => "out",
            "PORTLEFT" => "in",
            _ => "bi",
        }
    };
    let mut out = HashMap::new();
    for pts in groups.values() {
        let mut best = (0i32, 0i32, 0i32);
        let mut dx = -20;
        while dx <= 20 {
            let mut dy = -20;
            while dy <= 20 {
                let c = pts.iter().filter(|(_, x, y)| coords.contains_key(&(x + dx, y + dy))).count() as i32;
                if c > best.0 { best = (c, dx, dy); }
                dy += 5;
            }
            dx += 5;
        }
        let (c, dx, dy) = best;
        if c == 0 { continue; }
        for (base, x, y) in pts {
            if let Some(f) = coords.get(&(x + dx, y + dy)) {
                if !f.key.is_empty() {
                    out.entry(f.key.clone()).or_insert_with(|| dir_of(base).to_string());
                }
            }
        }
    }
    out
}

fn bus_stub_links(flags: &[Connector], out_wires: &[([i32; 4], String)]) -> Vec<([i32; 4], String)> {
    let mut bh: Vec<(i32, i32, i32)> = Vec::new();
    let mut bv: Vec<(i32, i32, i32)> = Vec::new();
    for (w, key) in out_wires {
        if !is_bus(key) { continue; }
        if w[1] == w[3] {
            bh.push((w[1], w[0].min(w[2]), w[0].max(w[2])));
        } else if w[0] == w[2] {
            bv.push((w[0], w[1].min(w[3]), w[1].max(w[3])));
        }
    }
    let mut links = Vec::new();
    for f in flags {
        if f.kind != "port" { continue; }
        let (x, y) = (f.x, f.y);
        let (ux, uy) = match f.orient { "u" => (0, -1), "d" => (0, 1), "l" => (-1, 0), _ => (1, 0) };
        let mut best: Option<i32> = None;
        let mut tgt: Option<[i32; 4]> = None;
        if uy != 0 {
            for &(by, xlo, xhi) in &bh {
                if xlo - 1 <= x && x <= xhi + 1 {
                    let d = (by - y) * uy;
                    if d > 0 && d <= 50 && best.map(|b| d < b).unwrap_or(true) {
                        best = Some(d);
                        tgt = Some([x, y, x, by]);
                    }
                }
            }
        } else {
            for &(bx, ylo, yhi) in &bv {
                if ylo - 1 <= y && y <= yhi + 1 {
                    let d = (bx - x) * ux;
                    if d > 0 && d <= 50 && best.map(|b| d < b).unwrap_or(true) {
                        best = Some(d);
                        tgt = Some([bx, y, x, y]);
                    }
                }
            }
        }
        if let Some(w) = tgt { links.push((w, f.key.clone())); }
    }
    links
}


fn parse_old_page(data: &[u8]) -> Option<(Vec<Wire>, HashMap<u32, String>, Vec<Instance>)> {
    let n = data.len();
    let mut wires = Vec::new();
    let mut seen_w: HashSet<(i32, i32, i32, i32, u32)> = HashSet::new();
    for o in 0..n.saturating_sub(28) {
        if ru32(data, o + 8) != 0x30 { continue; }
        let nid = ru32(data, o + 4);
        if nid == 0 { continue; }
        let x1 = ri32(data, o + 12);
        let y1 = ri32(data, o + 16);
        let x2 = ri32(data, o + 20);
        let y2 = ri32(data, o + 24);
        if (x1, y1) == (x2, y2) { continue; }
        if !(x1 > 0 && y1 > 0 && x2 > 0 && y2 > 0 && x1 < 60000 && y1 < 60000 && x2 < 60000 && y2 < 60000) { continue; }
        if seen_w.insert((x1, y1, x2, y2, nid)) {
            wires.push(Wire { nid, x1, y1, x2, y2 });
        }
    }
    // Legacy OrCAD 9/10 page streams use length-prefixed "<pkg>.Normal\0" headers.
    let mut hdrs: Vec<(usize, usize, String)> = Vec::new();
    let mut p = 0usize;
    while p + 4 < n {
        let ln = ru16(data, p) as usize;
        if (3..=48).contains(&ln) && p + 2 + ln < n {
            let s = &data[p + 2..p + 2 + ln];
            if s.iter().all(|&b| (32..127).contains(&b)) && s.ends_with(b".Normal") && data[p + 2 + ln] == 0 {
                let pkg = String::from_utf8_lossy(&s[..s.len() - 7]).to_string();
                hdrs.push((p, p + 2 + ln + 1, pkg));
                p = p + 2 + ln + 1;
                continue;
            }
        }
        p += 1;
    }
    let mut insts = Vec::new();
    for (i, (_off, he, pkg)) in hdrs.iter().enumerate() {
        let end = if i + 1 < hdrs.len() { hdrs[i + 1].0 } else { n };
        if *he >= end { continue; }
        let blk = &data[*he..end];
        let mut des: Option<String> = None;
        let mut q = 0usize;
        while q + 3 < blk.len() {
            let ln = ru16(blk, q) as usize;
            if (1..=20).contains(&ln) && q + 2 + ln < blk.len() {
                let s = &blk[q + 2..q + 2 + ln];
                if blk[q + 2 + ln] == 0
                    && s.iter().all(|&b| (32..127).contains(&b))
                    && s.first().map(|b| b.is_ascii_alphabetic()).unwrap_or(false)
                {
                    des = Some(s.iter().map(|&b| b as char).collect());
                    break;
                }
            }
            q += 1;
        }
        let mut pins_map: BTreeMap<u16, Pin> = BTreeMap::new();
        let mut q = 0usize;
        while q + 9 < blk.len() {
            if blk[q] == 0x10 && blk[q + 1] == 0 && blk[q + 2] == 0 {
                let idx = ru16(blk, q + 3);
                let x = ru16(blk, q + 5) as i32;
                let y = ru16(blk, q + 7) as i32;
                if (1..=200).contains(&idx) && x > 0 && x < 6000 && y > 0 && y < 6000 {
                    pins_map.entry(idx).or_insert(Pin { idx, x, y });
                }
            }
            q += 1;
        }
        let pins: Vec<Pin> = pins_map.into_values().collect();
        insts.push(Instance {
            designator: des.unwrap_or_else(|| format!("?{i}")),
            package: pkg.clone(),
            pins,
        });
    }
    if wires.is_empty() && insts.is_empty() { return None; }
    let mut names: HashMap<u32, String> = HashMap::new();
    for w in &wires {
        names.entry(w.nid).or_insert_with(|| format!("N{:03X}", w.nid));
    }
    Some((wires, names, insts))
}

fn build_old_sheet(data: &[u8], pageid: &str, view: String, page: String) -> Option<Sheet> {
    let (wires, names, insts) = parse_old_page(data)?;
    let mut point_nets: HashMap<(i32, i32), u32> = HashMap::new();
    for w in &wires {
        point_nets.insert((w.x1, w.y1), w.nid);
        point_nets.insert((w.x2, w.y2), w.nid);
    }
    let mut out_wires: Vec<([i32; 4], String)> = Vec::new();
    let mut net_used: BTreeMap<String, String> = BTreeMap::new();
    for w in &wires {
        let key = net_key(pageid, Some(w.nid), &names);
        net_used.entry(key.clone()).or_insert_with(|| names.get(&w.nid).cloned().unwrap_or_default());
        out_wires.push(([w.x1, w.y1, w.x2, w.y2], key));
    }
    let mut out_parts = Vec::new();
    for inst in &insts {
        let mut pins = inst.pins.clone();
        if looks_passive(&inst.package, &inst.designator) && pins.len() != 2 {
            pins = two_terminals(pins, &inst.package, &point_nets);
        }
        let sym = classify(&inst.package, &inst.designator, pins.len());
        let mut ppins = Vec::new();
        for p in &pins {
            let nid = point_nets.get(&(p.x, p.y)).copied();
            let key = net_key(pageid, nid, &names);
            if !key.is_empty() {
                net_used.entry(key.clone()).or_insert_with(|| nid.and_then(|id| names.get(&id).cloned()).unwrap_or_default());
            }
            ppins.push(OutPin { x: p.x, y: p.y, key, idx: p.idx.to_string(), name: String::new() });
        }
        out_parts.push(OutPart { des: inst.designator.clone(), pkg: inst.package.clone(), sym: sym.to_string(), box_: part_box(&pins), pins: ppins });
    }
    let mut endc: HashMap<(i32, i32), usize> = HashMap::new();
    for w in &wires {
        *endc.entry((w.x1, w.y1)).or_insert(0) += 1;
        *endc.entry((w.x2, w.y2)).or_insert(0) += 1;
    }
    let mut junctions: Vec<[i32; 2]> = endc.into_iter().filter(|(_, c)| *c >= 3).map(|((x, y), _)| [x, y]).collect();
    junctions.sort_by_key(|j| (j[0], j[1]));
    let mut xs: Vec<i32> = Vec::new();
    let mut ys: Vec<i32> = Vec::new();
    for (w, _) in &out_wires { xs.push(w[0]); xs.push(w[2]); ys.push(w[1]); ys.push(w[3]); }
    for p in &out_parts {
        if let Some(b) = p.box_ { xs.push(b[0]); xs.push(b[0] + b[2]); ys.push(b[1]); ys.push(b[1] + b[3]); }
    }
    if xs.is_empty() { return None; }
    let bbox = [
        *xs.iter().min().unwrap(), *ys.iter().min().unwrap(),
        *xs.iter().max().unwrap(), *ys.iter().max().unwrap(),
    ];
    let wire_rows: Vec<[i32; 4]> = out_wires.iter().map(|(w, _)| *w).collect();
    let wire_keys: Vec<String> = out_wires.iter().map(|(_, k)| k.clone()).collect();
    Some(Sheet {
        id: pageid.to_string(), view, page, bbox, frame: None,
        wires: wire_rows, wire_keys, parts: out_parts,
        labels: Vec::new(), graphics: Graphics::default(), junctions,
        connectors: Vec::new(), nets: net_used, heading: String::new(),
    })
}

fn build_sheets(streams: &[cfb::Stream], symbols: &HashMap<String, Vec<SymPin>>) -> Vec<Sheet> {
    let mut sheets = Vec::new();
    for st in streams {
        let lower = st.path.to_ascii_lowercase();
        if !(lower.starts_with("views/") && lower.contains("/pages/")) { continue; }
        let data = &st.data;
        let parts: Vec<&str> = st.path.split('/').collect();
        if parts.len() < 4 { continue; }
        let view = parts[1].to_string();
        let page = parts[parts.len() - 1].to_string();
        let pageid = format!("{}/{}", view, page);
        let graphics = parse_graphics(data);
        let Some(net_win) = detect_net_window(data) else {
            if let Some(sheet) = build_old_sheet(data, &pageid, view.clone(), page.clone()) {
                sheets.push(sheet);
                continue;
            }
            if graphics.lines.is_empty() && graphics.rects.is_empty() && graphics.texts.is_empty() {
                continue;
            }
            let xs: Vec<i32> = graphics.lines.iter().chain(graphics.rects.iter()).flat_map(|r| [r[0], r[2]]).collect();
            let ys: Vec<i32> = graphics.lines.iter().chain(graphics.rects.iter()).flat_map(|r| [r[1], r[3]]).collect();
            let (bbox, frame) = if !xs.is_empty() {
                let f = [xs.iter().min().copied().unwrap_or(0), ys.iter().min().copied().unwrap_or(0), xs.iter().max().copied().unwrap_or(0), ys.iter().max().copied().unwrap_or(0)];
                (f, Some(f))
            } else {
                ([0, 0, 100, 100], None)
            };
            let heading = graphics.texts.iter().max_by_key(|t| t.h).map(|t| t.s.replace(['\r', '\n'], " ")).unwrap_or_default();
            sheets.push(Sheet {
                id: pageid, view, page, bbox, frame, wires: vec![], wire_keys: vec![], parts: vec![], labels: vec![],
                graphics, junctions: vec![], connectors: vec![], nets: BTreeMap::new(), heading,
            });
            continue;
        };
        let (wires, obj_wins) = parse_wires(data, net_win);
        let names = parse_net_names(data, net_win);
        let mut point_nets: HashMap<(i32, i32), u32> = HashMap::new();
        for w in &wires {
            point_nets.insert((w.x1, w.y1), w.nid);
            point_nets.insert((w.x2, w.y2), w.nid);
        }
        let gl = graphics.lines.iter().chain(graphics.rects.iter()).collect::<Vec<_>>();
        let bound = if !gl.is_empty() {
            let xs: Vec<i32> = gl.iter().flat_map(|r| [r[0], r[2]]).collect();
            let ys: Vec<i32> = gl.iter().flat_map(|r| [r[1], r[3]]).collect();
            (
                xs.iter().min().copied().unwrap_or(0) - 25,
                ys.iter().min().copied().unwrap_or(0) - 25,
                xs.iter().max().copied().unwrap_or(0) + 25,
                ys.iter().max().copied().unwrap_or(0) + 25,
            )
        } else if !wires.is_empty() {
            let xs: Vec<i32> = wires.iter().flat_map(|w| [w.x1, w.x2]).collect();
            let ys: Vec<i32> = wires.iter().flat_map(|w| [w.y1, w.y2]).collect();
            (
                xs.iter().min().copied().unwrap_or(0) - 1000,
                ys.iter().min().copied().unwrap_or(0) - 1000,
                xs.iter().max().copied().unwrap_or(0) + 1000,
                ys.iter().max().copied().unwrap_or(0) + 1000,
            )
        } else {
            (-5000, -5000, 80000, 80000)
        };
        let insts = parse_instances(data, &point_nets, &obj_wins, bound);
        let mut out_wires: Vec<([i32; 4], String)> = Vec::new();
        let mut label_seen: HashMap<String, (i32, i32)> = HashMap::new();
        let mut net_used: BTreeMap<String, String> = BTreeMap::new();
        for w in &wires {
            let key = net_key(&pageid, Some(w.nid), &names);
            if let Some(n) = names.get(&w.nid) {
                if !n.is_empty() {
                    net_used.insert(key.clone(), n.clone());
                    label_seen.entry(key.clone()).or_insert(((w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2));
                }
            }
            out_wires.push(([w.x1, w.y1, w.x2, w.y2], key));
        }
        let mut out_parts = Vec::new();
        for inst in &insts {
            let mut pins = inst.pins.clone();
            if looks_passive(&inst.package, &inst.designator) && pins.len() != 2 {
                pins = two_terminals(pins, &inst.package, &point_nets);
            }
            let sym = classify(&inst.package, &inst.designator, pins.len());
            let pin_names: HashMap<u16, String> = if sym == "box" {
                if let Some(sp) = symbols.get(&inst.package) {
                    let placed: Vec<(u16, i32, i32)> = pins.iter().map(|p| (p.idx, p.x, p.y)).collect();
                    assign_pin_names(&placed, sp)
                } else { HashMap::new() }
            } else { HashMap::new() };
            let mut ppins = Vec::new();
            for p in &pins {
                let nid = point_nets.get(&(p.x, p.y)).copied();
                let key = net_key(&pageid, nid, &names);
                let pname = pin_names.get(&p.idx).cloned().unwrap_or_default();
                if !key.is_empty() {
                    net_used.entry(key.clone()).or_insert_with(|| nid.and_then(|id| names.get(&id).cloned()).unwrap_or_default());
                }
                ppins.push(OutPin { x: p.x, y: p.y, key, idx: p.idx.to_string(), name: pname });
            }
            out_parts.push(OutPart { des: inst.designator.clone(), pkg: inst.package.clone(), sym: sym.to_string(), box_: part_box(&pins), pins: ppins });
        }
        let pins_set: HashSet<(i32, i32)> = insts.iter().flat_map(|i| i.pins.iter().map(|p| (p.x, p.y))).collect();
        let mut flags = dangling_flags(&wires, &pins_set, &point_nets, &names, &pageid);
        let dirs = port_directions(data, &flags);
        for f in &mut flags {
            if let Some(d) = dirs.get(&f.key) { f.dir = d.clone(); }
        }
        let links = bus_stub_links(&flags, &out_wires);
        out_wires.extend(links);
        let flag_keys: HashSet<String> = flags.iter().filter(|f| !f.key.is_empty()).map(|f| f.key.clone()).collect();
        let mut labels = Vec::new();
        for (key, &(x, y)) in &label_seen {
            if flag_keys.contains(key) { continue; }
            if let Some(text) = net_used.get(key) {
                if !text.is_empty() { labels.push((x, y, text.clone(), key.clone())); }
            }
        }
        labels.sort_by_key(|l| (l.3.clone(), l.0, l.1));
        let mut endc: HashMap<(i32, i32), usize> = HashMap::new();
        for w in &wires {
            *endc.entry((w.x1, w.y1)).or_insert(0) += 1;
            *endc.entry((w.x2, w.y2)).or_insert(0) += 1;
        }
        let mut junctions: Vec<[i32; 2]> = endc.into_iter().filter(|(_, c)| *c >= 3).map(|((x, y), _)| [x, y]).collect();
        junctions.sort_by_key(|j| (j[0], j[1]));
        let mut fxs = Vec::new(); let mut fys = Vec::new();
        for r in graphics.lines.iter().chain(graphics.rects.iter()) { fxs.push(r[0]); fxs.push(r[2]); fys.push(r[1]); fys.push(r[3]); }
        let frame = if !fxs.is_empty() {
            Some([*fxs.iter().min().unwrap(), *fys.iter().min().unwrap(), *fxs.iter().max().unwrap(), *fys.iter().max().unwrap()])
        } else { None };
        let mut xs: Vec<i32> = Vec::new(); let mut ys: Vec<i32> = Vec::new();
        for (w, _) in &out_wires { xs.push(w[0]); xs.push(w[2]); ys.push(w[1]); ys.push(w[3]); }
        for p in &out_parts {
            if let Some(b) = p.box_ { xs.push(b[0]); xs.push(b[0] + b[2]); ys.push(b[1]); ys.push(b[1] + b[3]); }
        }
        if let Some(f) = frame { xs.push(f[0]); xs.push(f[2]); ys.push(f[1]); ys.push(f[3]); }
        let bbox = if !xs.is_empty() {
            [*xs.iter().min().unwrap(), *ys.iter().min().unwrap(), *xs.iter().max().unwrap(), *ys.iter().max().unwrap()]
        } else { [0, 0, 100, 100] };
        let heading = graphics.texts.iter().max_by_key(|t| t.h).map(|t| t.s.replace(['\r', '\n'], " ")).unwrap_or_default();
        let wire_flat: Vec<[i32; 4]> = out_wires.iter().map(|(w, _)| *w).collect();
        let wire_keys: Vec<String> = out_wires.iter().map(|(_, k)| k.clone()).collect();
        sheets.push(Sheet {
            id: pageid, view, page, bbox, frame, wires: wire_flat, wire_keys, parts: out_parts,
            labels, graphics, junctions, connectors: flags, nets: net_used, heading,
        });
    }
    sheets.sort_by(|a, b| a.id.cmp(&b.id));
    sheets
}

pub fn analyze(bytes: &[u8], name: &str, hint: &str) -> Result<String, String> {
    let streams = cfb::read_orcad_streams(bytes, MAX_STREAM)?;
    let cache = streams.iter().find(|s| s.path.eq_ignore_ascii_case("Cache")).map(|s| s.data.as_slice());
    let symbols = cache.map(parse_cache_symbols).unwrap_or_default();
    let sheets = build_sheets(&streams, &symbols);
    if sheets.is_empty() && streams.is_empty() {
        return Err("OrCAD 容器里没有找到可读的 Views/.../Pages/... 原理图流".into());
    }
    let total_parts: usize = sheets.iter().map(|s| s.parts.len()).sum();
    let total_wires: usize = sheets.iter().map(|s| s.wires.len()).sum();
    let mut out = String::with_capacity(256 * 1024);
    out.push_str("{\"format\":\"dsn\",\"kind\":\"schematic\",\"file\":{");
    let _ = write!(out, "\"name\":\"{}\",\"bytes\":{},\"parsedAt\":0,\"hint\":\"{}\"", esc(name), bytes.len(), esc(hint));
    out.push_str("},\"stats\":{");
    let _ = write!(out, "\"pages\":{},\"parts\":{},\"wires\":{},\"symbols\":{}", sheets.len(), total_parts, total_wires, symbols.len());
    out.push_str("},\"schematic\":{\"pages\":[");
    for (si, s) in sheets.iter().enumerate() {
        if si > 0 { out.push(','); }
        let _ = write!(out, "{{\"id\":\"{}\",\"view\":\"{}\",\"page\":\"{}\",\"heading\":\"{}\",\"bbox\":[{},{},{},{}],\"frame\":",
            esc(&s.id), esc(&s.view), esc(&s.page), esc(&s.heading), s.bbox[0], s.bbox[1], s.bbox[2], s.bbox[3]);
        match s.frame { Some(f) => { let _ = write!(out, "[{},{},{},{}]", f[0], f[1], f[2], f[3]); } None => out.push_str("null") }
        out.push_str(",\"wires\":[");
        for (wi, w) in s.wires.iter().enumerate() {
            if wi > 0 { out.push(','); }
            let _ = write!(out, "[{},{},{},{},\"{}\"]", w[0], w[1], w[2], w[3], esc(&s.wire_keys[wi]));
        }
        out.push_str("],\"parts\":[");
        for (pi, p) in s.parts.iter().enumerate() {
            if pi > 0 { out.push(','); }
            let _ = write!(out, "{{\"des\":\"{}\",\"pkg\":\"{}\",\"sym\":\"{}\",\"box\":", esc(&p.des), esc(&p.pkg), p.sym);
            match p.box_ { Some(b) => { let _ = write!(out, "[{},{},{},{}]", b[0], b[1], b[2], b[3]); } None => out.push_str("null") }
            out.push_str(",\"pins\":[");
            for (ki, pin) in p.pins.iter().enumerate() {
                if ki > 0 { out.push(','); }
                let _ = write!(out, "[{},{},\"{}\",\"{}\",\"{}\"]", pin.x, pin.y, esc(&pin.key), esc(&pin.idx), esc(&pin.name));
            }
            out.push_str("]}");
        }
        out.push_str("],\"labels\":[");
        for (li, (x, y, text, key)) in s.labels.iter().enumerate() {
            if li > 0 { out.push(','); }
            let _ = write!(out, "{{\"x\":{},\"y\":{},\"text\":\"{}\",\"key\":\"{}\"}}", x, y, esc(text), esc(key));
        }
        out.push_str("],\"graphics\":{\"lines\":[");
        for (li, r) in s.graphics.lines.iter().enumerate() {
            if li > 0 { out.push(','); }
            let _ = write!(out, "[{},{},{},{}]", r[0], r[1], r[2], r[3]);
        }
        out.push_str("],\"rects\":[");
        for (li, r) in s.graphics.rects.iter().enumerate() {
            if li > 0 { out.push(','); }
            let _ = write!(out, "[{},{},{},{}]", r[0], r[1], r[2], r[3]);
        }
        out.push_str("],\"texts\":[");
        for (li, t) in s.graphics.texts.iter().enumerate() {
            if li > 0 { out.push(','); }
            let _ = write!(out, "{{\"x\":{},\"y\":{},\"h\":{},\"s\":\"{}\"}}", t.x, t.y, t.h, esc(&t.s));
        }
        out.push_str("],\"polys\":[");
        for (li, poly) in s.graphics.polys.iter().enumerate() {
            if li > 0 { out.push(','); }
            out.push('[');
            for (pi, pt) in poly.iter().enumerate() {
                if pi > 0 { out.push(','); }
                let _ = write!(out, "[{},{}]", pt[0], pt[1]);
            }
            out.push(']');
        }
        out.push_str("]},\"junctions\":[");
        for (ji, j) in s.junctions.iter().enumerate() {
            if ji > 0 { out.push(','); }
            let _ = write!(out, "[{},{}]", j[0], j[1]);
        }
        out.push_str("],\"connectors\":[");
        for (ci, c) in s.connectors.iter().enumerate() {
            if ci > 0 { out.push(','); }
            let _ = write!(out, "{{\"x\":{},\"y\":{},\"kind\":\"{}\",\"orient\":\"{}\",\"net\":\"{}\",\"key\":\"{}\",\"dir\":\"{}\"}}",
                c.x, c.y, c.kind, c.orient, esc(&c.net), esc(&c.key), esc(&c.dir));
        }
        out.push_str("],\"nets\":{");
        for (ni, (k, v)) in s.nets.iter().enumerate() {
            if ni > 0 { out.push(','); }
            let _ = write!(out, "\"{}\":\"{}\"", esc(k), esc(v));
        }
        out.push_str("}}");
    }
    out.push_str("],\"symbols\":[");
    let mut names: Vec<&String> = symbols.keys().collect();
    names.sort();
    for (i, n) in names.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "\"{}\"", esc(n));
    }
    out.push_str("]}}");
    Ok(out)
}
