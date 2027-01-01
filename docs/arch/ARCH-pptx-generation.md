> 层：架构 · 状态：已落地 · 核对：2026-11-29 · 覆盖：演示文稿生成管线、字号与栅格 token、几何门禁与自动修版、DeckCraft 校验接入、before/after 指标

# 演示文稿生成：版式引擎、几何门禁与 DeckCraft 校验

插件 `ai.cockpit.pptx` 的前端是一个主题框，后端是这条管线。本文只写一件事：**一页稿子怎么从大纲变成「不会破的原生 .pptx」，以及凭什么说它没破**。

一句话的分工：

- **原生导出负责设计与可编辑**：版面图元 → SVG → DrawingML，文字形状都是 `<a:t>`，PowerPoint 里能直接改；
- **DeckCraft 只当尺子和预览机**：`render` 出 PNG、`slide.inspect` 出 box，它不参与设计、不改写我们的对象；
- **门禁负责判死不判活**：几何问题先按规则修，修不动回落本地版式，绝不出破页。

---

## 1. 基准：同一份大纲，两条路径（before / after）

大纲用 [`scripts/fixtures/pptx-bench.md`](../../scripts/fixtures/pptx-bench.md)（8 页：封面 / 概览 / 4 个章节 / 收尾）。命令：

```bash
node scripts/pptx-bench.mjs --label after --out docs/assets/pptx/after
```

`before` 是 `commit 0c45d12`（本次改动前）的同一份脚本、同一份大纲、同一个 deckcraft-cli 0.19.1。

| 指标 | before | after | 判据 |
|---|---|---|---|
| 页数 / 写出页数（极速模式） | 8 / 8 | 8 / 8 | 不缺页 |
| **精细模式（默认设置）能否交付** | **不能**：`所有页面都失败了，没有可交付的文件` | 能：8 页，0 失败 | 默认设置下必须能出稿 |
| 门禁 error / warning | 0 / 8（8 页都被判「越界」，极速模式被降级） | 0 / 0 | 装饰出血不该算越界 |
| **文字墨迹落在声明文本框外的比例** | **43.7%**（8/8 页越界） | **0%**（0/8 页） | DeckCraft 实渲染对差，见 §6 |
| `slide.inspect` 复核：越界 / 压字 | 0 / 0 | 0 / 0 | box 本身是合规的，问题是**墨迹 ≠ box** |
| 生成耗时（8 页，本地版式，并发 5） | 17 ms | 20 ms | 门禁与修版是纯函数，代价可忽略 |
| 文件大小 | 25 363 B | 25 332 B | 同样页数、同样 194 个原生对象 |
| DeckCraft 路径（自己的版式，8 页） | 17 ms / 29 422 B | 16 ms / 29 422 B | DeckCraft 不溢出但没设计（见下） |

样本与原始指标：

- `docs/assets/pptx/before/native/*.png`（`key-01/03/08.png` 是 1:1 关键页）、`before/metrics.json`、`before/native.pptx`
- `docs/assets/pptx/after/native/*.png`、`after/metrics.json`、`after/native.pptx`
- 两条路径的 DeckCraft 排版稿：`*/deckcraft.pptx`、`*/deckcraft/*.png`

**before 的视觉问题清单（按影响观感排序）**

1. **字号与线宽整体大 1.5 倍**：`fontPt / lineEmu` 按 `1px = 0.75pt` 折算，而 1920px 画布 ↔ 960pt 幻灯片是 `1px = 0.5pt`。版式按 60px 排，PowerPoint 里画成 90px —— 43.7% 的文字墨迹落在声明框外，先压面板、再出画布。
2. **封面标题不收敛**：不缩字号也不换行，一个字被挤到第二行并掉到副标题下面，右侧出画布（`before/native/key-01.png`）。
3. **正文与右侧图示面板互相压住**：正文单行排到 1200px 之外，被面板盖掉（`before/native/key-03.png`）。
4. **时间轴首末节点出界**：居中锚点不按页边距收，第一/最后一个标签各出画面一半。
5. **收尾页序号与文字打架**：序号和正文共用一条基线网格，01/02/03 挤在一起（`before/native/key-08.png`）。
6. **字号 19 级、间距不在栅格**：18/20/21/22/24/26/27/28/29/30/32/34/52/60/64/68/84/96/240，层级讲不清。
7. **门禁判据与版式意图相悖**：出血的装饰大圆被当 `GEOMETRY_BOUNDS`，极速模式降级、精细模式把整份丢掉。

