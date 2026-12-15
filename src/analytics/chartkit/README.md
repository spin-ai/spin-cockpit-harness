# chartkit —— 标准图表组件

> 位置：`frontend/src/components/chartkit/`
> 目标：把图表从"能画出来"提升为**统一契约、可交互、可复用**的标准组件。
> 首个落地页：`screens/S01.tsx`（探索分析）。全站图表已统一归入 chartkit；旧 `components/charts.tsx` 已移除。

## 设计原则

1. **统一外观**：所有图表用 `ChartFrame` 包裹 → 标题 / 副标题 / 图例 / 工具栏（导出 PNG、放大还原）/ 提示层 / 备注，一致。
2. **统一交互**：悬停出 tooltip；点击取点/下钻；图例可切换显隐；支持标记（marks）联动高亮；趋势支持拖拽刷选。
3. **统一数据契约**：`data / hidden / marks / selected / onPick / onHover / onBrush`，命名一致，跨图表可直接替换。
4. **零样式耦合**：颜色统一走 `PALETTE`，尺寸由 `useChartWidth`（ResizeObserver）自适应。
5. **可导出**：`exportSvgPng` 把当前 SVG 以 2× 白底导出 PNG（含放大态）。

## 契约（所有图表遵循）

| Prop | 类型 | 说明 |
|---|---|---|
| `data` | 图表专属 | 结构化数据（Pareto 行 / 趋势序列 / 直方图 / die 数组） |
| `hidden` | `Set<string>` | 图例显隐集合（key 由 `ChartFrame.legend` 定义） |
| `marks` | `string[]` | 标记集合（联动高亮；Pareto=Bin 名，WaferMap=Bin 名） |
| `selected` | 图表专属 | 当前选中项（如 die 坐标） |
| `onPick` | `(item) => void` | 点击取点 / 标记 / 下钻 |
| `onHover` | `(item \| null) => void` | 悬停项变化（可选，默认内部 tooltip） |
| `onBrush` | `(range) => void` | 拖拽刷选区间（趋势图） |
| `height` | `number` | 视口高度（viewBox，非像素；容器宽度自适应） |

> 覆盖率不是 100%：`onHover` 目前 17 个组件、`onBrush` 11 个、`hidden` 9 个（+ DataTable 列显隐）；逐组件差距见 [14 组件能力台账](../../../../docs/02-设计/11-组件能力台账.md)。
| `exportData` | `{ head, rows }` | **ChartFrame 级**：底层数据导出（CSV / 复制 TSV）；不传则只导出 PNG |
| `loading` / `error` | `boolean` / `string` | **ChartFrame 级**：加载骨架 / 错误提示，替代“暂无数据”误判 |

## 组件与 Recipe

### Recipe 一览（22 种图）

> `recipe` = **一张图的最小声明**：`type` + 字段绑定（通道）+ 选项。只存字段 key，不存数据、不存页面布局。
> 本表**由 `recipeSchema.ts` 生成**（通道 / 选项的中文名就是编辑器里显示的名字），改 schema 后请重跑生成，避免文档与代码漂移；
> 后端 AI 白名单 `ai/assistant.py`（`_RECIPE_TYPES` / `_RECIPE_CHANNELS` / `_RECIPE_OPTIONS`）必须同步，否则「让小A配图」会丢字段。
>
> **AI 补全**：`panels/builder.py::_infer_recipe` 会按 AI 图表的 kind 反推 recipe，使生成的卡片可在「配置」里继续改轴/颜色。**22 / 22 类全覆盖**：
> `bar` `line/trend` `scatter` `box` `pareto` `heatmap` `rank` `scorecard` `radar` `control` `combination` `genealogy` `distribution_alt` `trellis/wafer_trellis` `corrmatrix` `histogram` `capability` `xbar_r` `imr` `box_stats` `wafermap` `yield_test_combo`（`scatter` 需结果表里 ≥2 个数值列）；
> 仅 `splom` / `parallel` / `tradeoff` / `trace` / `sixpack` / `shmoo` / `wafer_diff` / `array_map` / `stacked_bar` / `gauge` / `sparkline` 等**专用组件不出 recipe**（AI 直接出图，形状由组件自身决定）。

| 分组 | 类型 | 渲染组件 | 必填通道 | 可选通道 | 常用选项 |
|---|---|---|---|---|---|
| 基础图 | **柱状图** `bar` | BarChart | `x` 横轴（分类）<br>`y` 纵轴（数值字段） | `colorBy` · `facetBy` | 聚合方式 · 排序 · 纵向柱 · 单位后缀 · 系列色板（逗号分隔） · 参考线 · Top N |
| 基础图 | **折线图** `line` | TrendChart | `x` 横轴（顺序）<br>`y` 纵轴（数值字段） | `facetBy` | 聚合方式 · 线条样式 · 单位后缀 · 纵轴最小值 · 纵轴最大值 · 纵轴刻度 · 折线颜色 · 参考线 … |
| 统计图 | **帕累托图** `pareto` | ParetoChart | `x` 横轴（分类）<br>`y` 纵轴（数值字段） | — | 聚合方式 · Top N · 单位后缀 |
| 基础图 | **散点图** `scatter` | ScatterChart | `x` 横轴（数值字段）<br>`y` 纵轴（数值字段） | `colorBy` · `sizeBy` · `errorField` · `facetBy` | 视图 · 单位后缀 · 最多点数 · 横轴最小值 · 横轴最大值 · 横轴刻度 · 纵轴最小值 · 纵轴最大值 … |
| 基础图 | **箱线图** `box` | BoxPlotChart | `x` 分组字段<br>`y` 数值字段 | `colorBy` · `facetBy` | 叠加原始点 · 显示均值置信区间 · Top N |
| 基础图 | **热图** `heatmap` | HeatmapChart | `x` 横轴（列）<br>`y` 纵轴（行）<br>`value` 数值（色深） | — | 聚合方式 · 单元格数值字段 · 色阶 · 行排序 · 列排序 · 聚类 · Top N |
| 统计图 | **排名条** `rank` | RankBars | `x` 名称字段<br>`y` 数值字段 | `colorBy` | 聚合方式 · 排序 · 正负双向 · 显示名次 · Top N |
| 统计图 | **指标卡** `scorecard` | ScorecardChart | `x` 行字段<br>`y` 列字段<br>`value` 数值字段 | — | 聚合方式 · Top N |
| 统计图 | **雷达图** `radar` | RadarChart | `axes` Axes（数值字段，多选） | `seriesBy` | 聚合方式 · 警戒线（0–1） · Top N |
| 领域图 | **控制图** `control` | ControlChart | `x` 横轴（顺序）<br>`y` 纵轴（数值字段） | `center` · `ucl` · `lcl` | 标记越界点 · 单位后缀 · Top N |
| 统计图 | **组合图** `combination` | CombinationChart | `x` 横轴<br>`barField` 柱字段（数值字段）<br>`line` 线字段（数值字段） | — | 折线单位 · Top N |
| 专用图 | **谱系图** `genealogy` | GenealogyTree | `unit` 单元字段<br>`die` Die 字段 | `lot` · `wafer` | Top N |
| 领域图 | **分布视图** `distribution_alt` | DistributionAltChart | `value` 数值字段 | — | 视图 |
| 专用图 | **多片小图** `trellis` | WaferTrellis | `facetBy` 分面字段<br>`x` 横向坐标<br>`y` 纵向坐标<br>`value` Bin / 参数值字段 | — | 着色 · 排序 · Top N |
| 统计图 | **相关矩阵** `corrmatrix` | CorrMatrixChart | `axes` 参数（多选） | — | 方法 · 矩阵口径 |
| 专用图 | **良率 + 测试项** `yield_test_combo` | YieldTestComboChart | — | — | 良率轴最小（%） · 良率轴最大（%） · 良率轴刻度 · 测试项轴最小 · 测试项轴最大 · 测试项轴刻度 · 良率线颜色 · 测试项线颜色 |
| 基础图 | **直方图** `histogram` | HistogramChart | `value` 数值字段 | — | 分箱数 · LSL · USL |
| 领域图 | **过程能力** `capability` | CapabilityChart | `value` 数值字段 | — | LSL · USL |
| 领域图 | **均值-极差控制图** `xbar_r` | XBarRChart | `x` 子组均值<br>`y` 极差 R | — | 子组大小 n · 单位后缀 |
| 领域图 | **单值-移动极差控制图** `imr` | ControlChart | `value` 数值字段 | — | 单位后缀 |
| 领域图 | **箱线统计表** `box_stats` | BoxPlotChart | `x` 分组字段 | — | 分组口径 · 叠加原始点 · 显示均值置信区间 · Top N |
| 专用图 | **晶圆图** `wafermap` | WaferMapChart | `x` 横向坐标<br>`y` 纵向坐标<br>`value` Bin / 参数值 | — | 着色 · 参数最小值 · 参数最大值 · LSL · USL · 显示网格 · 裁剪到晶圆边界 · 显示边缘排除 … |

