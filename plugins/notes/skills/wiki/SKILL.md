---
name: wiki
description: "Cockpit Harness 内置 Wiki（ai.cockpit.notes）：本地知识库 / 资料 / 引用 / 审阅。触发：Wiki / 知识库 / 记到 wiki / 查资料 / 整理知识库 / 写文档页。"
---

# Wiki（Harness 内置插件）

`ai.cockpit.notes` 是内置 LLM Wiki：页面 + 资料（PDF/docx/网页/文本）+ 引用 + 审核状态。

## 给助手的规则

工具已接入，**不要读 `plugins/notes/main.mjs`，也不要让用户自己点开 Wiki 复制粘贴**：

- `wiki_search(query)`：先用统一索引搜页面 / 资料；没有命中会自动回落本地检索。
- `wiki_ask(question)`：只根据 Wiki 页面回答，返回带引用页面列表；不要把模型常识冒充 Wiki 内容。
- `wiki_list(query?)`：列页面（id / 标题 / 状态 / 摘要）。
- `wiki_read(id)`：读页面全文、引用和 backlink。
- `wiki_upsert_draft(title, content, summary?)`：新建或更新 **draft** 页面；已 reviewed 页面会被拒绝，这是审核策略，不要绕过。
- `wiki_curate(dryRun)` / `wiki_export_markdown` / `wiki_open`。

要求：
- 写入知识库时优先 `wiki_upsert_draft`，保存后告诉用户页面标题 / id / 状态（draft）。
- 引用资料时写明来源页面 / source，不要把未经 Wiki 收录的猜测写成结论。