DeckCraft 路径（`before/deckcraft/*.png`）正好相反：Office 默认版式，**不溢出、但也不设计**——这就是「把 DeckCraft 当版式引擎」的上限：它保证不破，不保证好看。

---

## 2. 管线

```text
大纲(JSON) ─┬─ 页级并发 ─→ 版面图元 ─→ 修版 ─→ SVG ─→ 翻译器 ─→ 页级门禁 ─┐
            │  (lib/pool)   (designer)  (geometry)      (svg/translate)   │
            └─ 模型稿 SVG ─→ 反推行 → 缩字号/回落 ───────────────────────┤
                                                                          ▼
                 DeckCraft 复核（inspect + 双渲染对差） ──→ 打包 .pptx ─→ 报告 + PNG 预览
                        (lib/verify.mjs)                    (ooxml/deck)   (report.json)
```

| 环节 | 代码 | 职责 |
|---|---|---|
| 大纲 | `plugins/cockpit-pptx/lib/outline.mjs` | 结构化 JSON；模型与本地骨架共用 |
| 版式 | `plugins/cockpit-pptx/lib/designer.mjs` + `lib/tokens.mjs` | 10 种版式风格，只取 token，不写裸数字 |
| 图元 | `plugins/cockpit-pptx/lib/layout.mjs` | 一页 = 带几何的图元；`data-decor` 标装饰 |
| 门禁 | `plugins/cockpit-pptx/lib/geometry.mjs` | 检查 + 修版（纯函数，可单测） |
| 页门禁 | `plugins/cockpit-pptx/lib/gates.mjs` | 结构性缺陷（空页 / 无文字 / 文字转路径 / 整页位图） |
| 翻译 | `plugins/cockpit-pptx/lib/svg/*` | SVG → DrawingML；装饰标记透传进 boxes |
| 复核 | `plugins/cockpit-pptx/lib/verify.mjs` + `lib/png.mjs` | DeckCraft 的 box 与实渲染墨迹 |
| 编排 | `plugins/cockpit-pptx/lib/runner.mjs` | 并发、重试、修版回合、报告 |
| 会话态 | `plugins/cockpit-pptx/main.mjs` | run 注册表、设置读取、进度推送、落盘（含 PNG 预览） |

---

## 3. Token：字号阶梯、行高、留白栅格

`lib/tokens.mjs` 是版式与门禁的共同事实源。门禁读它的最小字号与安全区，改版式不用改门禁。

| 角色 | 字号 | 用在哪 |
|---|---|---|
| `caption` | 18 | 页脚、页码、eyebrow、图注序号 |
| `label` | 22 | 卡片 / 分栏标题、指标说明、图注 |
| `body` | 30 | 正文要点、时间轴标签 |
| `subhead` | 40 | 目录序号 |
| `title` | 56 | 页标题 |
| `display` | 84 | 封面标题、章节大字、指标数值（≤3 张卡） |
| `numeral` | 200 | 章节序号（装饰，透明度 0.14） |

- 阶梯相邻约 ×1.4；**不再出现阶梯外的字号**（数值卡在 4 张时退到 `title`）。
- 行高四档：`1.16`（display）/ `1.4`（正文）/ `1.55`（引文）；大字允许紧行距，正文低于 1.2 判 `LINE_HEIGHT`。
- 间距取 8 的倍数（4/8/16/24/32/40/56/72/96）；页面左右边距 96，图注与面板内边距 32。
- 安全区：左右 64、上下 56；页脚基线 `H-64`、页脚线 `H-88`，都在 canvas 内。
- 页标题块：`160` 起，行数用**实测断行**算高度，下划线、正文带起点跟着走，不再写死 `y=430`。

