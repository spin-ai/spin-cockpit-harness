#!/usr/bin/env node
/**
 * 生成 Rust 兼容性 fixture（Node → Rust 逐项对比用，方案 §4.2 / §10.3）。
 *
 * 产出（入库存档，cargo test 直接读）：
 *   rust/fixtures/tokenizer.json  文本 → token / 查询去重
 *   rust/fixtures/chunker.json    页 → chunk（含偏移）
 *   rust/fixtures/fts-wiki.json   resources/wiki 语料的 chunk 文本 + 每题 Node top30，用于 Jaccard 对齐
 *
 * 用法：
 *   node scripts/knowledge-sag2-fixtures.mjs            # 生成
 *   node scripts/knowledge-sag2-fixtures.mjs --check    # 只校验 fixture 与当前 Node 实现一致（CI/测试用）
 *
 * 为什么由 Node 生成：Node 是现有实现（事实上的口径），Rust 是复刻方；
 * 让 Rust 反过来生成再来比对，等于自己证明自己。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bigramText, queryText, tokens } from "../electron/knowledge/bigram.mjs";
import { chunkPages } from "../electron/knowledge/chunk.mjs";
import { ftsSearch } from "../electron/knowledge/search.mjs";
import { createKnowledge } from "../electron/knowledge/index.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const OUT_DIR = path.join(ROOT, "rust/fixtures");

const TOKENIZER_CASES = [
  "知识库检索方案",
  "检索",
  "库",
  "RRF fusion",
  "a RRF",
  "RAG vs RRF",
  "中文 bigram 与 FTS5 的 unicode61 对比",
  "知识库 知识库 知识库",
  "The quick brown fox jumps over the lazy dog",
  "Cockpit Harness v0.3.0 / kb.db / chunk_fts",
  "你好，世界！这是一句带标点的话；还有分号。",
  "😀 表情与 astral 字符 𠀋 不应破坏切分",
  "日本語のテキストと한국어텍스트",
  "知识库检索".repeat(60),
  "",
  "   ",
];

const CHUNKER_CASES = [
  {
    name: "headings-and-short-sections",
    pages: [
      {
        page_no: 1,
        markdown:
          "# 知识检索方案\n\n## 背景\n个人资料越来越多，需要能按语义与关键词同时检索。关键词检索保证精确命中，向量检索保证同义改写也能召回。\n\n## 结论\n采用 hybrid 检索：FTS5 关键词 + 向量召回，再按 RRF 排序后取前 8 条。\n",
      },
      {
        page_no: 2,
        markdown: "## 引用格式\n资料引用使用 doc 加页码，页面引用使用双方括号。\n",
      },
    ],
  },
  {
    name: "long-section-window",
    pages: [
      {
        page_no: 1,
        markdown: `## 长文\n${"这是一个足够长的句子，用来触发窗口切分与 overlap。".repeat(60)}\n`,
      },
    ],
  },
  {
    name: "no-heading-crlf-and-null",
    pages: [
      {
        page_no: 3,
        markdown: "第一段没有标题，但也不短。\r\n\r\n第二段同样没有标题，用来验证 clean 与合并。\r\n\u0000尾部的空字节要清掉。",
      },
    ],
  },
  {
    name: "astral-and-punctuation",
    pages: [
      {
        page_no: 1,
        markdown: "## 表情 😀 与 astral 𠀋\n这一行有表情和扩展 B 区字符，切分不能崩。\n\n第二段。带有句号！还有问号？以及分号；\n",
      },
    ],
  },
];

const FIXTURE_QUERIES = path.join(ROOT, "docs/eval/knowledge-sag2.jsonl");

function loadQueries() {
  return fs
    .readFileSync(FIXTURE_QUERIES, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function corpusFiles() {
  const dir = path.join(ROOT, "resources/wiki");
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => path.join(dir, name));
}

function docIdOf(file) {
  return `doc_${path.relative(ROOT, file).replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "")}`;
}

function buildTokenizer() {
  return {
    version: "bigram/1",
    source: "electron/knowledge/bigram.mjs",
    cases: TOKENIZER_CASES.map((text) => ({
      text,
      tokens: tokens(text),
      query: queryText(text),
      bigram: bigramText(text),
    })),
  };
}

function buildChunker() {
  return {
    version: "chunk/1",
    source: "electron/knowledge/chunk.mjs",
    cases: CHUNKER_CASES.map((item) => ({
      name: item.name,
      pages: item.pages,
      chunks: chunkPages(item.pages),
    })),
  };
}

async function buildFts() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sag2-fixtures-"));
  const knowledge = createKnowledge({ dir: tmp, embed: false, logger: { warn() {}, info() {} } });
  const files = corpusFiles();
  for (const file of files) {
    const res = await knowledge.ingestText({
      id: docIdOf(file),
      title: path.basename(file),
      markdown: fs.readFileSync(file, "utf8"),
      uri: `file://${file}`,
    });
    if (!res.ok) throw new Error(`摄入失败 ${file}: ${res.message || res.code}`);
  }
  const chunks = knowledge.db
    .prepare("SELECT id, doc_id, page_no, heading, text FROM chunks ORDER BY id")
    .all()
    .map((row) => ({ id: Number(row.id), doc_id: row.doc_id, page_no: Number(row.page_no || 1), heading: row.heading || "", text: row.text }));

  const queries = loadQueries().map((q) => ({
    id: q.id,
    type: q.type,
    query: q.query,
    top30: ftsSearch(knowledge.db, q.query, { limit: 30 }).map((hit) => Number(hit.chunk_id)),
  }));
  knowledge.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  return {
    corpus: { generator: "node", files: files.map((f) => path.relative(ROOT, f)), chunks: chunks.length },
    chunks,
    queries,
  };
}

function serialize(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function main() {
  const check = process.argv.includes("--check");
  const fixtures = {
    "tokenizer.json": serialize(buildTokenizer()),
    "chunker.json": serialize(buildChunker()),
    "fts-wiki.json": serialize(await buildFts()),
  };
  let drift = 0;
  for (const [name, content] of Object.entries(fixtures)) {
    const file = path.join(OUT_DIR, name);
    const exists = fs.existsSync(file);
    const current = exists ? fs.readFileSync(file, "utf8") : null;
    if (check) {
      if (current !== content) {
        drift += 1;
        console.log(`✗ ${path.relative(ROOT, file)} 与 Node 实现不一致（重新生成：node scripts/knowledge-sag2-fixtures.mjs）`);
      } else {
        console.log(`✓ ${path.relative(ROOT, file)}`);
      }
      continue;
    }
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(file, content, "utf8");
    console.log(`写入 ${path.relative(ROOT, file)}（${Buffer.byteLength(content)} bytes）`);
  }
  if (check && drift) process.exit(1);
}

main().catch((error) => {
  console.error("fixture 生成失败：", error);
  process.exit(1);
});