### Spotfire 对照与建议配方

> 选组件时先问"要回答什么问题"，再按 Spotfire 的对应图形选型；下表的 recipe 是**可直接套用的起点**（字段名按你的结果表替换）。
> 两个通用约定：① 类目图用 `topN` 截断避免长尾；② 参数跨数量级（漏电、电阻）把该轴切 `log`，并把 `xMin/xMax/yMin/yMax` 设成人工范围，别让离群点压扁主体。
> 配色：`yColor` / `y2Color`（单线 / 双轴的主线色，如「让良率线变红」→ `yColor:'#DC2626'`）、`palette`（分类系列色板，逗号分隔的 `#RRGGBB`）；只收十六进制，命名色（`red`）会被丢弃。

| 类型 | Spotfire 对应 | 建议 recipe（字段名按结果表替换） | 什么时候选它 |
|---|---|---|---|
| `bar` 柱状图 | **Bar Chart**（类目 × 聚合值，Color by 分组，Top N 截断） | `{type:'bar', x:'lot', y:'yield', colorBy:'stage', agg:'avg', topN:20, sort:'desc'}` | 比类目、比批次、看排行；类目 ≤ 几十个时优先 |
| `line` 折线图 | **Line Chart**（有序类目 × 数值，Color by 多序列，Trellis 分面） | `{type:'line', x:'wafer', y:'yield', agg:'avg', yMin:80, yMax:100, yScale:'linear'}` | 看趋势/顺序（逐片、逐 Lot、逐时间）；有"顺序"语义时用折线而非柱 |
| `scatter` 散点图 | **Scatter Plot**（X/Y 数值，Color by 分类，Size by，Trellis） | `{type:'scatter', x:'idsat_cp', y:'icc_ft', colorBy:'lot', scatterMode:'points', yScale:'log'}` | 看两参数关系与离群；一端跨数量级时把该轴切 `log` |
| `box` 箱线图 | **Box Plot**（X=分组，Y=数值，可再加分面） | `{type:'box', x:'lot', y:'param', facetBy:'wafer', showPoints:true}` | 比分布/离散度（不是均值）；样本量差异大时配 `showPoints` 看密度 |
| `pareto` 帕累托图 | **Pareto Chart**（降序柱 + 累计占比右轴） | `{type:'pareto', x:'bin', y:'die_count', agg:'sum', topN:20}` | 找主因：哪几个类目吃掉 80% 的失效/损失 |
| `heatmap` 热图 | **Heat Map**（X/Y 类目，Color=数值，可聚类/列内归一） | `{type:'heatmap', x:'test_num', y:'site', value:'yield', agg:'avg', scaleMode:'global', cluster:'rows'}` | 看"哪一行×哪一列"最高/最低（Site×Test、Wafer×Bin） |
| `rank` 排名条 | Bar Chart + 排序 + Top N（等价于 Spotfire 里对 Bar 排序） | `{type:'rank', x:'lot', y:'yield', sortBy:'yield', topN:15, showRank:true}` | 只需要"名次"时比柱状图更省空间；配 `diverging` 看正负偏差 |
| `scorecard` 计分卡 | **Cross Table**（条件着色）/ Heat Map | `{type:'scorecard', x:'site', y:'test_num', value:'yield'}` | 站点×指标的"体检表"；语义色表达达标/告警 |
| `radar` 雷达图 | 无原生（可用 Parallel Coordinates 代替；极坐标近似） | `{type:'radar', axes:['cp','ft','slt','idl','power'], seriesBy:'lot'}` | 少量对象的多维画像对比（≤3 条）；维度多时改用平行坐标/小倍数 |
| `control` 控制图 | **Line Chart + Reference Lines**（CL/UCL/LCL）；SPC 判异需模板 | `{type:'control', x:'wafer', y:'param', center:'CL', ucl:'UCL', lcl:'LCL', showRules:true}` | 逐点监控是否越界/连续同侧；判异规则要开 `showRules` |
| `xbar_r` XBar-R | **SPC 模板**：XBar-R（子组均值 + 极差） | `{type:'xbar_r', x:'wafer', y:'param', subgroupSize:5}` | 有子组（每片/每批多个读数）时用 XBar-R；单值用 I-MR |
| `imr` I-MR | **SPC 模板**：Individuals & Moving Range | `{type:'imr', value:'param'}` | 每点一个读数的过程监控 |
| `combination` 组合图 | **Combination Chart**（柱=数量，线=比率，双 Y 轴） | `{type:'combination', x:'lot', barField:'die_count', line:'yield', lineSuffix:'%'}` | 数量与比率同屏（"多少颗"+"良率"）；两轴刻度要各自设，不要硬套一个范围 |
| `genealogy` 谱系图 | 无原生（Network Chart 需插件；可用 Cross Table + 链接视图） | `{type:'genealogy', unit:'barcode', die:'ecid', lot:'cp_lot', wafer:'wafer'}` | 追溯"成品 ← 各 Slot ← CP 来源"的多层关系 |
| `distribution_alt` 分布视图 | **Distribution**：Probability Plot / Run Chart / Moving Range / Kernel Density | `{type:'distribution_alt', value:'param', view:'probability', lsl:1.8, usl:2.5}` | 判断"是否正态/是否漂移/是否离群"；`view` 决定子视图 |
| `histogram` 直方图 | **Histogram**（分箱 + 正态曲线 + 规格线） | `{type:'histogram', value:'param', bins:30, lsl:1.8, usl:2.5}` | 看单参数分布形状与规格边界；`bins` 30 起步，样本少时降到 10–15 |
| `capability` 过程能力 | **Capability Analysis**（Six Sigma 模板：直方图 + Cp/Cpk） | `{type:'capability', value:'param', lsl:1.8, usl:2.5}` | 要"能力指数"结论时用；只有分布形状需求时用直方图 |
| `trellis` 小倍数 | **Trellising（Small Multiples）** | `{type:'trellis', facetBy:'wafer', x:'x', y:'y', value:'bin'}` | 多片/多批并排对照（共享色阶）；片数 ≤ 24 时最有效 |
| `corrmatrix` 相关矩阵 | **Correlation Matrix**（统计 + Heat Map 着色） | `{type:'corrmatrix', axes:['vth','idsat','rds','icc','leak'], method:'pearson'}` | 一次看多个参数的相关结构；偏态明显时切 `method:'spearman'` |
| `yield_test_combo` 良率+测试项 | **Combination Chart**（左轴良率 %，右轴参数均值，双 Y 轴） | `{type:'yield_test_combo', testNum:1001, groupBy:'wafer', yMin:80, yMax:100, yScale:'linear', y2Scale:'log'}` | "良率掉的那几片，是不是某个测试项在漂"——一句话回答的主图 |
| `box_stats` 箱线统计 | **Summary Table**（Box Plot statistics）/ Cross Table | `{type:'box_stats', x:'lot', boxDim:'wafer'}` | 需要数值化分位数（P25/P50/P75、离群数）而不是看图时 |
| `wafermap` 晶圆图 | 无原生（Heat Map 近似；专业晶圆图需插件） | `{type:'wafermap', x:'x', y:'y', value:'bin', colorMode:'bin'}` | 空间形态（边缘环/成簇/条带）；配色 `colorMode:'bin'` 看判定，`'param'` 看梯度 |


