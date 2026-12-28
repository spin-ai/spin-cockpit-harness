//! Cadence Allegro .brd binary layout reader (Rust port of ecad-viewer
//! docs/brd-format.md): header / string table / validated net-object graph /
//! placements + pads / copper segments / pours / board outline / vias.
//! Scans by signatures + cross-links (version tolerant), never strict walking.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write;

use crate::util::{esc, ri32, ru16, ru32};

const SANE: f64 = 3_000_000.0;
const ETCH: u8 = 0x06;
const KEEPIN: u8 = 0x15;
const REFDES_OK: &[u8] = b"URCLDQJXYTFKPWVAS";

fn plausible_key(key: u32) -> bool { (1..0x200_0000).contains(&key) }
fn sane_pt(vals: &[f64]) -> bool { vals.iter().all(|v| *v > -SANE && *v < SANE) }
fn sane_i(vals: &[i32]) -> bool { vals.iter().all(|v| (*v as f64) > -SANE && (*v as f64) < SANE) }
fn printable_name(s: &str) -> bool { !s.is_empty() && s.len() < 100 && s.bytes().all(|b| (32..127).contains(&b)) }

fn cfp(d: &[u8], k: usize) -> f64 {
    let w0 = ru32(d, k) as u64;
    let w1 = ru32(d, k + 4) as u64;
    f64::from_bits((w0 << 32) | w1)
}

#[derive(Clone)]
struct ArcGeom { w: u32, sx: i32, sy: i32, ex: i32, ey: i32, cx: f64, cy: f64, r: f64 }

struct Shape { key: u32, cls: u8, sub: u8, net: Option<String>, first: u32, bbox: [i32; 4], off: usize }

struct Graph {
    nets: HashMap<u32, String>,
    x04s: HashMap<u32, String>,
    tracks: HashMap<u32, (u8, u8, Option<String>)>,
    shapes: Vec<Shape>,
    shape_keys: HashSet<u32>,
    segs_l: HashMap<u32, (usize, u32)>,
    segs_a: HashMap<u32, (usize, u32, ArcGeom)>,
    pads: Vec<(u32, i32, i32, i32, i32, Option<String>, u32, u8, u8)>,
    vias: Vec<(i32, i32, String)>,
}

struct Header { magic: u32, version_string: String, file_size: u32, type_counts: usize }

fn parse_header(d: &[u8]) -> Header {
    let magic = ru32(d, 0);
    let file_size = ru32(d, 32);
    let mut types: HashMap<u32, u32> = HashMap::new();
    let mut o = 24 * 4;
    while o + 8 <= d.len() {
        let idx = ru32(d, o);
        let cnt = ru32(d, o + 4);
        let max_idx = types.keys().copied().max().unwrap_or(0);
        if !(idx > 0 && idx < 4096) || (idx <= max_idx) || (cnt as usize) > d.len() {
            break;
        }
        types.insert(idx, cnt);
        o += 8;
        if types.len() > 200 { break; }
    }
    // first ASCII string 2..61 chars followed by NUL after the table
    let mut version_string = String::new();
    let mut i = o;
    while i + 2 < d.len() {
        if (32..127).contains(&d[i]) && (32..127).contains(&d[i + 1]) {
            let mut j = i + 2;
            while j < d.len() && (32..127).contains(&d[j]) && j - i < 61 { j += 1; }
            if j < d.len() && d[j] == 0 && j - i >= 2 {
                version_string = d[i..j].iter().map(|&b| b as char).collect();
                break;
            }
        }
        i += 1;
    }
    Header { magic, version_string, file_size, type_counts: types.len() }
}

fn parse_strings(d: &[u8]) -> HashMap<u32, String> {
    let mut strings = HashMap::new();
    let n = d.len();
    let mut p = 0x1200usize;
    while p + 4 < n && p < 3_000_000 {
        let sid = ru32(d, p);
        let mut e = p + 4;
        while e < n && d[e] != 0 { e += 1; }
        if e >= n { break; }
        let s = &d[p + 4..e];
        if s.len() < 256 && s.iter().all(|&b| (32..127).contains(&b)) {
            if !s.is_empty() {
                strings.entry(sid).or_insert_with(|| s.iter().map(|&b| b as char).collect());
            }
            p = (e + 1 + 3) & !3;
        } else {
            p += 4;
        }
    }
    strings
}

fn index_types(d: &[u8], types: &[u8]) -> HashMap<u32, (u8, usize)> {
    let mut k2o = HashMap::new();
    let n = d.len();
    let mut k = 0x1200usize;
    while k + 90 < n {
        let t = d[k];
        if types.contains(&t) {
            let key = ru32(d, k + 4);
            if (1..300_000).contains(&key) {
                k2o.entry(key).or_insert((t, k));
            }
        }
        k += 4;
    }
    k2o
}

