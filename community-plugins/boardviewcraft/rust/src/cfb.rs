//! Minimal clean-room MS-CFB (OLE2 compound file) reader.
//! Enough for OrCAD Capture .DSN/.DCN containers: v3/v4, FAT/DIFAT, mini stream,
//! directory tree walk, bounded chain reads. No unsafe, no dependencies.

use std::collections::HashSet;

use crate::util::{ru16, ru32};

const SIGNATURE: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ENDOFCHAIN: u32 = 0xFFFF_FFFE;
const FREESECT: u32 = 0xFFFF_FFFF;
const MAXREGSECT: u32 = 0xFFFF_FFFA;

#[derive(Clone, Debug)]
struct DirEntry {
    name: String,
    kind: u8,
    left: u32,
    right: u32,
    child: u32,
    start: u32,
    size: u64,
}

pub struct Stream {
    pub path: String,
    pub data: Vec<u8>,
}

fn build_fat(bytes: &[u8], sector_size: usize, num_fat: u32, first_difat: u32, num_difat: u32) -> Result<Vec<u32>, String> {
    let mut fat_sectors: Vec<u32> = Vec::new();
    for i in 0..109 {
        let v = ru32(bytes, 0x4C + i * 4);
        if v < MAXREGSECT {
            fat_sectors.push(v);
        } else {
            break;
        }
    }
    if num_difat > 0 && first_difat < MAXREGSECT {
        let per = sector_size / 4 - 1;
        let mut cur = first_difat;
        let mut seen = HashSet::new();
        let mut guard = 0usize;
        while cur < MAXREGSECT && guard < num_difat as usize + 2 && seen.insert(cur) {
            guard += 1;
            let off = (cur as usize + 1) * sector_size;
            if off + sector_size > bytes.len() {
                break;
            }
            for i in 0..per {
                let v = ru32(bytes, off + i * 4);
                if v < MAXREGSECT {
                    fat_sectors.push(v);
                }
            }
            cur = ru32(bytes, off + per * 4);
        }
    }
    if fat_sectors.len() > num_fat as usize && num_fat > 0 {
        fat_sectors.truncate(num_fat as usize);
    }
    let mut fat = Vec::with_capacity(fat_sectors.len() * (sector_size / 4));
    for &sec in &fat_sectors {
        let off = (sec as usize + 1) * sector_size;
        if off + sector_size > bytes.len() {
            // truncated tail: fill what we can, rest ENDOFCHAIN
            for i in 0..(sector_size / 4) {
                let o = off + i * 4;
                fat.push(if o + 4 <= bytes.len() { ru32(bytes, o) } else { ENDOFCHAIN });
            }
        } else {
            for i in 0..(sector_size / 4) {
                fat.push(ru32(bytes, off + i * 4));
            }
        }
    }
    Ok(fat)
}

fn read_chain(bytes: &[u8], fat: &[u32], sector_size: usize, start: u32, size: usize) -> Result<Vec<u8>, String> {
    if size == 0 {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(size.min(64 * 1024 * 1024));
    let mut cur = start;
    let mut seen = HashSet::new();
    while cur < MAXREGSECT && out.len() < size {
        if !seen.insert(cur) {
            return Err("CFB 扇区链成环".into());
        }
        let off = (cur as usize + 1).checked_mul(sector_size).ok_or_else(|| "CFB 偏移溢出".to_string())?;
        if off >= bytes.len() {
            break;
        }
        let end = (off + sector_size).min(bytes.len());
        out.extend_from_slice(&bytes[off..end]);
        let next = *fat.get(cur as usize).unwrap_or(&ENDOFCHAIN);
        if next == cur {
            break;
        }
        cur = next;
    }
    out.truncate(size);
    Ok(out)
}

fn read_fat_chain_raw(bytes: &[u8], fat: &[u32], sector_size: usize, start: u32) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cur = start;
    let mut seen = HashSet::new();
    while cur < MAXREGSECT && seen.insert(cur) {
        let off = (cur as usize + 1) * sector_size;
        if off >= bytes.len() {
            break;
        }
        let end = (off + sector_size).min(bytes.len());
        out.extend_from_slice(&bytes[off..end]);
        cur = *fat.get(cur as usize).unwrap_or(&ENDOFCHAIN);
    }
    out
}

fn parse_dir_entry(d: &[u8], o: usize) -> Option<DirEntry> {
    if o + 128 > d.len() {
        return None;
    }
    let nlen = ru16(d, o + 64) as usize;
    let kind = d[o + 66];
    let units = (nlen / 2).saturating_sub(1).min(31);
    let mut name = String::new();
    for i in 0..units {
        let u = u16::from_le_bytes([d[o + i * 2], d[o + i * 2 + 1]]);
        if u == 0 {
            break;
        }
        name.push(char::from_u32(u as u32).unwrap_or('\u{FFFD}'));
    }
    Some(DirEntry {
        name,
        kind,
        left: ru32(d, o + 68),
        right: ru32(d, o + 72),
        child: ru32(d, o + 76),
        start: ru32(d, o + 116),
        size: {
            let lo = ru32(d, o + 120) as u64;
            let hi = ru32(d, o + 124) as u64;
            (hi << 32) | lo
        },
    })
}

