---
name: analytics
description: "Cockpit Harness 内置图表分析插件（ai.cockpit.analytics）：本地导入 .ymfig / CSV / TSV / JSON / Parquet，看 21 种图（晶圆图 / Bin Pareto / 良率柱状图 / 趋势 / 直方图 / 箱线 / 相关性），改字段 / 选项 / 筛选并导出 PNG / CSV / Excel / .ymfig。触发：图表分析 / ymfig / 画图 / 可视化 / 晶圆图 / Pareto / 良率柱状图 / CSV 画图。"
---

# 图表分析（Harness 内置插件）

`ai.cockpit.analytics` 是 Cockpit Harness 内置的图表分析面板，挂在对话右侧，和 Chat 并排。

## 给助手的规则

- 当你生成 / 找到 `.ymfig`、`.csv`、`.tsv`、`.json`、`.parquet` 并希望用户查看时，**直接调用 `analytics_open(path=...)` 工具**。它会打开右侧「图表分析」面板并导入文件，切到图表视图，同时在 Chat 里落一张「在图表分析中查看」卡片。
- 用户还没给文件、只问「能调用图表分析吗 / 想画图」时，**先调用 `analytics_pick()`** 弹出交互卡片，让用户点「选择数据文件…」或打开面板粘贴表格；不要先让用户发路径。
- **不要**只回复「打开图表分析 → ⋯ → 导入文件 → 选择 xxx」让用户手点；除非工具报错，才说明失败原因。
- `.ymfig` 必须是 inline 数据（`dataRef.kind = "inline"`），`recipe` 里的字段绑定与 `keys` 对齐。
- 点击图上的类目 / 表格行会把该点作为 `plugin-element` 上下文送入 composer，可据此继续对话分析。
