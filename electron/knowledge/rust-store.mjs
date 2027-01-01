/**
 * 知识库 Rust 后端客户端（sagd kb.* RPC）。
 *
 * Rust 负责资料库元数据：documents 读取 / 文件夹 CRUD / 标签 / 移动 / 批量 / 画廊资产；
 * 解析、embedding、问答与 Wiki 插件仍由 Node 负责。sagd 不可用时调用方回退 Node SQLite。
 */
import { createSagdClient, resolveSagdBinary } from "./rust-client.mjs";

export function createRustKnowledgeStore({ dbFile, binary, spawnImpl, logger = console, requestTimeoutMs } = {}) {
  const resolved = binary ?? resolveSagdBinary();
  let client = null;
  const available = Boolean(resolved);
  const getClient = () => {
    if (!client) {
      client = createSagdClient({ binary: resolved, db: dbFile, spawnImpl, logger, requestTimeoutMs });
    }
    return client;
  };
  const call = async (method, params = {}) => {
    if (!available) throw new Error("sagd binary not found");
    const rpc = getClient();
    await rpc.start();
    return rpc.request(method, params);
  };
  return {
    available,
    binary: resolved,
    dbFile,
    call,
    docsList: (limit = 200) => call("kb.docs.list", { limit }),
    tagsSet: (id, tags) => call("kb.tags.set", { id, tags }),
    foldersList: () => call("kb.folders.list"),
    folderCreate: (path) => call("kb.folder.create", { path }),
    folderRename: (from, to) => call("kb.folder.rename", { from, to }),
    folderDelete: (path) => call("kb.folder.delete", { path }),
    docMove: (id, folderPath) => call("kb.doc.move", { id, folderPath }),
    batchTags: (ids, tags) => call("kb.batch.tags", { ids, tags }),
    batchMove: (ids, folderPath) => call("kb.batch.move", { ids, folderPath }),
    galleryList: (filesDir, limit = 120) => call("kb.gallery.list", { filesDir, limit }),
    async close() { try { await client?.close?.(); } catch { /* ignore */ } client = null; },
  };
}
