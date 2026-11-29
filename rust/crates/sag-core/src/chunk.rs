//! 结构优先分块：`electron/knowledge/chunk.mjs` 的逐字节复刻。
//!
//! 标题 → 页 → 句子窗口 → 相邻碎片合并，保留 `page_no / heading / char_start / char_end`。
//! 偏移沿用 JS 的语义：**UTF-16 code unit**（不是字节、也不是 char），引用定位才和 Node 对得上。

use serde::{Deserialize, Serialize};

pub const CHUNKER_VERSION: &str = "chunk/1";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Page {
    pub page_no: i64,
    pub markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Chunk {
    pub page_no: i64,
    pub heading: String,
    pub char_start: usize,
    pub char_end: usize,
    pub text: String,
}

#[derive(Debug, Clone, Copy)]
pub struct ChunkConfig {
    pub max_chars: usize,
    pub min_chars: usize,
    pub overlap: usize,
}

impl Default for ChunkConfig {
    fn default() -> Self {
        Self {
            max_chars: 800,
            min_chars: 120,
            overlap: 80,
        }
    }
}

#[derive(Debug, Clone)]
struct Section {
    heading: String,
    start: usize,
    end: usize,
    text: String,
}

#[derive(Debug, Clone)]
struct Piece {
    text: String,
    start: usize,
    end: usize,
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(|c| c.len_utf16()).sum()
}

fn clean(s: &str) -> String {
    s.replace("\r\n", "\n").replace('\u{0000}', "")
}

/// `^(#{1,6})\s+(.+?)\s*$`
fn parse_heading(line: &str) -> Option<String> {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest: String = line.chars().skip(hashes).collect();
    let mut chars = rest.chars();
    match chars.next() {
        Some(c) if c.is_whitespace() => {}
        _ => return None,
    }
    // `\s+` 是贪婪的：先吃掉所有前导空白，再用 `\s*$` 去掉尾部空白
    let trimmed: String = rest.trim_start().trim_end().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn sections_of(markdown: &str) -> Vec<Section> {
    let text = clean(markdown);
    let mut out: Vec<Section> = Vec::new();
    let mut heading = String::new();
    let mut start = 0usize;
    let mut buf = String::new();
    let mut cursor = 0usize;

    for line in text.split('\n') {
        let line_start = cursor;
        cursor += utf16_len(line) + 1;
        let parsed = parse_heading(line);
        if parsed.is_some() && !buf.trim().is_empty() {
            out.push(Section {
                heading: heading.clone(),
                start,
                end: line_start,
                text: buf.clone(),
            });
            buf.clear();
            start = line_start;
        }
        if let Some(h) = parsed {
            heading = h;
        }
        buf.push_str(line);
        buf.push('\n');
    }
    if !buf.trim().is_empty() {
        out.push(Section {
            heading,
            start,
            end: utf16_len(&text),
            text: buf,
        });
    }
    if out.is_empty() && !text.trim().is_empty() {
        out.push(Section {
            heading: String::new(),
            start: 0,
            end: utf16_len(&text),
            text,
        });
    }
    out
}

/// `[^。！？!?；;\n]+[。！？!?；;]?` 的等价切分。
fn split_sentences(text: &str) -> Vec<String> {
    fn is_delim(c: char) -> bool {
        matches!(c, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '\n')
    }
    let mut out = Vec::new();
    let mut buf = String::new();
    for ch in text.chars() {
        if is_delim(ch) {
            if buf.is_empty() {
                // 正则要求 `+` 至少一个非分隔字符；开头的分隔符不会被匹配到
                continue;
            }
            // `\n` 不在正则的可选分隔组里：它是被「跳过」的，不并入句子
            if ch != '\n' {
                buf.push(ch);
            }
            out.push(std::mem::take(&mut buf));
        } else {
            buf.push(ch);
        }
    }
    if !buf.is_empty() {
        out.push(buf);
    }
    if out.is_empty() {
        out.push(text.to_string());
    }
    out
}

/// JS `slice(len - overlap)` 的等价物：尾部至少 `units` 个 UTF-16 单元，落在字符边界上。
fn tail_units(s: &str, units: usize) -> String {
    if units == 0 {
        return String::new();
    }
    let mut acc = 0usize;
    let mut idx = s.len();
    for (i, ch) in s.char_indices().rev() {
        idx = i;
        acc += ch.len_utf16();
        if acc >= units {
            break;
        }
    }
    s[idx..].to_string()
}

fn window_split(text: &str, start: usize, cfg: ChunkConfig) -> Vec<Piece> {
    let mut out: Vec<Piece> = Vec::new();
    let mut buf = String::new();
    let mut buf_start = start;
    for sentence in split_sentences(text) {
        let sentence_len = utf16_len(&sentence);
        if !buf.is_empty() && utf16_len(&buf) + sentence_len > cfg.max_chars {
            let buf_len = utf16_len(&buf);
            out.push(Piece {
                text: buf.clone(),
                start: buf_start,
                end: buf_start + buf_len,
            });
            let keep = tail_units(&buf, cfg.overlap);
            buf_start = buf_start + buf_len - utf16_len(&keep);
            buf = format!("{keep}{sentence}");
        } else {
            buf.push_str(&sentence);
        }
    }
    if !buf.trim().is_empty() {
        let buf_len = utf16_len(&buf);
        out.push(Piece {
            text: buf,
            start: buf_start,
            end: buf_start + buf_len,
        });
    }
    out
}

pub fn chunk_pages(pages: &[Page], cfg: ChunkConfig) -> Vec<Chunk> {
    let mut chunks: Vec<Chunk> = Vec::new();
    for page in pages {
        let page_no = if page.page_no == 0 { 1 } else { page.page_no };
        for section in sections_of(&page.markdown) {
            let body = section.text.trim();
            if body.is_empty() {
                continue;
            }
            let pieces = if utf16_len(body) <= cfg.max_chars {
                vec![Piece {
                    text: section.text.clone(),
                    start: section.start,
                    end: section.end,
                }]
            } else {
                window_split(&section.text, section.start, cfg)
            };
            for piece in pieces {
                let text = piece.text.trim().to_string();
                if utf16_len(&text) < 8 {
                    continue;
                }
                chunks.push(Chunk {
                    page_no,
                    heading: section.heading.clone(),
                    char_start: piece.start,
                    char_end: piece.end,
                    text,
                });
            }
        }
    }

    let mut merged: Vec<Chunk> = Vec::new();
    for chunk in chunks {
        if let Some(prev) = merged.last_mut() {
            if prev.page_no == chunk.page_no
                && prev.heading == chunk.heading
                && utf16_len(&prev.text) + utf16_len(&chunk.text) <= cfg.min_chars
            {
                prev.text = format!("{}\n{}", prev.text, chunk.text);
                prev.char_end = chunk.char_end;
                continue;
            }
        }
        merged.push(chunk);
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heading_split_keeps_offsets() {
        let pages = vec![Page {
            page_no: 1,
            markdown: "# 标题\n开头正文足够长，用来过一个最小长度检查。\n\n## 小节\n正文内容足够长，用来过一个最小长度检查。\n".to_string(),
        }];
        let chunks = chunk_pages(&pages, ChunkConfig::default());
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].heading, "标题");
        assert_eq!(chunks[1].heading, "小节");
        assert_eq!(chunks[1].char_start, 27);
        assert!(chunks[1].text.starts_with("## 小节"));
    }

    #[test]
    fn long_section_windows_with_overlap() {
        let body = "这是一个足够长的句子，用来触发窗口切分。".repeat(40);
        let pages = vec![Page {
            page_no: 2,
            markdown: format!("## 长文\n{body}\n"),
        }];
        let chunks = chunk_pages(&pages, ChunkConfig::default());
        assert!(chunks.len() > 1);
        assert!(chunks.iter().all(|c| utf16_len(&c.text) <= 800 + 200));
        assert_eq!(chunks[0].page_no, 2);
    }

    #[test]
    fn same_heading_fragments_merge() {
        let pages = vec![Page {
            page_no: 1,
            markdown: "## A\n第一句够长一点。\n## A\n第二句也够长一点。\n".to_string(),
        }];
        let chunks = chunk_pages(&pages, ChunkConfig::default());
        assert_eq!(chunks.len(), 1);
        assert!(chunks[0].text.contains("第二句也够长一点"));
    }
}
