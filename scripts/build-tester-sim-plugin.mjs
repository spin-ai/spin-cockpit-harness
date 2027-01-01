#!/usr/bin/env node
/** Build the tester-simulation plugin kernel (Rust → WASM).
 *  UI build: `vite build --config plugins/cockpit-tester-simulation/ui-src/vite.config.ts`
 *  (or pass --ui to build both).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = path.join(root, "plugins/cockpit-tester-simulation");
const crate = path.join(pluginDir, "rust");
const wasmOut = path.join(pluginDir, "tester-sim.wasm");

execFileSync("cargo", ["build", "--release", "--target", "wasm32-unknown-unknown"], { cwd: crate, stdio: "inherit" });
const wasm = path.join(crate, "target/wasm32-unknown-unknown/release/cockpit_tester_sim_plugin.wasm");
fs.copyFileSync(wasm, wasmOut);
console.log(`✓ ${path.relative(root, wasmOut)} · ${(fs.statSync(wasmOut).size / 1024).toFixed(1)} KB`);

if (process.argv.includes("--ui")) {
  const vite = path.join(root, "node_modules/.bin", process.platform === "win32" ? "vite.cmd" : "vite");
  execFileSync(vite, ["build", "--config", path.join(pluginDir, "ui-src/vite.config.ts")], { cwd: root, stdio: "inherit" });
}
