#!/usr/bin/env node
/**
 * 图表分析页的隔离预览（不启动 Electron、不抢焦点、不占 userData）。
 *
 *   npm run preview:analytics
 *   → http://127.0.0.1:5599/scripts/preview/analytics/index.html?demo=1&type=pareto
 *
 * 它用仓库里的 vite 起渲染层，页面只挂 `Analytics` 一个组件，`act` 走内存 fixture：
 * - 无 query：空态
 * - `?demo=1`：铺示例数据（`src/analytics/sample.ts`）
 * - `&type=bar|pareto|line|…`：指定图类型
 * - `&theme=dark`：暗色
 *
 * 注意：`.preview/` 下是截图产物（不入库）；这里只负责把服务起起来。
 */
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once("error", reject);
  srv.listen(0, "127.0.0.1", () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

const port = await freePort();
const vite = spawn(process.execPath, [
  path.join(root, "node_modules", "vite", "bin", "vite.js"),
  "--port", String(port), "--strictPort", "--host", "127.0.0.1", "--logLevel", "error",
], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });

const url = `http://127.0.0.1:${port}/scripts/preview/analytics/index.html`;
for (let i = 0; i < 100; i++) {
  try {
    const res = await fetch(`${url}?demo=1`);
    if (res.ok) break;
  } catch { /* 还没起来 */ }
  await new Promise((r) => setTimeout(r, 200));
}

console.log(`\n图表分析预览：\n  ${url}                （空态）\n  ${url}?demo=1&type=pareto   （示例数据 · 帕累托）\n  ${url}?demo=1&theme=dark     （暗色）\n\nCtrl+C 结束。\n`);

const stop = () => { vite.kill("SIGTERM"); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
