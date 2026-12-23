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

- 工具已直接接入（不要读 `main.mjs` 手动调 API，也不要只让用户敲 `/stdf.*`）：
  - `stdf_open(path=...)`：解析并打开本地 `.stdf` / `.std` 文件到右侧 STDF 面板，同时在 Chat 落结果卡；不传 `path` 打开面板引导。
  - `stdf_demo()`：加载内置样例 `LOT-A7K24` 并打开面板 + 结果卡。
  - `stdf_last()`：把最近一次 STDF 结果直接载入面板继续分析，同时在对话落摘要卡。
  - `stdf_context()`：把最近一次 Lot / 良率 / 失效 Bin 概要挂到输入框上下文。
- 用户提到“STDF / STDF 插件 / 分析这个 STDF 文件 / 看看这个 .stdf”时，**直接调用对应工具**，不要回答“没有这个工具”或让用户自己点菜单。
- 用户还没给文件时（包括只问「能调用 stdf 插件吗 / 想用 STDF / 看看 STDF」），**必须先调用 `stdf_pick()` 或 `stdf_open()`（不带 path）弹出交互卡片**，让用户点「选择 .stdf 文件…」「粘贴路径」「加载示例」；禁止只回复「请把 .stdf / .std 文件路径发我」。
- 交互卡片是本插件的主要入口：只要没有具体文件路径，就先出卡片，让用户选择；不要先让用户手动打路径。
- 调用成功后不要在回复里罗列内部工具名 / 调用步骤（不要写 “stdf_demo: … / stdf_last: … / stdf_open: …”）；也不要出现「调用成功」「最近结果卡为」「面板当前已打开并解析」这类机器汇报口吻或把卡片/工具当主语。
- 直接像同事一样说结果和下一步，例如：
  > 已打开 `sample.stdf`：LOT-A7K24，良率 88.98%，2,496 DUT（PASS 2,221 / FAIL 275）。右侧面板已载入，可以继续看晶圆图、Bin 分布和测试项。
- 具体数据用对话里的交互预览和右侧面板承载，正文只给最重要的结论；不要重复卡片里已有的整张表。
- 不要假装自己已经解析了 STDF 文件或编造良率/测试值；真实数据来自工具返回 / STDF 面板的 Rust WASM 解析 + DuckDB 缓存。
- 需要把结果画成图给别人看时，可以再用 `analytics_open(path=...)` 打开生成的 `.ymfig`，或让助手基于 STDF 结果导出 `.ymfig` 后打开。
