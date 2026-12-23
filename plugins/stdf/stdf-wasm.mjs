/**
 * JS wrapper around the Rust WASM kernel (plugins/stdf/stdf.wasm).
 * All STDF decoding / aggregation lives in Rust (plugins/stdf/rust/src/lib.rs);
 * this file only copies bytes into WASM memory and parses the returned JSON.
 */
import fs from "node:fs/promises";

let wasmPromise = null;

async function loadWasm() {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasmBytes = await fs.readFile(new URL("./stdf.wasm", import.meta.url));
      const { instance } = await WebAssembly.instantiate(wasmBytes, {});
      return instance.exports;
    })();
  }
  return wasmPromise;
}

export async function analyzeStdf(input, { name = "" } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const e = await loadWasm();
  const dataPtr = e.alloc(bytes.byteLength);
  new Uint8Array(e.memory.buffer, dataPtr, bytes.byteLength).set(bytes);
  const nameBytes = Buffer.from(String(name || "sample.stdf").slice(0, 160), "utf8");
  const namePtr = e.alloc(nameBytes.length);
  new Uint8Array(e.memory.buffer, namePtr, nameBytes.length).set(nameBytes);
  let outPtr = 0;
  let outLen = 0;
  try {
    outPtr = e.analyze(dataPtr, bytes.byteLength, namePtr, nameBytes.length);
    outLen = e.result_len();
    const json = Buffer.from(new Uint8Array(e.memory.buffer, outPtr, outLen)).toString("utf8");
    const parsed = JSON.parse(json);
    if (parsed?.ok === false) throw new Error(String(parsed.error || "STDF 解析失败"));
    const analysis = parsed.analysis;
    analysis.file.parsedAt = Date.now();
    analysis.file.bytes = bytes.byteLength;
    analysis.file.name = String(name || analysis.file.name || "sample.stdf");
    return analysis;
  } finally {
    try { e.free(dataPtr, bytes.byteLength); } catch { /* ignore */ }
    try { e.free(namePtr, nameBytes.length); } catch { /* ignore */ }
    if (outPtr) { try { e.free(outPtr, outLen); } catch { /* ignore */ } }
  }
}
