> 层：架构 · 状态：已落地 · 核对：2026-12-11 · 覆盖：first-party 图表分析（dock 面板 / 对话联动）

# Plugin · 图表分析（analytics）

> **状态：P0 已落地。**视图是 `workbench.panel` 的**原生面板**（不走 iframe）：
> 打开后进「插件工作台」右栏，Chat 在左、分析面板在右并排；点图上的类目 / 表格里的行 →
> 把这一点的口径作为 `plugin-element` 上下文塞进 Chat composer。
> 宿主与 manifest 见 [`ARCH-plugins.md`](ARCH-plugins.md)，上下文格式见 [`ARCH-ui-context.md`](ARCH-ui-context.md)。

## 0. 一句话

**一张表 + 一个配方（Chart Recipe）= 一张图；点一下图上的点，就带着这个点去问对话。**

## 1. 形态：dock 面板，不是独立页面

| | 之前（整页） | 现在（dock 面板） |
|---|---|---|
| 入口 | rail「插件」→ 打开，整页替换工作区 | 左栏「插件」→ 打开 / `⌘K` → 「打开 图表分析」→ 插件工作台右栏（`PluginWorkbench`），Chat 常驻左侧 |
| 和 Chat | 要另开对话、手动描述图 | 并排；**概览卡片「带入对话」**把这张图的 PNG + 口径发过去；点图上的类目 / 点（或表格一行）也进 composer 上下文 |
| 渲染 | `view === "analytics"` 页面 | `NATIVE_PANELS`（`src/components/pluginViews.ts`）→ `PluginWorkbench` 里直接渲染 `<Analytics>`（`act` / `onContext` / `context` 三个 prop） |
| 布局 | 左栏 232 字段 + 右主面 | 三个视图：**概览**（各图表类型缩略图，默认）/ 图表（类型 / 字段▾ / 选项▾）/ 表格；字段与选项收进折叠面板；底部一行数据源 + 联动提示 |

iframe 插件（DeckCraft / GridCraft）继续走 `PluginPanel`；原生面板没有 `entry`，靠
`isNativePanelView(view)` / `isOpenablePluginView(view)` 判定能不能打开。

**概览分类别**：概览顶部一排分类（全部 / 基础图 / 统计图 / 领域图 / 专用图 / 更多组件），点某一类只看这一类的卡片；「全部」按组纵向排。

**晶圆图（WaferMap）对照 YieldMind**（参考 spin-yieldmind-app @ 382da0c 的 S02 晶圆图文档与实机截图、frontend/src/utils/waferGrid.ts 的 toDenseCells / buildGrid、chartkit 的 WaferMapChart.tsx）：
- 组件仍是原样搬来的 `WaferMapChart` + `WaferLegend` + `binColor`/`waferBounds`；对齐它「一片 29×29、600+ die」的密集观感：
  - 示例数据改 **17×17 圆形晶圆（约 220 颗 die）**（waferGrid.ts 的坐标保真网格思路：按真实 die 坐标 1:1 建列行索引，不把 5×5 拉伸成 27×27）；底部正中 3 格留 notch 缺口
  - **开启 `showGrid`**（默认）：`WaferMapChart` 里 gap 由它控制——关着时 die 实心相连成大色块（之前看着像色块拼图的根因），开着才是逐颗 die 有细缝的晶圆图
  - Bin 用 STDF 风格码（Pass=1，失效 101..107），颜色和 YieldMind S02 图例一致（101 紫 / 102 青 / 103 绿 / 104 红 / 105 琥珀 / 107 棕）
  - 多片/多 step 叠在同一格按 YieldMind `dedupeCells` 的口径 **Fail 优先**（Pass 不盖 Fail；多个 Fail 取出现最多的）；参数模式取均值
  - 示例失效模型不再是整圈同心圆，而是 **Edge-Ring + Cluster + Scratch + 随机散点**（每片特征不同），叠出来更像真实晶圆
  - 默认 BIN 优先（先找 `bin` 列，再退良率/参数）；图例 `WaferLegend` 显示 Bin 分布计数 + 占比；参数模式色阶按 cells 值域兜底
  - 暗色主题晶圆底盘跟随 `--surface-2`（不再硬编码白底）
  - **Notch 方向**：`geometry.notch_deg` 接配方选项 `notchDeg`（默认 90° 朝下 = `wafer_layout.NOTCH_DEG`；可切 不显示 / 上 270° / 左 180° / 右 0°），Trellis 每个小片同步；只画圆周 V 形方向标记、不裁 die
  - 概览缩略图隐藏图例；小倍数各片共用同一网格便于比较
  - 顺手修了 `CombinationChart` 折线刻度 key 在四舍五入后撞车（重复 key 警告）

