#!/usr/bin/env node
/**
 * Build the external BoardViewCraft plugin:
 *   1) cargo build community-plugins/boardviewcraft/rust → boardviewcraft.wasm
 *   2) vite build ui-src → ui/index.html + assets (iframe UI for plugin://)
 *   3) pack a .cockpit-plugin zip into release/boardviewcraft.cockpit-plugin
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = path.join(root, "community-plugins/boardviewcraft");
const crate = path.join(pluginDir, "rust");
const wasmOut = path.join(pluginDir, "boardviewcraft.wasm");

execFileSync("cargo", ["build", "--release", "--target", "wasm32-unknown-unknown"], { cwd: crate, stdio: "inherit" });
const wasm = path.join(crate, "target/wasm32-unknown-unknown/release/cockpit_boardviewcraft_plugin.wasm");
fs.copyFileSync(wasm, wasmOut);
console.log(`✓ ${path.relative(root, wasmOut)} · ${(fs.statSync(wasmOut).size / 1024).toFixed(1)} KB`);

const vite = path.join(root, "node_modules/.bin", process.platform === "win32" ? "vite.cmd" : "vite");
execFileSync(vite, ["build", "--config", path.join(pluginDir, "ui-src/vite.config.ts")], { cwd: root, stdio: "inherit" });

const out = path.join(root, "release/boardviewcraft.cockpit-plugin");
fs.mkdirSync(path.dirname(out), { recursive: true });
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "bvc-plugin-"));
try {
  for (const name of ["plugin.json", "main.mjs", "boardviewcraft-wasm.mjs", "boardviewcraft.wasm", "xlsx-lite.mjs", "review.mjs", "oracle.mjs", "icon.svg", "README.md"]) {
    fs.copyFileSync(path.join(pluginDir, name), path.join(stage, name));
  }
  for (const dir of ["ui", "skills", "extensions", "samples"]) {
    fs.cpSync(path.join(pluginDir, dir), path.join(stage, dir), { recursive: true });
  }
  // 附带 Rust 源码便于审计（不打 target）
  fs.mkdirSync(path.join(stage, "rust/src"), { recursive: true });
  for (const name of ["Cargo.toml", "Cargo.lock"]) {
    fs.copyFileSync(path.join(crate, name), path.join(stage, "rust", name));
  }
  for (const name of fs.readdirSync(path.join(crate, "src"))) {
    fs.copyFileSync(path.join(crate, "src", name), path.join(stage, "rust/src", name));
  }
  const zip = new AdmZip();
  zip.addLocalFolder(stage);
  zip.writeZip(out);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
const buf = fs.readFileSync(out);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
console.log(`✓ ${path.relative(root, out)} · ${buf.length} bytes · sha256 ${sha256}`);
