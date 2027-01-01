#!/usr/bin/env node
/** Keyless plugin manifest / syntax checks (no Electron runtime). */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { skillNameOf, validatePluginResourcePaths } from "../electron/plugins/pi-resources.mjs";
import { buildPluginRouter, scanExtensionDecls } from "../electron/plugins/router.mjs";
import { PLUGIN_PATTERNS, validateCatalogEntry, validateManifest } from "../electron/plugins/spec.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginsRoot = path.join(root, "plugins");
let failed = 0;
let checked = 0;
const pluginRecords = [];
function uniqueList(values) {
  const seen = new Set();
  const dup = [];
  for (const v of values) {
    if (seen.has(v)) dup.push(v);
    seen.add(v);
  }
  return dup;
}

function check(condition, message) {
  if (!condition) { console.error(`✗ ${message}`); failed++; }
  else console.log(`✓ ${message}`);
}

function checkSyntax(file) {
  const res = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  check(res.status === 0, `syntax ${path.relative(root, file)}`);
}

for (const file of ["electron/plugins/host.mjs", "electron/plugins/runtime.mjs", "electron/plugins/router.mjs", "electron/plugins/pi-resources.mjs", "electron/plugins/spec.mjs"]) {
  checkSyntax(path.join(root, file));
}

for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = path.join(pluginsRoot, entry.name);
  const manifestPath = path.join(dir, "plugin.json");
  if (!fs.existsSync(manifestPath)) continue;
  checked++;
  let rawManifest;
  try { rawManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")); } catch (err) { check(false, `${entry.name}: invalid plugin.json`); continue; }
  const isBuiltin = String(rawManifest.id || "").startsWith("ai.cockpit.");
  let manifest;
  try {
    manifest = validateManifest(rawManifest, dir, { builtin: isBuiltin });
    check(true, `${entry.name}: manifest spec`);
  } catch (err) {
    check(false, `${entry.name}: manifest spec · ${err.message}`);
    continue;
  }
  check(Boolean(manifest.route), `${entry.name}: explicit route declared`);
  check(Boolean(manifest.slug), `${entry.name}: slug declared`);
  check(manifest.permissions.every((p) => PLUGIN_PATTERNS.permission.test(p)), `${entry.name}: permissions format`);
  check(Boolean(manifest.id && manifest.version && manifest.main), `${entry.name}: manifest fields`);
  check(Number(manifest.apiVersion) === 1, `${entry.name}: apiVersion 1`);
  const main = path.resolve(dir, String(manifest.main || ""));
  check(main.startsWith(dir + path.sep) && fs.existsSync(main), `${entry.name}: main exists and stays inside plugin`);
  checkSyntax(main);
  const commands = manifest.contributes?.commands || [];
  check(commands.every((c) => c.id && c.title), `${entry.name}: commands have id/title`);
  check(commands.every((c) => String(c.id).startsWith(`${manifest.route}.`)), `${entry.name}: command ids are namespaced under route "${manifest.route}.…"`);
  try {
    const resources = validatePluginResourcePaths(manifest.contributes, dir);
    check(resources.skills.every((r) => fs.existsSync(r.abs)), `${entry.name}: skill paths exist and stay inside plugin`);
    check(resources.extensions.every((r) => fs.existsSync(r.abs)), `${entry.name}: extension paths exist and stay inside plugin`);
    for (const ext of resources.extensions) {
      if (!fs.existsSync(ext.abs)) continue;
      const decls = scanExtensionDecls(ext.abs);
      check(decls.tools.length > 0 || /export\s+default/.test(fs.readFileSync(ext.abs, "utf8")), `${entry.name}: ${ext.rel} looks loadable`);
      check(decls.tools.every((name) => /^[a-z][a-z0-9_]*$/.test(name)), `${entry.name}: ${ext.rel} tool names are snake_case`);
    }
    for (const skill of resources.skills) {
      if (!fs.existsSync(skill.abs)) continue;
      const name = skillNameOf(skill.abs);
      check(/^[a-z0-9][a-z0-9-]{0,63}$/.test(name), `${entry.name}: skill name "${name}" is kebab-case`);
    }
  } catch (err) {
    check(false, `${entry.name}: contributes.skills/extensions paths · ${err.message}`);
  }
  const views = manifest.contributes?.views || [];
  check(views.every((v) => v.id && v.title), `${entry.name}: views have id/title`);
  check(views.every((v) => Boolean(v.id) && Boolean(v.title)), `${entry.name}: view ids/titles`);
  check(views.every((v) => PLUGIN_PATTERNS.view.test(String(v.id || ""))), `${entry.name}: view ids are kebab-case`);
  for (const view of views) {
    if (view.location !== "workbench.panel" && view.location !== "workbench.page") continue;
    // 原生面板（native: true）由渲染层直接渲染 React 组件，没有 entry（如 analytics）
    if (view.native === true) continue;
    const rel = String(view.entry || "").split("?")[0].replace(/^\/+/, "");
    const asset = path.resolve(dir, rel);
    check(Boolean(rel) && asset.startsWith(dir + path.sep) && fs.existsSync(asset), `${entry.name}: ${view.id} entry exists and stays inside plugin`);
  }
  pluginRecords.push({ id: manifest.id, enabled: true, path: dir, manifest });
}