**概览（默认视图）**：用 `makeRecipe` 给每个可选图型（21 种，含 **晶圆图 / 多片小图 / 谱系图**）生成一张缩略图卡片（`RecipeChart height=168`，>2000 行取前 2000 行），一屏扫完所有图（按 **基础图 / 统计图 / 领域图 / 专用图** 分组，再跟一组 **更多组件**）；卡片两个动作：
- **看大图**（点缩略图）：把该图型设为当前配方并切到「图表」视图，可继续调字段 / 选项；
- **带入对话**：`svgToPngDataUrl`（`src/analytics/chartImage.ts`：计算样式内联 → 2× 白底 PNG）→ `analytics.chartImage.save` 落盘到插件 `dataDir/charts/<ts>-<type>-overview.png`（只留最近 30 张）→ 以 `plugin-element` 上下文回传，`screenshot` 带 PNG 绝对路径；`formatContext` 渲染成 `截图（绝对路径）：…`，pi 的 `read` 工具能直接把图读成 image block 给模型看。

**数据筛选（Filter）**：工具栏「筛选」打开筛选面板——分类字段列出（全量取值前 100 个，可找值）多选、数值字段给最小/最大值区间、每个字段都可按内容包含筛选；筛选同时作用于概览、图表、表格和带入对话的 payload（`payload.filters` 现在是可读摘要）。DuckDB 的取值枚举从全量 `src` 查并排除自身字段筛选（级联，缓存）；footer 显示筛选后 / 原始行数与可点掉的筛选 chip；筛选随快照保存（`analytics.state.save`，脏值在插件侧清洗）并在重开面板时恢复。筛出单片的 lot+wafer 后晶圆图就是单片的真实分布（示例：L2401·W01 → 91.7% Pass）。

**Marking（标记）**：图表点类目 / 表格点行 / 行勾选共用一份标记（`clauses` 字段值约束 + 加载行的 `keys`）；表格行高亮（`DataTable` 的 `marks` / `markKey`）与图表 `selectedValue` 对齐；footer 显示标记标签，可「仅看已标记」（内存表按行号过滤，DuckDB 把 `clauses` 下推成筛选）或「清除标记」。

**字段绑定与 Color By**：图表视图工具栏「字段」/「选项」；概览卡片第三颗按钮「配置」直接进图表视图并展开字段面板。字段标签带英文对照（横轴 X / 纵轴 Y / 颜色分组（Color By）/ 分面（Facet By）/ 气泡大小（Size By）/ 误差范围（Error ±））。折线图本轮支持 Color By：按类别拆多条折线，缺失点留空不画 0，图例可点隐显。

## 1.2 `.ymfig` 互通 / 从 Python 出图

`.ymfig` 是 YieldMind 的图表规格（`spin-yieldmind-ide/extensions/yieldmind-compute/src/figure.js`）：
`{ version:1, kind:"figure", recipe:{…chartkit 扁平配方…}, dataRef:{kind:"inline"|"dataset"|"workspace", head, keys, rows}, view:{}, meta:{title} }`。
React/SVG 组件没法在 Python 进程里直接跑，但 spec 是语言无关 JSON —— Python 写 `.ymfig`，chartkit 的渲染器（YieldMind IDE 的 compute 扩展 / Cockpit 这个面板）复现同一张图。

- **Python 侧**：`scripts/ymfig.py`（纯标准库；有 pandas / numpy 自动识别 DataFrame 与标量，NaN → null）
  ```python
  from ymfig import figure
  figure(df, type="bar", x="lot", y="良率", agg="avg", title="各批良率").save("out/lot_yield.ymfig")
  figure("yield.csv", type="wafermap", x="die_x", y="die_y", value="bin", colorMode="bin", notchDeg=90)
  ```
  命令行：`python3 scripts/ymfig.py --csv yield.csv --type bar --x lot --y 良率 --set agg=avg --set colorBy=wafer -o lot.ymfig`
