---
name: pptx
description: "Cockpit Harness 内置演示文稿插件（ai.cockpit.pptx）：从主题 / Markdown 并发生成原生可编辑 .pptx，带大纲确认、逐页门禁与 PNG 预览。触发：做 PPT / 演示文稿 / 生成 slides / pptx。"
---

# 演示文稿（Harness 内置插件）

## 给助手的规则

- 工具已接入，**不要读 `plugins/pptx/main.mjs`，也不要让用户手敲 `/pptx.*`**：
  - `pptx_probe()`：先检查模型配置是否可用。
  - `pptx_plan(topic, markdown?, knowledgeQuery?, pageCount?, theme?, styleHint?)`：精细模式，先生成大纲并返回 runId + 每页标题；用户确认后再 `pptx_confirm(runId)`。传 `knowledgeQuery` 会从知识库 / Wiki 检索素材并入大纲。已生成的 run 也可以再次 `pptx_confirm(runId, outline)` 修改大纲：内容和签名没变的页面会直接复用，只重生成改动页。
  - `pptx_quick(topic, ...)`：极速模式，跳过大纲确认，后台生成；支持 `knowledgeQuery` 从知识库 / Wiki 取素材；拿到 runId 后轮询 `pptx_status(runId)`。
  - `pptx_confirm(runId, outline?)`：确认/修改大纲并开始生成。
  - `pptx_status(runId?)`：查状态 / 页状态 / 失败原因 / 最终 `.pptx` 路径；不传 runId 列最近运行。
  - `pptx_cancel(runId)` / `pptx_reveal(runId)`。
- `pptx_export(runId, format?)`：用 DeckCraft CLI 导出 PDF / PNG / Markdown / TXT；`pptx_open_deckcraft(runId)`：打开 DeckCraft 面板继续编辑。
- 不要假装演示文稿已经生成完成：必须等 `pptx_status` 返回 `done` / `done_with_errors`，并把输出路径告诉用户。
- 用户没明确说「直接出稿 / 极速」时优先走精细模式先 review 大纲；需要改大纲时传给 `pptx_confirm`。
- Markdown 素材里的表格会自动解析成 `table` 版式页；模型大纲也可直接给 `table: {headers, rows}`。
- 缺主题时先问用户主题 / 大纲文本；模型未配置时调用 `pptx_setup()` 弹出配置卡片，引导用户点「去配置演示文稿模型」，不要让用户自己找设置入口。
- 缺主题时先问用户主题 / 大纲文本；模型未配置时工具会弹配置卡片，明确引导用户点「去配置演示文稿模型」，不要让用户自己找设置入口。
