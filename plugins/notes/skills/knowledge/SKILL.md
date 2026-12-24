---
name: knowledge
description: "Cockpit Harness 内置知识库（资料库 / Knowledge）：导入 PDF / Office / 网页 / 文本，分页解析、混合检索、带引用问答。触发：知识库 / 资料库 / 导入资料 / 查资料 / 文档问答 / PDF 问答。"
---

# Knowledge（Harness 内置资料库）

Knowledge 与 Wiki 共用索引但分工不同：资料是只读原文，Wiki 页面是整理后的结论。

## 给助手的规则

工具已接入，**不要读 `plugins/notes/main.mjs`，也不要让用户先手动复制路径**：

- 用户想查资料 / 问文档：先 `knowledge_search(query)` 或 `knowledge_ask(question, scope)`；答案只基于命中片段并带引用。
- 用户还没给具体问题/文件、只问「能用知识库吗」：引导用户在输入框贴文件路径 / URL / 文本，或说明可以导入 PDF/Office/网页；有文件时直接调用：
  - `knowledge_ingest_file(path)`（PDF / DOCX / XLSX / PPTX / EPUB / MD / TXT / CSV / HTML）
  - `knowledge_ingest_url(url)`（网页抓取转文本）
  - `knowledge_ingest_text(title, text)`
- 查看资料列表与状态：`knowledge_list(query?, status?)`、`knowledge_status()`、`knowledge_engines()`。
- 读文档内容：`knowledge_preview(id, page?)`；不要把整篇资料重复贴回给用户，摘要 + 关键页即可。
- 资料证据写进 Wiki 页面时用 `knowledge_cite_to_wiki(pageId, docId, page?, quote?)`，或 `wiki_add_citation`；不要伪造引用。
- 删除 / 重解析要谨慎：`knowledge_reparse(id, engine?)`；`knowledge_remove(id, confirm=true)` 仅在用户明确确认后调用。
- 检索降级 / 未命中要如实说明；不要用常识冒充资料库内容。