- **面板侧**：导入文件接受 `.ymfig`（只读 `dataRef.kind="inline"`；`dataset/workspace` 那种路径引用在 Cockpit 里没有工作区解析，会提示改用 inline 或导入 CSV）——`head` 是显示名、`keys` 是字段 key，recipe 里的字段绑定按 keys 对齐；`custom` / `yield_test_combo` 不支持。当前图表 ⋯ 菜单「导出 .ymfig（图表规格）」写回 inline dataRef + 当前 recipe（不带过滤后的行，导出的是原始数据集；筛选器不进 .ymfig，和 YieldMind IDE 的已知边界一致）。
- 注意：`.ymfig` 的字段白名单在 YieldMind IDE 的 `spec/recipe-contract.js` 里；本面板新增的 `notchDeg` / `showGrid` 等字段 IDE 侧 normalize 时可能丢，需要那边同步白名单。

## 2. 和 Chat 的联动

- **Chat → 面板（`analytics_open`）**：插件通过 `contributes.extensions` / `contributes.skills` 给 pi 提供 `analytics_open(path)` 工具；助手生成 / 找到 `.ymfig` / CSV 后直接调用 → 本机 TUI socket `/action pluginOpenFile` → 主进程校验插件启用并发送 `harness:plugin-open-view`（`payload.openFile`）→ `App` 保存 `pluginOpenRequest` → `Analytics` 调 `analytics.localFile` 读取并导入（`.ymfig` / 文本本地解析，大文件 / 列式走 DuckDB）。不再让用户手动「打开图表分析 → ⋯ → 导入文件」。

- **图 → Chat**：`Analytics` 给 `RecipeChart` 传 `onPickValue`（表格给 `DataTable` 传 `onRowClick`），
  组装 `ElementContext`（`kind: "plugin-element"`、`pluginId`、`viewId`、`label`、`payload`），
  交给 `PluginWorkbench.onContext` → `App.setPendingContext` → `TaskChat` 的 composer chip。
  `payload` 带：数据集名 / 行数 / 图表类型 / 横轴字段与选中值 / 纵轴字段与聚合 / 颜色分组 / 完整 recipe；
  `selector` 形如 `图表分析 · 柱状图 · lot = L2401`，`source.file` 是数据集名。
- **Chat 看到什么**：发消息时主进程 `formatContext` 把 `plugin-element` 渲染成
  `<plugin-context plugin="ai.cockpit.analytics" view="analytics" label="L2401" source="…">` +
  元素 / 标签 / 数据（JSON ≤1200 字）—— 模型知道你看的是哪张图的哪个点、口径是什么。
- **上下文清掉 → 面板同步**：发送或点 chip 的 × 后 `pendingContext = null`，面板的选中态（`picked`）一起清；
  面板被 `context` 里同一插件的选择回填时也会高亮。
- **并排**：`PluginWorkbench` 复用同一套外壳（Chat 左 320–560 可拖宽 + 面板 tab / 关闭），
  面板关闭不影响 Chat；面板宽度变化时图表按主区实测高度重算。

## 3. 目录

```text
src/analytics/
  skia/                     ← Skia 2D canvas 渲染器（屏显 / 导出共用 draw）
  chartkit/                 ← 配方模型 / schema / 数据表 / 旧 chartkit 适配（来自 spin-yieldmind-app @ 382da0c）
  utils/{csv,format,clipboard,xlsx}.ts
  ContextMenu.tsx           ← 重写：去掉 zustand，保持 openContextMenu 同一 API
  csv.ts  sample.ts
  analytics.css             ← dock 面板布局 + 右键菜单
  chartkit.css              ← chartkit 样式（.analytics 作用域 + token 映射）
src/components/Analytics.tsx      ← 面板本体（工具栏 / 字段·选项折叠面板 / 图 / 表 / 联动）
src/components/pluginViews.ts     ← 原生面板登记（NATIVE_PANELS）+ 可打开判据
plugins/cockpit-analytics/
  plugin.json               ← view: location=workbench.panel，无 entry（原生）
  main.mjs                  ← analytics.state.save / load / clear（快照存插件私有 storage）
  icon.svg
```