### 底层组件与交互能力

> 下面是**组件本身**的能力清单（可被 recipe 复用，也可在页面里直接调用；不是每种都能通过 recipe 配置）。

| 组件 | 交互能力 |
|---|---|
| `ChartFrame` | 标题/副标题 · 图例切换（button + `aria-pressed`）· **滚轮缩放（光标为锚点）· 缩放态拖拽平移 · 双击/控件复原 · 缩放百分比** · 全屏放大（**Esc 关闭**）· **导出菜单（PNG / 数据 CSV / 复制 TSV）** · **提示层边界夹取**（贴窗口边缘内推；缩放态自动隐藏）· **loading / error 三态** · **分享链接（`shareable` / `shareState`）+ `readSharedChartState()`** · 工具栏插槽（actions）· 备注 |
| `CombinationChart` | **组合图（柱 + 线，双 Y 轴）**：柱=计数（左轴）、线=比率（右轴）· 悬停十字线双值提示 · 点击取点 · 图例显隐（`bar`/`line`）· **多右轴线（`lines`）** · **堆叠柱（`barParts`）** · 按 label 外部 `hover/onHover` |
| `ParallelCoordinatesChart` | **平行坐标（多参数剖面）**：轴各自 min–max 归一 · 每条线=样本 · 悬停高亮+各轴原值 · **拖拽轴标签换序** · **单轴区间刷选（`onBrush`）** · **按数值着色 + 色阶图例（`colorBy`）** · 点击取样本 · 行数超限等距抽样（保留首尾） |
| `HeatmapChart` | **通用热图（行 × 列矩阵）**：顺序色 / 发散色（负红正蓝）· **单元格数值标注（`annotate`）**· 固定或自适应值域 · **列内归一（`scaleMode='col'`）** · **行/列排序（`sortRows` / `sortCols`）** · **聚类排序（`cluster`）** · 悬停/点击取格 · 行多时容器内滚动 |
| `ParetoChart` | 柱+累计双轴 · **variant: pareto / bar（纯条形）** · **TopN + 「其他」聚合** · **堆叠分段（`parts`）** · **按类别分组聚合（`groups`）** · **两批对比（`compare`，并排 + 差值 tooltip）** · 悬停提示（数量/占总 die/累计）· **悬停联动（hover / onHover）** · 点击标记 · 标记高亮/淡化 · 图例切换累计线 |
| `TrendChart` | **外部选中高亮（`selected`，按横轴 label）** · 多序列 · **右轴双轴（`rightSeries`）** · **置信/预测带（`ribbon`）** · **用户标注（`annotations`）** · **line / area / bars 三种形态** · 悬停十字线+提示（含 Δ）· 点击取点 · **拖拽刷选区间** · **LTTB 抽稀（`maxPoints`，刷选/取点映射回原始索引）** · 限值带 · 末点标注 · 图例切换 |
| `HistogramChart` | 悬停区间提示（数量/占比）· 点击区间 · **原始值自动分箱（`values` / `binCount`）** · **多组叠加（`overlays`）** · **区间刷选（`onBrush`）** · **规格限可拖拽**（onSpecChange）· 正态曲线叠加 · DPAT 限 · 图例切换 |
| `DistributionAltChart` | 分布多视图：**概率图（正态概率图）/ 运行图 / 移动极差 / ECDF / 核密度小提琴** · 规格线 · 悬停值/占比 · 与直方图共用 `/distribution` 数据 |
| `WaferMapChart` | **多图层着色（Bin / 参数连续色阶 / 自定义 `cellColor`）** · **超规格描边** · 网格层 · 悬停 die 提示（坐标/Bin/值）· 悬停联动（hover/onHover）· 点击 die · **拖拽框选多 die（onSelectCells）· 套索（selectionMode="lasso"）** · 标记 Bin 高亮/淡化 · 统计摘要 · **区域注释（`regions`）** · **`extent` 稀疏数据按完整晶圆范围绘制** |
| `WaferTrellis` | Trellis 小倍数：多片并列，**共享同一色阶**（可比）· **受控缩放 `zoom`**· **按良率排序（`sortBy`）** · **Bin hover 联动（`hover`）** · **框选 die（`onBrush`）** · 悬停外抛（`onHover`）· 选中高亮 · 报良率（<80% 标红）· 点击切换主图 |
| `WaferDiffMap` | A/B 位图逐格差异：新增失效 / 消失失效 / 共有 · **`hover` / `onHover` 联动** · **框选（`onBrush`）** · **受控缩放（`zoom` / `onZoom`）**；Compare Mode 复用 |
| `ControlChart` / `XBarRChart` | SPC 单层 / XBar-R 双层控制图：CL / UCL / LCL · 越界点 · Rule 段 · 悬停值 · 点击取点 · **阶段分层（`phases`）+ brush（`onBrush`）** · **XBar-R 可选 T² 面板（`t2` / `t2_ucl`）** |
| `CapabilityChart` | 过程能力：直方图/正态近似 · LSL/USL · 超规格区 · 悬停 x/z/判定 |
| `TraceChart` | FDC 多通道 trace：通道叠放 · 漂移段 · 悬停十字线 · 多通道值 tooltip · 点击采样 · **区间刷选（`onBrush`）** · **归一化 z 视图（`normalize`）** |
| `SixpackChart` | Sixpack 图形摘要：直方图+能力 / 运行图 / 移动极差 / 概率图 · **直方图柱 tooltip（原生 title）** · **面板点选 `onPickPanel`** · **单面板 PNG 导出** |
| `GaugeChart` | 环形健康度：阈值分区 · 当前值 · 点击下钻 · **悬停 tooltip + `onHover`** |
| `ScorecardChart` | 站点 × 指标热力矩阵：语义色 · 悬停值/判定 · **`onHover` 外抛** · 单元格点击 · **内置 CSV 导出（`exportName`）** |
| `DetectionScatter` | 静态/自适应限椭圆 · 已拦截/放行 · 悬停原值 · 点击取点 |
| `RankBars` | 排名条：名次 · 进度条 · 备注 · 点击选中 · **tooltip + `onHover`** · **正负双向（`diverging`）** · **内置 CSV 导出（`exportName`）** |
| `Sparkline` | 迷你趋势：区间带 · 末点 · 表格/卡片复用 |
| `StackedBar` | 分段构成条：悬停值/占比 · 点击段 · **段内值标签（`showValues`）** |
| `wafer.ts` | 晶圆共享模型：`WaferCell` · `seqColor` · `dedupeCells` · `waferBounds`（主图 / Trellis / Diff 共用同一几何） |
| `WaferLegend` | Bin 模式：离散色块 + 计数/占比，点击切换显隐；参数模式：**连续色阶条 + 规格限刻度** |
| `DataTable` | 明细网格：多列排序 · 搜索 · **列级筛选（文本/范围/枚举）** · **声明式计算列** · **列序拖拽** · 列显隐/调宽/冻结 · 行选择 + 复制 TSV · 热力/条形 · 汇总行 · **虚拟滚动** · **计算列** · **单元格编辑（`editable` + `onCellEdit`，双击）** · **写回 API（`/api/edits`，覆盖层 + 审计）** · **状态持久化** · **导出（当前视图 CSV / Excel .xlsx / 服务端流式）** · 分页 · 标记行 |
| `PivotTable` | 透视/交叉表：行维度层级（展开/收起、**拖拽换序**）· 列维度 · 多度量聚合（6 种）· 组行小计 · 总计 · 热力 · **规则色（`measure.rules`）** · 列数超限归「其他」· 搜索 · **行标签/度量排序** · **维度枚举多选筛选** · **多级行维冻结列** · **行维拖到工具栏「列维」换轴** · **小计开关（`subtotals`）** · **服务端聚合模式（`mode="server"` + `serverData`）** · **重置** · CSV · 状态持久化 |
| `GraphicalTable` | 图形表：复用 DataTable 的排序/搜索/选择/导出，在单元格内嵌 **sparkline / 数据条 / bullet / 状态图标 / Δ**；**`rules` 阈值规则（单元格底色）** · **icon 形状（`shape`）** |
| `ScatterChart` | 散点 + 回归线 · **残差视图（±2σ 带、离群描红）** · 悬停（x/y/残差）· **视觉编码 `color` / `size` / `shape` / `label`** · **误差线（`error`）** · **密度视图（`mode="density"`）** · **LTTB 抽稀（`maxPoints`，保留首尾/极值）** · **`onHover` 外抛** · 框选刷选 · 点击取点 |
| `CorrMatrixChart` | 相关矩阵热图 · 悬停（r / R² / **p 值** / 判定，p 需 `pMatrix`）· 点击取对 · **内置聚类排序（`cluster`）** / 也支持外部聚簇后的 names/matrix · **`dimBelow` 阈值淡化弱相关** · 格子按容器宽高自适应 + 不拉伸小矩阵 + 容器限高滚动 |
| `CorrPairChart` | 强相关对排名 · 横向 \|r\| 条形 · 正负色 · 0.8 冗余阈值 · 悬停 r/R²/偏相关/判定 · **`selected` / `onPick` / `onHover` 外抛**；用于旧 `corrpairs` 运行结果兼容 / 备选视图 |
| `BoxPlotChart` | 多批次/多片箱线（IQR + 中位线 + 均值点）· **原始点抖动（`points`）** · **组间显著性括号（`comparisons`）** · **均值 95% CI 比较环（`showCI`）** · 规格/控制限线 · 悬停统计 · 点击取组 |
| `BarChart` | 横向**/纵向（`vertical`）**条形图 · **正负双向**（点二列 r / Δ from Target）· **堆叠（`parts`）/ 分组（`stacked={false}`）** · 误差条（CI）· 末端数值标签 · 悬停看值/分段 · 点击取行 |
| `ShmooChart` | Shmoo（Vdd × Freq）工作区 · 通过/临界/失效三色 · 悬停工作点 · `onHover` 外抛 · **区域刷选（`onBrush`）** · **受控缩放（`zoom` / `onZoom`）** · 点击取栅格 |
| `VizGlyph` | 图表**图示**：极简 SVG 示意图（histogram / box / line / bar / wafer / trellis / pareto / scatter / table / tree），用于货架卡片与图表说明 |
| `ChartGuide` | 图表**图示说明**：`VizGlyph` + 一段「怎么看这张图」的文字，作为 `ChartFrame.guide` 注入 |
| `GenealogyTree` | **谱系树 / 追溯链**：主干 + 多分叉正交连线图 · 支持单体与 **Chiplet 封装**（多 die / HBM 叠层 / Interposer）· 节点可点选高亮 · **搜索高亮（`search`）** · **节点右键动作（`onNodeAction`）** · **lane 折叠（`collapsedLanes` / 点击标签）** · 横向滚动 · 自带图例；配套 `BranchDelta` 分支良率对比 |
| `PipelineFlow` | **流水线 / 闭环 / 测试流程**（SmarTest7 风格）：测试块卡片（类型图标 `kind` + 强调色）+ 正交连线箭头 + **结果分支 `outcomes`（PASS/FAIL→Bin）** + 回流轨道 `feedback`（`loopTo` 指定落点）；状态配色（done/active/warn/fail/idle）· **节点折叠（`collapsible`）** · **实时运行态（`live` + `elapsedMs`）** |
| `TradeoffChart` | **覆盖率 × 测试时间 权衡**：散点 + 帕累托前沿 + 覆盖率护栏禁入区 + 冠军高亮 · **工作点拖动（`onPointMove`）** · **内置 CSV 导出（`exportName`）**；自适应测试的核心决策图 |
| `RadarChart` | **多维画像雷达**：多 series 多边形对比 · 轴归一化 · **轴权重（`weight`）** · **护栏环（`guardrail`）** · 悬停高亮维度 · `onHover`；用于好坏芯片画像 |

