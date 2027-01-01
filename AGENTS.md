# AGENTS.md

Cockpit Harness 的 agent / contributor 入口。

**怎么用这份文件**：动手前先看 §1 红线与 §2.1 设计四原则 → 找到对应硬约束 → 改完跑 §4 校验。规则没写到但会新增体系 / 样式 / 入口时，默认不加，先复用现有组件；不确定时以源码和 `verify:*` 输出为准。

> **插件仓库**：插件源码在 `../spin-cockpit-harness-plugin/plugins`（`plugins/` 是软链接）。插件提交去插件仓库，主仓库只保留构建脚本、测试与引用路径。

## 0. 先读

- 文档地图：[`docs/README.md`](docs/README.md)
- UI / 视觉 / 布局：先读 [`docs/DESIGN-SYSTEM.md`](docs/DESIGN-SYSTEM.md)（本文只列硬约束）
- 架构：`docs/arch/ARCH-*.md`（总图 `ARCH-multi-agent-workspace.md`；技术边界 `ARCH-key-tech.md`）
- 插件：`docs/arch/ARCH-plugins.md`、`docs/guides/USAGE-plugin-spec.md`
- 第三方源码：`third-part/<repo>/`（本地只读，git 忽略，不入库；对照引用标 `仓库 @ commit`）

## 1. 红线（不可违反）

1. **不要用 `window.prompt`**：Electron 不实现。新建 / 重命名 / 填地址用行内输入或面板字段；`verify:design` 会拦。
2. **第三方源码只读**：`third-part/` 不修改、不提交；引用标 `仓库 @ commit`。
3. **打包 / 安装只保留一份**：构建产物是 `release/mac-arm64/*.app`，安装位置只有 `/Applications/*.app`；不挂载 DMG 验证、不造别名或第二份（排障见附录）。
4. **调试 UI 不抢焦点**：真实应用后台启动（`open -g -j`），结束恢复原状态；优先隔离预览。
5. **社区插件不带 `cockpit`**：内置插件才用 `ai.cockpit.*`（`notes` / `pptx` / `zhulong`）；社区插件 id 用厂商反向域名、slug 用纯插件名（`com.artcraft.deckcraft` / `deckcraft`）。市场显示 slug；`plugins/catalog.json` 条目照 DeckCraft / GridCraft 字段抄（`source:"file"` = 选择包，有 `url` + `sha256` = 安装）。
6. **插件图标优先用包里的**：manifest 顶层 `icon` 写包内相对路径（`icon.svg` / `assets/logo.png`，经 `plugin://` 取）；没写或未安装才回落到图标名（`note` / `layers` / `scan` / `table`）或按 id 猜；市场不写死图标。
7. **插件规范以 `USAGE-plugin-spec.md` 为准**：显式写 `route` 与 `slug`，`commands` 用 `<route>.*`，tool 名 `snake_case`，skill 名 kebab-case；slash / card / agent tool / CLI 不直接用全局裸 id 或裸二进制名，统一走 `electron/plugins/router.mjs`。提交前跑 `npm run verify:plugins`。

## 2. UI 硬约束

> 示例、收敛记录和细节在 [`docs/DESIGN-SYSTEM.md`](docs/DESIGN-SYSTEM.md)。

### 2.1 设计四原则（缺一不可）

1. **不要有二次标题**：一屏只有一个主标题（用 `PageHeader`）。分区进 tabs / 左导航；不在内容区重复页头标题，不加英文 kicker，不再写一遍同名区块标题。
2. **不要有多余解释**：界面用结构表达，不介绍自己。删掉“这里可以… / 说明…”式文案、客套话、同义标签；错误给下一步动作，不写实现细节。
3. **不要有超出预期的统计数字**：数字只放在用户预期位置（列表行尾、概览条、统计页）。不挂到 tab / 图标 / 标题 / 区域头；不显示 `0`；不新增未请求的计数、百分比、耗时或内部 id；同一数字只出现一次。
4. **不要有冗长的说明**：提示 / 描述控制在 1 行（中文约 ≤ 40 字），不写段落式 hint 或长篇空态；能删则删，辅助值退到 `title`。

### 2.2 Token 与表面

- 颜色、圆角、阴影、字体只从 `src/design-system.css` 取，不新增一次性值；亮暗同构，暗色边框用 alpha 白。
- 默认主题保持中性；蓝 / 紫 / 橙只表达语义（状态、AI 动作），不做装饰或通用选中色。
- **主面只用 Surface 三档**：panel 10 / float 14 / tile 10；不新增 `.xxx-card` 卡片体系，不加 7 / 9 / 12 等非 token 圆角。页面 = canvas + 一个主面，不叠卡片边框；实体计数用 `.overview`。
- 高亮克制：编辑器聚焦 1px hairline，文本选中 `fg` 14% alpha；禁止整块 ring / 蓝闪屏 / 三色叠加。非当前 pane 只弱化 header / toolbar，不整体降低内容不透明度。

### 2.3 页面外壳与页头