## 4. 数据与配方

- **导入**：文件（`.csv` / `.tsv` / `.txt` / `.json`）、粘贴（Excel / Sheets 直接复制）、内置示例；
  分隔符按首行出现最多的 `, \t ; |` 猜；引号字段按 RFC4180；数字列自动识别（带 `%` 视为数值）。
- **配方**：`ChartRecipe` = `type` + 通道 + 选项；`recipeSchema.ts` 是声明表，字段 / 选项面板都由它生成，
  加图类型不用改面板。
- **21 种配方图可选**（按 schema 分组）：基础图（柱 / 折线 / 散点 / 箱线 / 热图 / 直方图）、统计图（帕累托 / 排名 / 指标卡 / 雷达 / 组合 / 相关矩阵）、领域图（控制图 / 分布视图 / 过程能力 / XBar-R / I-MR / 箱线统计）、专用图（**晶圆图** / **多片小图** / 谱系图）；只有 `yield_test_combo` 仍隐藏（依赖 YieldMind 后端接口）
- **坐标类图的默认字段**：`makeRecipe` 按名字猜 `die_x / die_y / bin(良率)`（没有就按数值列兜底）；晶圆图 / 多片小图在**同一坐标多行**时合并：参数取均值、Bin 取四舍五入均值（多片 / 多 step 未过滤也能画成一张晶圆图）
- **更多组件（6 个，不走 RecipeChart）**：`src/components/AnalyticsSpecial.tsx` 用当前表自动推导 —— 散点矩阵（SplomChart）、平行坐标（ParallelCoordinatesChart）、透视表（PivotTable）、仪表（GaugeChart）、构成条（StackedBar）、Graphical Table（`chartkit/GraphicalTable.tsx`，行实体 × 指标小卡片）；主图打开后可在「字段」面板选字段 / 透视表选 1–2 个行维 + 列维 + 度量（不选 = 行数）；DuckDB 下仪表 / 构成 / 透视 / Graphical Table 走 `analyticsDuckSpecial` 全量聚合，散点矩阵 / 平行坐标用 reservoir 抽样；点缩略图看大图，带入对话同样发 PNG + 口径
- 旧 SVG 图表组件已随 Skia 重构移除；`chartkit/` 只保留配方模型、DataTable、PivotTable、共享色板/晶圆模型与 HTML 图例（`WaferLegend`），图表本体在 `src/analytics/skia/`
- 示例数据扩成 756 行 × 10 列（`lot/wafer/step/温度/压力/厚度nm/良率%/bin/die_x/die_y`，5×5 去四角 21 颗 die），WaferMap 默认就能出图
- **落盘**：`main.mjs` 存一份「上次看到哪儿」（数据集 + 配方，>4MB 丢行只留配方），权限只要 `ui:view`。
- **表格编辑（Excel 体验）**：独立组件 `src/analytics/chartkit/SheetTable.tsx` ——
  外层持有选区 / 编辑框 / 剪贴板 / 撤销重做 / 编辑栏，通过 `DataTable` 的 `onViewChange`（排序过滤后的行序与可见列）和
  `renderCell` / `getCellProps` / `rowMenuExtra` 扩展点挂到单元格；`DataTable` 本身只保留展示能力。
  支持单格/拖拽/Shift 框选、方向键/Tab 移动、Enter/F2/键入编辑、Delete 清空、⌘/Ctrl+C/V 整片 TSV 复制粘贴、撤销/重做；
  上方编辑栏显示单元格 / 选区地址（`A1:C3`）并可直接输入。提交走 `onCellEdit` 回写内存数据集。
  **跨页编辑覆盖层**（`chartkit/sheetOverlay.ts`）：修改按「稳定行主键 + 列 key」保存，翻页/排序/筛选后仍显示修改并支持 ⌘Z/⇧⌘Z；DuckDB 服务端表格用内容哈希稳定行键（`analytics` 的 `__key`），编辑只改当前会话、不回写原文件；DataTable 勾选/标记也按稳定行键跨页保留。编辑会话提升到 `Analytics` 面板层（`initialOverrides` / `onOverridesChange` / `onHistoryChange`），切到图表/概览再切回表格不丢修改与撤销栈；DuckDB 导出 CSV 时把当前会话修改（原始行值 + 变更列）作为 `edits` 传给主进程，主进程用临时表按原始行值 `LEFT JOIN` 替换命中行后 `COPY`（未改行保持原值，未命中/超 5000 条不处理）。