## 性能约定

| 约定 | 落点 | 说明 |
|---|---|---|
| 高频事件合并 | `useRafCallback`（`frame.tsx`） | mousemove / 拖拽每帧最多更新一次，避免每次指针移动触发整图重绘 |
| 大图几何 memo | `WaferMapChart` · `WaferTrellis` | 边界 / 统计 / 去重 / 裁剪 / 填充层 / 描边层 / 叠加层只随数据变化重算 |
| tooltip 不重建大图层 | `WaferMapChart` | tip 位置更新不重建 die 元素；填充/描边/叠加层分别 memo |
| 大样本抽稀 | `ScatterChart` · `TrendChart` | LTTB 抽稀，保留首尾与极值；点击/刷选仍映射原始索引 |
| O(1) hover | `ArrayMapChart` | `Map` 查格，避免 mousemove 全量 `find` |
| 小图保持简单 | Pareto / Trace / Control / Capability 等 | 数据量小，直接更新，避免过度抽象 |

> 纯逻辑基准已固化：`npm run bench`（4k/50k LTTB、10k 行排序/筛选、100×100 晶圆网格、60×60 层次聚类、400×20 平行坐标轴域）。**浏览器渲染/交互基准（10k die / 4k scatter 帧率、100 wafer Trellis）仍待补**，详见 [14 组件能力与复用台账](../../../../docs/02-设计/11-组件能力台账.md)。

## 表格（DataTable 2.0 · 分析网格）

`DataTable` 从“能显示行”升级为可配置的分析网格；所有新能力都是可选 prop，旧调用不改也能运行。

> 逐组件差距与状态：[14 组件能力台账](../../../../docs/02-设计/11-组件能力台账.md)（单表，改组件只改对应行）。

```tsx
<DataTable
  columns={[
    { key: 'lot', label: 'Lot', width: 108, sticky: true },
    { key: 'wafer', label: 'Wafer', width: 108, sticky: true },
    { key: 'value', label: 'Value', align: 'r', heat: true, summary: 'avg', filter: 'number', format: (v) => v.toPrecision(5) },
    { key: 'bin', label: 'Bin', text: (r) => `Bin${r.bin}`, filter: 'enum', sortOrder: ['Bin1', 'Bin2', 'Bin7', 'Bin9'] },
    { key: 'delta', label: 'Δ 均值', align: 'r', heat: true, heatKind: 'diverging', heatDomain: [-10, 10], compare: (a, b) => Number(a.delta) - Number(b.delta) },
  ]}
  nullsLast={false}
  onStateChange={handleStateChange}   // 用 useCallback 稳定引用
  rows={rows}
  rowKey={(r) => `${r.lot}|${r.wafer}|${r.part}`}
  searchable
  columnPicker
  resizable
  reorderable
  copyable
  selectable
  pageSize={100}
  maxHeight={240}
  exportName="dod.csv"
  onRowClick={(r) => openDetail(r)}
/>
```

