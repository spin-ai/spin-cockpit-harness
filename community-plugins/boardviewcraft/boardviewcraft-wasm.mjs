/**
 * JS wrapper around the Rust WASM kernel (plugins/boardviewcraft/boardviewcraft.wasm).
 * All .brd / .DSN / .SCH.DCN parsing lives in Rust; this only copies bytes into
 * WASM memory and parses the returned JSON.
 */
import fs from "node:fs/promises";

let wasmPromise = null;

async function loadWasm() {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const wasmBytes = await fs.readFile(new URL("./boardviewcraft.wasm", import.meta.url));
      const { instance } = await WebAssembly.instantiate(wasmBytes, {});
      return instance.exports;
    })();
  }
  return wasmPromise;
}

export async function analyzeBoardView(input, { name = "design" } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const e = await loadWasm();
  const dataPtr = e.alloc(bytes.byteLength);
  new Uint8Array(e.memory.buffer, dataPtr, bytes.byteLength).set(bytes);
  const nameBytes = Buffer.from(String(name || "design").slice(0, 200), "utf8");
  const namePtr = e.alloc(nameBytes.length);
  new Uint8Array(e.memory.buffer, namePtr, nameBytes.length).set(nameBytes);
  let outPtr = 0;
  let outLen = 0;
  try {
    outPtr = e.analyze(dataPtr, bytes.byteLength, namePtr, nameBytes.length);
    outLen = e.result_len();
    const json = Buffer.from(new Uint8Array(e.memory.buffer, outPtr, outLen)).toString("utf8");
    const parsed = JSON.parse(json);
    if (parsed?.ok === false) throw new Error(String(parsed.error || "解析失败"));
    const doc = parsed.doc;
    doc.file.parsedAt = Date.now();
    doc.file.bytes = bytes.byteLength;
    doc.file.name = String(name || doc.file.name || "design");
    return doc;
  } finally {
    try { e.free(dataPtr, bytes.byteLength); } catch { /* ignore */ }
    try { e.free(namePtr, nameBytes.length); } catch { /* ignore */ }
    if (outPtr) { try { e.free(outPtr, outLen); } catch { /* ignore */ } }
  }
}
