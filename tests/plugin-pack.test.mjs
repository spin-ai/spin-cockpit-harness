/**
 * 插件打包 / 用户侧安装可行性自检：
 *   1) 打包前跑 manifest spec；
 *   2) .cockpit-plugin 不含 rust/target、ui-src、data/logs/node_modules 等开发垃圾；
 *   3) 仓库内每个插件都能打包，且解包后的 manifest 能通过「用户安装」校验（builtin:false）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { packPluginDir, pluginPackageEntries } from "../electron/plugins/pack.mjs";
import { validateManifest } from "../electron/plugins/spec.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-pack-"));
const mk = (rel, text = "x") => {
  const file = path.join(tmp, "demo", rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
mk("plugin.json", JSON.stringify({
  id: "com.example.demo", name: "Demo", slug: "demo", route: "demo", version: "0.1.0", apiVersion: 1,
  main: "main.mjs", icon: "icon.svg",
  contributes: {
    views: [{ id: "demo", title: "Demo", location: "workbench.panel", entry: "ui/index.html" }],
    commands: [{ id: "demo.open", title: "打开 Demo" }],
  },
}));
mk("main.mjs", "export async function activate() {}\n");
mk("icon.svg", "<svg/>");
mk("ui/index.html", "<html></html>");
mk("ui/assets/app.js", "console.log(1)");
mk("README.md", "# demo");
mk("rust/target/debug/huge.bin", "unused build artifact");
mk("ui-src/App.tsx", "export const App = () => null");
mk("data/cache.bin", "private runtime data");
mk("logs/runtime.log", "log");
mk("node_modules/x/index.js", "dep");
mk(".DS_Store", "x");

const entries = pluginPackageEntries(path.join(tmp, "demo")).map((e) => e.rel);
assert.ok(entries.includes("plugin.json") && entries.includes("main.mjs") && entries.includes("ui/index.html"));
assert.ok(!entries.some((r) => /(^|\/)(node_modules|data|logs|ui-src|target)(\/|$)/.test(r)), "开发/运行垃圾不进包");
assert.ok(!entries.some((r) => r === ".DS_Store"));

const out = path.join(tmp, "out", "demo.cockpit-plugin");
const res = packPluginDir(path.join(tmp, "demo"), out);
assert.equal(res.id, "com.example.demo");
assert.equal(res.route, "demo");
assert.ok(res.bytes > 0 && res.sha256.length === 64);
const zip = new AdmZip(out);
const names = zip.getEntries().map((e) => e.entryName);
assert.ok(names.includes("plugin.json") && names.includes("ui/assets/app.js"));
assert.ok(!names.some((n) => n.includes("rust/target") || n.includes("ui-src")), "zip 里没有构建目录");

// 解包后按用户安装校验：内置命名空间 (ai.cockpit.*) 也允许作为独立包安装
const extract = path.join(tmp, "extract");
zip.extractAllTo(extract, true);
validateManifest(JSON.parse(fs.readFileSync(path.join(extract, "plugin.json"), "utf8")), extract, { builtin: false });

// 坏 manifest 不放行
fs.mkdirSync(path.join(tmp, "bad"), { recursive: true });
fs.writeFileSync(path.join(tmp, "bad/main.mjs"), "export {}");
fs.writeFileSync(path.join(tmp, "bad/plugin.json"), JSON.stringify({ id: "bad", name: "Bad", version: "1", apiVersion: 1, main: "main.mjs" }));
assert.throws(() => packPluginDir(path.join(tmp, "bad"), path.join(tmp, "out", "bad.cockpit-plugin")), /reverse-DNS/);
assert.throws(() => packPluginDir(path.join(tmp, "demo"), path.join(tmp, "out", "small.cockpit-plugin"), { maxBytes: 10 }), /超过/);

// 仓库内所有插件都能打包 + 作为用户包重新校验（模拟单独安装）
const pluginsRoot = path.resolve("plugins");
const realPlugins = fs.readdirSync(pluginsRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(pluginsRoot, e.name, "plugin.json")));
assert.ok(realPlugins.length >= 8, "repo has plugins");
for (const ent of realPlugins) {
  const dir = path.join(pluginsRoot, ent.name);
  const target = path.join(tmp, "repo-out", `${ent.name}.cockpit-plugin`);
  const packed = packPluginDir(dir, target);
  assert.ok(packed.bytes > 0 && packed.entries > 0);
  const z = new AdmZip(target);
  const ex = path.join(tmp, "repo-extract", ent.name);
  z.extractAllTo(ex, true);
  const raw = JSON.parse(fs.readFileSync(path.join(ex, "plugin.json"), "utf8"));
  const m = validateManifest(raw, ex, { builtin: false });
  assert.equal(m.id, raw.id);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("plugin pack: ok");