| 能力 | 用法 | 说明 |
|---|---|---|
| 多列排序 | `sortable` + Shift 点表头 | 表头显示方向与优先级序号；点击循环 升/降/取消 |
| 排序语义 | `column.compare` / `column.sortOrder` / `nullsLast` | 自定义比较器（优先级最高）；域内顺序（如 `Bin1/Bin2/Good/Fail`、工艺流程阶段）；空值位置：默认总在最后，`nullsLast={false}` 时升序在前 |
| 搜索 | `searchable` | 跨所有列（含隐藏列）搜索；优先 `text` / `compute` |
| 行分组 | `groupable` / `groupBy` | 工具栏「分组」下拉（任意列）；组头可展开/收起，组内保持当前排序；分组配置随 `stateKey` 持久化 |
| 列管理 | `columnPicker` + `column.hidden` | 至少保留一列；列宽/隐藏不写入后端 |
| 列宽 | `resizable` + `column.width` | 拖拽分隔条；双击恢复自动宽度 |
| 列序 | `reorderable` | 拖拽表头换序；顺序随 `stateKey` 持久化，「重置视图」恢复 |
| 列级筛选 | `column.filter: 'text' \| 'number' \| 'enum'` | 工具栏「筛选」面板：文本包含 / **数值 8 种算子（区间内·区间外·=·≠·≥·≤·>·<）** / **枚举多选**（选项自动推导 + 选项搜索 + 空值）；**条件以 chips 常显**（可单个移除），写入 `stateKey` |
| 筛选持久与回调 | `stateKey` / `onStateChange` | 筛选与排序、列显隐/列宽/列序一同持久化；`onStateChange(state)` 暴露 `sorts/filters/hiddenKeys/widths/order/query` 供页面同步与分享（传 `useCallback` 稳定引用，避免每次渲染触发） |
| 冻结列 | `column.sticky` | 仅支持**连续前导列**，建议同时给 `width`；自动切换 fixed 布局 |
| 行选择 | `selectable` / `selected` / `onSelectionChange` | 默认非受控；`rowKey` 保证跨排序/分页稳定；Shift 连选；有勾选时**复制 / CSV / Excel 只导出勾选行**，未勾选则导出当前视图 |
| 复制 | `copyable` | 有选中复制选中，否则复制当前可见窗口；TSV 可直接粘到 Excel |
| 条件格式 | `column.heat: true \| 'bar'` + `heatDomain` + `heatKind` | 顺序色（默认）或 **发散色**（负=红/正=蓝，Δ 类列）；`heatDomain:[min,max]` 固定值域 → 跨表/跨批共享色阶 |
| 规则色 | `column.rules: [{ when, tone, hint }]` | 按顺序命中第一条：`ok / warn / bad` 底色 **优先于热力**；空值不参与判定；`hint` 进 tooltip（如「超规格 [0.9, 1.1]」） |
| 状态 | `loading` / `error` / `empty` / `noMatch` | 加载中、失败、空数据三态；搜索无结果与**筛选无结果（列出条件）**分开提示 |
| 数字格式 | 默认 + `column.format` | 整数过万默认千分位（不改变小数精度）；`format` 覆盖单元格与汇总行 |
| 汇总行 | `column.summary: 'sum' \| 'avg' \| 'min' \| 'max' \| 'count'` | 粘在滚动区底部；`format` 控制显示 |
| 自定义单元格 | `column.render(row, index)` | 图标 / 色块 / 链接；`text` 负责搜索与导出 |
| 计算列 | `column.compute(row)` | 不落数据，但可排序 / 搜索 / 导出 / 汇总；`render` 只负责显示 |
| 虚拟滚动 | `virtual` + `rowHeight` | 只渲染视口附近行；与 `pageSize` 互斥，适合 10k+ 明细；**视口高度用 `ResizeObserver` 实测**（`maxHeight:'50vh'` 也正确） |
| 表格状态 | `stateKey` | localStorage 持久化排序 / 筛选 / 列显隐 / 列宽 / 列序；「重置视图」在偏离默认时即出现 |
| 服务端模式 | `mode="server"` + `totalRows` + `onQueryChange` | 父级按当前排序/筛选/搜索/页码拉取一页；组件不做本地过滤（`rows` 即当前页），分页按 `totalRows`，显示「x–y / total」 |
| 测试 | `npm test`（frontend） | 纯逻辑抽到 `tableModel.ts` / `sampling.ts` / `wafer.ts` / `waferGrid.ts`，esbuild 打包后用 `node --test` 跑 **90 条**用例（排序 / 筛选 / 格式 / LTTB / 折线取样 / 晶圆几何与坐标映射） |
| 性能基准 | `npm run bench`（frontend） | 同一套 esbuild 打包；覆盖 4k/50k LTTB、10k 行排序/筛选、100×100 晶圆网格、60×60 层次聚类、400×20 平行坐标轴域；每项打印 median/min，超预算退出码非 0 |
| 流式导出 | `exportUrl` | 指向后端 CSV StreamingResponse；提供后工具条为「导出」菜单：**当前视图**（客户端，含搜索/筛选/排序/列显隐）与 **全部结果**（服务端流式）。两个都传时菜单同时出现 |
| 客户端导出 | `exportName` | 仅传 `exportName` 时直接导出当前视图 CSV（UTF-8 BOM） |
| 空态 | `empty` / `noMatch` | 无数据 vs 搜索无结果分开提示 |

## 服务端分页（DataTable `mode="server"`）

大表（10 万级明细）不要把全量行塞进浏览器：把排序 / 筛选 / 搜索 / 页码交给后端，组件只渲染当前页。

```tsx
<DataTable
  mode="server"
  pageSize={200}
  totalRows={page.total}          // 跨页总行数
  loading={isFetching}
  rows={page.rows}                // 当前页（父级已切片）
  columns={cols}
  onQueryChange={onQuery}         // 用 useCallback 稳定引用
  exportUrl={exportUrl}           // 建议：导出仍走服务端流式
/>
```

- 组件不做本地 `filter/sort`；搜索、列筛选、排序、翻页都会通过 `onQueryChange` 抛给父级。
- 分页按 `totalRows` 计算，行数显示为「x–y / total」；`virtual` 在 server 模式自动关闭。
- `onQueryChange` 回传 `{ sorts, filters, query, page, pageSize }`，父级据此请求（参考 S01 DoD → `GET /api/lots/{id}/dod`）。
- 注意：服务端模式下「选择全部」只作用于当前页；`exportName` 客户端导出也只含当前页。

## 计算列表达式（`enableExpressions`）

```tsx
<DataTable columns={cols} rows={rows} enableExpressions />
```

工具栏出现「＋计算列」：填列名 + 表达式即可新增一列；排序 / 搜索 / 复制 / 导出 / 汇总都按普通列处理，配置随 `stateKey` 持久化。

| 能力 | 示例 |
|---|---|
| 算术 | `value * 1000`、`(a + b) / 2`、`a % 3` |
| 比较 / 逻辑 | `value > 1.2`、`a >= 2 && b < 5`、`!flag` |
| 文本 | `concat(name, '-', [Part ID])`、`upper(bin)`、`len(part)` |
| 条件 | `if(value > usl, '超规格', 'OK')` |
| 空值 | `coalesce(v, 0)`；算术遇空 → 空，比较遇空 → false |
| 函数 | `abs` `round(v, 2)` `ceil` `floor` `min` `max` `coalesce` `if` `concat` `lower` `upper` `len` |