- **可访问性 / 绘制回归（2026-12-24）**：`SkiaChart` 画布可聚焦，方向键循环浏览命中点（tooltip + hover 准星），Enter 选取、Esc 关闭；`aria-label` 带上图表口径说明（X/Y/颜色/选项）；新增 `tests/chart-render.test.mjs` 用记录式假 Canvas2D 跑通 28 种配方绘制（含暗色主题 / 1600×900 导出 / hover 准星 / 折线缺失值三档）。DuckDB 箱线图 `showPoints` 补 reservoir 抽样原始点（每组 ≤240 点）。
- **折线图缺失值 / 十字准星（2026-12-24）**：`missingMode` 三档（断开 / 置零 / 跳过连线）；折线 hover 用每个 X 类目的透明竖带命中，tooltip 汇总同 X 的全部系列，并在画布上画十字准星线（类目 >400 自动退回逐点命中）。
- **图表统计增强（2026-12-24）**：散点图支持 `trendline`（最小二乘回归线 + R² 标注）、`jitter`（重叠点抖动）与 `errorField` 误差棒；箱线图支持 `showPoints`（叠加原始点）与 `showCI`（均值 95% 置信区间）；导出菜单新增「复制图表 PNG」（走主进程 ClipboardItem，1600×900）。
- **图表刷选 / 缩放 / 联动**：`SkiaChart` 支持拖拽框选（原生 canvas 矩形 + 命中热区求交），`RecipeChart` 透传 `onBrush`；散点框选按选中点坐标缩放（设置 `xMin/xMax/yMin/yMax`），类目图/热图框选多值写入共享 Marking，表格与其他视图一起联动；缩放后显示平移（左/右/上/下）与复位浮层。主图画布另支持滚轮缩放（围绕指针，1–8×）、Shift+拖拽 / 中键拖拽平移、双击复位（`chartkit/chartView` 纯几何 + `tests/chart-view.test.mjs`），导出仍重放未缩放的原始 draw 指令。

## 5. 视觉

面板外壳由 `PluginWorkbench` 提供（tab / 拖宽 / 关闭）；面板内部只有一行工具栏 + 图表主面 + 一行 footer。
字段与选项收进 `.analytics-panel`（两列网格，窄到 460px 改一列，最高 44%），不再常驻左栏。
容器查询在 460px 以下把 footer 的联动提示收起；图表高度 = `.analytics-main` 实测高度 − footer。

## 4.2 DuckDB 大数据（2 亿级行）下推

小表仍走渲染层解析（CSV / 粘贴 / 示例）；本地大型 **CSV / TSV / Parquet / JSON / NDJSON** 走主进程 DuckDB（`@duckdb/node-api`，N-API 预编译，不进渲染层，也不把 2 亿行传给 IPC）：

- 入口：工具栏 `⋯ → 打开大文件（DuckDB）…` 或空态按钮 → 主进程原生文件对话框选择路径；
- 主进程 `electron/analytics-duckdb.mjs`：
  - `CREATE VIEW src AS SELECT * FROM read_csv_auto/read_parquet/read_json_auto(...)`，原始文件只读、不复制；Parquet 的 `COUNT(*)` 走元数据，大 CSV/JSON 的计数延后到独立 connection 后台统计（打开不阻塞）；菜单支持「转为 Parquet」（ZSTD）引导大文件走列式；
  - 额外建 `sample` 表（`LIMIT 20000`）用于概览缩略图、筛选取值枚举、表格 / 特殊图预览，避免 26 张概览卡扫全量；
  - 正式图表把 recipe 下推成 SQL：分组聚合 `GROUP BY` / `AVG|SUM|COUNT|MIN|MAX` / `QUANTILE_CONT`（箱线）/ `CORR`（相关矩阵）/ `histogram` 桶 / 晶圆按 `(die_x, die_y)` Fail-first `MODE()` 聚合 / 帕累托排序等；只返回 `RecipeChartData`（类目 / 桶 / 矩阵 / TopN），IPC 负载与总行数无关；
  - 筛选条件变成 SQL `WHERE CAST(col AS VARCHAR) IN (...)` 下推到 `src` / `sample`；
  - 最多同时保留 3 个数据集实例，切换 / 清空 / 关面板时释放；主进程在打包时把 `@duckdb/**` 放进 `asarUnpack`（原生 `.node` + `libduckdb` 不能在 asar 内加载）。
