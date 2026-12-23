---
name: stdf
description: "Cockpit Harness 内置 STDF 分析插件（ai.cockpit.stdf）：本地解析 STDF V4 文件，看良率 / 晶圆图 / Bin Pareto / 测试统计 / 趋势 / 直方图 / DUT 明细 / GDR-DTR。触发：STDF / STDF 分析 / STDF 插件 / 半导体测试数据 / 晶圆图 / Lot 良率 / 测试项分布。"
---

# STDF 分析（Harness 内置插件）

`ai.cockpit.stdf` 是 Cockpit Harness 的**内置插件**，不是一个外部服务，也不是别的仓库里的命令：

- 解析内核：Rust → `plugins/stdf/stdf.wasm`（本地解析，不上传），支持 500 万级测试记录的流式解析。
- 缓存：主进程按文件 sha256 写入 `userData/stdf-cache/<sha256>-v4.duckdb`，再次打开直接命中。
- 前端：`src/components/Stdf.tsx`（插件工作台右栏的原生面板，图表复用 chartkit）。

## 怎么打开

- 对话里输入 `/stdf.open`：打开 STDF 分析面板，并在对话里落一张带按钮的引导卡。
- 对话里输入 `/stdf.demo`：加载内置样例 `LOT-A7K24` 并打开面板，同时在对话里显示「良率 / DUT / 失效 Bin / 测试项」结果卡。
- 对话里输入 `/stdf.last`：在对话里显示最近一次 STDF 结果摘要卡。
- 对话里的结果卡按钮可以直接「打开 STDF 面板 / 带入对话（挂上下文）/ 加载示例」。
- 或：插件市场 → STDF 分析 → 打开；在面板顶部点「打开 STDF」选本地 `.stdf` / `.std` 文件（≤1GB），或「示例」。

## 面板功能

- 左侧 **Test Selection**（搜索 / 失效红点 / 低 Cpk 橙点）+ **Site Selection**。
- 右侧标签：详细信息（File Info + Test Statistics）、趋势图、直方图、Bin 汇总（Soft/Hard + Pareto）、晶圆图（单晶圆 / Stacked Wafer Map）、DUT Summary（DuckDB 分页 + 点击读取该 DUT 全部测试项）、GDR & DTR 汇总。
- 「带入对话」：把当前 DUT / 测试项 / 芯片结果作为 `plugin-element` 上下文发给对话。

## 给助手的使用规则

- 用户提到“STDF / STDF 插件 / 分析这个 STDF 文件”时，**不要回答说没有这个插件或不知道**；先提醒用户可用 `/stdf.open`（或 `/stdf.demo` 看示例）打开面板，面板里点「打开 STDF」选择文件。
- 不要假装自己已经解析了 STDF 文件或编造良率/测试值；真实数据来自面板的 Rust WASM 解析 + DuckDB 缓存。
- 如果用户只要求看某个 `.stdf` 文件，告诉其在面板里选择该文件即可；需要把结论带回对话时用面板的「带入对话」。
