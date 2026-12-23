# STDF 分析插件（Cockpit Harness）

- **解析内核**：Rust（`rust/src/lib.rs`）编译为 `wasm32-unknown-unknown`，产物 `stdf.wasm` 随插件包分发；`stdf-wasm.mjs` 只负责把文件字节递给 WASM。
- **前端面板**：React（`src/components/Stdf.tsx`）挂在插件工作台右侧，与对话并排；图表复用 `src/analytics/chartkit`（`RecipeChart` 的 Pareto / 晶圆图（wafermap）/ 直方图，`DataTable` 的晶圆与测试表）。
- **数据边界**：文件只在本地解析，不上传；最近一次结果保存在插件私有 storage（过大时自动裁掉逐 die 明细）。
- **DuckDB 缓存 + 百万级记录**：主进程 `electron/stdf-duckdb.mjs` 按文件 sha256 在 `userData/stdf-cache/<sha256>-v4.duckdb` 持久缓存；命中后不重新解析。Rust WASM 的流式归一化行（TSV 分片）经 `read_csv` 批量灌进 DuckDB（`dies` / `measurements`），不经过 JSON 整包或 IPC；汇总用 Rust `analyze_light`。上限 1GB，支持 500 万级测试记录。

## 能力

- STDF V4 record 流（FAR/MIR/MRR/WIR/WRR/SBR/HBR/PIR/PRR/PTR/MPR/FTR/DTR），自动判大小端。
- 良率口径：`PART_FLG` Superseded 排除、bit3=FAIL、bit4=UNKNOWN，旧数据退化 `soft_bin=1`；测试失效以 `TEST_FLG` bit7 为准。
- 结果：Lot/Product/测试机概要、8 片级良率、Bin Pareto（软/硬 Bin）、晶圆图、测试项统计（均值/σ/Cpk/规格/直方图）。
- 选中晶圆/Bin/测试项可「带入对话」作为 `plugin-element` 上下文。

## 构建

```bash
npm run build:stdf     # cargo build --release --target wasm32-unknown-unknown → plugins/stdf/stdf.wasm
npm run build          # 前端（包含 Stdf 面板）
node tests/stdf-plugin.test.mjs   # Rust WASM 解析
node tests/stdf-duckdb.test.mjs   # DuckDB 缓存读写 / 查询
```

样例文件 `sample.stdf` 来自 spin-yieldmind-app 的合成样例（LOT-A7K24）。
