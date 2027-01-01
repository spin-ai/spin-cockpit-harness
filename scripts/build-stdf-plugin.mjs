#!/usr/bin/env node
/** Build plugins/cockpit-stdf/rust → plugins/cockpit-stdf/stdf.wasm (wasm32-unknown-unknown). */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const crate = path.join(root, "plugins/cockpit-stdf/rust");
const out = path.join(root, "plugins/cockpit-stdf/stdf.wasm");
execFileSync("cargo", ["build", "--release", "--target", "wasm32-unknown-unknown"], { cwd: crate, stdio: "inherit" });
const wasm = path.join(crate, "target/wasm32-unknown-unknown/release/cockpit_stdf_plugin.wasm");
fs.copyFileSync(wasm, out);
console.log(`✓ ${path.relative(root, out)} · ${(fs.statSync(out).size / 1024).toFixed(1)} KB`);