---

## 4. 几何门禁：判据、级别与修法

`lib/geometry.mjs`。三个入口同一套判据：`checkItems`（本地图元，最准）、`checkSvgGeometry`（模型 SVG 反推行）、`checkInspectShapes`（DeckCraft box）。

| code | 判据 | 级别 | 自动修法 |
|---|---|---|---|
| `GEOMETRY_BOUNDS` | 内容图元越出画布（装饰 `data-decor` 豁免） | error | 缩字号 / 内收 / 整体位移 |
| `SAFE_AREA` | 内容进入安全区外缘 | warn | 不修，记录 |
| `TEXT_OVERFLOW_WIDTH` | 某行估算宽度 > 容器 / 版面宽度 | error | 按阶梯缩字号 + 重新断行 |
| `TEXT_OVERFLOW_HEIGHT` | 文本块底边越过容器底边 | error | 同上 |
| `MIN_FONT` | 字号 < 18 | error | 抬到下限再复查溢出 |
| `LINE_HEIGHT` | 行高 < 1.2（48px 以上按 1.1） | error | 抬到 1.3 / 1.1 |
| `TEXT_OVERLAP` | 两块文字重叠 > 较小者面积 12% | error | 下移（容器有余量时）/ 缩字号 |
| `ALIGN_OFF_GRID` | 左 / 右对齐文本的边不在 8px 栅格上 | warn | 不修，靠版式 |
| `EMPTY_TEXT` | 空文本框 | warn | 不修 |
| `DECK_TEXT_BOUNDS` | DeckCraft box 横向越界 / 入边缘 | error / warn | 触发回落 |
| `DECK_TEXT_OVERLAP` | DeckCraft box 互相压住 > 12% | error | 触发回落 |
| `RENDER_TEXT_OVERFLOW` | 实渲染的文字墨迹落在所有文本框外 | error | 该页回落本地安全版式并重核 |
| `RENDER_TEXT_MISSING` | 实渲染看不到文字墨迹 | warn | 记录 |

**装饰例外**：`itemsToSvg` 给装饰打 `data-decor="1"`，`translate.mjs` 把标记透传进 `boxes[].decor`，门禁两面都放行。背景块、出血大圆、竖色条因此不再被当成越界内容——这是 before 里「精细模式整份失败」的根因。

**修版循环**：`repairItems` 最多 4 轮，每轮「检查 → 对每个 error 应用一条规则 → 复查」。规则只做四类确定性动作（缩字号、重新断行、抬高行高 / 字号、内收或下移），改不动就返回 `unresolved`。`unresolved` 的页**不会被丢掉**：错误降级成 `warn + unrepaired` 记录在报告里，页照常交付；只有结构性缺陷（`gates.mjs` 的 `STRUCTURAL_CODES`）才会让一页出不来。

模型稿的修法不同：`shrinkSvgText` 整页缩字号（1 → 0.92 → 0.84），三轮仍过不了门禁就**整页回落本地版式**，`fixes` 里记 `fallback-template`（对应单测见 `tests/pptx.test.mjs`「模型稿越界 → 整页回落本地版式」）。

---

## 5. DeckCraft 怎么当校验引擎

`lib/verify.mjs`，两层证据：

1. **`slide.inspect`**：读回成品 `.pptx` 每页形状的 box（单位 960×540 点，×2 换算到画布）→ `checkInspectShapes` 抓文本盒越界 / 压字。
2. **`render` 双向对差**：同一份稿子渲两次——正片 + 「去掉所有 `<a:t>` 文字形状」的底稿；两张 PNG 逐像素求差，差出来的就是**真实字体的文字墨迹**。墨迹落在本页所有文本框（容忍 3px 抗锯齿）之外的像素比例 > 0.4% 且 > 40 px → `RENDER_TEXT_OVERFLOW`。