fn resolve_padstack(d: &[u8], k2o: &HashMap<u32, (u8, usize)>, pkey: u32) -> Option<(&'static str, i32, i32, u16)> {
    let &(t, pk) = k2o.get(&pkey)?;
    if t != 0x1C { return None; }
    let layers = ru16(d, pk + 44);
    if layers > 60 { return None; }
    let ncomps = 21usize + layers as usize * 4;
    let comp = |i: usize| -> (u8, i32, i32) {
        let c = pk + 224 + i * 36;
        let ty = if c < d.len() { d[c] } else { 0 };
        (ty, ri32(d, c + 8), ri32(d, c + 12))
    };
    let (mut ty, mut w, mut h) = if layers <= 1 {
        comp(0)
    } else {
        let mut found = (0u8, 0i32, 0i32);
        for i in 1..ncomps.min(80) {
            let (tt, ww, hh) = comp(i);
            if tt != 0 && tt != 23 && ww > 0 && ww < 200_000 && hh > 0 && hh < 200_000 {
                found = (tt, ww, hh);
                break;
            }
        }
        found
    };
    if ty == 0 || !(w > 0 && w < 200_000 && h > 0 && h < 200_000) {
        // keep variables used on all paths
        ty = 0; w = 0; h = 0;
        let _ = (ty, w, h);
        return None;
    }
    let shape = match ty {
        2 => "round",
        6 => "rect",
        12 | 22 => "oblong",
        23 => "poly",
        _ => "rect",
    };
    Some((shape, w, h, layers))
}

struct Placement { x: i32, y: i32, side: u8, rot: u32, pads: Vec<(i32, i32, i32, i32, u8)> }

fn clamp_box(x1: i32, y1: i32, x2: i32, y2: i32, maxdim: i32) -> (i32, i32, i32, i32) {
    let cx = (x1 + x2) / 2; let cy = (y1 + y2) / 2;
    let hw = (x2 - x1).abs().min(maxdim) / 2;
    let hh = (y2 - y1).abs().min(maxdim) / 2;
    (cx - hw, cy - hh, cx + hw, cy + hh)
}

fn component_placements(d: &[u8], strings: &HashMap<u32, String>, scale: i32) -> BTreeMap<String, Placement> {
    let k2o = index_types(d, &[0x0D, 0x1C]);
    let mut idx07: HashMap<u32, usize> = HashMap::new();
    let n = d.len();
    let mut k = 0x1200usize;
    while k + 32 < n {
        if d[k] == 0x07 {
            let key = ru32(d, k + 4);
            if (1..300_000).contains(&key) { idx07.entry(key).or_insert(k); }
        }
        k += 4;
    }
    let mut comps: HashMap<u32, (String, i32, i32, u8, u32)> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 90 < n {
        if d[k] == 0x2D {
            let key = ru32(d, k + 4);
            if (1..300_000).contains(&key) {
                let cx = ri32(d, k + 32).saturating_mul(scale);
                let cy = ri32(d, k + 36).saturating_mul(scale);
                if cx >= 15000 && cy >= 15000 {
                    if let Some(&o7) = idx07.get(&ru32(d, k + 40)) {
                        if let Some(refdes) = strings.get(&ru32(d, o7 + 28)) {
                            let ok = refdes.bytes().next().map(|b| REFDES_OK.contains(&b)).unwrap_or(false)
                                && refdes.bytes().any(|b| b.is_ascii_digit());
                            if ok {
                                comps.insert(key, (refdes.clone(), cx, cy, d[k + 2], ru32(d, k + 28)));
                            }
                        }
                    }
                }
            }
        }
        k += 4;
    }
    let mut padmap: HashMap<u32, HashSet<(i32, i32, i32, i32, u8)>> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 90 < n {
        if d[k] == 0x32 {
            let par = ru32(d, k + 28);
            if comps.contains_key(&par) {
                let mut x1 = ri32(d, k + 68).saturating_mul(scale);
                let mut y1 = ri32(d, k + 72).saturating_mul(scale);
                let mut x2 = ri32(d, k + 76).saturating_mul(scale);
                let mut y2 = ri32(d, k + 80).saturating_mul(scale);
                let px = (x1 + x2) / 2; let py = (y1 + y2) / 2;
                if sane_i(&[x1, y1, x2, y2]) && px > 12000 && py > 12000 {
                    let mut shape = "rect";
                    let mut ps_opt = None;
                    if let Some(&(pt, po)) = k2o.get(&ru32(d, k + 36)) {
                        if pt == 0x0D {
                            ps_opt = resolve_padstack(d, &k2o, ru32(d, po + 28));
                        }
                    }
                    if let Some((sh, w, h, layers)) = ps_opt {
                        if layers > 1 {
                            shape = sh;
                            let ww = w.saturating_mul(scale);
                            let hh = h.saturating_mul(scale);
                            x1 = px - ww / 2; y1 = py - hh / 2; x2 = px + ww / 2; y2 = py + hh / 2;
                        } else {
                            shape = sh;
                        }
                    }
                    let rnd = if shape == "round" || shape == "oblong" { 1 } else { 0 };
                    let bx = clamp_box(x1.min(x2), y1.min(y2), x1.max(x2), y1.max(y2), 50000);
                    padmap.entry(par).or_default().insert((bx.0, bx.1, bx.2, bx.3, rnd));
                }
            }
        }
        k += 4;
    }
    let mut out: BTreeMap<String, Placement> = BTreeMap::new();
    for (ck, (refdes, cx, cy, side, rot)) in comps {
        let pads: Vec<_> = padmap.get(&ck).map(|s| s.iter().copied().collect()).unwrap_or_default();
        out.entry(refdes).or_insert(Placement { x: cx, y: cy, side, rot, pads });
    }
    out
}