const router = buildPluginRouter(pluginRecords.filter((p) => fs.existsSync(p.path)));
const dup = {
  route: uniqueList(router.pluginEntries.map((p) => p.route)),
  command: uniqueList(router.commands.map((c) => c.route)),
  tool: uniqueList(router.extensions.flatMap((e) => Object.values(e.toolMap || {}))),
  skill: uniqueList(router.skills.map((s) => s.routedName)),
  cli: uniqueList(router.cli.map((c) => c.routedName)),
  view: uniqueList(router.views.map((v) => v.route)),
};
for (const [kind, names] of Object.entries(dup)) {
  check(names.length === 0, `router · ${kind} names unique${names.length ? ` · duplicate: ${[...new Set(names)].join(", ")}` : ""}`);
}
check(router.pluginEntries.every((p) => /^[a-z0-9][a-z0-9_-]*$/.test(p.route)), "router · every plugin has a valid namespace route");
check(router.skills.every((s) => s.routedName && s.routedName.length <= 64), "router · every skill has a routed name");
check(router.extensions.every((e) => Object.values(e.toolMap || {}).every((n) => /^[a-z][a-z0-9_]*$/.test(n))), "router · every routed tool name is snake_case");
check(router.cli.every((c) => /^cockpit-[a-z0-9_-]+$/.test(c.routedName)), "router · every CLI shim is cockpit-<route>-<name>");

const catalogPath = path.join(pluginsRoot, "catalog.json");
if (fs.existsSync(catalogPath)) {
  let catalog = null;
  try { catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8")); } catch { check(false, "catalog.json is invalid"); }
  const entries = Array.isArray(catalog?.community) ? catalog.community : [];
  for (const entry of entries) {
    try { validateCatalogEntry(entry, false); check(true, `catalog ${entry.slug || entry.id}: spec`); }
    catch (err) { check(false, `catalog ${entry.slug || entry.id || "?"}: spec · ${err.message}`); }
  }
}

let publicOk = false;
let publicRoot = "";
try {
  publicRoot = path.join(path.dirname(fs.realpathSync(pluginsRoot)), "plugin-public");
  const required = [
    "README.md",
    "spec/plugin-spec.md",
    "spec/manifest.schema.json",
    "guides/development.md",
    "runtime/runtime.json",
    "runtime/runtime-api.md",
    "runtime/plugin-context.d.ts",
    "runtime/extension-bridge.ts",
    "chartkit/README.md",
    "chartkit/chartkit.json",
    "chartkit/chartkit-api.md",
    "chartkit/index.d.ts",
    "chartkit/tokens.css",
    "chartkit/dist/cockpit-chartkit.js",
    "chartkit/dist/cockpit-chartkit.css",
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(publicRoot, rel)));
  const specText = fs.existsSync(path.join(publicRoot, "spec/plugin-spec.md")) ? fs.readFileSync(path.join(publicRoot, "spec/plugin-spec.md"), "utf8") : "";
  let runtimeJson = null;
  try { runtimeJson = JSON.parse(fs.readFileSync(path.join(publicRoot, "runtime/runtime.json"), "utf8")); } catch { runtimeJson = null; }
  let chartkitJson = null;
  try { chartkitJson = JSON.parse(fs.readFileSync(path.join(publicRoot, "chartkit/chartkit.json"), "utf8")); } catch { chartkitJson = null; }
  const skillsDir = path.join(publicRoot, "skills");
  const skillFiles = fs.existsSync(skillsDir)
    ? fs.readdirSync(skillsDir).map((d) => path.join(skillsDir, d, "SKILL.md")).filter((f) => fs.existsSync(f))
    : [];
  publicOk = missing.length === 0
    && specText.includes("specVersion: 1")
    && specText.includes("## 4. 路由规范")
    && runtimeJson?.specVersion === 1
    && runtimeJson?.apiVersion === 1
    && Object.keys(runtimeJson?.ctx || {}).length > 0
    && chartkitJson?.specVersion === 1
    && Array.isArray(chartkitJson?.components) && chartkitJson.components.length >= 6
    && Array.isArray(chartkitJson?.recipeTypes) && chartkitJson.recipeTypes.length >= 20
    && skillFiles.length >= 3;
  if (missing.length) console.error(`  plugin-public missing: ${missing.join(", ")}`);
} catch { /* plugins 目录不是软链 / 不存在 */ }
check(publicOk, "plugin repo · plugin-public/ (spec + guide + skills + runtime + chartkit) is complete");
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const shipped = new Set((pkg.build?.extraResources || []).map((x) => String(x.from || "").replace(/\\/g, "/")));
  const builtinDirs = pluginRecords.filter((p) => String(p.manifest.id).startsWith("ai.cockpit.")).map((p) => `plugins/${path.basename(p.path)}`);
  const missingShip = builtinDirs.filter((rel) => !shipped.has(rel));
  check(missingShip.length === 0, `builtin plugins are bundled via extraResources${missingShip.length ? ` · missing: ${missingShip.join(", ")}` : ""}`);
  const pluginFolders = fs.readdirSync(pluginsRoot, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(pluginsRoot, e.name, "plugin.json")));
  const shippedFolders = new Set((pkg.build?.extraResources || []).map((x) => String(x.from || "")));
  const unshipped = pluginFolders.filter((e) => !e.name.startsWith("cockpit-") && !shippedFolders.has(`plugins/${e.name}`));
  check(true, `community/external plugin folders can still be packed separately: ${unshipped.map((e) => e.name).join(", ") || "—"}`);
} catch (err) {
  check(false, `extraResources packaging check · ${String(err?.message || err)}`);
}
if (publicRoot && fs.existsSync(publicRoot)) {
  const res = spawnSync(process.execPath, [path.join(root, "scripts/export-plugin-public.mjs"), "--check"], { encoding: "utf8" });
  check(res.status === 0, `plugin-public runtime extraction in sync${res.status ? ` · ${(res.stderr || res.stdout || "").trim().slice(0, 300)}` : ""}`);
}

check(checked > 0, "at least one plugin discovered");
console.log(`\nPlugin verification: ${failed ? "FAILED" : "passed"} · ${checked} plugin(s)`);
process.exitCode = failed ? 1 : 0;