- **页面外壳只有三种**：标准页（`max-width:1280`，padding 24/24/32）、全宽工作台（左栏 232，设置导航 218，padding 16/24/16）、舞台（满高，padding 12/16/16）。不得新增第四种；页面内不写 `max-width` / 左右 padding；左边距统一 `--page-gutter`（24 / ≤1100 16）；标准页左对齐不用 `margin:auto`；间距只用 4 / 8 / 12 / 16 / 24 / 32。
- **页面标题只用 `PageHeader`，且单语**：标题 22 / 600（阅读页 24），页面内不写 `h1/h2`；中文模式不叠加英文 kicker；切换英文时标题 / 导航整体切换，不混排。分区名进 tabs / 左导航，不占 h1（设置页例外：h1 = 当前分区）；返回用 `ChevronLeftIcon`。阅读页（说明 / Wiki）是唯一例外。
- 页面级切换只用 `Tabs`（胶囊 26px）或 `Segmented`（卡片 / 列表）；文档标签用 `.notes-tabs`。不新增 tab 外观，不在标题上方再浮一条。

### 2.4 控件与内容

- **开合控件统一用图标**：关闭 `XIcon`、段落折叠 `ChevronDown`（行尾，展开 `rot-180`）、pane 收放 `Panel*`；不写「收起 / 展开 / 关闭」，不用 `×` / `✕`。纯图标必须有 `title` + `aria-label`，并同步 `aria-expanded` / `aria-pressed`。
- **不用字符代替图标**：`↻ / ▦ / ☰ / ← / × / ✕` 一律用 `Icons` 组件；缺图标先补 `src/components/Icons.tsx`。
- 一个区域最多一个 primary；低频操作进 `RowMenu`（`⋯`）；不新增不会自动关闭、易被滚动容器裁切的 `<details>` 菜单。
- **小按钮只用 `.btn.tiny`（26px）**：不新增 `.btn.tiny-btn` 别名；页头动作也统一 26，不按页面覆盖高度。
- **空态只用两种**：整块 `EmptyState`（面板用 `compact`）、内联 `.inline-empty`；不新增空态类。
- 中文正文 ≥ 11.5px；9–10px 只给时间、快捷键、状态等辅助信息；正文和关键信息不用 `--faint`。
- **列表点了不能重排 / 跳动**：选中某行不得改变列表顺序、展开状态或滚动位置；默认稳定排序，「最近活动」只能是用户显式选择；展开 / 收起只由行内 chevron 触发，不因「变成当前」自动展开；点击不滚动列表（显式打开任务 / 会话才允许 `scrollIntoView`）。回归判据：点一行前后 `order` / `expanded` / `scrollTop` 都不变。
- **图标行统一紧凑**：并排纯图标点击区 20px（`--icon-size`）、缝 1–2px（`--icon-gap`）、成组靠右，一行 ≤ 4 个，第 5 个进 `RowMenu (⋯)`；标签页 38px、pane 开合 22px 是例外。`verify:design` 会拦大于 20px 的 `.icon-btn`。
- **数字不挂在 tab / 图标 / 标题上**：标签页、图标行、区域头、页头标题后不追加计数（`智能体会话 5`、tab 上的 `5` 都已下线）。总数属于列表行尾 / 概览条 / 统计；只有「需要你处理」能进 chrome 且 `>0` 才渲染；计数用 10.5–11px 的 `--faint` / `--muted` 小字，不用彩色 pill / 徽标球 / 红点；同一数字只出现一次。

### 2.5 一行 chrome、一处事实

- **一个区域只有一行 chrome**：标签栏 / 页头 / pane head 三选一，不在上面再叠工具栏；区域头不写区域名（`Terminal` / `Chat`），名字由导航和标签承担。
- **一个动作只有一个常驻入口**：新建、查找、快捷命令、字号复位、窗格控制只在菜单 / 右键 / 快捷键里各出现一次，发现第二处就合并。
- 进常驻先答判据：删掉它，用户是否要多点两次以上才能做完同一件事？不是 → 不许常驻（查找有 `⌘F`、快捷命令有右键、字号复位有 `⌘0`、打开项目在左栏）；动态信息做成条件 chip，不占常驻位。
- **同一条事实只写一次**：项目名、接手 bot、路径、周期、计数，上层（页头 / 左栏 / 概览条）写过，下层不再重复。不复制导航：页内已有 tab / 左导航的分区，不在内容区再放同名按钮；同一个跳转只留一个入口。
- 每个区块最多一行 meta + 一个动作，其余进 `⋯`；meta 只放会改变判断的（周期、最后更新、负责人），生成时间 / 耗时 / 内部 id 退到 `title`。
- 报告 / 汇总按文档排：一列 ≤760、hairline 分段、不叠卡片；页头只有一行（周期 + 一个导出动作），不写 kicker，不重复标题。
- **先删后写**：新增一行 chrome / 一句说明前先问「删掉它，信息或操作真的丢了吗」；换个说法重复上文的（kicker、客套说明、同义标签、更长的动作名）一律不写。
- 同一数据的看板 / 列表共用一套 chrome 和筛选；切换视图不丢筛选、不重排数据。