/// Read the streams we care about (Cache + Views/.../Pages/...), with a per-file cap.
pub fn read_orcad_streams(bytes: &[u8], max_bytes: usize) -> Result<Vec<Stream>, String> {
    if bytes.len() < 512 || bytes[..8] != SIGNATURE {
        return Err("不是 OLE2 / CFB 复合文档（缺少 D0 CF 11 E0 文件头）".into());
    }
    if ru16(bytes, 0x1C) != 0xFFFE {
        return Err("CFB 字节序标记不正确".into());
    }
    let sector_shift = ru16(bytes, 0x1E) as usize;
    let sector_size = 1usize.checked_shl(sector_shift as u32).ok_or_else(|| "CFB 扇区大小无效".to_string())?;
    if sector_size != 512 && sector_size != 4096 {
        return Err(format!("CFB 扇区大小不受支持：{sector_size}"));
    }
    let mini_shift = ru16(bytes, 0x20) as usize;
    let mini_size = 1usize.checked_shl(mini_shift as u32).ok_or_else(|| "CFB mini 扇区大小无效".to_string())?;
    if mini_size != 64 {
        return Err("CFB mini 扇区大小无效".into());
    }
    let num_fat = ru32(bytes, 0x2C);
    let first_dir = ru32(bytes, 0x30);
    let cutoff = ru32(bytes, 0x38).max(4096) as usize;
    let first_mini_fat = ru32(bytes, 0x3C);
    let num_mini_fat = ru32(bytes, 0x40);
    let first_difat = ru32(bytes, 0x44);
    let num_difat = ru32(bytes, 0x48);

    let fat = build_fat(bytes, sector_size, num_fat, first_difat, num_difat)?;
    let dir_raw = read_fat_chain_raw(bytes, &fat, sector_size, first_dir);
    if dir_raw.len() < 128 {
        return Err("CFB 目录为空或损坏".into());
    }
    let mut entries = Vec::with_capacity(dir_raw.len() / 128);
    for i in 0..(dir_raw.len() / 128) {
        match parse_dir_entry(&dir_raw, i * 128) {
            Some(e) if e.kind == 1 || e.kind == 2 || e.kind == 5 => entries.push(e),
            _ => entries.push(DirEntry { name: String::new(), kind: 0, left: 0, right: 0, child: 0, start: 0, size: 0 }),
        }
    }
    if entries[0].kind != 5 {
        // find a root entry if not at index 0
        if let Some(pos) = entries.iter().position(|e| e.kind == 5) {
            entries.swap(0, pos);
        } else {
            return Err("CFB 缺少根目录项".into());
        }
    }
    let root = entries[0].clone();

    // mini stream + mini FAT (only needed for small streams, but cheap to prepare lazily)
    let mini_stream = if root.size > 0 && root.start < MAXREGSECT {
        let cap = (root.size as usize).min(max_bytes);
        read_chain(bytes, &fat, sector_size, root.start, cap).unwrap_or_default()
    } else {
        Vec::new()
    };
    let mini_fat_raw = if num_mini_fat > 0 && first_mini_fat < MAXREGSECT {
        read_fat_chain_raw(bytes, &fat, sector_size, first_mini_fat)
    } else {
        Vec::new()
    };
    let mut mini_fat = Vec::with_capacity(mini_fat_raw.len() / 4);
    for i in 0..(mini_fat_raw.len() / 4) {
        mini_fat.push(ru32(&mini_fat_raw, i * 4));
    }

    let mut out = Vec::new();
    let mut total = 0usize;
    let mut visited = HashSet::new();
    let mut stack: Vec<(u32, String)> = Vec::new();
    if root.child < entries.len() as u32 {
        stack.push((root.child, String::new()));
    }
    while let Some((id, parent)) = stack.pop() {
        let id = id as usize;
        if id >= entries.len() || !visited.insert(id) {
            continue;
        }
        let e = &entries[id];
        if e.left < entries.len() as u32 {
            stack.push((e.left, parent.clone()));
        }
        if e.right < entries.len() as u32 {
            stack.push((e.right, parent.clone()));
        }
        if e.kind == 1 || e.kind == 5 {
            if e.child < entries.len() as u32 {
                let next = if parent.is_empty() { e.name.clone() } else { format!("{}/{}", parent, e.name) };
                stack.push((e.child, next));
            }
        } else if e.kind == 2 {
            let path = if parent.is_empty() { e.name.clone() } else { format!("{}/{}", parent, e.name) };
            let lower = path.to_ascii_lowercase();
            let wanted = lower == "cache" || (lower.starts_with("views/") && lower.contains("/pages/"));
            if !wanted {
                continue;
            }
            let size = (e.size as usize).min(max_bytes.saturating_sub(total));
            if size == 0 {
                continue;
            }
            let data = if (e.size as usize) < cutoff && !mini_stream.is_empty() {
                // mini stream chain
                let mut buf = Vec::with_capacity(size);
                let mut cur = e.start;
                let mut seen = HashSet::new();
                while cur < MAXREGSECT && buf.len() < size && seen.insert(cur) {
                    let off = (cur as usize).checked_mul(mini_size).unwrap_or(usize::MAX);
                    if off >= mini_stream.len() {
                        break;
                    }
                    let end = (off + mini_size).min(mini_stream.len());
                    buf.extend_from_slice(&mini_stream[off..end]);
                    cur = *mini_fat.get(cur as usize).unwrap_or(&ENDOFCHAIN);
                }
                buf.truncate(size);
                buf
            } else {
                read_chain(bytes, &fat, sector_size, e.start, size)?
            };
            total = total.saturating_add(data.len());
            out.push(Stream { path, data });
        }
    }
    Ok(out)
}