fn arc_geom(d: &[u8], k: usize) -> Option<ArcGeom> {
    let w = ru32(d, k + 24);
    let sx = ri32(d, k + 28); let sy = ri32(d, k + 32);
    let ex = ri32(d, k + 36); let ey = ri32(d, k + 40);
    if !sane_i(&[sx, sy, ex, ey]) || w > 500_000 { return None; }
    let cx = cfp(d, k + 44); let cy = cfp(d, k + 52); let r = cfp(d, k + 60);
    if !(cx.is_finite() && cy.is_finite() && r.is_finite()) { return None; }
    if !(200.0 <= r && r < SANE) || !sane_pt(&[cx, cy]) { return None; }
    let tol = r * 0.02 + 60.0;
    if (((sx as f64) - cx).hypot((sy as f64) - cy) - r).abs() > tol { return None; }
    if (((ex as f64) - cx).hypot((ey as f64) - cy) - r).abs() > tol { return None; }
    Some(ArcGeom { w, sx, sy, ex, ey, cx, cy, r })
}

fn parse_graph(d: &[u8], strings: &HashMap<u32, String>) -> Graph {
    let n = d.len();
    let mut nets: HashMap<u32, String> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 60 < n {
        if d[k] == 0x1B && d[k + 1] == 0 && d[k + 2] == 0 && d[k + 3] == 0 {
            let key = ru32(d, k + 4);
            if let Some(name) = strings.get(&ru32(d, k + 12)) {
                if plausible_key(key) && printable_name(name) && !nets.contains_key(&key) {
                    nets.insert(key, name.clone());
                }
            }
        }
        k += 4;
    }
    let mut anon_cand: HashMap<u32, u32> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 60 < n {
        if d[k] == 0x1B && d[k + 1] == 0 && d[k + 2] == 0 && d[k + 3] == 0 {
            let key = ru32(d, k + 4);
            if plausible_key(key) && !nets.contains_key(&key) {
                anon_cand.entry(key).or_insert_with(|| ru32(d, k + 8));
            }
        }
        k += 4;
    }
    for (&key, &nxt) in &anon_cand {
        if nxt == 0 || anon_cand.contains_key(&nxt) || nets.contains_key(&nxt) {
            nets.entry(key).or_insert_with(|| format!("$N{}", key));
        }
    }
    let mut x04s: HashMap<u32, String> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 20 < n {
        if d[k] == 0x04 && d[k + 1] == 0 && d[k + 2] == 0 && d[k + 3] == 0 {
            let key = ru32(d, k + 4);
            let netk = ru32(d, k + 12);
            if plausible_key(key) {
                if let Some(name) = nets.get(&netk) {
                    x04s.entry(key).or_insert_with(|| name.clone());
                }
            }
        }
        k += 4;
    }
    let mut tracks: HashMap<u32, (u8, u8, Option<String>)> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 60 < n {
        if d[k] == 0x05 && d[k + 1] == 0 {
            let key = ru32(d, k + 4);
            let cls = d[k + 2]; let sub = d[k + 3];
            if plausible_key(key) && cls <= 0x18 && sub <= 0x30 {
                let net = x04s.get(&ru32(d, k + 12)).cloned();
                let replace = match tracks.get(&key) {
                    None => true,
                    Some((_, _, old)) => net.is_some() && old.is_none(),
                };
                if replace { tracks.insert(key, (cls, sub, net)); }
            }
        }
        k += 4;
    }
    let mut shape_by_key: HashMap<u32, Shape> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 76 < n {
        if d[k] == 0x28 && d[k + 1] == 0 {
            let key = ru32(d, k + 4);
            let cls = d[k + 2]; let sub = d[k + 3];
            if plausible_key(key) && cls <= 0x18 && sub <= 0x30 {
                let bbox = [ri32(d, k + 60), ri32(d, k + 64), ri32(d, k + 68), ri32(d, k + 72)];
                if sane_i(&bbox) {
                    let net = x04s.get(&ru32(d, k + 12)).cloned();
                    let cand = Shape { key, cls, sub, net, first: ru32(d, k + 40), bbox, off: k };
                    let replace = match shape_by_key.get(&key) {
                        None => true,
                        Some(prev) => cand.net.is_some() && prev.net.is_none(),
                    };
                    if replace { shape_by_key.insert(key, cand); }
                }
            }
        }
        k += 4;
    }
    let shape_keys: HashSet<u32> = shape_by_key.keys().copied().collect();
    let shapes: Vec<Shape> = shape_by_key.into_values().collect();
    let mut segs_l: HashMap<u32, (usize, u32)> = HashMap::new();
    let mut segs_a: HashMap<u32, (usize, u32, ArcGeom)> = HashMap::new();
    let mut k = 0x1200usize;
    while k + 84 < n {
        let t = d[k];
        if (t == 0x15 || t == 0x16 || t == 0x17) && d[k + 1] == 0 && d[k + 2] == 0 && d[k + 3] == 0 {
            let key = ru32(d, k + 4); let pk = ru32(d, k + 12);
            if plausible_key(key) && (tracks.contains_key(&pk) || shape_keys.contains(&pk)) {
                segs_l.entry(key).or_insert((k, pk));
            }
        } else if t == 0x01 && d[k + 1] == 0 {
            let key = ru32(d, k + 4); let pk = ru32(d, k + 12);
            if plausible_key(key) && (tracks.contains_key(&pk) || shape_keys.contains(&pk)) {
                if let Some(g) = arc_geom(d, k) {
                    segs_a.entry(key).or_insert((k, pk, g));
                }
            }
        }
        k += 4;
    }
    let mut pads = Vec::new();
    let mut vias = Vec::new();
    let mut k = 0x1200usize;
    while k + 84 < n {
        let t = d[k];
        if t == 0x32 && d[k + 1] == 0 {
            let key = ru32(d, k + 4);
            if plausible_key(key) {
                let boxv = [ri32(d, k + 68), ri32(d, k + 72), ri32(d, k + 76), ri32(d, k + 80)];
                if sane_i(&boxv) {
                    let net = x04s.get(&ru32(d, k + 12)).cloned();
                    pads.push((key, boxv[0], boxv[1], boxv[2], boxv[3], net, ru32(d, k + 28), d[k + 2], d[k + 3]));
                }
            }
        } else if t == 0x33 && d[k + 1] == 0 {
            let x = ri32(d, k + 32); let y = ri32(d, k + 36);
            if let Some(net) = x04s.get(&ru32(d, k + 12)).cloned() {
                if sane_i(&[x, y]) { vias.push((x, y, net)); }
            }
        }
        k += 4;
    }
    Graph { nets, x04s, tracks, shapes, shape_keys, segs_l, segs_a, pads, vias }
}

