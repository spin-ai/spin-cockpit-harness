//! 中文 bigram 分词：`electron/knowledge/bigram.mjs` 的逐字节复刻。
//!
//! 迁移最大的静默风险是「看起来有结果，召回却变了」，所以这里的规则不接受「差不多」：
//!   - CJK 连续段切 2-gram（单字段保留 1 字）
//!   - 拉丁/数字按 `[a-z0-9_]+`，长度 ≥ 2
//!   - 统一小写、`max_tokens` 截断
//!   - 入库保留重复（词频），查询去重
//!
//! 版本写进 `meta.tokenizer_version`；改动必须显式全量重建索引。

pub const TOKENIZER_VERSION: &str = "bigram/1";
pub const MAX_TOKENS: usize = 4000;

/// 与 `bigram.mjs` 的 `CJK_RE` 同范围（只覆盖 BMP，astral 字符按非 CJK 处理）。
pub fn is_cjk(ch: char) -> bool {
    let c = ch as u32;
    (0x3040..=0x30ff).contains(&c)
        || (0x3400..=0x4dbf).contains(&c)
        || (0x4e00..=0x9fff).contains(&c)
        || (0xf900..=0xfaff).contains(&c)
        || (0xac00..=0xd7af).contains(&c)
}

/// 中文虚词 / 代词 / 疑问词用字。bigram 里只要含这些字，多半是跨词边界的
/// 噪声（「以删」「库为」「么说」），不能当成稀有词做单独召回。
const FUNCTION_CHARS: &[char] = &[
    '的', '是', '为', '以', '及', '和', '与', '或', '在', '从', '到', '把', '被', '了', '才', '就',
    '都', '也', '而', '其', '之', '者', '得', '地', '过', '着', '吗', '呢', '吧', '啊', '哦', '呀',
    '嘛', '啦', '么', '什', '哪', '这', '那', '个', '些', '里', '中', '时', '后', '前', '要', '会',
    '能', '有', '没', '不', '很', '更', '最', '再', '又', '还', '只', '已', '让', '给', '对', '向',
    '于', '由', '并', '且', '但', '因', '所', '如', '若', '则', '即', '便', '何', '怎', '等', '各',
    '每', '某', '该', '本', '我', '你', '他', '她', '它', '们',
];

/// 词项是否够「实」：英文/数字直接算；中文 bigram 含虚词用字就不算。
pub fn is_content_term(term: &str) -> bool {
    if term
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    {
        return true;
    }
    !term.chars().any(|ch| FUNCTION_CHARS.contains(&ch))
}

/// 把文本切成「连续 CJK 段」与「非 CJK 段」，顺序保留。
fn runs(text: &str) -> Vec<(bool, String)> {
    let mut out: Vec<(bool, String)> = Vec::new();
    for ch in text.chars() {
        let cjk = is_cjk(ch);
        match out.last_mut() {
            Some((cur_cjk, s)) if *cur_cjk == cjk => s.push(ch),
            _ => out.push((cjk, ch.to_string())),
        }
    }
    out
}

/// 文本 → token（保留重复，供入库用）。
pub fn tokens(text: &str) -> Vec<String> {
    tokens_with_limit(text, MAX_TOKENS)
}

pub fn tokens_with_limit(text: &str, max_tokens: usize) -> Vec<String> {
    let src = text.to_lowercase();
    let mut out: Vec<String> = Vec::new();
    for (cjk, run) in runs(&src) {
        if cjk {
            let chars: Vec<char> = run.chars().collect();
            if chars.len() == 1 {
                out.push(chars[0].to_string());
            } else {
                for pair in chars.windows(2) {
                    out.push(format!("{}{}", pair[0], pair[1]));
                }
            }
        } else {
            // 等价于 JS 的 `run.s.matchAll(/[a-z0-9_]+/g)`，只要长度 ≥ 2 的
            let mut word = String::new();
            for ch in run.chars() {
                let keep = ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '_';
                if keep {
                    word.push(ch);
                } else {
                    if word.chars().count() >= 2 {
                        out.push(std::mem::take(&mut word));
                    } else {
                        word.clear();
                    }
                }
            }
            if word.chars().count() >= 2 {
                out.push(word);
            }
        }
        if out.len() >= max_tokens {
            break;
        }
    }
    out.truncate(max_tokens);
    out
}

/// 入库用：`tokens().join(" ")`。
pub fn bigram_text(text: &str) -> String {
    tokens(text).join(" ")
}

/// 查询用：去重（保留首次出现顺序），与 `queryText` 一致。
pub fn query_text(text: &str) -> String {
    query_tokens(text).join(" ")
}

pub fn query_tokens(text: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    tokens(text)
        .into_iter()
        .filter(|t| seen.insert(t.clone()))
        .collect()
}

/// FTS5 `MATCH` 表达式：每个 token 用双引号包住再 `OR` 连接。
///
/// 与 Node 的 `tokens.join(" OR ")` 结果集一致（token 只可能来自 bigram 或 `[a-z0-9_]+`，
/// 不含 FTS5 语法字符）；加引号是防未来换 tokenizer 时 `-`、`:` 被当语法。
pub fn fts_match_expr(tokens: &[String], max_tokens: usize) -> String {
    tokens
        .iter()
        .take(max_tokens)
        .map(|t| format!("\"{}\"", t.replace('"', "")))
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// 调试用：看一段文本被切成了什么。
pub fn explain(text: &str) -> String {
    tokens(text).join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cjk_bigram() {
        assert_eq!(explain("知识库检索"), "知识 识库 库检 检索");
        assert_eq!(explain("检索"), "检索");
        assert_eq!(explain("库"), "库");
    }

    #[test]
    fn latin_and_mixed() {
        assert_eq!(explain("RRF fusion"), "rrf fusion");
        // 单字符拉丁串丢弃
        assert_eq!(explain("a RRF"), "rrf");
        assert_eq!(explain("RAG vs RRF"), "rag vs rrf");
    }

    #[test]
    fn query_dedupes_ingest_keeps_dupes() {
        assert_eq!(bigram_text("知识库 知识库"), "知识 识库 知识 识库");
        assert_eq!(query_text("知识库 知识库"), "知识 识库");
    }

    #[test]
    fn max_tokens_truncates() {
        let long = "知识库检索".repeat(20);
        assert_eq!(tokens_with_limit(&long, 3).len(), 3);
    }

    #[test]
    fn match_expr_quotes_and_ors() {
        let t = vec!["知识".to_string(), "检索".to_string()];
        assert_eq!(fts_match_expr(&t, 24), "\"知识\" OR \"检索\"");
    }
}