这是整件事的关键：我们自己算字号和断行，宽度是**估算**的；DeckCraft 用真的排版引擎（Inter / PingFang），它说没溢出才算没溢出。实测把估算的偏差一次性暴露出来：

| 样本（60px） | 估算宽度比实渲染 | 结论 |
|---|---|---|
| 中文混排（「多 agent 工作台里…」） | 1.10× | 偏保守，安全 |
| 纯中文长句 | 1.02–1.06× | 安全 |
| 英文长句 / 大写 / 数字 | 1.00–1.11× | 原先 0.63–0.82 的系数太窄，已按 0.9（mwMW）/ 0.72（大写）/ 0.56（数字）标定 |
| 带 `letter-spacing` 的小标题 | — | 原先漏算字距，现在按字符数计入 |

修复回合（`runner.mjs`）：首轮复核发现 `RENDER_TEXT_OVERFLOW` 的页 → 用本地安全版式重出这一页 → 重新打包 → **再核一遍**；结果进 `report.verify.repairedPages`，页上记 `fixes: [{action: "fallback-safe-layout"}]`。UI 侧同时拿到 PNG 预览：`pptx/<时间>-<标题>/slides/NN.png`。

找不到 `deckcraft-cli` 时整层自动关闭（`available:false`），插件行为与以前一致，不会因为没装 DeckCraft 而失败。设置项 `verify`：`auto`（默认，装了就用）/ `off`（只用本地门禁）。

**成本**：8 页 + 12 页两档实测，inspect 12 次 + 渲染 24 张 PNG ≈ 1.2 s（本地版式生成本身 20 ms；模型路径的耗时仍是模型主导）。PNG 解码是自己写的（`lib/png.mjs`，只支持 8/16bit、非隔行的灰度/RGB/RGBA），不给插件加图像库依赖。

---

## 6. 视觉改了哪 5 项（每项前后对比）

| # | 改了什么 | before | after | 证据 |
|---|---|---|---|---|
| 1 | **单位口径**：`1px = 0.5pt = 6350EMU`（字号 / 线宽 / 字距 / 行距全部按此） | 文字与线宽大 1.5 倍，43.7% 墨迹出框 | 0% 出框 | `before/native/key-03.png` ↔ `after/native/key-03.png` |
| 2 | **字号阶梯**：19 级裸数字 → 6 级 + 1 装饰档 | 同一页出现 5 种「小字」 | 角色取档，层级只有 3 层（标题 / 正文 / 辅助） | 两版 `key-08.png`：序号与正文的对比度 |
| 3 | **标题 fit**：标题按边界在阶梯里退档，最多 2 行；标题块高度用实测行数推 | 封面标题出画布、压副标题 | 单/双行都在安全区内 | `before/native/key-01.png` ↔ `after/native/key-01.png` |
| 4 | **留白栅格 + 正文带**：页边距 96、间距 8 的倍数、页脚基线固定、正文带从标题块推 | 时间轴/收尾页大片死白、页脚贴边 | 正文带内垂直居中或顶对齐，页脚对齐 | 两版 `key-08.png`、`slide-06.png` |
| 5 | **图文配比**：正文 1024 + 缝 80 + 面板 624（原 1100 + 480）；图注按容器算高度并参与门禁 | 正文压面板、图注顶到面板边框 | 两栏不重叠，图注留内边距 | 两版 `key-03.png` |

补充修正（含在 1/3/4 里）：时间轴首末标签按页边距收；收尾 / 目录页行块在正文带内居中；目录改用 `subhead` 序号；指标卡落在 8px 栅格上（不再报 `ALIGN_OFF_GRID`）。

**关键页对比结论**

