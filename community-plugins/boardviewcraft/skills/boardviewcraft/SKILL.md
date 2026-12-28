---
name: boardviewcraft
description: "Cockpit Harness 外置社区插件 BoardViewCraft（com.artcraft.boardviewcraft）：本地打开 PCB 板图 .brd（Cadence Allegro 二进制）与 OrCAD Capture 原理图 .DSN / .SCH.DCN，看网络 / 器件 / 引脚 / 走线 / 过孔 / 焊盘 / 铺铜 / 板框，支持板图与原理图交叉高亮。触发：BoardViewCraft / boardview / 打开 .brd / 打开 .DSN / SCH.DCN / PCB 板图 / OrCAD 原理图 / 看板子走线 / 查网络。"
---

# BoardViewCraft（Harness 社区插件）

`com.artcraft.boardviewcraft` 是 Cockpit Harness 的**社区插件**：

- 解析内核：Rust → `ui/` iframe + `boardviewcraft.wasm`（插件包内）（本地解析，不上传），不依赖 Python / OrCAD / Allegro。
- 支持：
  - **Allegro `.brd`**：器件 / 焊盘 / 铜线 / 过孔 / 铺铜 / 板框 / 网络（16.x/17.x A_172 家族布局；按 ecad-viewer `docs/brd-format.md` 实现）。
  - **OrCAD Capture `.DSN` / `.SCH.DCN`**：OLE2/CFB 容器里的 `Views/.../Pages/...`，解析页面 / 器件 / 引脚 / 连线 / 网络名 / 符号引脚名 / 边框图形（按 `docs/dsn-format.md` 实现）。
- 前端：插件包内 `ui/index.html`（工作台右栏 iframe 画布面板）。

## 怎么打开

- 对话里输入 `/bvc.open`：打开面板并给出选择文件的引导卡。
- `/bvc.open path=/绝对/路径/file.brd`（或助手工具 `bvc_open(path=...)`）：解析并打开文件。
- `/bvc.last`：重新载入最近一次解析的文件；`/bvc.context`：把概要挂到输入框上下文。
- 或：插件市场 → BoardViewCraft → 打开；面板顶部点「打开」选本地 `.brd` / `.DSN` / `.SCH.DCN` 文件。

## 设计审查（LLD → SCH → BRD）

- 对话里输入 `/bvc.review` 或助手工具 `bvc_review()` 打开「审查」页。
- 输入：多 Sheet **LLD（.xlsx）**、**CheckList（.xlsx / .csv / .md / .txt）**、原理图 `.DSN/.SCH.DCN`、版图 `.brd`。
- 检查：LLD 内部一致性（重复/冲突/缺字段/电压冲突）→ LLD + CheckList 检查原理图（位号/封装/引脚网络/网络存在性/CheckList 规则）→ LLD + CheckList + SCH 检查版图（缺件/网络缺失/器件网络/板框/去耦距离/CheckList 规则）。
- 结果支持按阶段/级别筛选、点击问题定位到原理图或版图、导出 Markdown 报告；CheckList 中无法自动判定的条目标为「待人工」，不会伪造结论。

## 面板功能

- 板图：网络 / 器件搜索，点击高亮；图层显隐；正面 / 背面；缩放 / 适应窗口；点击器件选中。
- 原理图：多页切换，器件 / 网络搜索高亮，页面边框 / 文字 / 引脚名。
- 同时打开板图与原理图时，选中的网络 / 器件在两份图里交叉高亮，可「带入对话」。

## 给助手的使用规则

- 工具已直接接入：`bvc_open(path=...)`（不传 path 弹出引导卡）、`bvc_last()`、`bvc_context()`。
- 用户提到 `.brd` / `.DSN` / `.SCH.DCN` / 板图 / 原理图时，直接调用对应工具，不要只回答工具名或让用户自己敲斜杠命令。
- 用户还没给文件时，先调用 `bvc_open()` 不带 path 弹交互卡片，不要只回复「请把路径发我」。
- 不要编造解析结果；器件数、网络数、走线数以工具返回 / 右侧面板为准。