- 列名含空格/特殊字符用 `[Part ID]`；裸标识符直接用（如 `value`）。
- 解析器自实现（tokenizer + Pratt parser），**不使用 `eval` / `new Function`**；错误在编辑面板内提示，不阻塞其它列。
- 布尔结果显示为 `TRUE` / `FALSE`；`round` 精度限制 0–10 位；除零返回空值。

## 透视表（PivotTable / Crosstab）

```tsx
<PivotTable
  rows={dieRows}                         // [{ lot, wafer, bin, value }]
  rowDims={['lot', 'wafer']}             // 层级：Lot → Wafer
  rowLabels={{ lot: 'Lot', wafer: 'Wafer' }}
  colDim="bin"
  measures={[
    { key: 'x', label: 'Die 数', agg: 'count' },
    { key: 'value', label: '参数均值', agg: 'avg', heat: true },
  ]}
  maxCols={24}
  exportName="wafer-bin.csv"
/>
```

- **层级**：第一维为组行（显示小计），`▸/▾` 展开下一维；最后一维为叶子行。
- **列维度超限**：按 `localeCompare(..., {numeric:true})` 排序，前 `maxCols` 列 + 「其他」聚合列。
- **总计**：每行末尾「合计」跨全部列；表尾「总计」跨全部行。
- **排序**：点行维表头按标签排序（升/降/取消）；点度量表头按该度量的**组内小计**排序（空值始终最后）。
- **筛选**：工具栏「筛选」支持行维 + 列维的**枚举多选**（选项自动推导，含全选/清空）；与搜索叠加。
- **冻结列**：多级行维（Lot → Wafer）横向滚动时保持可见，最后一维带分隔阴影。
- **拖拽换维**：拖动行维表头交换层级（如 Wafer → Lot），顺序写入 `stateKey`。
- **持久化**：搜索 / 展开态 / 筛选 / 排序 / 维度顺序写入 `stateKey`；「重置」一键恢复。
- **规则色**：`measure.rules: [{ when, tone, hint }]`，命中即上色（优先于热力），空值不判定。
- **导出**：组行 + 叶子行 + 总计，列名带「列值 · 度量」。

## 图形表（GraphicalTable）

```tsx
<GraphicalTable
  rows={waferRows}
  dimensions={[{ key: 'wafer', label: 'Wafer', sticky: true }]}
  graphical={[
    { key: 'yield', label: '良率', kind: 'bullet', value: r => r.yield, target: 95, max: 100, unit: '%' },
    { key: 'fails', label: '失效 die', kind: 'bar', value: r => r.fails },
    { key: 'trend', label: '参数走势', kind: 'sparkline', value: r => last(r.values), series: r => r.values },
    { key: 'status', label: '状态', kind: 'icon', value: r => r.yield, tone: v => v >= 97 ? 'ok' : 'warn' },
    { key: 'delta', label: 'Δ 均值', kind: 'delta', value: r => r.delta, unit: 'pp' },
  ]}
  searchable
  copyable
  exportName="wafer-profile.csv"
/>
```

- 所有图形列都实现 `compute` + `text`，因此排序、搜索、复制、CSV 导出与普通列一致。
- `bar` / `bullet` 的 `max` 可传数字或 `(row) => number`；`bullet` 的 `target` 画参考线。
- `tone` 决定颜色：`ok / warn / bad / muted`；`icon` 可传自定义 ReactNode。
- `rules: [{ when, tone, hint }]` 给整格上阈值底色（与 DataTable 规则色一致，优先于其它样式）。
- 适合「一行一个对象，多列小图」的逐片画像、站点 Scorecard、机台健康度。

> 仍未覆盖：**单元格编辑与数据纠正写回**（需后端 + 审计）、**行分组/展开子树**（暂用 `PivotTable` 代替）、**xlsx 导出**；服务端分页已支持（`mode="server"`，S01 DoD 已接）。差距见 [14 组件能力台账](../../../../docs/02-设计/11-组件能力台账.md)。

## 分析应用（S26）复用表格

分析应用的 `run.table` 仍是 `{head, rows}`（或升级后的 `{columns, rows}`），通过 `frontend/src/components/panels/PanelTable.tsx` 适配到 chartkit：

```tsx
<PanelTable
  table={run.table}
  renderer={block.output?.renderer}      // data_table | pivot_table | graphical_table
  props={block.output?.props}            // 声明式配置，不放函数
  mode="card"                            // card | focus
  linkKey={linkKey}
  selectedValue={selectedValue}
  onlySelected={onlySelected}
  onPickValue={onPickValue}
/>
```

- `data_table`：保留 number 类型，`props.columns` 可配 `width/sticky/summary/heat/format`；卡片默认虚拟滚动，聚焦视图带搜索/列管理/选择。
- `pivot_table`：`props = { rowDims, colDim, measures }`。
- `graphical_table`：`props = { dimensions, graphical: [{ key, label, kind, seriesKey?, target?, max?, format?, tone? }] }`。
- 渲染器 / 配置存在 `PanelBlock.output.renderer` / `output.props`，是**持久化 JSON**；组件与函数不进入 spec。
- 卡片与聚焦视图现在共用 `PanelTable`，不再各自维护裸 `<table>`。
- 预设库：`frontend/src/components/panels/tablePresets.ts`（Wafer 汇总明细 / Bin Pareto 明细 / Wafer 汇总透视 / Bin Pareto 透视 / 逐片画像图形表），应用编辑器可直接选择。
- 截断提示：`table.total` / `table.truncated` 会显示「仅加载 N / M 行」，避免把工具截断后的前 N 行误认为全量。

## 鼠标缩放 / 平移（ChartFrame 内置）

- **滚轮**：以光标为锚点连续缩放（1×–8×）；缩放态下拦截鼠标事件，避免与图表点击/刷选冲突。
- **拖拽**：缩放态下左键拖拽平移；**双击**或点「复原」回到 1×。
- **控件**：工具栏 `－ / 120% / ＋ / 复原`，与全屏、导出并列。
- 实现：在 `.cf-body` 内层 `.cf-zoomable` 上应用 `transform: translate(x,y) scale(k)`；滚轮用原生 `{ passive:false }` 监听。

## 悬停联动

`ParetoChart` 与 `WaferMapChart` 支持 `hover`（外部传入当前悬停项）与 `onHover`（向外抛出悬停项），页面用一个 `hoverBin` 状态串联：

```tsx
const [hoverBin, setHoverBin] = useState<string | null>(null)
<ParetoChart marks={marks} hover={hoverBin} onHover={setHoverBin} />
<WaferMapChart marks={marks} hover={hoverBin} onHover={setHoverBin} />
```

鼠标移到 Pareto 柱 / Wafer 上的 die / 左侧 Bin 行 → 其余图对应 Bin 高亮、其余淡化；移开即复原（与「点击标记」的持久标记共存）。

## 晶圆图（多图层）

`WaferMapChart` 的图层与着色模型：

| 能力 | 参数 | 说明 |
|---|---|---|
| 着色依据 | `colorMode: 'bin' \| 'param'` | Bin 离散色 / 参数连续色阶（viridis） |
| 色阶范围 | `scale: {min,max}` | 传入共享范围 → Trellis 多片颜色可比 |
| 规格限 | `spec: {lsl,usl}` | 超规格 die 加深红描边 |
| 网格层 | `showGrid` | 显示 die 网格线 |
| 标记联动 | `marks` / `hover` / `onHover` | 标记 Bin 或悬停 Bin → 其余淡化 |
| 提示扩展 | `tooltipExtra(cell)` | 追加自定义行（如多点测试值） |
| 自定义着色 | `cellColor(cell)` | 返回颜色覆盖 Bin / 参数色阶（如 Inkless 逐 die 决策）；`WaferCell.payload` 透传业务对象 |