- **封面**：before 标题单行放不下 → 一个字掉到第二行并和副标题叠在一起，右边出画布；after 标题在同一档字号下完整成行，副标题与下划线由标题块高度推出，三者互不重叠。
- **要点页**：before 三条要点各占一行、单行宽度进到面板底下，被面板盖掉；after 每条按 1024 宽断行（首条两行），右侧面板独立成栏，图注落在面板内边距里。
- **收尾页**：before 序号与正文挤在顶部 60px 的行距里、01 行文字冲到安全区外；after 行距 40、块在正文带内居中、序号与正文分列。

---

## 7. 复现与度量

```bash
# 同一份大纲跑两条路径，出 metrics.json + PNG（需要 deckcraft-cli；没装就只跑原生）
node scripts/pptx-bench.mjs --label after --out docs/assets/pptx/after

# 指定 CLI
node scripts/pptx-bench.mjs --label x --out /tmp/x --cli /path/to/deckcraft-cli
```

`metrics.json` 字段：`native.{pages,written,failedPages,ms,gateErrors,gateWarnings,fixes,precise}`、`deckcraft.{ms,bytes}`、`inspect.{native,deckcraft}`（DeckCraft 第三方复核）、`renderOverflow`（文字墨迹越界比例）。基准脚本的复核代码**不依赖插件内部实现**，所以 before / after 是同一把尺子。

单测：`npm test -- pptx`（`tests/pptx.test.mjs`）

```bash
npm test -- pptx     # 单位 / 度量 / 门禁 / 修版 / 版式 / 回落 / inspect / PNG
```

覆盖的断言：`1px = 6350EMU`、`60px = 30pt`、越界 / 溢出 / 压字 / 最小字号 / 行高判定、装饰豁免、四类修版动作、修不动返回 `unresolved`、10 种版式 × 4 套主题零几何错误、模型稿回落、DeckCraft inspect / 渲染 issue 转换、PNG 解码与墨迹外接框。

---

## 8. 代码位置

- 插件入口 / 会话态：`plugins/cockpit-pptx/main.mjs`
- 编排（并发 / 重试 / 修版回合 / 报告）：`plugins/cockpit-pptx/lib/runner.mjs`
- 版式：`plugins/cockpit-pptx/lib/designer.mjs`；token：`plugins/cockpit-pptx/lib/tokens.mjs`
- 图元模型：`plugins/cockpit-pptx/lib/layout.mjs`
- 几何门禁与修版：`plugins/cockpit-pptx/lib/geometry.mjs`；页门禁：`plugins/cockpit-pptx/lib/gates.mjs`
- DeckCraft 校验：`plugins/cockpit-pptx/lib/verify.mjs`；PNG 解码：`plugins/cockpit-pptx/lib/png.mjs`
- 基准脚本：`scripts/pptx-bench.mjs`；大纲 fixture：`scripts/fixtures/pptx-bench.md`
- 单测：`tests/pptx.test.mjs`

## 9. 明确未做

- **模型路径的字体度量未按主题字体标定**：标定用的是 DeckCraft 渲染的 Inter / PingFang；换主题字体（或用户在 PowerPoint 里换字体）后估算系数会漂。目前靠「估算偏保守 + 实渲染复核兜底」。
- **只在 DeckCraft 的渲染里验证，没有真机 PowerPoint 打开验证**：`slides/NN.png` 来自 DeckCraft 0.19.1，和 PowerPoint / WPS 的取舍（autofit、字体回退）可能有细微差别。
- **PNG 解码不支持隔行 / 调色板 PNG**；DeckCraft 目前输出 8bit RGBA 非隔行，够用。
- **预览 PNG 不缓存、不增量**：每次运行整份重渲；页数很多时复核耗时线性增长（12 页 ≈ 1.2 s）。
- **深色主题未实测对比度**（graphite / ink 只过了几何门禁，没有按 WCAG 算）。
- **DeckCraft 不回写**：它只读我们的成品，没有用 `deck_set_text` 之类做二次修正；改字仍然是原生对象的事。