- 计算列下推：`recipe.computed` 的声明式表达式由 `electron/analytics-duckdb.mjs` 白名单翻译成 DuckDB SQL（逐列 CTE 子查询，支持算术/比较/逻辑/白名单函数与 `[列名]`），筛选与分组都能走计算列；坏表达式与前端一致跳过。
- 透视表 server 模式支持两级行维（3+ 分类字段时取前两列做行层级、第三列做列维）：DuckDB 返回组行小计 + 叶行，`PivotTable` 可展开/收起组行，行合计走 SQL 聚合而不是前端把列值相加。
- 渲染层：`Analytics` 只存 `{ backend:"duckdb", path, columns, rowCount }` 元数据（插件 storage 不写行）；图表视图请求 `analyticsDuckChart` 返回聚合结果并交给 Skia 渲染；概览请求 `analyticsDuckOverview` 只查 `sample`；**表格视图走 server 分页**：`SheetTable` / `DataTable` `mode="server"` + `pageSize=200`（footer 可选 200/500/1000/2000 行/页；翻页查询时保留旧页并标「查询中…」；表格列头支持文本 / 数值算子 / 枚举筛选并下推 DuckDB，列筛选只影响表格视图；DuckDB 查询中 footer 提供「取消查询」走主进程 `interrupt()`），由 `analyticsDuckRows` 透传 `offset / sorts / query` 下推，`analyticsDuckCount` 返回筛选后的精确总数（缓存）；底部显示当前行区间 / 总行数 / 页数，并支持**跳到行**（1000 万行也可直接输入行号一步到位）；
- 抽样口径显式化：散点 / 分布 / 谱系与概览缩略图读 `sample`，footer 标「抽样预览 N 行」；柱 / 线 / 热图等聚合仍查完整 `src`；
- 抽样边界（明确记录）：`scatter` / `distribution_alt` / `genealogy` 主图从完整 `src` 用 DuckDB `USING SAMPLE reservoir(N ROWS)` 取代表样本（4000 / 5000 / 500 行）；`更多组件` 中 `gauge` / `stacked` / `pivot` 在完整 `src` 上聚合（`analyticsDuckSpecial`），`splom` / `parallel` 用 reservoir 抽样（800 / 400 行）做形状预览；概览缩略图仍读 `sample` 表；`bar / line / pareto / rank / heatmap / scorecard / box / histogram / capability / control / combination / corrmatrix / radar / wafermap / trellis / xbar_r / imr` 的分组聚合在完整 `src` 上计算；CSV 导出用 DuckDB `COPY` 全量落盘；`.ymfig` 在 DuckDB 数据集上导出抽样 1000 行的 inline 规格（标题/文件名标注 sample）。
- 渲染层：大于 8MB 的本地文件 / Parquet / NDJSON 经由文件路径自动切 DuckDB（`webUtils.getPathForFile`；助手 `analytics_open` 同一阈值），避免把千万行 CSV 读进渲染层；普通表格视图启用 DataTable 虚拟滚动（>120 行只渲染视口附近行）；行数超过浏览器最大滚动高度（约 1.2M 行 × 28px）时自动切**压缩滚动条**：DOM 高度封顶 8,000,000px、原生滚动条按比例映射、滚轮按虚拟像素逐行移动，因此 1000 万行仍能滚到首尾且不会在 CSS 高度上限处截断（`chartkit/virtualScroll.ts`）；Skia 悬停命中用空间网格 + rAF 合并，滚出视口不重绘、滚回数据没变直接复用 canvas。
- 验证：`node tests/analytics-duckdb.test.mjs`（列识别 / 行数 / 过滤下推 / 列级数值算子与枚举 / 取消查询 / 柱/热图/直方图/晶圆/散点 / facet / sample 概览）；`node tests/analytics-parity.test.mjs`（客户端 `buildRecipeChart` ↔ DuckDB SQL 对照：柱 / 折线+ColorBy / 帕累托 / 直方图 / 能力 / 热图 / 指标卡方向 / 箱线分位 / 散点 / 计算列 / 导出修改 / 透视层级 / 控制图-XBar-R-I-MR / 晶圆图 / 小倍数 / 雷达 / 相关矩阵 / 组合图 / 散点误差范围 / gauge-stacked-pivot-splom-parallel）；`ELECTRON_RUN_AS_NODE=1` 实测打包后的 Electron 主进程能加载 asar.unpacked 的原生 `duckdb.node` 并查询；本机 4 线程对 `range(200_000_000)` 做 `GROUP BY` 聚合约 4.2s、直方图分桶约 1.7s（内存中合成基准，不含磁盘 IO）。