fn seg_line(d: &[u8], off: usize) -> (u32, i32, i32, i32, i32) {
    (ru32(d, off + 24), ri32(d, off + 28), ri32(d, off + 32), ri32(d, off + 36), ri32(d, off + 40))
}

fn shape_boundary(d: &[u8], g: &Graph, shape: &Shape) -> Vec<(i32, i32)> {
    let mut pts = Vec::new();
    let mut key = shape.first;
    let mut seen: HashSet<u32> = HashSet::new();
    while plausible_key(key) && !seen.contains(&key) && pts.len() < 6000 {
        seen.insert(key);
        if let Some(&(off, _)) = g.segs_l.get(&key) {
            let (_, sx, sy, ex, ey) = seg_line(d, off);
            if pts.last().copied() != Some((sx, sy)) { pts.push((sx, sy)); }
            pts.push((ex, ey));
            key = ru32(d, off + 8);
        } else if let Some((off, _, a)) = g.segs_a.get(&key) {
            if pts.last().copied() != Some((a.sx, a.sy)) { pts.push((a.sx, a.sy)); }
            let mut a0 = ((a.sy as f64) - a.cy).atan2((a.sx as f64) - a.cx);
            let mut a1 = ((a.ey as f64) - a.cy).atan2((a.ex as f64) - a.cx);
            if a1 < a0 { a1 += 2.0 * std::f64::consts::PI; }
            if a1 - a0 > std::f64::consts::PI { let tmp = a0; a0 = a1; a1 = tmp + 2.0 * std::f64::consts::PI; }
            let steps = ((a.r / 20000.0) as i32 + 2).clamp(2, 8);
            for i in 1..steps {
                let ang = a0 + (a1 - a0) * (i as f64) / (steps as f64);
                pts.push(((a.cx + a.r * ang.cos()) as i32, (a.cy + a.r * ang.sin()) as i32));
            }
            pts.push((a.ex, a.ey));
            key = ru32(d, off + 8);
        } else { break; }
    }
    pts
}

