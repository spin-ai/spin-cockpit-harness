# BoardViewCraft（外置社区插件）

- **插件 ID**：`com.artcraft.boardviewcraft`　**slug**：`boardviewcraft`
- **形态**：社区插件（`workbench.panel` iframe 面板 + utilityProcess 主进程 + Rust WASM 内核），不随宿主应用内置打包。
- **解析内核**：`rust/src/`（零依赖）编译为 `boardviewcraft.wasm`：
  - `cfb.rs`：MS-CFB / OLE2 读取器（`.DSN` / `.SCH.DCN` 容器）
  - `dsn.rs`：OrCAD Capture 新版与旧版 9/10 页面结构
  - `brd.rs`：Allegro 16.x/17.x A_172 布局
- **前端**：`ui-src/` React + Canvas，通过 Vite 打成 `ui/`；iframe 走 `plugin://com.artcraft.boardviewcraft/ui/index.html`，通过 postMessage 调主进程 API。
- **主进程**：`main.mjs` 提供 `bvc.analyze` / `bvc.analyzeFile` / `bvc.last` / `bvc.meta`，命令 `bvc.open` / `bvc.last` / `bvc.context`。
- **助手**：`skills/boardviewcraft/SKILL.md` + `extensions/boardviewcraft-tools.ts`。

## 构建与打包

```bash
npm run build:boardviewcraft
# → 编译 WASM + 构建 ui/ + 输出 release/boardviewcraft.cockpit-plugin
```

安装：插件市场 → 社区 → BoardViewCraft → 选择包（或直接选插件目录）；也可以把 `.cockpit-plugin` 解压到 `userData/plugins/com.artcraft.boardviewcraft/` 后在插件市场启用。

## 验证

- 合成测试：`tests/boardviewcraft-plugin.test.mjs`
- 真实参考文件（本地 `third-part/pcb_samples`，不入库）：
  - `ORIGIN_H3.DSN`：6 页 / 270 器件 / 1474 连线 / 41 符号
  - `ORIGIN_H3.brd`：53 器件 / 2591 铜线 / 343 过孔 / 17 铺铜 / 334 网络 / 3 层
  - `ASTABLE_MULTIVIBRATOR.DSN`（旧版）：1 页 / 7 器件 / 28 连线

## 限制

- 旧版 Allegro 16.0 `.brd` 布局不同，当前会明确报错。
- iframe 内不能取得本地真实路径：面板选文件走 FileReader → base64 → `bvc.analyze`；通过命令/卡片/文件链接打开时走 `bvc.analyzeFile`（有真实路径）。

## 设计审查（CheckList / LLD / SCH / BRD）

面板新增「审查」Tab，也可以 `/bvc.review` / `bvc_review()` 打开。

**输入**
- LLD：多 Sheet `.xlsx`（自动识别表头：位号 / 引脚 / 网络 / 封装 / 型号 / 电压 / 电源域 / 方向 / 模块 / 接口等中英文列名）
- CheckList：`.xlsx` / `.csv` / `.tsv` / `.md` / `.txt`（支持结构化列：ID / 分类 / 检查项 / 规则 / 目标 / 期望 / 级别；文本可逐行导入）
- 原理图：`.DSN` / `.SCH.DCN`（从「原理图」Tab 打开）
- 版图：`.brd`（从「版图」Tab 打开）

**阶段**
1. **LLD 内部**：缺位号/缺网络/电压无法解析、位号多封装/多型号、引脚多网络冲突、同网络多电压/电源域冲突、多 Sheet 解析提示。
2. **LLD + CheckList → SCH**：LLD 位号缺失/多余、封装不一致、引脚网络不一致/未连接、LLD 网络未在原理图出现、CheckList 规则（`ref_exist` / `net_exists` / `pin_net` / `package` / `decoupling` / `testpoint` / `pullup` / `power_net` / `board_outline`，以及按检查项文本的关键词回退；无法判定的标为「待人工」）。
3. **LLD + CheckList + SCH → BRD**：原理图器件在版图缺失/多余、器件网络缺失、电源/信号网络缺失、无铜/无焊盘网络、板框缺失、器件越界、无焊盘器件、电源引脚去耦距离（默认 0.04 英寸 / 4000 单位，可后续做配置）。

**输出**
- 概览：错误 / 警告 / 提示 / CheckList 通过数
- 问题列表：按阶段和级别筛选，带位号/网络/Sheet/行号，可点击「定位」跳回原理图或版图并高亮
- CheckList 明细：通过 / 失败 / 待人工（不伪造自动结论）
- 导出 Markdown 报告
- `bvc.context` / 带入对话会附带最近一次审查概要

