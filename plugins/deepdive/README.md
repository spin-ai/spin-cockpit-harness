# DeepDive 插件样包

把 [Socialpranker/deepdive](https://github.com/Socialpranker/deepdive)（MIT）作为 Cockpit 插件接入的最小样包。

## 它怎么接进 pi

- `plugin.json` 的 `contributes.skills` 指向 `skills/deepdive`；
- `contributes.extensions` 指向 `extensions/deepdive-tools.ts`；
- 宿主在 `piEnsureClient` 启动 pi 时把已启用插件声明转成
  `--skill <abs>` / `--extension <abs>`，所以不用把 skill 写进 `~/.agents/skills`；
- 插件禁用/卸载后，新会话不再带这些参数（正在跑的 pi 轮次不被打断）。

## 包内容

- `skills/deepdive/`：上游 DeepDive skill（SKILL.md / references / scripts / phases.yaml），
  仅改了路径说明、pi 工具名和中文触发描述；
- `extensions/deepdive-tools.ts`：补 pi 没有的 `web_search` / `web_fetch`：
  - `web_search` 优先读环境变量 `BRAVE_SEARCH_API_KEY` / `TAVILY_API_KEY` /
    `EXA_API_KEY` / `FIRECRAWL_API_KEY`，都没有时回落 DuckDuckGo HTML；
  - `web_fetch` 抓取 URL 并粗转纯文本，默认截断 24000 字符；
- `main.mjs`：命令「开始 DeepDive 深度调研」只往 Chat 输入框塞草稿，不自动发送。

## 已知限制

- 上游 medium/deep 会调用 Claude Code 的命名子 agent（`deepdive-fetcher` 等），
  这些 agent 定义不在上游仓库里；本样包暂未移植 subagent 扩展，先用 shallow / 主线程流程。
- 输出仍默认落在当前项目的 `research/` 或 `~/deepdive/`；
  上游脚本里的跨运行 wiki / state 还在 `~/.claude/`，后续可统一挪到插件数据目录。