配套：`WaferTrellis`（共享色阶的多片小倍数）、`WaferLegend`（离散 Bin 图例 / 连续色阶条 + 规格限刻度）。

```tsx
const scale = { min, max }  // 全片统一
<WaferTrellis items={trellis} colorMode={mode} scale={scale} active={wafer} onPick={setWafer} />
<WaferMapChart cells={cells} colorMode={mode} scale={scale} spec={{lsl,usl}} showGrid />
<WaferLegend mode={mode} bins={bins} scale={scale} lsl={lsl} usl={usl} />
```

数据源：`GET /api/lots/{lot}/wafermaps?test_num=`（整批多片，供 Trellis 与主图共用）、`GET /api/lots/{lot}/wafermap?wafer_id=&test_num=`（单图，含每 die 参数值）。

## 尺度与比例（避免「图表比例异常」）

经验总结（真实数据踩过的坑）：

1. **坐标域必须包含参考线**：直方图的 LSL/USL、趋势图的基线 band，如果只按数据范围定轴，参考线会被画到画布外 → 看起来“比例异常”。
   统一用 `domainWith(baseLo, baseHi, extras, maxFactor)`：轴域 = 数据 ∪ 参考值；
   **参考值距数据过远（> maxFactor 倍数据跨度）时钐制到数据区，并把参考值以「边缘三角 + 越界」标记**（不牺牲数据可读性）。
2. **箱线用 1.5×IQR 须线**：直接用 `min/max` 作须线时，极端离群会把箱体压成一条线；超出须线者画为**离群圆点**。
3. **等比定位**：直方图柱宽必须用 `xOfVal(edges[i+1]) - xOfVal(edges[i])`（而非固定 `iw/bins`），否则轴域扩展后柱与轴错位。
4. **尺寸不放大、不拉伸变形**：`ChartFrame` 用 `ResizeObserver` 实测容器宽度并通过 `FrameWidthCtx` 注入；图表用 `useChartSize(widthProp, fallback)` 把 **viewBox 宽度对齐容器像素**，高度固定（`style={{ width:'100%', height, display:'block' }}`）—— 坐标 1:1 于像素，文字不变形，列变宽不会把图拉高。
5. **大矩阵/热图限高内部滚动**：`CorrMatrixChart` 格子随参数数自适应（`n>48 → 11px`），容器 `maxHeight` + 双向滚动，避免 74×74 矩阵擑成 1700px 高。
6. **类目轴标签按空间自动旋转**：`BoxPlotChart` 预估「标签宽 vs 每组可用宽」，放不下才转 45°（只有 2–3 组时不无谓旋转）；标签超 14 字截断；样本量 `n=` 单独一行放最底；轴域说明放在 `ChartFrame.note` 而**不入图内**（避免与标签重叠）。
5. **y 轴取整齐刻度**：`niceCeil(1/2/5×10ⁿ)`，并补 x 轴刻度（至少 min/mid/max）。

## 参数集选择（矩阵类图表通用）

相关矩阵/散点等「多参数」视图必须先限定**参数集**，否则参数一多就无法阅读。业界做法（列选择 / Y-By 分组）：

1. **默认收敛**：按**变异系数 CV（σ/|μ|）降序取 Top 20** 作为默认集（高变异参数才有分析价值）。
2. **一键预设**：全部 / 高变异 20 / 与目标 Bin 相关 Top 10 / 清空。
3. **搜索 + 多选**：列表显示 `参数名 · CV`，勾选即时重算（后端按 `test_nums` 子集计算，不拉全量）。
4. **规模护栏**：已选 > 30 时告警；格子自适应缩小 + 容器内滚动；参数 ≤ 24 才显示轴标。
5. **阈值聚焦**：`dimBelow` 淡化 |r| 低于阈值的格子，并把相关对列表同步过滤。

后端：`GET /api/lots/{lot}/param-stats`（n/μ/σ/极值/CV）、`GET /api/lots/{lot}/correlation?test_nums=&method=pearson|spearman`。

## 可视化编排（工具栏选择图表）

1. **工具栏选择图表**：页面维护 `visible: Record<VizId, boolean>`，工具栏按钮切换某类图表显 / 隐（`＋ 添加` / `✓ 已显示`）。
2. **面板切换图表类型**：每类可视化有多个「类型」，用 `ChartFrame.actions` 的 `<select class="cf-select">` 切换（失效分布：Pareto / 条形 / 表格；趋势：折线 / 面积 / 柱状；参数：直方图 / 统计表）。
3. **布局切换**：两列 / 单列（`.tx-grid2` / `.tx-grid1`）。

```tsx
const VIZ_DEFS = [
  { id:'bin',  label:'失效分布', types:[{value:'pareto',label:'Pareto 图'},{value:'bar',label:'条形图'},{value:'table',label:'表格'}] },
  { id:'trend',label:'良率趋势', types:[{value:'line',label:'折线图'},{value:'area',label:'面积图'},{value:'bar',label:'柱状图'}] },
]
// 工具栏：VIZ_DEFS.map(v => <button onClick={() => toggleViz(v.id)}>{visible[v.id] ? '✓' : '＋'} {v.label}</button>)
// 面板类型：<select className="cf-select" value={types[id]} onChange={…}>…</select> 作为 ChartFrame.actions
```

## 谱系树（GenealogyTree）

批次追溯（S03）从「一列链盒」升级为真正的谱系图，支持多对一分叉：

```tsx
<GenealogyTree
  trunk={[{ id:'pkg', kind:'package', title:'PKG-2201', sub:'FCBGA-1156' },
          { id:'asm', kind:'assembly', title:'CoWoS-S Bond', sub:'OSAT-B' }]}
  lanes={[
    { id:'c1', label:'C1 · Compute', yield:96.8, nodes:[ dieNode, waferNode, lotNode ] },
    { id:'c2', label:'C2 · HBM3',    yield:91.2, nodes:[ stackNode, waferNode, lotNode ] },
  ]}
  selected={selNode}
  onPick={(n) => setSelNode(n.id)}
/>
```

- **trunk**：成品/器件主干（封装 → 组装）；**lanes**：上游分支链（单体 1 条，Chiplet 多条）。
- 节点类型 `kind`：`package | assembly | chiplet | stack | die | wafer | lot | tester | program | site | test`，各有一套颜色与 12px 线框图标。
- 状态点 `status`：`ok | warn | bad | idle`。
- 追溯方向：**器件 → 源头（向右逐级回溯）**；连接线为黄色正交折线 + 箭头，选中节点高亮其所在分支。
- 内容超宽时容器横向滚动；自带图例。`BranchDelta` 用于 Chiplet 的分支良率对比。

## 流水线（PipelineFlow）与权衡图（TradeoffChart）

自适应测试（S20）是一个 **ML / MLOps 平台**，两个专用组件：