## 5.2 Skia 渲染与导出约束

图表组件改为 Skia 2D canvas 渲染（`src/analytics/skia/`：`SkiaChart.tsx` + `drawRecipe.ts` + `SpecialSkia.tsx`），
不再由每张图拼一套 SVG DOM。对照 [TIBCO Spotfire Constraints](https://docs.tibco.com/pub/sfire-analyst/14.6.2/doc/html/en-US/TIB_sfire_client/client/topics/en-US/constraints.html#concept_342C8AEAD7C9424E84B07B7744EC1097#1) 的几类差异：

| 约束 | 本仓库做法 |
|---|---|
| Image rendering（Skia vs System.Drawing） | 屏显 canvas 与导出离屏 canvas 走同一份 draw 指令，均由 Chromium Skia 后端光栅化；不把屏幕 DOM 截图当导出 |
| Image size（导出固定尺寸） | 导出固定逻辑尺寸 `1600 × 900`（`SKIA_EXPORT_WIDTH/HEIGHT`），不随窗口大小 / 屏幕分辨率 / DPR 变化；屏显按面板实测宽度自适应 |
| Text rendering | 统一字体栈（Geist + 系统中文字体回退），不使用 ClearType 平台差异路径；字体加载完成后重绘 |
| Rounding / Locale | 数字统一走 `fmtNum`（固定有效位数、显式指数阈值），禁用 `Intl` / `toLocaleString`；日期字段按原字符串显示，不调用 `DateTimeNow` |
| 3D scatter | 分析插件当前没有 3D 图；Skia 导出只面向 2D |
| 亮暗 / OS 差异 | 导出强制 light 主题 + 白底；跨 OS 的中文字体回退仍可能存在字形差异（与 Spotfire 文档中的 OS 约束同类，需在目标系统比对） |

交互（悬停提示 / 点击取点）通过 canvas 命中热区实现，继续把选中的类目 / 点作为 `plugin-element` 上下文送进 Chat。
`chartImage.ts` 的 `chartImageToDataUrl(container)` 读取画布注册的 draw 函数，在 1600×900 离屏画布上重放后编码 PNG。

## 6. 验证

```bash
npm run typecheck && npm run build
npm run verify:design          # 面板不是一级页面，不进 PageHeader 清单
npm run verify:plugins
node tests/analytics-plugin.test.mjs   # 快照往返 / 超限裁剪 / 空状态不落盘
node tests/analytics-parity.test.mjs   # 客户端聚合 ↔ DuckDB SQL 对照（含计算列 / 导出修改 / 透视层级）
node tests/chart-view.test.mjs        # SkiaChart 缩放/平移几何
node tests/chart-render.test.mjs      # 所有配方 Skia 绘制 / 导出 / hover 几何
node tests/sheet-overlay.test.mjs      # SheetTable 跨页编辑覆盖层 / 撤销逆批次
```

## 7. 与 YieldMind 的差异（改过的三处）

1. `RecipeChart` 去掉 `yield_test_combo` 分支，柱状图改为吃上层 `height`；
2. `HeatmapChart` 单元格文字 fill 改成内联 style；
3. `DataTable` 的删除「×」/ 过滤 chip 用 `Icons.XIcon`（`verify:design` 的硬约束）。