## 3. 开发流程（WADE）

配置见 `.wade.yml`，说明见 `docs/WADE.md`：

```bash
npm run verify:wade
wade plan
wade implement <issue>
```

- WADE worktree 的 push 由 `wade implementation-session done` 授权，不要直接 `git push`。
- 模型用本机已认证的 DeepSeek；不要把 `.wade.yml` 改回未认证的 Anthropic 模型。

## 4. 验证

```bash
# 一键门禁：typecheck → build → verify:* → tests
npm run gate              # --list / --skip-build / --e2e / --fail-fast
npm run ship              # gate → push；-- --tag vX.Y.Z 打 tag（版本须同 package.json）

# 前端 / 静态
npm run typecheck
npm run build
npm run verify:design     # token / PageHeader / 标题单语 / 字符图标 / 开合控件 / 旧类下线 / 四原则
npm run verify:docs       # 状态头 / 索引 / 内链
npm run verify:shortcuts  # 快捷键表 ↔ 处理处（未处理 / 未定义 / 撞键）
npm run i18n:report       # 只看硬编码中文进度
npm run verify:privacy    # 真实账号 / 手机号 / 邮箱 / 本机路径 / 密钥

# 主进程 / 插件 / 终端
npm run verify:plugins
npm run verify:ipc        # IPC 频道查重（重复注册会启动即崩）
npm run verify:pty

# 后端用例
npm test                  # 全部（tests/，临时目录，不碰 userData）
npm run test:list         # 分组：core / persona / knowledge / memory / im / bot
npm test -- persona       # 按分组 / 名称过滤
npm run test:e2e
npm run verify:persona
npm run verify:wade
```

- **快捷键只有一张表**：键帽、匹配、设置页清单全来自 `src/shortcuts.ts`；组件里不写独立的 `e.metaKey && e.key === "x"`。加键 = 表里加一条 + 处理处调 `matchShortcut(e, "<id>")`；系统级键在 `electron/main.mjs` 标注 id。
- **改 UI 只装渲染层**：`npm run build && node scripts/install-renderer.mjs`（约 5 秒，不重解压 Electron）。
- **改 `electron/` 主进程**：`npm run pack && node scripts/install-mac.mjs`。
- 失败先读命令自己的输出；`verify:design` 每条 ✗ 对应 `DESIGN-SYSTEM` 的一节。

## 5. 调试 UI：不抢焦点

```bash
open -g -j -a "/Applications/Cockpit Harness.app" --args --remote-debugging-port=9222
# 结束后退出并恢复原状态
osascript -e 'tell application "Cockpit Harness" to quit'
```

- 优先隔离预览（vite + mock act）；后端逻辑用 `npm test` 在临时目录跑，不碰用户 userData。
- 不用 `open -a` / 直接跑二进制（会激活窗口）。

## 6. 截图检查清单

UI 改动至少看：工作区、项目、统计、Git、设置、说明；**亮色 + 暗色各一遍**；涉及外壳时三套都看（Rail / ORCA / ZCode）。

重点看：**无二次 / 重复标题、无多余解释、无超出预期的数字、无冗长说明**；左侧 gutter 一致、页头单语、Tabs / Segmented 同外观、按钮 26px、空态合规、开合图标正确、导航可进可退。

## 附录：打包 / 安装只保留一份

- **不要双击 / 挂载 DMG 验证**：挂载过的卷会在 `/Volumes` 留下 LaunchServices 登记。验证装没装对读 asar：
  ```bash
  node -e "const a=require('@electron/asar');const p='/Applications/Cockpit Harness.app/Contents/Resources/app.asar';const i=a.listPackage(p).find(f=>/dist\/assets\/index-.*\.js$/.test(f));console.log(a.extractFile(p,i.replace(/^\//,'')).toString().includes('关键词'))"
  ```
- **本地重装不弹钥匙串**：密钥不入钥匙串（`electron/secret-store.mjs`：`userData/secret.key`，0600），启动带 `use-mock-keychain`；`npm run sign:setup` 的稳定身份只负责签名有效 / 避免 Gatekeeper 反复校验。细节见 [`docs/guides/USAGE-local-signing.md`](docs/guides/USAGE-local-signing.md)。
- **`release/` 必须有 `.metadata_never_index`**（`install-mac.mjs` 自动写），否则 Spotlight 会索引第二个 app。
- 出现两个 app 时按序查：
  ```bash
  ls -d /Applications/*.app | grep -i cockpit
  mdfind "kMDItemContentType == 'com.apple.application-bundle'" | grep -i cockpit
  lsregister -dump | grep -E "^path:.*Cockpit Harness\.app"
  lsregister -u <失效路径> && killall Dock
  ```
- `release/mac-arm64` 删掉无妨（下次打包重建），根治靠索引排除；不要复制进「应用程序」或做别名。
