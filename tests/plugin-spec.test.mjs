/**
 * 插件规范（manifest schema）自检：
 * 合法包通过并规范化；坏 id / route / 权限 / activation 引用 / 路径逃逸 / 重复项 / 非法 CLI / view 都拒绝。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateCatalogEntry, validateManifest } from "../electron/plugins/spec.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-spec-"));
const mk = (rel, text = "x") => {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const baseDir = path.join(tmp, "demo");
mk("demo/main.mjs", "export async function activate(ctx) {}\n");
mk("demo/icon.svg", "<svg/>");
mk("demo/ui/index.html", "<html></html>");
mk("demo/bin/demo-cli", "#!/bin/sh\n", 0o755);
mk("demo/.keep");

const good = {
  id: "com.example.demo",
  name: "Demo",
  slug: "demo",
  route: "demo",
  version: "0.1.0",
  apiVersion: 1,
  engines: { cockpit: ">=0.4.0" },
  main: "main.mjs",
  icon: "icon.svg",
  activation: ["onStartup", "onView:demo", "onCommand:demo.open"],
  permissions: ["ui:view", "ui:context", "fs:project", "process:spawn", "net"],
  contributes: {
    views: [{ id: "demo", title: "Demo", location: "workbench.panel", entry: "ui/index.html" }],
    commands: [{ id: "demo.open", title: "打开 Demo" }],
    skills: [],
    extensions: [],
    cli: [{ name: "demo-cli", path: "bin/demo-cli" }],
    events: ["run.completed", "chat.message.sent"],
    settings: [
      { key: "endpoint", type: "string", title: "地址" },
      { key: "apiKey", type: "secret", title: "Key" },
      { key: "mode", type: "enum", title: "模式", options: [{ value: "a", label: "A" }] },
      { key: "vaultPath", type: "directory", title: "目录" },
    ],
  },
};
const normalized = validateManifest(good, baseDir, { builtin: false });
assert.equal(normalized.route, "demo");
assert.equal(normalized.contributes.cli[0].name, "demo-cli");
assert.equal(normalized.permissions.length, 5);

const bad = (patch, re, opts = { builtin: false }) => {
  const copy = JSON.parse(JSON.stringify(good));
  patch(copy);
  assert.throws(() => validateManifest(copy, baseDir, opts), re);
};
bad((m) => { m.id = "demo_plugin"; }, /reverse-DNS/);
bad((m) => { m.version = "v1"; }, /semver/);
bad((m) => { m.apiVersion = 2; }, /apiVersion/);
bad((m) => { m.main = "../escape.mjs"; }, /outside plugin/);
bad((m) => { m.main = "missing.mjs"; }, /not found/);
bad((m) => { m.route = "Bad Route"; }, /route is invalid/);
bad((m) => { m.slug = "cockpit-demo"; }, /must not start with cockpit/);
assert.doesNotThrow(() => validateManifest({ ...good, slug: "cockpit-demo" }, baseDir, { builtin: true }), "内置插件允许 cockpit- 前缀");
bad((m) => { m.permissions = ["root:everything"]; }, /unknown permission|cannot/);
bad((m) => { m.permissions = ["unknown:key"]; }, /unknown permission/);
bad((m) => { m.activation = ["onCommand:demo.missing"]; }, /undeclared command/);
bad((m) => { m.activation = ["onView:nope"]; }, /undeclared view/);
bad((m) => { m.activation = ["later"]; }, /invalid entry/);
bad((m) => { m.icon = "../icon.svg"; }, /escapes plugin/);
bad((m) => { m.icon = "missing.svg"; }, /not found/);
bad((m) => { m.contributes.commands.push({ id: "demo.open", title: "dup" }); }, /duplicate command/);
bad((m) => { m.contributes.commands[0].id = "../open"; }, /invalid/);
bad((m) => { m.contributes.views[0].title = ""; }, /required/);
bad((m) => { m.contributes.views[0].entry = undefined; }, /requires entry/);
bad((m) => { m.contributes.views[0].entry = "../x.html"; }, /escapes plugin/);
bad((m) => { m.contributes.views[0].entry = "missing.html"; }, /not found/);
bad((m) => { m.contributes.views.push({ id: "demo", title: "Dup", location: "main" }); }, /duplicate view/);
bad((m) => { m.contributes.cli = [{ name: "x", path: "../x" }]; }, /inside plugin/);
bad((m) => { m.contributes.cli = [{ name: "x", path: "bin/missing" }]; }, /not found/);
bad((m) => { m.contributes.cli = [{ name: "bad name!", path: "bin/demo-cli" }]; }, /name is invalid/);
bad((m) => { m.contributes.settings.push({ key: "endpoint", type: "string" }); }, /duplicate setting/);
bad((m) => { m.contributes.settings[0].type = "yaml"; }, /type is unknown/);
bad((m) => { m.contributes.settings[2].options = []; }, /needs options/);
bad((m) => { m.contributes.events = ["not an event"]; }, /invalid event/);
bad((m) => { m.contributes.skills = ["../skill"]; }, /escapes/);
bad((m) => { m.contributes.extensions = [{ path: "" }]; }, /required/);

// catalog 规范
assert.doesNotThrow(() => validateCatalogEntry({ id: "com.artcraft.deckcraft", slug: "deckcraft", name: "DeckCraft", version: "0.19.1", apiVersion: 1 }, false));
assert.throws(() => validateCatalogEntry({ id: "com.artcraft.x", slug: "cockpit-x", name: "X", version: "1.0.0" }, false), /must not start with cockpit/);
assert.throws(() => validateCatalogEntry({ id: "bad id", slug: "x", name: "X", version: "1.0.0" }, false), /reverse-DNS/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("plugin spec: ok");
