# GridCraft 插件（原生 CLI）—— 与 DeckCraft 同一种做法

App 不打包表格引擎。插件包自带 `bin/gridcraft-cli`，UI 通过 host 的 `plugin.invoke` 调 `gridcraft.*` 方法，
CLI 负责读文件 / 渲染 / 取单元格 / 写回。构建与安装：

```bash
node scripts/build-gridcraft-cli-plugin.mjs \
  --cli /path/to/gridcraft-cli \
  --out gridcraft-macos.cockpit-plugin
# 然后在 设置 → 插件 → 从本地包安装
```

## CLI 约定（与 DeckCraft 的 `render` / `run --cmd` 同构）

| 用途 | 命令 |
|---|---|
| 渲染一页 | `gridcraft-cli render <file> --sheet <n> --scale 1 <out.png>` |
| 取单元格 | `gridcraft-cli run --in <file> --print --cmd 'sheet.inspect={"sheet":N}'` → 打印 `sheet.inspect → {json}` |
| 改单元格 | `gridcraft-cli run --in <file> --cmd 'cell.set={"sheet":N,"ref":"B3","value":"…"}' --save <out>` |
| 文件信息 | `gridcraft-cli info <file>` → `{ sheets: [{ name, rows, cols }], … }` |

`sheet.inspect` 的 JSON：

```json
{
  "sheet": 1, "name": "项目周报", "rows": 24, "cols": 7,
  "width": 1680, "height": 960,
  "cells": [{ "ref": "A1", "row": 1, "col": 1, "x": 0, "y": 0, "w": 240, "h": 44, "value": "…", "kind": "text" }]
}
```

`x/y/w/h` 按 `render` 的 `--scale` 输出像素给，UI 拿它做点选命中。

## 接入 App 的两处

1. **文件预览**：`electron/doc-preview.mjs` 现在用 `electron/xlsx-html.mjs`（自己解 OOXML，带字体/底色/边框/合并/图片）。
   插件装上后可以改成优先调 `gridcraft.open`，失败再回落——那是下一步，见下。
2. **周报预览**：汇总 → 导出周报 → 预览，两个视图：`工作簿`（真 xlsx 过 `xlsxToHtml`，跟导出文件一致）与`邮件`（正文 HTML，里程碑是内联 SVG）。

## 还没有的

- `bin/gridcraft-cli` 本身：GridCraft 的 app 在 `storytold/gridcraft`（craft-libs 只提供 `gridcraft-format` / `sheet` / `xls` / `xlsx` 库）。
  拿到 CLI 后 `--cli` 指过去即可打包安装。
- 面板里的公式栏、区域复制、条件格式：等 CLI 暴露能力再补。