fn drop_outlier_pads(mut pads: Vec<(i32, i32, i32, i32, u8)>) -> Vec<(i32, i32, i32, i32, u8)> {
    if pads.len() < 3 { return pads; }
    let mut xs: Vec<f64> = pads.iter().map(|p| (p.0 + p.2) as f64 / 2.0).collect();
    let mut ys: Vec<f64> = pads.iter().map(|p| (p.1 + p.3) as f64 / 2.0).collect();
    xs.sort_by(|a, b| a.total_cmp(b)); ys.sort_by(|a, b| a.total_cmp(b));
    let cx = xs[xs.len() / 2]; let cy = ys[ys.len() / 2];
    let dist = |p: &(i32, i32, i32, i32, u8)| -> f64 {
        let x = (p.0 + p.2) as f64 / 2.0 - cx;
        let y = (p.1 + p.3) as f64 / 2.0 - cy;
        (x * x + y * y).sqrt()
    };
    let mut ds: Vec<f64> = pads.iter().map(&dist).collect();
    ds.sort_by(|a, b| a.total_cmp(b));
    let med = ds[ds.len() / 2];
    let thr = (med * 6.0).max(400000.0);
    let kept: Vec<_> = pads.iter().filter(|p| dist(p) <= thr).copied().collect();
    if kept.is_empty() { pads.drain(..); pads } else { kept }
}

fn cap_to_pitch(pads: Vec<(i32, i32, i32, i32, u8)>) -> Vec<(i32, i32, i32, i32, u8)> {
    if pads.len() < 2 { return pads; }
    let mut out = Vec::with_capacity(pads.len());
    for (i, &(x1, y1, x2, y2, rnd)) in pads.iter().enumerate() {
        let cx = (x1 + x2) as f64 / 2.0; let cy = (y1 + y2) as f64 / 2.0;
        let mut hw = (x2 - x1) as f64 / 2.0; let mut hh = (y2 - y1) as f64 / 2.0;
        let mut dxs: Vec<f64> = Vec::new(); let mut dys: Vec<f64> = Vec::new();
        for (j, p) in pads.iter().enumerate() {
            if j == i { continue; }
            let pcx = (p.0 + p.2) as f64 / 2.0; let pcy = (p.1 + p.3) as f64 / 2.0;
            if y2.min(p.3) > y1.max(p.1) && (pcx - cx).abs() > 2500.0 { dxs.push((pcx - cx).abs()); }
            if x2.min(p.2) > x1.max(p.0) && (pcy - cy).abs() > 2500.0 { dys.push((pcy - cy).abs()); }
        }
        if let Some(&m) = dxs.iter().min_by(|a, b| a.total_cmp(b)) { hw = hw.min(m * 0.46); }
        if let Some(&m) = dys.iter().min_by(|a, b| a.total_cmp(b)) { hh = hh.min(m * 0.46); }
        out.push(((cx - hw) as i32, (cy - hh) as i32, (cx + hw) as i32, (cy + hh) as i32, rnd));
    }
    out
}

