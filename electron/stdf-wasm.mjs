/**
 * 主进程里的 Rust STDF WASM 加载器（与插件共用同一个 stdf.wasm）。
 *  - analyzeStdfLight：只拿汇总 + 测试统计（不带逐 DUT 测项 / 趋势点，供 DuckDB 缓存路径）
 *  - streamStdfRows：流式拉取归一化行（TSV 分片）直接灌 DuckDB，支持百万级 PTR 记录
 */
import fs from "node:fs/promises";

const cache = new Map();

async function loadWasm(wasmPath) {
  const file = String(wasmPath || "");
  if (!file) throw new Error("缺少 STDF WASM 路径");
  if (!cache.has(file)) {
    cache.set(file, (async () => {
      const bytes = await fs.readFile(file);
      const { instance } = await WebAssembly.instantiate(bytes, {});
      return instance.exports;
    })());
  }
  return cache.get(file);
}

function putBuffer(e, bytes) {
  const ptr = e.alloc(bytes.byteLength);
  new Uint8Array(e.memory.buffer, ptr, bytes.byteLength).set(bytes);
  return ptr;
}

export async function analyzeStdfLight(input, { name = "", wasmPath } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const e = await loadWasm(wasmPath);
  const dataPtr = putBuffer(e, bytes);
  const nameBytes = Buffer.from(String(name || "sample.stdf").slice(0, 160), "utf8");
  const namePtr = putBuffer(e, nameBytes);
  let outPtr = 0;
  let outLen = 0;
  try {
    outPtr = e.analyze_light(dataPtr, bytes.byteLength, namePtr, nameBytes.length);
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

export async function streamStdfRows(input, { wasmPath, chunkRows = 50_000, onChunk } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const e = await loadWasm(wasmPath);
  const dataPtr = putBuffer(e, bytes);
  try {
    const code = e.rows_open(dataPtr, bytes.byteLength);
    if (code !== 0) throw new Error("STDF 文件为空或过短");
  } finally {
    try { e.free(dataPtr, bytes.byteLength); } catch { /* ignore */ }
  }
  try {
    for (;;) {
      const ptr = e.rows_next(chunkRows);
      const len = e.result_len();
      if (len > 0 && ptr) {
        const chunk = Buffer.from(new Uint8Array(e.memory.buffer, ptr, len)).toString("utf8");
        try { e.free(ptr, len); } catch { /* ignore */ }
        if (chunk) await onChunk?.(chunk);
      }
      if (e.rows_done()) break;
    }
  } finally {
    try { e.rows_close(); } catch { /* ignore */ }
  }
}
