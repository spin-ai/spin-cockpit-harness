/**
 * 插件 → pi 资源（skill / extension）参数拼装自检。
 *
 *   npm test -- plugin-pi-resources
 *
 * 锁四件事：
 *   1) 只有 enabled 插件贡献路径，禁用/缺文件的不传；
 *   2) 相对路径转绝对路径，顺序稳定（插件 id 排序）且去重；
 *   3) 路径逃出插件目录 / 绝对路径直接拒绝；
 *   4) 走宿主同款 buildPiResourceArgs 得到 `--skill` / `--extension`。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPiResourceArgs, pluginPiResourcePaths, validatePluginResourcePaths } from "../electron/plugins/pi-resources.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-pi-resources-"));
const mk = (rel, text = "x") => {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

const skillA = path.join(tmp, "a/skills/deepdive");
fs.mkdirSync(skillA, { recursive: true });
mk("a/skills/deepdive/SKILL.md", "---\nname: deepdive\n---\n");
const extA = mk("a/extensions/tools.ts", "export default function () {}\n");
const skillB = path.join(tmp, "b/skills/other");
fs.mkdirSync(skillB, { recursive: true });
mk("b/skills/other/SKILL.md", "---\nname: other\n---\n");

const plugins = [
  { id: "com.test.b", enabled: true, path: path.join(tmp, "b"), manifest: { contributes: { skills: ["skills/other"] } } },
  { id: "com.test.a", enabled: true, path: path.join(tmp, "a"), manifest: { contributes: { skills: [{ path: "skills/deepdive" }], extensions: [{ path: "extensions/tools.ts" }] } } },
  { id: "com.test.off", enabled: false, path: path.join(tmp, "a"), manifest: { contributes: { skills: ["skills/deepdive"] } } },
  { id: "com.test.missing", enabled: true, path: path.join(tmp, "a"), manifest: { contributes: { skills: ["skills/nope"] } } },
];

// 1) 只取 enabled 且真实存在的；按 id 排序
const resolved = pluginPiResourcePaths(plugins);
assert.deepEqual(resolved.skills, [skillA, skillB]);
assert.deepEqual(resolved.extensions, [extA]);

// 2) 参数顺序：--skill … 再 --extension …
assert.deepEqual(buildPiResourceArgs(plugins), [
  "--skill", skillA,
  "--skill", skillB,
  "--extension", extA,
]);

// 3) 去重：同一个绝对路径只传一次
const duplicate = [
  ...plugins,
  { id: "com.test.a", enabled: true, path: path.join(tmp, "a"), manifest: { contributes: { skills: [{ path: "skills/deepdive" }] } } },
];
assert.deepEqual(
  buildPiResourceArgs(duplicate),
  ["--skill", skillA, "--skill", skillB, "--extension", extA],
);

// 4) 非法路径拒绝
assert.throws(() => validatePluginResourcePaths({ skills: ["../escape"] }, path.join(tmp, "a")), /escapes/);
assert.throws(() => validatePluginResourcePaths({ extensions: ["/etc/passwd"] }, path.join(tmp, "a")), /relative/);
assert.throws(() => validatePluginResourcePaths({ skills: "not-an-array" }, path.join(tmp, "a")), /array/);
assert.throws(() => validatePluginResourcePaths({ skills: [{ path: "" }] }, path.join(tmp, "a")), /required/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("plugin pi resources: ok");