```tsx
<PipelineFlow
  steps={[
    { id:'lake',  label:'数据湖', sub:'STDF', metric:'1.24M die', status:'done', kind:'data' },
    { id:'train', label:'训练',   sub:'LightGBM', metric:'每日增量', status:'active', kind:'train' },
    {
      id:'valid', label:'验证', kind:'valid', status:'done',
      // SmarTest 风格结果分支：Pass→Bin1 / Fail→拒上
      outcomes: [
        { label:'过护栏', value:'Bin1', tone:'pass' },
        { label:'低于护栏', value:'拒上', tone:'fail' },
      ],
    },
    { id:'monitor', label:'监控', kind:'monitor', status:'active', loopTo:true },
  ]}
  feedback="生产结果回流 · 每 24h 增量再训练"
/>

<TradeoffChart floor={99} points={[
  { id:'base', label:'基线',     timeSaved:0,  coverage:100 },
  { id:'champ',label:'冠军',     timeSaved:18, coverage:99.2, selected:true },
  { id:'agg',  label:'激进',     timeSaved:26, coverage:98.6 },
]} />
```

- `PipelineFlow.steps[].status`：`done | active | idle | warn | fail`；
- `PipelineFlow.steps[].kind`：`start | data | label | feature | train | valid | shadow | deploy | monitor | govern | decision | bin | generic`（决定 12px 类型图标与强调色，模拟 SmarTest 测试块类型）；
- `PipelineFlow.steps[].outcomes`：`{ label, value?, tone: 'pass' | 'fail' | 'warn' | 'info' }[]`，在测试块底部渲染结果分支（Pass/Fail/Bin）；
- `PipelineFlow.steps[].loopTo`：标记回流轨道（`feedback`）的落点；`feedback` 为底部带方向箭头的回流轨道。
- `TradeoffChart`：x=测试时间节省 %，y=失效捕获覆盖率 %；`floor` 以下为红色禁入区；不被支配的点连成**帕累托前沿**；`selected` 高亮冠军工作点。

## 图表数据导出（ChartFrame.exportData）

图表默认只能导出 PNG；补 `exportData` 后，工具栏「导出」变成菜单：**PNG / 数据 CSV / 复制数据（TSV）**。

```tsx
<ChartFrame
  title="逐片良率趋势"
  exportName="trend"
  exportData={{ head: ['Wafer', '良率 %'], rows: labels.map((l, i) => [l, series[i] ?? '']) }}
  loading={trend.isLoading}
>
  {() => <TrendChart series={series} labels={labels} />}
</ChartFrame>
```

- CSV 为 UTF-8 BOM（Excel 直开）；复制为 TSV（可直接粘到 Excel）。
- 已接入：S01（趋势 / 分布 / Pareto / 散点）· S02（晶圆 die 明细）· S07（分布 / 箱线）· S08（相关矩阵 / 散点）· S15（trace 通道）。
- 选中/刷选后的子集不在导出内：`exportData` 由页面构造，可自行按当前选择裁剪。

## 图表图示说明（ChartGuide）

`ChartFrame` 新增 `guide?: ReactNode` 插槽，渲染在「图例」与「图体」之间，用于放该图的**图示 + 读图说明**：

```tsx
import { ChartFrame, ChartGuide, HistogramChart } from '../components/chartkit'

<ChartFrame
  title="参数分布"
  guide={<ChartGuide kind="histogram" text="横轴=参数值、纵轴=die 数；红虚线=规格限可拖动；紫线=正态拟合。" />}
>
  {() => <HistogramChart data={hist} spec={spec} />}
</ChartFrame>
```

`VizGlyph` 的 `kind`：`histogram | box | line | bar | wafer | trellis | pareto | scatter | table`。
货架（S01 路径下方横向展开）也复用同一枚图示，保证「货架卡片 ↔ 图表说明」的图示一致。

## 用法示例

```tsx
import { ChartFrame, ParetoChart } from '../components/chartkit'

const [hidden, setHidden] = useState<Set<string>>(new Set())
const toggle = (k: string) => setHidden((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n })

<ChartFrame
  title="Bin Pareto · 失效分布"
  sub="点柱标记 · 点图例切换累计线"
  exportName="pareto"
  legend={[{ key: 'cum', label: '累计占比', color: '#014DB2', shape: 'line' }]}
  hidden={hidden}
  onToggleLegend={toggle}
  note="Bin9 占失效 52%"
>
  {() => <ParetoChart data={rows} marks={marks} hidden={hidden} onPick={toggleMark} />}
</ChartFrame>
```

## 新增一个标准图表

1. 在 `chartkit/` 新建 `XxxChart.tsx`，props 遵守上表契约。
2. 用 `svgLocal(e)` 取鼠标相对 SVG 像素坐标，用 `ChartTooltip` 渲染提示（`<div className="cf-body">` 内定位）。
3. 颜色取 `PALETTE`；尺寸用 `viewBox`（`width` 固定坐标系 + `.chart svg { width:100% }` 自适应）。
4. 在 `index.ts` 导出；在 `README.md` 组件表登记。
5. 图例 key 与 `hidden` 判断保持一致（图表内 `hidden?.has(key)`）。

## 样式类

`.cf`（容器）· `.cf-head/.cf-title/.cf-t/.cf-s/.cf-tools/.cf-btn` · `.cf-legend/.cf-legend-i` · `.cf-body` · `.cf-tip/.cf-tip-t/.cf-tip-r` · `.cf-empty` · `.cf-zoom-mask/.cf-zoom`（定位在 `styles/app.css`）。

## 迁移进度

| 屏 | 状态 |
|---|---|
| S01 探索分析 | ✅ 已用 chartkit（Pareto / Trend / Histogram / WaferMap / DataTable / PivotTable / GraphicalTable）+ 分析货架 + 可视化工具栏 |
| S03 批次追溯 | ✅ GenealogyTree（单体 / Chiplet 谱系树）+ WaferMap + DataTable |
| S09 异常处置 · NCMR | ✅ BarChart（处置分布）+ ChartGuide · NCMR / MRB 处置工作台 |
| S20 自适应测试 | ✅ PipelineFlow（MLOps 闭环）+ TradeoffChart（覆盖率×时间）+ TrendChart/BarChart + 模型库 |
| S21 自适应测试 · 模型工作台 | ✅ 操作台：步骤向导 + 特征勾选 + 训练模拟 + TradeoffChart + 发布（影子/灰度/全量/回滚） |
| S22 数据模型与质量 | ✅ BarChart（跨阶段血缘）+ 实体关系卡 + 质量条 + **DataTable（数据版本 / Spec：排序·筛选·导出）** |
| S06 数据接入 · 数据库接入 | ✅ DataFinder + **DataTable（元数据沙箱：筛选通道/问题 · 补全动作 · 导出）** |
| S10 报表中心 | ✅ **DataTable（定时订阅：排序·筛选·复制·导出）** |
| S01 明细 / S10 / S22 / S06 | ✅ DataTable 2.0 新能力（列级筛选 · 列序拖拽 · 导出菜单）已接入 |
| S23 SLM Yield（承载 Advanced Testing） | ✅ RadarChart（好/坏/边界） + TrendChart（Margin/Risk 轨迹） + BarChart（生命周期良率） + PipelineFlow（生命周期 / 韧性闭环） |
| S02 晶圆图 | ✅ WaferMap / WaferTrellis / WaferLegend（多图层 / 参数色阶 / 共享色阶） |
| S07 参数分布 | ✅ Histogram / BoxPlot / Shmoo（规格限拖拽 · Δ from Target · 能力指数） |
| S08 相关性 | ✅ CorrMatrix / Scatter / **ParallelCoordinates / Splom**（多参数剖面 · 聚簇排序 · 回归/残差 · 点二列相关） |
| S14 过程控制 | ✅ XBarRChart（XBar-R 双层）+ **ControlChart**（I-MR 双层 / EWMA / CUSUM / T² 单层）+ CapabilityChart + TrendChart |
| 历史实现 | `components/charts.tsx` 已全部迁移到 chartkit 并删除；新代码只使用 chartkit |