**实现位置**：`xlsx-lite.mjs`（零依赖 XLSX/CSV/MD 表格读取）、`review.mjs`（规则引擎）、`main.mjs`（`bvc.importLld` / `bvc.importChecklist` / `bvc.review.run` / `bvc.review.last` / `bvc.review.clear`）、`ui-src/ReviewPanel.tsx`。

### LLD / CheckList 前端编辑

- **LLD 编辑**：Sheet 切换、行搜索筛选、表头行选择（也可点行号设为表头）、列映射（位号/引脚/网络/封装/型号/电压/电源域/方向/描述/模块/接口）、单元格直接编辑、增删行、分页、保存修改；运行检查前自动保存未保存修改。映射以 `parsed.maps` 覆盖自动表头识别。
- **CheckList 编辑**：表格式编辑 ID / 分类 / 检查项 / 规则（datalist：`ref_exist` / `net_exist` / `pin_net` / `package` / `decoupling` / `testpoint` / `pullup` / `power_net` / `board_outline` / `manual`）/ 目标 / 期望 / 级别，支持筛选、添加/删除检查项、保存；运行前自动保存。
- 新增主进程 API：`bvc.input.get`（读取可编辑输入）与 `bvc.input.save`（持久化编辑结果，CheckList 会标准化为规范表头）。


### 阶段顺序与 CheckList 伴随检查

- 固定顺序：**① CheckList → ② LLD → ③ SCH → ④ BRD**。
- CheckList 是独立步骤：统一导入 / 编辑检查项，并用「阶段」列（LLD / SCH / BRD / 自动）决定在哪一轮执行：
  - `LLD` 阶段：LLD 内部检查 + 阶段=LLD 的 CheckList 项（仅使用 LLD 数据）
  - `SCH` 阶段：LLD→SCH 交叉检查 + 阶段=SCH 的 CheckList 项（使用 LLD + SCH）
  - `BRD` 阶段：LLD+SCH→BRD 交叉检查 + 阶段=BRD 的 CheckList 项（使用 LLD + SCH + BRD）
  - 留空/自动时按规则与检查项文本推断（`board_outline` → BRD；器件/网络/引脚/封装/去耦/测试点/上拉 → SCH；LLD 关键词 → LLD）。
- 结果页按阶段展示 ① LLD / ② 原理图 / ③ 版图 概要（问题数 + CheckList 通过/失败/待人工），问题与 CheckList 均按阶段排序并可按阶段筛选。
- 在 LLD 阶段遇到需要 SCH/BRD 才能判定的规则，会标记为「待人工」并提示在后续阶段执行，而不是给出假结论。

## 对标 OrCAD / Allegro 厂商导出

- 新增 `oracle.mjs`：
  - 解析 Cadence / Allegro 文本网表（`$PACKAGES` / `$NETS` / `$PINS`、`NET: U1.1 U1.2`）、网表表格（CSV/TSV/XLSX/JSON）
  - 解析 Allegro Placement 报表（RefDes / Package / X / Y / Side / Rotation，支持 CSV/TSV/XLSX/JSON/文本）
  - 自动推断 Placement 坐标单位比例（inch / mil / 0.1mil 等）后比对坐标
  - 从解析后的 `.DSN` 导出 Cadence/Allegro 风格网表
- 审查输入新增「OrCAD 参考」（SCH 阶段 oracle）与「Allegro 参考」（BRD 阶段 oracle）：
  - SCH 阶段：参考器件/封装/引脚网络/网络集合逐项比对
  - BRD 阶段：参考器件/网络成员/Placement 坐标/正反面逐项比对
  - 问题进入对应阶段的汇总与报告导出
- 前端「输入工作台」新增两个参考输入卡片与「导出网表」按钮。


## 派生样例：基于 pcb_samples 构造 LLD / CheckList

`community-plugins/boardviewcraft/samples/pcb_samples/` 由 `scripts/gen-boardviewcraft-pcb-samples.mjs` 从 `third-part/pcb_samples/Project_ORIGIN_H3-main` 构造（不修改原始只读样本）：

- `ORIGIN_H3_LLD.xlsx`：6 个 Sheet（Overview / Components / PowerRails / Pins / Interfaces / Nets），261 器件、23 条电源轨、526 条命名网络引脚、175 条命名网络。
- `ORIGIN_H3_Checklists.xlsx`：按阶段分 Sheet（LLD 4 条 / SCH 6 条 / BRD 7 条），包含自动规则（ref_exist / net_exist / pin_net / decoupling / board_outline）与来自项目 README 的人工确认项。
- `ORIGIN_H3_Checklists.md`：Markdown 可读版。
- 重新生成：`node scripts/gen-boardviewcraft-pcb-samples.mjs`
