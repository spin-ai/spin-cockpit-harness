---
name: zhulong
description: "Cockpit Harness 内置视觉解析（ai.cockpit.zhulong）：把架构图 / 界面截图 / PDF 页面 / 拍照 PPT 解析成 blocks + relations + 核对项。触发：视觉解析 / 解析这张图 / 识别架构图 / 提取截图里的区块。"
---

# 视觉解析（Harness 内置插件）

## 给助手的规则

- 工具已接入，**不要读 `plugins/zhulong/main.mjs`，也不要让用户手动打开插件上传图片**：
  - `zhulong_parse(path, scene?, save?)`：直接解析本地图片文件，返回结构化摘要（区块 / 关系 / 核对项）。
  - `zhulong_probe()`：先确认解析后端是否可用。
- `scene` 取值：`arch`（手绘架构图）/ `ui`（界面截图）/ `pdf`（PDF 页面）/ `ppt`（拍照 PPT）。
- 用户还没给图片时（包括只问「能调用视觉解析吗 / 解析图片」），**必须先调用 `zhulong_pick()` 或 `zhulong_parse()`（不带 path）弹出交互卡片**，让用户点「选择图片…」或「粘贴截图」；禁止只回复「把图片发我」。
- 后端不可用 / 未配置时，工具会弹出配置卡片；明确提醒用户点「去配置视觉解析」补齐设置，而不是干巴巴报错。
- 需要存档时传 `save: true`，会写到项目 `zhulong/<时间>-<scene>/blocks.json` 与 `result.md`。
- 不要编造解析结果里没有的区块文字；后端失败或不可用要如实说明，并建议先 `zhulong_probe()` 或去设置检查服务地址 / 模型。
