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

**数据筛选（Filter）**：工具栏「筛选」打开筛选面板——每个可筛字段（取值 2–30 个，如 lot / wafer / step / bin / die_x / die_y）列出值清单，多选即生效；筛选同时作用于概览、图表、表格和带入对话的 payload（`payload.filters`）。footer 显示 `筛选后 / 原始 行数` + 可点击清除的筛选 chip；换数据集 / 清空时自动清空筛选（筛选不写入快照，重开面板不保留）。筛出单片的 lot+wafer 后晶圆图就是单片的真实分布（示例：L2401·W01 → 91.7% Pass）。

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
  chartkit/                 ← 来自 spin-yieldmind-app @ 382da0c（裁剪到在用的 30 个模块）
  utils/{csv,format,clipboard,xlsx}.ts
  ContextMenu.tsx           ← 重写：去掉 zustand，保持 openContextMenu 同一 API
  csv.ts  sample.ts
  analytics.css             ← dock 面板布局 + 右键菜单
  chartkit.css              ← chartkit 样式（.analytics 作用域 + token 映射）
src/components/Analytics.tsx      ← 面板本体（工具栏 / 字段·选项折叠面板 / 图 / 表 / 联动）
src/components/pluginViews.ts     ← 原生面板登记（NATIVE_PANELS）+ 可打开判据
plugins/analytics/
  plugin.json               ← view: location=workbench.panel，无 entry（原生）
  main.mjs                  ← analytics.state.save / load / clear（快照存插件私有 storage）
  icon.svg
scripts/preview/analytics/  ← 隔离预览（左 Chat 占位 + 右面板），npm run preview:analytics
```

## 4. 数据与配方

- **导入**：文件（`.csv` / `.tsv` / `.txt` / `.json`）、粘贴（Excel / Sheets 直接复制）、内置示例；
  分隔符按首行出现最多的 `, \t ; |` 猜；引号字段按 RFC4180；数字列自动识别（带 `%` 视为数值）。
- **配方**：`ChartRecipe` = `type` + 通道 + 选项；`recipeSchema.ts` 是声明表，字段 / 选项面板都由它生成，
  加图类型不用改面板。
- **21 种配方图可选**（按 schema 分组）：基础图（柱 / 折线 / 散点 / 箱线 / 热图 / 直方图）、统计图（帕累托 / 排名 / 指标卡 / 雷达 / 组合 / 相关矩阵）、领域图（控制图 / 分布视图 / 过程能力 / XBar-R / I-MR / 箱线统计）、专用图（**晶圆图** / **多片小图** / 谱系图）；只有 `yield_test_combo` 仍隐藏（依赖 YieldMind 后端接口）
- **坐标类图的默认字段**：`makeRecipe` 按名字猜 `die_x / die_y / bin(良率)`（没有就按数值列兜底）；晶圆图 / 多片小图在**同一坐标多行**时合并：参数取均值、Bin 取四舍五入均值（多片 / 多 step 未过滤也能画成一张晶圆图）
- **更多组件（5 个，不走 RecipeChart）**：`src/components/AnalyticsSpecial.tsx` 用当前表自动推导 —— 散点矩阵（SplomChart）、平行坐标（ParallelCoordinatesChart）、透视表（PivotTable）、仪表（GaugeChart，第一个数值字段均值）、构成条（StackedBar，第一个分类字段占比）；点缩略图看大图，带入对话同样发 PNG + 口径
- 完整 chartkit 源码已恢复（此前裁剪掉的 Splom / Parallel / Pivot / StackedBar / Gauge / Sixpack / Shmoo / Trace / Tradeoff / DetectionScatter / ArrayMap / WaferDiffMap / WaferLegend / Sparkline / GraphicalTable / CorrPair / PipelineFlow / VizGlyph 等都在 `src/analytics/chartkit/`，其中 5 个已接到「更多组件」）
- 示例数据扩成 756 行 × 10 列（`lot/wafer/step/温度/压力/厚度nm/良率%/bin/die_x/die_y`，5×5 去四角 21 颗 die），WaferMap 默认就能出图
- **落盘**：`main.mjs` 存一份「上次看到哪儿」（数据集 + 配方，>4MB 丢行只留配方），权限只要 `ui:view`。

## 5. 视觉

面板外壳由 `PluginWorkbench` 提供（tab / 拖宽 / 关闭）；面板内部只有一行工具栏 + 图表主面 + 一行 footer。
字段与选项收进 `.analytics-panel`（两列网格，窄到 460px 改一列，最高 44%），不再常驻左栏。
容器查询在 460px 以下把 footer 的联动提示收起；图表高度 = `.analytics-main` 实测高度 − footer。

## 6. 验证

```bash
npm run typecheck && npm run build
npm run verify:design          # 面板不是一级页面，不进 PageHeader 清单
npm run verify:plugins
node tests/analytics-plugin.test.mjs   # 快照往返 / 超限裁剪 / 空状态不落盘
npm run preview:analytics      # dock 形态隔离预览（左 Chat 占位 + 右面板）
```

预览：`?demo=1`（概览 / 5 组 26 张卡）、`&type=pareto`、`&theme=dark`、`&w=440`（窄面板）。点柱子 / 表格行，左侧占位会显示
composer 的上下文 chip（验证联动）。

## 7. 与 YieldMind 的差异（改过的三处）

1. `RecipeChart` 去掉 `yield_test_combo` 分支，柱状图改为吃上层 `height`；
2. `HeatmapChart` 单元格文字 fill 改成内联 style；
3. `DataTable` 的删除「×」/ 过滤 chip 用 `Icons.XIcon`（`verify:design` 的硬约束）。
