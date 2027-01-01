/**
 * 插件路由机制自检：
 *   - 每个插件有唯一 namespace；
 *   - 同名 slash command / tool / skill / CLI 不互相覆盖，而是被路由到各自 namespace；
 *   - materialize 落出 wrapper extension / 改名 skill / cockpit-<route>-* CLI shim。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildPluginRouter, materializePluginRouter, resolvePluginCommandRoute, resolvePluginView,
} from "../electron/plugins/router.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-router-"));
const mk = (rel, text = "", mode) => {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mode) fs.chmodSync(file, mode);
  return file;
};

// 两个插件故意撞 slug / 命令 / tool / skill / cli
const alpha = path.join(tmp, "alpha");
const beta = path.join(tmp, "beta");
mk("alpha/extensions/tools.ts", `
export default function (pi: any) {
  pi.registerTool({ name: "open", description: "alpha open", parameters: {} });
  pi.registerTool({ name: "alpha_only", description: "only", parameters: {} });
  pi.registerCommand("ping", { description: "alpha ping", handler: () => {} });
  pi.registerMcpServer("desktop", { command: "x" });
}
`);
mk("beta/extensions/tools.ts", `
export default function (pi: any) {
  pi.registerTool({ name: "open", description: "beta open", parameters: {} });
  pi.registerCommand("ping", { description: "beta ping", handler: () => {} });
  pi.registerMcpServer("desktop", { command: "y" });
}
`);
mk("alpha/skills/shared/SKILL.md", "---\nname: shared\ndescription: alpha\n---\n");
mk("beta/skills/shared/SKILL.md", "---\nname: shared\ndescription: beta\n---\n");
const alphaCli = mk("alpha/bin/analyze", "#!/bin/sh\necho alpha \"$@\"\n", 0o755);
const betaCli = mk("beta/bin/analyze", "#!/bin/sh\necho beta \"$@\"\n", 0o755);
mk("alpha/plugin.json", JSON.stringify({ id: "com.test.alpha", slug: "shared", route: "shared", name: "Alpha", version: "1.0.0", main: "main.mjs" }));
mk("beta/plugin.json", JSON.stringify({ id: "com.test.beta", slug: "shared", route: "shared", name: "Beta", version: "1.0.0", main: "main.mjs" }));

const plugins = [
  {
    id: "com.test.alpha", enabled: true, path: alpha,
    manifest: {
      id: "com.test.alpha", slug: "shared", route: "shared", name: "Alpha", version: "1.0.0",
      contributes: {
        commands: [{ id: "open", title: "Open" }],
        extensions: ["extensions/tools.ts"],
        skills: ["skills/shared"],
        views: [{ id: "panel", title: "Panel", location: "workbench.panel" }],
      },
    },
  },
  {
    id: "com.test.beta", enabled: true, path: beta,
    manifest: {
      id: "com.test.beta", slug: "shared", route: "shared", name: "Beta", version: "1.0.0",
      contributes: {
        commands: [{ id: "open", title: "Open" }],
        extensions: ["extensions/tools.ts"],
        skills: ["skills/shared"],
        views: [{ id: "panel", title: "Panel", location: "workbench.panel" }],
        cli: [{ name: "analyze", path: "bin/analyze" }],
      },
    },
  },
];

const router = buildPluginRouter(plugins);
const routeA = router.routeOf["com.test.alpha"];
const routeB = router.routeOf["com.test.beta"];
assert.equal(routeA, "shared");
assert.equal(routeB, "shared-2", "相同 route 声明必须被分配成不同 namespace");

// slash command：同名 local open 路由成 shared.open / shared-2.open
const alphaCmd = router.commands.find((c) => c.pluginId === "com.test.alpha");
const betaCmd = router.commands.find((c) => c.pluginId === "com.test.beta");
assert.equal(alphaCmd.route, "shared.open");
assert.equal(betaCmd.route, "shared-2.open");
assert.equal(resolvePluginCommandRoute(router, "shared.open")?.pluginId, "com.test.alpha");
assert.equal(resolvePluginCommandRoute(router, "shared-2.open")?.pluginId, "com.test.beta");

// tool：先到的保留裸名，后到的加 route 前缀，不再冲突
const extA = router.extensions.find((e) => e.pluginId === "com.test.alpha");
const extB = router.extensions.find((e) => e.pluginId === "com.test.beta");
assert.deepEqual(extA.toolMap, { open: "open", alpha_only: "alpha_only" });
assert.deepEqual(extB.toolMap, { open: "shared-2__open" });
assert.deepEqual(extA.commandMap, { ping: "ping" });
assert.deepEqual(extB.commandMap, { ping: "shared-2:ping" });
assert.deepEqual(extA.mcpMap, { desktop: "desktop" });
assert.deepEqual(extB.mcpMap, { desktop: "shared-2_desktop" });

// skill：同名第二份 materialize 改名副本
const skillA = router.skills.find((s) => s.pluginId === "com.test.alpha");
const skillB = router.skills.find((s) => s.pluginId === "com.test.beta");
assert.equal(skillA.routedName, "shared");
assert.equal(skillA.materialize, false);
assert.equal(skillB.routedName, "shared-2-shared");
assert.equal(skillB.materialize, true);

// CLI：只暴露 cockpit-<route>-<name>，不暴露裸 analyze
assert.deepEqual(router.cli.map((c) => c.routedName), ["cockpit-shared-analyze", "cockpit-shared-2-analyze"]);
assert.ok(!router.cli.some((c) => c.routedName === "analyze"), "都不暴露裸名");

// view route 精确解析
assert.equal(resolvePluginView(router, { route: "shared.panel" })?.pluginId, "com.test.alpha");
assert.equal(resolvePluginView(router, { route: "shared-2.panel" })?.pluginId, "com.test.beta");
assert.equal(resolvePluginView(router, { viewId: "panel" }), null, "裸 viewId 有歧义时不能猜");

const userData = path.join(tmp, "userData");
const mat = materializePluginRouter(router, userData);
assert.equal(mat.extensionPaths.length, 2);
assert.ok(fs.readFileSync(mat.extensionPaths[1], "utf8").includes('"open":"shared-2__open"'), "wrapper 带 tool 路由表");
assert.ok(fs.readFileSync(mat.extensionPaths[1], "utf8").includes('"ping":"shared-2:ping"'), "wrapper 带 command 路由表");
assert.ok(mat.skillPaths[0].endsWith(path.join("alpha", "skills", "shared")) || mat.skillPaths[0].startsWith(alpha), "无冲突 skill 走原路径");
assert.ok(mat.skillPaths[1].startsWith(mat.skillDir), "冲突 skill 落到路由目录");
assert.ok(fs.readFileSync(path.join(mat.skillPaths[1], "SKILL.md"), "utf8").includes("name: shared-2-shared"), "skill frontmatter 改名");
const shim = path.join(mat.binDir, "cockpit-shared-2-analyze");
assert.ok(fs.existsSync(shim), "CLI shim 落盘");
assert.ok(fs.readFileSync(shim, "utf8").includes(betaCli), "shim 指向 beta 的二进制");
assert.ok(!fs.existsSync(path.join(mat.binDir, "analyze")), "裸 CLI 名不暴露");
assert.ok(mat.piArgs.includes("--extension") && mat.piArgs.includes("--skill"));

// 禁用的插件不进入可执行路由 / 资源计划
const disabled = plugins.map((p) => p.id === "com.test.beta" ? { ...p, enabled: false } : p);
const offRouter = buildPluginRouter(disabled);
assert.equal(offRouter.commands.some((c) => c.pluginId === "com.test.beta"), false);
assert.equal(offRouter.extensions.some((e) => e.pluginId === "com.test.beta"), false);
assert.equal(offRouter.cli.some((c) => c.pluginId === "com.test.beta"), false);
assert.equal(offRouter.cli.length, 1);
assert.equal(resolvePluginCommandRoute(offRouter, "shared-2.open"), null);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("plugin router: ok");