struct PartOut { r#ref: String, x: i32, y: i32, t: char, side: u8, pads: Vec<(i32, i32, i32, i32, u8, usize)> }

fn heuristic_vias(d: &[u8], bb: (f64, f64, f64, f64)) -> Vec<(i32, i32, i32, usize)> {
    let k2o = index_types(d, &[0x33, 0x1C]);
    let mut out = Vec::new();
    let n = d.len();
    let mut k = 0x1200usize;
    while k + 84 < n {
        if d[k] == 0x33 && k2o.get(&ru32(d, k + 4)).map(|x| x.0) == Some(0x33) {
            if resolve_padstack(d, &k2o, ru32(d, k + 44)).is_none() { k += 4; continue; }
            let bx1 = ri32(d, k + 64) as f64; let by1 = ri32(d, k + 68) as f64;
            let bx2 = ri32(d, k + 72) as f64; let by2 = ri32(d, k + 76) as f64;
            let r = (((bx2 - bx1).abs()).max((by2 - by1).abs()) * 0.28) as i32;
            if !(200 < r && r < 8000) { k += 4; continue; }
            let x = ri32(d, k + 32); let y = ri32(d, k + 36);
            if sane_i(&[x, y]) && (x as f64) >= bb.0 && (x as f64) <= bb.2 && (y as f64) >= bb.1 && (y as f64) <= bb.3 {
                out.push((x, y, r, 0));
            }
        }
        k += 4;
    }
    out
}

pub fn analyze(bytes: &[u8], name: &str) -> Result<String, String> {
    if bytes.len() < 0x1200 + 64 {
        return Err("文件过小，不是有效的 Allegro .brd 数据库".into());
    }
    let hdr = parse_header(bytes);
    let strings = parse_strings(bytes);
    let graph = parse_graph(bytes, &strings);
    if graph.tracks.is_empty() && graph.segs_l.is_empty() && graph.pads.is_empty() && graph.vias.is_empty() {
        return Err("没有读到有效的网表/布线对象（可能不是 Allegro 16.x/17.x .brd）".into());
    }
    // unit scale: some boards are saved in mils (coords ~hundreds) instead of 0.1-mil
    let mut mags: Vec<i32> = Vec::new();
    for (&_k, &(off, pk)) in &graph.segs_l {
        if let Some((cls, _, _)) = graph.tracks.get(&pk) {
            if *cls == ETCH {
                let (_, sx, sy, ex, ey) = seg_line(bytes, off);
                let m = sx.abs().max(sy.abs()).max(ex.abs()).max(ey.abs());
                if m > 0 && m < 3_000_000 { mags.push(m); }
            }
        }
    }
    let um = if !mags.is_empty() {
        mags.sort_unstable();
        if mags[mags.len() / 2] < 3500 { 100 } else { 1 }
    } else { 1 };
    let placements = component_placements(bytes, &strings, um);

    let mut parts: Vec<PartOut> = Vec::new();
    let mut axs: Vec<f64> = Vec::new();
    let mut ays: Vec<f64> = Vec::new();
    for (r, mut pl) in placements {
        let t = r.chars().next().map(|c| c.to_ascii_uppercase()).unwrap_or('?');
        let mut pads = drop_outlier_pads(pl.pads);
        pads = cap_to_pitch(pads);
        if !pads.is_empty() {
            pl.x = (pads.iter().map(|p| ((p.0 + p.2) as f64 / 2.0)).sum::<f64>() / pads.len() as f64) as i32;
            pl.y = (pads.iter().map(|p| ((p.1 + p.3) as f64 / 2.0)).sum::<f64>() / pads.len() as f64) as i32;
        }
        for p in if pads.is_empty() {
            vec![(pl.x - 8000, pl.y - 8000, pl.x + 8000, pl.y + 8000, 0u8)]
        } else {
            pads.clone()
        } {
            axs.push(p.0 as f64); axs.push(p.2 as f64);
            ays.push(p.1 as f64); ays.push(p.3 as f64);
        }
        let pads_n: Vec<_> = if pads.is_empty() {
            vec![(pl.x - 8000, pl.y - 8000, pl.x + 8000, pl.y + 8000, 0u8)]
        } else { pads };
        parts.push(PartOut { r#ref: r, x: pl.x, y: pl.y, t, side: pl.side, pads: pads_n.into_iter().map(|p| (p.0, p.1, p.2, p.3, p.4, 0)).collect() });
    }
    if axs.is_empty() {
        for (&_k, &(off, pk)) in &graph.segs_l {
            if let Some((cls, _, _)) = graph.tracks.get(&pk) {
                if *cls == ETCH {
                    let (_, sx, sy, ex, ey) = seg_line(bytes, off);
                    let (sxm, sym, exm, eym) = (sx as f64 * um as f64, sy as f64 * um as f64, ex as f64 * um as f64, ey as f64 * um as f64);
                    if sane_pt(&[sxm, sym, exm, eym]) { axs.push(sxm); axs.push(exm); ays.push(sym); ays.push(eym); }
                }
            }
        }
        for &(_k, x1, y1, x2, y2, _, _, _, _) in &graph.pads {
            let sx = um as f64; axs.push(x1 as f64 * sx); axs.push(x2 as f64 * sx); ays.push(y1 as f64 * sx); ays.push(y2 as f64 * sx);
        }
        for (x, y, _) in &graph.vias {
            axs.push(*x as f64 * um as f64); ays.push(*y as f64 * um as f64);
        }
        if !axs.is_empty() {
            axs.sort_by(|a, b| a.total_cmp(b)); ays.sort_by(|a, b| a.total_cmp(b));
            let q = |a: &Vec<f64>, f: f64| a[((a.len() as f64 * f) as usize).min(a.len() - 1)];
            axs = vec![q(&axs, 0.005), q(&axs, 0.995)];
            ays = vec![q(&ays, 0.005), q(&ays, 0.995)];
        }
    }
    let ext = if !axs.is_empty() {
        [axs.iter().cloned().fold(f64::INFINITY, f64::min), ays.iter().cloned().fold(f64::INFINITY, f64::min),
         axs.iter().cloned().fold(f64::NEG_INFINITY, f64::max), ays.iter().cloned().fold(f64::NEG_INFINITY, f64::max)]
    } else { [0.0, 0.0, 1000.0, 1000.0] };
    let mx = (ext[2] - ext[0]).max(ext[3] - ext[1]) * 0.02 + 8000.0;
    let bb = (ext[0] - mx, ext[1] - mx, ext[2] + mx, ext[3] + mx);
    let inb = |x: f64, y: f64| x >= bb.0 && x <= bb.2 && y >= bb.1 && y <= bb.3;

    let mut net_idx: HashMap<String, usize> = HashMap::new();
    let mut net_names: Vec<String> = vec![String::new()];
    let mut nidx = |name: &Option<String>, map: &mut HashMap<String, usize>, list: &mut Vec<String>| -> usize {
        match name {
            Some(n) if !n.is_empty() => {
                if let Some(&i) = map.get(n) { i } else { let i = list.len(); map.insert(n.clone(), i); list.push(n.clone()); i }
            }
            _ => 0,
        }
    };

    let mut copper: Vec<i64> = Vec::new();
    let mut seg_keys: Vec<u32> = graph.segs_l.keys().copied().collect();
    seg_keys.sort_unstable();
    for key in seg_keys {
        let (off, pk) = graph.segs_l[&key];
        let Some((cls, layer, net)) = graph.tracks.get(&pk) else { continue; };
        if *cls != ETCH { continue; }
        let (w, sx, sy, ex, ey) = seg_line(bytes, off);
        let sx = sx as f64 * um as f64; let sy = sy as f64 * um as f64;
        let ex = ex as f64 * um as f64; let ey = ey as f64 * um as f64;
        if !(w > 0 && w <= 15000) || (sx == ex && sy == ey) { continue; }
        if (ex - sx).abs().max((ey - sy).abs()) > 300000.0 * um as f64 { continue; }
        if (sx.abs() < 4000.0 && sy.abs() < 4000.0) || (ex.abs() < 4000.0 && ey.abs() < 4000.0) { continue; }
        if inb(sx, sy) && inb(ex, ey) {
            let ni = nidx(net, &mut net_idx, &mut net_names);
            copper.extend_from_slice(&[sx as i64, sy as i64, ex as i64, ey as i64, *layer as i64, (w as f64 * um as f64) as i64, ni as i64]);
        }
    }

    // pours
    let mut pours: Vec<(usize, u8, Vec<(i32, i32)>)> = Vec::new();
    for s in &graph.shapes {
        if s.cls != ETCH { continue; }
        let mut pts = shape_boundary(bytes, &graph, s);
        if pts.len() < 3 { continue; }
        if um != 1 { for p in &mut pts { p.0 = p.0.saturating_mul(um); p.1 = p.1.saturating_mul(um); } }
        let mid = pts.len() / 2;
        if !inb(pts[0].0 as f64, pts[0].1 as f64) || !inb(pts[mid].0 as f64, pts[mid].1 as f64) || !inb(pts[pts.len() - 1].0 as f64, pts[pts.len() - 1].1 as f64) { continue; }
        let ni = nidx(&s.net, &mut net_idx, &mut net_names);
        pours.push((ni, s.sub, pts));
    }

    // board outline: largest KEEPIN shape
    let mut outline: Vec<(i32, i32)> = Vec::new();
    let keepins: Vec<&Shape> = graph.shapes.iter().filter(|s| s.cls == KEEPIN).collect();
    if let Some(big) = keepins.iter().max_by_key(|s| {
        (s.bbox[2].abs_diff(s.bbox[0]) as i64) * (s.bbox[3].abs_diff(s.bbox[1]) as i64)
    }) {
        let mut pts = shape_boundary(bytes, &graph, big);
        if pts.len() >= 3 {
            if um != 1 { for p in &mut pts { p.0 = p.0.saturating_mul(um); p.1 = p.1.saturating_mul(um); } }
            outline = pts;
        }
    }

    // vias
    let mut vias_flat: Vec<i64> = Vec::new();
    let mut seen_v: HashSet<(i32, i32)> = HashSet::new();
    for (x, y, net) in &graph.vias {
        let xm = x.saturating_mul(um); let ym = y.saturating_mul(um);
        if inb(xm as f64, ym as f64) && seen_v.insert((xm, ym)) {
            let ni = nidx(&Some(net.clone()), &mut net_idx, &mut net_names);
            vias_flat.extend_from_slice(&[xm as i64, ym as i64, 2000, ni as i64]);
        }
    }
    if vias_flat.is_empty() {
        for (x, y, r, _) in heuristic_vias(bytes, bb) {
            vias_flat.extend_from_slice(&[x as i64, y as i64, r as i64, 0]);
        }
    }

    // pad -> net lookup by exact bbox (both normalized by um)
    let mut pad_net: HashMap<(i32, i32, i32, i32), usize> = HashMap::new();
    for &(_k, x1, y1, x2, y2, ref net, _, _, _) in &graph.pads {
        if let Some(n) = net {
            let ni = nidx(&Some(n.clone()), &mut net_idx, &mut net_names);
            pad_net.insert((x1.saturating_mul(um), y1.saturating_mul(um), x2.saturating_mul(um), y2.saturating_mul(um)), ni);
        }
    }
    for p in &mut parts {
        for pad in &mut p.pads {
            pad.5 = pad_net.get(&(pad.0, pad.1, pad.2, pad.3)).copied().unwrap_or(0);
        }
    }

    if copper.is_empty() && parts.len() < 2 {
        return Err("未识别到有效的铜线 / 器件布局（当前内核按 Allegro 16.x/17.x A_172 布局解析；旧版 16.0 文件格式不同）".into());
    }

    let mut layers: Vec<u8> = Vec::new();
    for c in copper.chunks(7) {
        let l = c[4] as u8;
        if !layers.contains(&l) { layers.push(l); }
    }
    layers.sort_unstable();

    let mut out = String::with_capacity(256 * 1024);
    let _ = write!(out, "{{\"format\":\"brd\",\"kind\":\"board\",\"file\":{{\"name\":\"{}\",\"bytes\":{},\"parsedAt\":0}},\"stats\":{{\"parts\":{},\"traces\":{},\"vias\":{},\"pours\":{},\"nets\":{},\"layers\":{}}},\"board\":{{\"name\":\"{}\",\"extent\":[{},{},{},{}],\"fmt\":{{\"magic\":{},\"version\":\"{}\"}},\"netNames\":[",
        esc(name), bytes.len(), parts.len(), copper.len() / 7, vias_flat.len() / 4, pours.len(), net_names.len().saturating_sub(1), layers.len(),
        esc(name), ext[0], ext[1], ext[2], ext[3], hdr.magic, esc(&hdr.version_string));
    for (i, n) in net_names.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "\"{}\"", esc(n));
    }
    out.push_str("],\"layers\":[");
    for (i, l) in layers.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "{}", l);
    }
    out.push_str("],\"copper\":[");
    for (i, v) in copper.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "{}", v);
    }
    out.push_str("],\"vias\":[");
    for (i, v) in vias_flat.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "{}", v);
    }
    out.push_str("],\"outline\":[");
    for (i, (x, y)) in outline.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "{},{}", x, y);
    }
    out.push_str("],\"pours\":[");
    for (i, (ni, l, pts)) in pours.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "{{\"n\":{},\"l\":{},\"p\":[", ni, l);
        for (pi, (x, y)) in pts.iter().enumerate() {
            if pi > 0 { out.push(','); }
            let _ = write!(out, "{},{}", x, y);
        }
        out.push_str("]}");
    }
    out.push_str("],\"parts\":[");
    for (i, p) in parts.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "{{\"ref\":\"{}\",\"x\":{},\"y\":{},\"t\":\"{}\",\"side\":{},\"pads\":[", esc(&p.r#ref), p.x, p.y, p.t, p.side);
        for (pi, pad) in p.pads.iter().enumerate() {
            if pi > 0 { out.push(','); }
            let _ = write!(out, "[{},{},{},{},{},{}]", pad.0, pad.1, pad.2, pad.3, pad.4, pad.5);
        }
        out.push_str("]}");
    }
    out.push_str("],\"types\":{");
    let types = [
        ("R", "Resistor", "#C2410C", 300),
        ("C", "Capacitor", "#2563EB", 300),
        ("L", "Inductor", "#16A34A", 350),
        ("D", "Diode", "#9333EA", 350),
        ("U", "IC", "#0891B2", 1400),
        ("Q", "Transistor", "#DB2777", 700),
        ("J", "Connector", "#CA8A04", 1800),
        ("X", "Connector", "#CA8A04", 1800),
        ("Y", "Crystal", "#0D9488", 700),
        ("T", "Transformer", "#B45309", 1600),
        ("F", "Fuse", "#DC2626", 500),
        ("B", "Jumper", "#8B8578", 300),
    ];
    for (i, (k, label, color, hs)) in types.iter().enumerate() {
        if i > 0 { out.push(','); }
        let _ = write!(out, "\"{}\":{{\"label\":\"{}\",\"color\":\"{}\",\"hs\":{}}}", k, label, color, hs);
    }
    out.push_str("}}}");
    Ok(out)
}
