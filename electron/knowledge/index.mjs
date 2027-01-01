/**
 * 知识模块门面：一个 kb.db + 一批方法。
 *
 *   const kb = createKnowledge({ dir, arkKey: () => process.env.ARK_API_KEY });
 *   await kb.ingestFile({ source });
 *   const { answer, citations } = await kb.ask("知识库检索方案怎么定的");
 *
 * 隐私：`embed` 默认关闭（= 只做本地关键词索引，一个字节不出网）。
 * 只有用户显式打开「云端向量索引」后，正文分块与查询串才会发往 Ark embedding。
 * `embed` / `arkKey` 都接受函数，便于设置页开关即时生效（不用重建 store）。
 *
 * 约定：正文/原文件是事实源，kb.db 可删（删了重新 ingest 即可）。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openKnowledgeDb, stats, unpackVector, packVector } from "./db.mjs";
import { bigramText } from "./bigram.mjs";
import { pageImage } from "./pageimage.mjs";
import { ingestFile, ingestText, removeDocument, markStale, hashFile } from "./ingest.mjs";
import { search as runSearch } from "./search.mjs";
import { embed as arkEmbed, chat as arkChat, resolveArkKey, probe as arkProbe, MODELS } from "./ark.mjs";
import { createEngineConfigStore } from "./engines/config.mjs";
import { createEngineRegistry } from "./engines/registry.mjs";
import { compareResults, createRustRetriever, createShadowLog, resolveSagConfig } from "./sag2.mjs";
import { createHostDecisionHandler } from "./decision.mjs";
import { createDivinaDecisionHandler } from "./divina.mjs";
import { createRustKnowledgeStore } from "./rust-store.mjs";

const ANSWER_SYSTEM = `你是资料检索助手。只能根据给出的候选片段回答，不允许使用片段之外的知识。
规则：
1. 每条结论后标注来源编号，格式如 [1] 或 [2][5]；
2. 片段里没有依据时，直接回答「材料里没有找到相关内容」，不要猜测、不要补全；
3. 不要输出片段原文的整段抄写，只做归纳；
4. 使用与提问相同的语言作答。`;

export function createKnowledge({
  dir, arkKey, embed = false, logger = console,
  // Electron 主进程传入 safeStorage 适配器；自检脚本不传则退化为明文
  engineSeal, engineOpen, engineFetchImpl, engineConfig,
  // 检索引擎：默认 node（零回归）；rust 需要 resources/bin 下的 sagd，失败自动回退
  engine, sag, sagdBin, sagSpawn, sagShadowFile, rustKb: injectedRustKb,
  // 远程决策回调：provider=host/divina* 时 sagd 会发 decision.evaluate 过来；
  // host 接 Ark listwise（密钥与出网开关都在 Node），divina 接本地 Jev 兼容服务
  decisionChat, decisionModel, decisionDivinaFetch, decisionDivinaTimeoutMs,
  // 向量补齐：测试注入假 embedding；生产留空走 Ark
  embedImpl,
  // 视觉解析兜底（如 zhulong 插件 / 自部署解析服务）：({ base64, mime, scene, file, page }) => { markdown, ... } | null
  visualParse,
} = {}) {
  const root = dir || path.join(process.cwd(), ".knowledge");
  fs.mkdirSync(root, { recursive: true });
  const dbFile = path.join(root, "kb.db");
  const db = openKnowledgeDb(dbFile);
  const rustKb = injectedRustKb || createRustKnowledgeStore({ dbFile, binary: sagdBin, spawnImpl: sagSpawn, logger });
  // engine / sag 允许传函数：设置页改完即时生效，不用重建 store
  const sagConfigOf = () => resolveSagConfig({ engine, sag });
  let rustRetriever = null;
  const initialSag = sagConfigOf();
  const shadowLog = initialSag.shadow
    ? createShadowLog({ file: sagShadowFile ?? path.join(root, "sag-shadow.jsonl"), logger })
    : null;
  const getRust = () => {
    if (!rustRetriever) {
      // 回调按当前 provider 动态分发：设置页切 host / divina 后不用重建 sidecar。
      // sagd 只在 provider 是 host/divina* 时才会发回调，因此注册它不会误发候选。
      const arkHandler = createHostDecisionHandler({
        chat: decisionChat || arkChat,
        key: keyOf,
        model: decisionModel || MODELS.fast,
        logger,
      });
      const divinaHandler = createDivinaDecisionHandler({
        url: () => sagConfigOf().divinaUrl,
        model: () => sagConfigOf().divinaModel || "divina",
        fetchImpl: decisionDivinaFetch || globalThis.fetch,
        timeoutMs: decisionDivinaTimeoutMs,
        logger,
      });
      const onDecisionCall = (method, params) =>
        sagConfigOf().provider === "divina" || sagConfigOf().provider === "divina-uncalibrated"
          ? divinaHandler(method, params)
          : arkHandler(method, params);
      rustRetriever = createRustRetriever({
        root,
        sourceDbFile: path.join(root, "kb.db"),
        binary: sagdBin,
        spawnImpl: sagSpawn,
        onDecisionCall,
        logger,
        // 向量补齐：只有开了云向量且 key 可用时才传，重建后由 Node 补 Wiki 页面 chunk 的向量
        embed: embedImpl
          ? (texts) => embedImpl(texts)
          : canEmbed()
            ? (texts) => arkEmbed(texts, { key: keyOf(), model: MODELS.embed })
            : undefined,
        // 传函数：设置页改了策略 / provider 后，下次 ensureIndex 自动重配，不用重启 sidecar
        sag: () => {
          const live = sagConfigOf();
          return {
            strategy: live.strategy === "hybrid" ? "hybrid" : live.strategy,
            provider: live.provider,
            remote: live.remote,
            divinaUrl: live.divinaUrl,
            divinaModel: live.divinaModel,
            budget: live.budget,
            tau: live.tau,
            calibration: live.calibration,
            cascadeLow: live.cascadeLow,
            cascadeHigh: live.cascadeHigh,
            expansion: live.expansion,
            limit: live.limit,
            trace: live.trace,
          };
        },
      });
    }
    return rustRetriever;
  };
  const indexStats = () => {
    const now = stats(db);
    return { sourceChunks: now.chunks, sourceVectors: now.vectors };
  };
  /**
   * 启动预热（可选）：首次查询前把 sagd 与 kb2.db 准备好，避免第一条查询多付
   * ~4ms 冷启动 + ~300ms 全量重建。失败只记日志，不影响任何检索路径。
   */
  const warmUp = async () => {
    try {
      const current = sagConfigOf();
      if (current.engine !== "rust") return { ok: false, reason: "engine=node" };
      const info = await getRust().ensureIndex({ ...indexStats() });
      return { ok: true, rebuilt: Boolean(info?.rebuilt), binary: getRust().binary };
    } catch (error) {
      logger?.warn?.(`[knowledge] sagd 预热失败：${error.code || "error"} ${error.message}`);
      return { ok: false, reason: error.code || "error", message: error.message };
    }
  };
  /** 影子运行：只记指标与 chunk id，不记问题正文（默认落 userData/knowledge/sag-shadow.jsonl）。 */
  function recordShadow(query, nodeResult, rustResult, elapsed) {
    if (!shadowLog) return;
    shadowLog.record({
      at: new Date().toISOString(),
      queryHash: crypto.hash("sha256", String(query || "")).slice(0, 16),
      nodeMs: Number(elapsed.nodeMs.toFixed(2)),
      rustMs: Number(elapsed.rustMs.toFixed(2)),
      strategy: sagConfigOf().strategy,
      ...compareResults(nodeResult, rustResult, sagConfigOf().limit),
    });
  }
  const filesDir = path.join(root, "files");
  fs.mkdirSync(filesDir, { recursive: true });
  const embedOn = () => (typeof embed === "function" ? Boolean(embed()) : Boolean(embed));
  /** 每次都重新解析：设置里改了 ARK_API_KEY 或开关，不用重启进程 */
  const keyOf = () => resolveArkKey(typeof arkKey === "function" ? arkKey() : arkKey);
  const engineConfigStore = createEngineConfigStore({
    file: path.join(root, "engines.json"),
    seal: engineSeal,
    open: engineOpen,
    logger,
  });
  if (engineConfig) engineConfigStore.save(engineConfig);
  let registry = createEngineRegistry({
    configStore: engineConfigStore,
    logger,
    fetchImpl: engineFetchImpl,
  });
  const parseDocument = (file, { engine } = {}) => registry.parse({ file, engine });

  const canEmbed = () => Boolean(embedOn() && keyOf());

  /**
   * P4：资料摄入后镜像到 Rust 索引（documents + chunks + 向量）。
   * Node 依然是唯一写者；镜像失败只记日志，不把摄入结果判成失败。
   */
  async function mirrorDocument(docId, { vectors } = {}) {
    if (!docId || sagConfigOf().engine !== "rust") return null;
    const doc = db
      .prepare(
        `SELECT id, kb, uri, title, kind, mime, parser, engine, file_hash, pages_total, status,
                index_mode, error_code, error_text, created_at, indexed_at, deleted_at
         FROM documents WHERE id = ?`
      )
      .get(String(docId));
    if (!doc) return null;
    const chunks = db
      .prepare(
        "SELECT page_no, heading, char_start, char_end, text FROM chunks WHERE doc_id = ? ORDER BY id"
      )
      .all(String(docId));
    let chunkVectors = vectors;
    if (!chunkVectors) {
      const rows = db
        .prepare("SELECT v.vec FROM chunk_vec v JOIN chunks c ON c.id = v.chunk_id WHERE c.doc_id = ? ORDER BY c.id")
        .all(String(docId));
      chunkVectors = rows.map((row) => Array.from(unpackVector(row.vec)));
    }
    try {
      return await getRust().upsertDocument({ document: doc, chunks, vectors: chunkVectors });
    } catch (error) {
      logger?.warn?.(`[knowledge] 资料镜像失败：${error.code || "error"} ${error.message}`);
      return { ok: false, reason: error.code || "error", message: error.message };
    }
  }

  async function queryVector(queryText) {
    if (!canEmbed()) return null;
    const { vectors } = await arkEmbed([queryText], { key: keyOf() });
    return vectors[0] || null;
  }

  /**
   * @param {string} query
   * @param {{ limit?: number, kb?: string, mode?: "hybrid"|"fts" }} [opts]
   */
  async function search(query, opts = {}) {
    const docIds = Array.isArray(opts.docIds) ? opts.docIds.filter(Boolean) : null;
    let queryVec = null;
    let degraded = null;
    if ((opts.mode || "hybrid") !== "fts") {
      try {
        queryVec = await queryVector(query);
        // 区分两种降级：没开云向量 vs 开了但缺 key —— UI 文案不同
        if (!queryVec) degraded = embedOn() ? "no-key" : "fts-only";
      } catch (e) {
        degraded = e.code || "embed-failed";
        logger?.warn?.(`[knowledge] query embedding 失败：${e.message}`);
      }
    }

    // 测试 / 评测可以显式给查询向量（跳过 embedding 调用）
    if (Array.isArray(opts.queryVecOverride) && opts.queryVecOverride.length) {
      queryVec = Float32Array.from(opts.queryVecOverride);
      degraded = null;
    }
    const searchOpts = { ...opts, docIds, queryVec, mode: queryVec ? "hybrid" : "fts" };
    const runNode = () => runSearch(db, query, searchOpts);

    const current = sagConfigOf();
    if (current.engine === "rust") {
      const started = Date.now();
      try {
        const rust = await getRust().search(query, {
          ...searchOpts,
          limit: opts.limit ?? current.limit,
          strategy: current.strategy,
          ...indexStats(),
        });
        const rustMs = Date.now() - started;
        if (shadowLog) {
          const nodeStarted = Date.now();
          const node = runNode();
          recordShadow(query, node, rust, { nodeMs: Date.now() - nodeStarted, rustMs });
        }
        return { ...rust, degraded: rust.degraded || degraded, engine: "rust" };
      } catch (error) {
        logger?.warn?.(`[knowledge] Rust 检索不可用，回退 Node：${error.code || "error"} ${error.message}`);
        const fallback = runNode();
        return {
          ...fallback,
          degraded: fallback.degraded || `rust-${error.code || "error"}`,
          engine: "node",
          rustError: { code: error.code || "error", message: error.message },
        };
      }
    }

    const res = runNode();
    if (shadowLog) {
      try {
        const started = Date.now();
        const rust = await getRust().search(query, {
          ...searchOpts,
          limit: opts.limit ?? current.limit,
          strategy: current.strategy,
          ...indexStats(),
        });
        recordShadow(query, res, rust, { nodeMs: 0, rustMs: Date.now() - started });
      } catch (error) {
        logger?.warn?.(`[knowledge] 影子运行失败：${error.code || "error"} ${error.message}`);
      }
    }
    return { ...res, degraded: res.degraded || degraded, engine: "node" };
  }

  /**
   * 带引用的问答。候选片段是唯一事实来源。
   * @param {string} question
   * @param {{ limit?: number, kb?: string, model?: string }} [opts]
   */
  async function ask(question, { limit = 6, kb, model = MODELS.fast, docIds, extra = [], includeDocs = true, sourceTypes } = {}) {
    const { hits, degraded } = includeDocs
      ? await search(question, { limit, kb, docIds, sourceTypes })
      : { hits: [], degraded: null };
    // 页面候选（wiki 侧）与资料候选共用同一个编号空间：答案里可以同时引用两边。
    // v5 起同一个 SAG2 检索可以同时返回 doc / page / source，按 source_type 回填 kind。
    const pages = extra.slice(0, 4).map((e) => ({
      kind: "page",
      page_id: e.id,
      doc_id: null, chunk_id: null, page_no: null,
      heading: e.title,
      text: String(e.text || "").slice(0, 1200),
      score: 0, source: "page",
    }));
    const candidates = [
      ...pages,
      ...hits.map((h) => ({
        ...h,
        kind: h.source_type === "page" ? "page" : h.source_type === "source" ? "source" : "doc",
        page_id: h.source_type === "page" ? (h.source_id || null) : null,
      })),
    ];
    if (!candidates.length) {
      return { answer: "材料里没有找到相关内容。", citations: [], hits: [], found: false, degraded };
    }
    const context = candidates
      .map((h, i) => `[${i + 1}] ${h.heading ? `（${h.heading}）` : ""}\n${h.text}`)
      .join("\n\n");
    if (!keyOf()) {
      return { answer: "缺少 Ark API key，无法生成回答。", citations: [], hits: candidates, found: false, degraded: "no-key" };
    }
    const res = await arkChat(
      [
        { role: "system", content: ANSWER_SYSTEM },
        { role: "user", content: `候选片段：\n${context}\n\n问题：${question}` },
      ],
      { key: keyOf(), model, maxTokens: 800 }
    );
    const used = new Set();
    for (const m of res.text.matchAll(/\[(\d+)\]/g)) {
      const n = Number(m[1]);
      if (n >= 1 && n <= candidates.length) used.add(n);
    }
    const citations = [...used].sort((a, b) => a - b).map((n) => {
      const h = candidates[n - 1];
      return {
        ref: n,
        kind: h.kind,
        page_id: h.page_id ?? null,
        title: h.kind === "page"
          ? h.heading
          : (h.title || (db.prepare("SELECT title FROM documents WHERE id=?").get(h.doc_id)?.title ?? "")),
        doc_id: h.doc_id,
        chunk_id: h.chunk_id,
        page_no: h.page_no,
        heading: h.heading,
        quote: String(h.text || "").slice(0, 200),
        locator: h.kind === "page" ? "页面" : h.kind === "source" ? "资料原文" : `p${h.page_no ?? 1}`,
      };
    });
    return {
      answer: res.text,
      citations,
      hits: candidates,
      found: citations.length > 0,
      degraded,
      usage: res.usage,
      model: res.model,
    };
  }

  /** 文档解析预览：按页给出片段；缺口页标 warn（多是纯图/扫描件未识别） */
  function preview(docId, { maxChars = 4000 } = {}) {
    const doc = db.prepare("SELECT id, title, uri, kind, parser, engine, index_mode, pages_total, status, indexed_at, error_text FROM documents WHERE id = ?").get(docId);
    if (!doc) return null;
    const rows = db.prepare("SELECT page_no, heading, text FROM chunks WHERE doc_id = ? ORDER BY COALESCE(page_no,0), COALESCE(char_start,0)").all(docId);
    const byPage = new Map();
    for (const r of rows) {
      const page = Number(r.page_no || 1);
      if (!byPage.has(page)) byPage.set(page, { page_no: page, heading: r.heading || "", text: "" });
      const slot = byPage.get(page);
      if (r.heading && !slot.heading) slot.heading = r.heading;
      slot.text = `${slot.text}${slot.text ? "\n" : ""}${r.text || ""}`.slice(0, maxChars);
    }
    const total = Math.max(Number(doc.pages_total) || 0, ...byPage.keys(), 1);
    const pages = [];
    for (let i = 1; i <= total; i += 1) {
      const hit = byPage.get(i);
      pages.push(hit
        ? { page_no: i, heading: hit.heading, text: hit.text, warn: !hit.text.trim() }
        : { page_no: i, heading: "", text: "", warn: true });
    }
    return { doc, pages, chunks: rows.length };
  }

  /**
   * 记录一条「页面 → 资料」引用快照：删除文档后仍可追溯引用了哪一页/哪一段。
   * @returns {{ok: boolean, id: string}}
   */
  function cite({ pageId, docId, chunkId = null, pageNo = null, quote = "", locator = "" } = {}) {
    if (!pageId || !docId) throw new Error("缺少 pageId 或 docId");
    const id = `cite_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    db.prepare(
      `INSERT INTO citations(id, from_kind, from_id, to_kind, to_id, doc_id, page_no, chunk_id, quote, locator, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, "page", String(pageId), "doc", String(docId), String(docId), pageNo, chunkId, String(quote || "").slice(0, 1000), String(locator || ""), Date.now());
    return { ok: true, id };
  }

  /** 某份资料被哪些页面引用过（删除资料时用来精确标 stale）。 */
  function citationsOfDoc(docId) {
    return db.prepare("SELECT from_id AS pageId, page_no AS pageNo, locator FROM citations WHERE to_kind='doc' AND to_id=?").all(String(docId || ""));
  }

  /**
   * 页图（引用点开看原页）。结果落盘缓存，二次打开不再渲染。
   * @returns {Promise<{dataUrl: string, cached: boolean, bytes: number, width: number, height: number} | null>}
   */
  /**
   * 块级 sidecar：解析器（如视觉解析插件）把 bbox 写成 files/<doc_id>/blocks.json。
   * Reader 契约仍是 Page[]{page_no, markdown}，块信息只旁挂，不进 markdown、不进向量。
   */
  function blocksPathOf(docId) {
    return path.join(filesDir, String(docId || "unknown"), "blocks.json");
  }

  async function saveDocumentBlocks(docId, payload) {
    if (!docId) throw new Error("saveBlocks 需要 docId");
    const file = blocksPathOf(docId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(payload || {}, null, 2));
    return { docId: String(docId), file };
  }

  function documentBlocks(docId) {
    try { return JSON.parse(fs.readFileSync(blocksPathOf(docId), "utf8")); } catch { return null; }
  }

  async function pageImageOf(docId, pageNo = 1, { scale = 1.6 } = {}) {
    const doc = db.prepare("SELECT id, uri, kind FROM documents WHERE id = ?").get(String(docId || ""));
    if (!doc?.uri) return null;
    const dir = path.join(root, "files", doc.id);
    const cacheFile = path.join(dir, `p${Math.max(1, Number(pageNo) || 1)}.png`);
    if (fs.existsSync(cacheFile)) {
      const buf = fs.readFileSync(cacheFile);
      return { dataUrl: `data:image/png;base64,${buf.toString("base64")}`, cached: true, bytes: buf.length, width: 0, height: 0 };
    }
    const img = await pageImage(doc.uri, pageNo, { scale });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(cacheFile, img.buffer);
    return {
      dataUrl: `data:${img.mime || "image/png"};base64,${img.buffer.toString("base64")}`,
      cached: false,
      bytes: img.buffer.length,
      width: img.width,
      height: img.height,
    };
  }

  /* ---------- 多知识库 ---------- */
  const normKb = (value) => String(value || "default").trim() || "default";
  const parseStrategy = (raw) => {
    try {
      const v = JSON.parse(String(raw || "{}"));
      return {
        vectorEnabled: v.vectorEnabled !== false,
        keywordEnabled: v.keywordEnabled !== false,
        wikiEnabled: v.wikiEnabled !== false,
      };
    } catch {
      return { vectorEnabled: true, keywordEnabled: true, wikiEnabled: true };
    }
  };
  function kbView(row, count = 0) {
    return {
      id: row.id,
      name: row.name || "未命名知识库",
      description: row.description || "",
      type: row.type === "faq" ? "faq" : "document",
      indexing_strategy: parseStrategy(row.indexing_strategy),
      is_pinned: Boolean(row.is_pinned),
      knowledge_count: Number(count || 0),
      created_at: row.created_at || 0,
      updated_at: row.updated_at || 0,
    };
  }
  function listKnowledgeBasesNode() {
    const rows = db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM documents d WHERE d.kb = b.id AND d.deleted_at IS NULL) AS cnt
      FROM knowledge_bases b ORDER BY b.is_pinned DESC, COALESCE(b.updated_at, b.created_at, 0) DESC, b.rowid ASC`).all();
    return rows.map((row) => kbView(row, row.cnt));
  }
  function ensureKbRow(kbId) {
    const id = normKb(kbId);
    const row = db.prepare("SELECT * FROM knowledge_bases WHERE id = ?").get(id);
    if (row) return row;
    const now = Date.now();
    db.prepare(`INSERT OR IGNORE INTO knowledge_bases
      (id, name, description, type, indexing_strategy, is_pinned, created_at, updated_at)
      VALUES(?, ?, '', 'document', ?, 0, ?, ?)`)
      .run(id, id === "default" ? "默认知识库" : id, JSON.stringify({ vectorEnabled: true, keywordEnabled: true, wikiEnabled: true }), now, now);
    return db.prepare("SELECT * FROM knowledge_bases WHERE id = ?").get(id);
  }
  function createKnowledgeBaseNode({ name, description = "", type = "document", indexingStrategy } = {}) {
    const cleanName = String(name || "").trim().slice(0, 80);
    if (!cleanName) throw new Error("知识库名称不能为空");
    const id = `kb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const now = Date.now();
    const strategy = indexingStrategy && typeof indexingStrategy === "object" ? {
      vectorEnabled: indexingStrategy.vectorEnabled !== false,
      keywordEnabled: indexingStrategy.keywordEnabled !== false,
      wikiEnabled: indexingStrategy.wikiEnabled !== false,
    } : { vectorEnabled: true, keywordEnabled: true, wikiEnabled: true };
    db.prepare(`INSERT INTO knowledge_bases
      (id, name, description, type, indexing_strategy, is_pinned, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, 0, ?, ?)`)
      .run(id, cleanName, String(description || "").slice(0, 500), type === "faq" ? "faq" : "document", JSON.stringify(strategy), now, now);
    return kbView(db.prepare("SELECT * FROM knowledge_bases WHERE id = ?").get(id), 0);
  }
  function updateKnowledgeBaseNode({ id, name, description, indexingStrategy, is_pinned } = {}) {
    const kbId = normKb(id);
    const row = ensureKbRow(kbId);
    const nextName = name == null ? row.name : String(name).trim().slice(0, 80);
    if (!nextName) throw new Error("知识库名称不能为空");
    const prevStrategy = parseStrategy(row.indexing_strategy);
    const nextStrategy = indexingStrategy && typeof indexingStrategy === "object" ? {
      vectorEnabled: indexingStrategy.vectorEnabled !== false,
      keywordEnabled: indexingStrategy.keywordEnabled !== false,
      wikiEnabled: indexingStrategy.wikiEnabled !== false,
    } : prevStrategy;
    db.prepare(`UPDATE knowledge_bases SET name = ?, description = ?, indexing_strategy = ?, is_pinned = ?, updated_at = ? WHERE id = ?`)
      .run(nextName,
        description == null ? row.description || "" : String(description).slice(0, 500),
        JSON.stringify(nextStrategy),
        is_pinned == null ? row.is_pinned || 0 : (is_pinned ? 1 : 0),
        Date.now(), kbId);
    const cnt = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE kb = ? AND deleted_at IS NULL").get(kbId)?.n || 0;
    return kbView(db.prepare("SELECT * FROM knowledge_bases WHERE id = ?").get(kbId), cnt);
  }
  async function deleteKnowledgeBaseNode({ id } = {}) {
    const kbId = normKb(id);
    if (kbId === "default") throw new Error("默认知识库不能删除");
    const docs = db.prepare("SELECT id FROM documents WHERE kb = ? AND deleted_at IS NULL").all(kbId);
    const now = Date.now();
    for (const doc of docs) {
      db.prepare("UPDATE documents SET status = 'deleted', deleted_at = ? WHERE id = ?").run(now, doc.id);
      try { db.prepare("DELETE FROM chunks WHERE doc_id = ?").run(doc.id); } catch { /* ignore */ }
    }
    db.prepare("DELETE FROM kb_folders WHERE kb = ?").run(kbId);
    db.prepare("DELETE FROM knowledge_bases WHERE id = ?").run(kbId);
    return { ok: true, id: kbId, deletedDocs: docs.length };
  }
  function duplicateKnowledgeBaseNode({ id } = {}) {
    const src = ensureKbRow(id);
    const copy = createKnowledgeBaseNode({
      name: `${src.name} 副本`,
      description: src.description || "",
      type: src.type === "faq" ? "faq" : "document",
      indexingStrategy: parseStrategy(src.indexing_strategy),
    });
    return copy;
  }
  function moveDocumentToKbNode({ docId, kb: targetKb } = {}) {
    const id = String(docId || "");
    const kbId = normKb(targetKb);
    ensureKbRow(kbId);
    const doc = db.prepare("SELECT id, kb FROM documents WHERE id = ? AND deleted_at IS NULL").get(id);
    if (!doc) throw new Error("文档不存在");
    db.prepare("UPDATE documents SET kb = ?, folder_path = '' WHERE id = ?").run(kbId, id);
    return { ok: true, docId: id, kb: kbId };
  }

  /** 文档文件夹：按知识库隔离的目录树，可新建 / 重命名 / 移动文档 / 删除。 */
  const normFolder = (value) => String(value || "").trim().replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/").slice(0, 240);
  function listFoldersNode({ kb = "default" } = {}) {
    const kbId = normKb(kb);
    const rows = db.prepare("SELECT path, created_at FROM kb_folders WHERE kb = ? ORDER BY path").all(kbId);
    const counts = db.prepare("SELECT COALESCE(folder_path, '') AS path, COUNT(*) AS n FROM documents WHERE deleted_at IS NULL AND kb = ? GROUP BY COALESCE(folder_path, '')").all(kbId);
    const countMap = new Map(counts.map((r) => [r.path, r.n]));
    return rows.map((row) => ({ path: row.path, name: row.path.split("/").pop() || row.path, created_at: row.created_at, count: countMap.get(row.path) || 0 }));
  }
  function createFolderNode({ path: folder, kb = "default" } = {}) {
    const kbId = normKb(kb);
    ensureKbRow(kbId);
    const target = normFolder(folder);
    if (!target) throw new Error("文件夹名不能为空");
    const parts = target.split("/");
    if (parts.some((part) => part === ".." || part === ".")) throw new Error("文件夹路径不合法");
    const now = Date.now();
    const insert = db.prepare("INSERT OR IGNORE INTO kb_folders(kb, path, created_at) VALUES(?, ?, ?)");
    let acc = "";
    for (const part of parts) { acc = acc ? `${acc}/${part}` : part; insert.run(kbId, acc, now); }
    return { ok: true, path: target, folders: listFoldersNode({ kb: kbId }) };
  }
  function renameFolderNode({ from, to, kb = "default" } = {}) {
    const kbId = normKb(kb);
    const src = normFolder(from); const dst = normFolder(to);
    if (!src || !dst) throw new Error("文件夹路径不能为空");
    if (dst === src) return { ok: true, folders: listFoldersNode({ kb: kbId }) };
    const rows = db.prepare("SELECT path FROM kb_folders WHERE kb = ? AND (path = ? OR path LIKE ?)").all(kbId, src, `${src}/%`);
    if (!rows.length) throw new Error("文件夹不存在");
    const now = Date.now();
    try {
      db.exec("BEGIN");
      db.prepare("DELETE FROM kb_folders WHERE kb = ? AND (path = ? OR path LIKE ?)").run(kbId, src, `${src}/%`);
      const insert = db.prepare("INSERT OR IGNORE INTO kb_folders(kb, path, created_at) VALUES(?, ?, ?)");
      let acc = "";
      for (const part of dst.split("/")) { acc = acc ? `${acc}/${part}` : part; insert.run(kbId, acc, now); }
      for (const row of rows) {
        const next = dst + row.path.slice(src.length);
        insert.run(kbId, next, now);
        db.prepare("UPDATE documents SET folder_path = ? WHERE kb = ? AND folder_path = ?").run(next, kbId, row.path);
      }
      db.exec("COMMIT");
    } catch (err) { try { db.exec("ROLLBACK"); } catch { /* ignore */ } throw err; }
    return { ok: true, from: src, to: dst, folders: listFoldersNode({ kb: kbId }) };
  }
  function deleteFolderNode({ path: folder, kb = "default" } = {}) {
    const kbId = normKb(kb);
    const target = normFolder(folder);
    if (!target) throw new Error("文件夹路径不能为空");
    const parent = target.includes("/") ? target.split("/").slice(0, -1).join("/") : "";
    db.exec("BEGIN");
    try {
      const rows = db.prepare("SELECT path FROM kb_folders WHERE kb = ? AND (path = ? OR path LIKE ?)").all(kbId, target, `${target}/%`);
      db.prepare("DELETE FROM kb_folders WHERE kb = ? AND (path = ? OR path LIKE ?)").run(kbId, target, `${target}/%`);
      for (const row of rows) {
        const next = parent ? parent + row.path.slice(target.length) : row.path.slice(target.length + 1);
        if (next) db.prepare("INSERT OR IGNORE INTO kb_folders(kb, path, created_at) VALUES(?, ?, ?)").run(kbId, next, Date.now());
        db.prepare("UPDATE documents SET folder_path = ? WHERE kb = ? AND folder_path = ?").run(next, kbId, row.path);
      }
      db.exec("COMMIT");
    } catch (err) { try { db.exec("ROLLBACK"); } catch { /* ignore */ } throw err; }
    return { ok: true, folders: listFoldersNode({ kb: kbId }) };
  }
  function moveDocumentToFolderNode({ docId, folderPath, kb } = {}) {
    const id = String(docId || ""); const target = normFolder(folderPath);
    const doc = db.prepare("SELECT id, kb FROM documents WHERE id = ? AND deleted_at IS NULL").get(id);
    if (!doc) throw new Error("文档不存在");
    const kbId = kb ? normKb(kb) : (doc.kb || "default");
    if (target && !db.prepare("SELECT 1 FROM kb_folders WHERE kb = ? AND path = ?").get(kbId, target)) throw new Error("目标文件夹不存在");
    db.prepare("UPDATE documents SET folder_path = ? WHERE id = ?").run(target, id);
    return { ok: true, docId: id, folder_path: target };
  }
  function renameDocumentTitle({ docId, title } = {}) { return renameDocument({ docId, title }); }

  /** 画廊：列出知识库文档里的图片资产（原生图片文档 + 已缓存的页图 + 必要时渲染 PDF 首页） */
  async function listGalleryNode({ limit = 120, renderFirst = true, kb } = {}) {
    const max = Math.max(1, Math.min(500, Number(limit) || 120));
    const kbId = kb ? normKb(kb) : "";
    const docs = kbId
      ? db.prepare(
          `SELECT id, uri, title, status, parser, engine, pages_total, indexed_at, created_at
             FROM documents WHERE deleted_at IS NULL AND kb = ?
            ORDER BY COALESCE(created_at, indexed_at, 0) DESC, rowid DESC`
        ).all(kbId)
      : db.prepare(
          `SELECT id, uri, title, status, parser, engine, pages_total, indexed_at, created_at
             FROM documents WHERE deleted_at IS NULL
            ORDER BY COALESCE(created_at, indexed_at, 0) DESC, rowid DESC`
        ).all();
    const extOf = (file) => path.extname(String(file || "")).toLowerCase();
    const mimeOf = (ext) => ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff" })[ext] || "image/png";
    const chunkRows = db.prepare("SELECT doc_id, page_no, text FROM chunks ORDER BY COALESCE(page_no,0), COALESCE(char_start,0)").all();
    const pageText = new Map();
    const docText = new Map();
    for (const row of chunkRows) {
      const text = String(row.text || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const key = `${row.doc_id}:${Number(row.page_no || 1)}`;
      if (!pageText.has(key)) pageText.set(key, []);
      pageText.get(key).push(text);
      if (!docText.has(row.doc_id)) docText.set(row.doc_id, []);
      docText.get(row.doc_id).push(text);
    }
    const snippetOf = (docId, page) => {
      const text = (pageText.get(`${docId}:${page}`) || docText.get(docId) || []).join(" ").slice(0, 400);
      return text;
    };
    const items = [];
    let renderedPdf = 0;
    for (const doc of docs) {
      if (items.length >= max) break;
      const ext = extOf(doc.uri);
      if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"].includes(ext) && doc.uri && fs.existsSync(doc.uri)) {
        const buf = fs.readFileSync(doc.uri);
        items.push({
          id: `doc:${doc.id}:0`, docId: doc.id, docTitle: doc.title, page: 1, kind: "image",
          title: doc.title, dataUrl: `data:${mimeOf(ext)};base64,${buf.toString("base64")}`, bytes: buf.length,
          caption: doc.title, text: snippetOf(doc.id, 1),
          indexedAt: doc.indexed_at || doc.created_at || 0,
        });
        continue;
      }
      const dir = path.join(filesDir, String(doc.id));
      let cached = [];
      if (fs.existsSync(dir)) {
        cached = fs.readdirSync(dir).filter((name) => /^p\d+\.png$/i.test(name))
          .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0));
      }
      if (!cached.length && renderFirst && ext === ".pdf" && renderedPdf < 12) {
        renderedPdf += 1;
        try { await pageImageOf(doc.id, 1, { scale: 1.2 }); } catch { /* 渲染失败就跳过这一份 */ }
        if (fs.existsSync(dir)) cached = fs.readdirSync(dir).filter((name) => /^p\d+\.png$/i.test(name)).sort();
      }
      for (const name of cached) {
        if (items.length >= max) break;
        const buf = fs.readFileSync(path.join(dir, name));
        const page = Number(name.match(/\d+/)?.[0] || 1);
        items.push({
          id: `doc:${doc.id}:${page}`, docId: doc.id, docTitle: doc.title, page, kind: "page",
          title: `${doc.title} · p${page}`, dataUrl: `data:image/png;base64,${buf.toString("base64")}`, bytes: buf.length,
          caption: `${doc.title} · p${page}`, text: snippetOf(doc.id, page),
          indexedAt: doc.indexed_at || doc.created_at || 0,
        });
      }
    }
    return { items, total: items.length, docCount: docs.length };
  }

  async function listGallery({ limit = 120, renderFirst = true, kb } = {}) {
    if (rustKb.available && !kb) {
      try {
        if (renderFirst) {
          const docsForRender = db.prepare("SELECT id, uri FROM documents WHERE deleted_at IS NULL").all();
          let rendered = 0;
          for (const doc of docsForRender) {
            if (rendered >= 12) break;
            const ext = path.extname(String(doc.uri || "")).toLowerCase();
            if (ext !== ".pdf") continue;
            const dir = path.join(filesDir, String(doc.id));
            const has = fs.existsSync(dir) && fs.readdirSync(dir).some((n) => /^p\d+\.png$/i.test(n));
            if (has) continue;
            rendered += 1;
            try { await pageImageOf(doc.id, 1, { scale: 1.2 }); } catch { /* skip */ }
          }
        }
        const res = await rustKb.galleryList(filesDir, limit);
        return { items: Array.isArray(res?.items) ? res.items : [], total: Number(res?.total) || 0, docCount: db.prepare("SELECT COUNT(*) AS n FROM documents WHERE deleted_at IS NULL").get()?.n || 0 };
      } catch (err) {
        logger?.warn?.(`[knowledge] Rust gallery fallback: ${String(err?.message || err)}`);
      }
    }
    return listGalleryNode({ limit, renderFirst, kb });
  }

  /** 片段列表：按页 / 偏移排序，给预览与「分块编辑」用 */
  function listChunks(docId) {
    const id = String(docId || "");
    const doc = db.prepare("SELECT id, title, status FROM documents WHERE id = ? AND deleted_at IS NULL").get(id);
    if (!doc) return null;
    const chunks = db.prepare(
      "SELECT id, page_no, heading, char_start, char_end, text, edited FROM chunks WHERE doc_id = ? ORDER BY COALESCE(page_no,0), COALESCE(char_start,0), id"
    ).all(id);
    return { docId: id, title: doc.title || "", chunks };
  }

  /** 把当前片段内容留进历史（手改 / 恢复前都调用） */
  function recordChunkHistory(chunk, reason = "edit") {
    db.prepare(
      "INSERT INTO chunk_history(doc_id, chunk_id, page_no, heading, text, reason, created_at) VALUES(?,?,?,?,?,?,?)"
    ).run(chunk.doc_id, chunk.id, chunk.page_no, chunk.heading || "", chunk.text || "", reason, Date.now());
    // 每个块只留最近 60 版
    try {
      db.prepare(`DELETE FROM chunk_history WHERE doc_id = ? AND chunk_id = ? AND id NOT IN (
        SELECT id FROM chunk_history WHERE doc_id = ? AND chunk_id = ? ORDER BY id DESC LIMIT 60
      )`).run(chunk.doc_id, chunk.id, chunk.doc_id, chunk.id);
    } catch { /* 清理历史失败不影响当前编辑 */ }
  }

  function listChunkHistory({ docId, chunkId } = {}) {
    const id = String(docId || "");
    const cid = Number(chunkId);
    if (!id || !Number.isFinite(cid)) return [];
    return db.prepare(
      "SELECT id, chunk_id, page_no, heading, text, reason, created_at FROM chunk_history WHERE doc_id = ? AND chunk_id = ? ORDER BY id DESC LIMIT 60"
    ).all(id, cid).map((row) => ({
      id: row.id, chunkId: row.chunk_id, pageNo: row.page_no, heading: row.heading || "",
      text: row.text || "", reason: row.reason || "edit", createdAt: row.created_at || 0,
    }));
  }

  /** 改一个片段：更新正文 / 小节名，重建该片段关键词索引；云向量可用时只重算这一块 */
  async function updateChunk({ docId, chunkId, text, heading, reason = "edit" } = {}) {
    const id = String(docId || "");
    const cid = Number(chunkId);
    if (!id || !Number.isFinite(cid)) throw new Error("缺少 docId 或 chunkId");
    const chunk = db.prepare("SELECT id, doc_id, page_no, heading, char_start, char_end, text FROM chunks WHERE id = ? AND doc_id = ?").get(cid, id);
    if (!chunk) throw new Error("片段不存在");
    const nextText = String(text ?? chunk.text).replace(/\r\n/g, "\n").trim();
    if (!nextText) throw new Error("片段正文不能为空");
    const nextHeading = heading === undefined ? (chunk.heading || "") : String(heading || "").trim().slice(0, 200);
    db.exec("BEGIN");
    try {
      recordChunkHistory(chunk, reason);
      db.prepare("UPDATE chunks SET text = ?, heading = ?, edited = 1 WHERE id = ?").run(nextText, nextHeading, cid);
      db.prepare("DELETE FROM chunk_fts WHERE rowid = ?").run(cid);
      db.prepare("INSERT INTO chunk_fts(rowid, bigram) VALUES(?, ?)").run(cid, bigramText(`${nextHeading}\n${nextText}`));
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw error;
    }
    let embedded = false;
    if (canEmbed()) {
      try {
        const res = await arkEmbed([`${nextHeading}\n${nextText}`], { key: keyOf(), model: MODELS.embed });
        if (res?.vectors?.[0]) {
          db.prepare("INSERT OR REPLACE INTO chunk_vec(chunk_id, dim, vec) VALUES(?,?,?)").run(cid, res.dim, packVector(res.vectors[0]));
          db.prepare("INSERT INTO meta(k, v) VALUES('embedding_model', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(res.model || MODELS.embed);
          db.prepare("INSERT INTO meta(k, v) VALUES('embedding_dim', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(res.dim));
          embedded = true;
        }
      } catch (error) {
        // 重算失败就删掉旧向量，避免继续召回旧正文；关键词索引仍然可用
        db.prepare("DELETE FROM chunk_vec WHERE chunk_id = ?").run(cid);
        logger?.warn?.(`[knowledge] 片段向量重算失败：${String(error?.message || error)}`);
      }
    } else {
      db.prepare("DELETE FROM chunk_vec WHERE chunk_id = ?").run(cid);
    }
    await mirrorDocument(id);
    return {
      ok: true,
      chunk: { id: cid, page_no: chunk.page_no, heading: nextHeading, char_start: chunk.char_start, char_end: chunk.char_end, text: nextText, edited: 1 },
      embedded,
    };
  }

  /** 把某个片段恢复到历史版本（当前内容会再留一版，可反复回滚） */
  async function restoreChunk({ docId, historyId } = {}) {
    const id = String(docId || "");
    const hid = Number(historyId);
    if (!id || !Number.isFinite(hid)) throw new Error("缺少 docId 或 historyId");
    const row = db.prepare("SELECT * FROM chunk_history WHERE id = ? AND doc_id = ?").get(hid, id);
    if (!row) throw new Error("历史版本不存在");
    const res = await updateChunk({ docId: id, chunkId: row.chunk_id, text: row.text, heading: row.heading || "", reason: "restore" });
    return { ...res, historyId: hid };
  }

  /** 重命名资料（不改源文件 / 不改正文） */
  async function renameDocument({ docId, title } = {}) {
    const id = String(docId || "");
    const next = String(title || "").trim().slice(0, 160);
    if (!id) throw new Error("缺少 docId");
    if (!next) throw new Error("标题不能为空");
    const doc = db.prepare("SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL").get(id);
    if (!doc) throw new Error("资料不存在");
    db.prepare("UPDATE documents SET title = ? WHERE id = ?").run(next, id);
    await mirrorDocument(id);
    return { ok: true, id, title: next };
  }

  async function listFolders(args = {}) { return listFoldersNode(args); }
  async function createFolder(args = {}) { return createFolderNode(args); }
  async function renameFolder(args = {}) { return renameFolderNode(args); }
  async function deleteFolder(args = {}) { return deleteFolderNode(args); }
  async function moveDocumentToFolder(args = {}) { return moveDocumentToFolderNode(args); }
  async function setDocumentTagsRust(args = {}) {
    const id = String(args.docId || "");
    const list = [...new Set((Array.isArray(args.tags) ? args.tags : []).map((tag) => String(tag || "").trim().slice(0, 24)).filter(Boolean))].slice(0, 12);
    if (rustKb.available) { try { return await rustKb.tagsSet(id, list); } catch (err) { logger?.warn?.(`[knowledge] Rust tags fallback: ${String(err?.message || err)}`); } }
    const doc = db.prepare("SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL").get(id);
    if (!doc) throw new Error("文档不存在");
    db.prepare("DELETE FROM document_tags WHERE doc_id = ?").run(id);
    const insert = db.prepare("INSERT OR IGNORE INTO document_tags(doc_id, tag, created_at) VALUES(?, ?, ?)");
    const now = Date.now();
    for (const tag of list) insert.run(id, tag, now);
    return { ok: true, docId: id, tags: list };
  }
  async function listDocumentsRust({ kb, limit = 200 } = {}) {
    if (rustKb.available && !kb) { try { return await rustKb.docsList(limit); } catch (err) { logger?.warn?.(`[knowledge] Rust docs list fallback: ${String(err?.message || err)}`); } }
    return listDocumentsNode({ kb, limit });
  }
  async function batchRust({ ids = [], action, folderPath, tags = [] } = {}) {
    if (rustKb.available) {
      if (action === "tags") return rustKb.batchTags(ids, tags);
      if (action === "move") return rustKb.batchMove(ids, folderPath);
    }
    const results = [];
    for (const id of ids) {
      try {
        if (action === "tags") await setDocumentTagsRust({ docId: id, tags });
        else if (action === "move") await moveDocumentToFolder({ docId: id, folderPath });
        results.push({ id, ok: true });
      } catch (err) { results.push({ id, ok: false, error: String(err?.message || err) }); }
    }
    return { results };
  }

  function listDocumentsNode({ kb, limit = 200 } = {}) {
    const params = [];
    let sql = `SELECT id, kb, uri, title, kind, parser, engine, pages_total, status, index_mode,
                      error_code, error_text, created_at, indexed_at, COALESCE(folder_path, '') AS folder_path
               FROM documents WHERE deleted_at IS NULL`;
    if (kb) { sql += " AND kb = ?"; params.push(kb); }
    sql += " ORDER BY COALESCE(created_at, indexed_at, 0) DESC, rowid DESC LIMIT ?";
    params.push(Math.max(1, Math.min(1000, Number(limit) || 200)));
    const rows = db.prepare(sql).all(...params);
    const tagRows = db.prepare("SELECT doc_id, tag FROM document_tags ORDER BY created_at, tag").all();
    const tagsByDoc = new Map();
    for (const row of tagRows) {
      if (!tagsByDoc.has(row.doc_id)) tagsByDoc.set(row.doc_id, []);
      tagsByDoc.get(row.doc_id).push(row.tag);
    }
    return rows.map((row) => ({ ...row, tags: tagsByDoc.get(row.id) || [] }));
  }
  return {
    root,
    db,
    preview,
    gallery: listGallery,
    rustKb,
    listKnowledgeBases: () => listKnowledgeBasesNode(),
    createKnowledgeBase: (args) => createKnowledgeBaseNode(args || {}),
    updateKnowledgeBase: (args) => updateKnowledgeBaseNode(args || {}),
    deleteKnowledgeBase: (args) => deleteKnowledgeBaseNode(args || {}),
    duplicateKnowledgeBase: (args) => duplicateKnowledgeBaseNode(args || {}),
    moveDocumentToKb: (args) => moveDocumentToKbNode(args || {}),
    listFolders,
    createFolder,
    renameFolder,
    deleteFolder,
    moveDocumentToFolder,
    setDocumentTags: setDocumentTagsRust,
    listDocumentsRust,
    batchRust,
    pageImage: pageImageOf,
    cite,
    citationsOfDoc,
    filesDir,
    saveBlocks: saveDocumentBlocks,
    blocks: documentBlocks,
    chunks: listChunks,
    updateChunk,
    chunkHistory: listChunkHistory,
    restoreChunk,
    renameDocument,
    get hasKey() { return Boolean(keyOf()); },
    /** 索引模式：UI 用它显示「本地 / 云端」并决定是否给上传提示 */
    embeddingInfo: () => ({
      enabled: embedOn(),
      available: canEmbed(),
      hasKey: Boolean(keyOf()),
      model: MODELS.embed,
    }),
    status: () => stats(db),
    probe: () => arkProbe({ key: keyOf() }),
    search,
    ask,
    listDocuments: listDocumentsNode,
    async listDocumentsPreferred(opt = {}) { return listDocumentsRust(opt); },
    ingestFile: async (file, opts = {}) => {
      const vlm = async (pages, sourceFile) => {
        const key = keyOf();
        if (!key && typeof visualParse !== "function") return { pages, used: false };
        const out = [];
        let used = false;
        const slideSource = /\.(pptx|pptm|ppt|odp)$/i.test(String(sourceFile || ""));
        for (const page of pages) {
          const chars = String(page.markdown || "").replace(/\s/g, "").length;
          if (chars >= (slideSource ? 8 : 40)) { out.push(page); continue; }
          try {
            const img = await pageImage(sourceFile, Number(page.page_no) || 1, { scale: 1.4 });
            const mime = img.mime || "image/png";
            const base64 = img.buffer.toString("base64");
            // 优先用已配置的视觉解析插件（zhulong：本地服务 / 外部多模态 API），失败再回退 Ark 视觉模型
            if (typeof visualParse === "function") {
              try {
                const parsed = await visualParse({ base64, mime, scene: "pdf", file: sourceFile, page: Number(page.page_no) || 1 });
                const md = String(parsed?.markdown || "").trim();
                if (md) {
                  out.push({ ...page, markdown: md });
                  used = true;
                  continue;
                }
              } catch (error) {
                logger?.warn?.(`[knowledge] zhulong 视觉解析失败 p${page.page_no}: ${String(error?.message || error)}`);
              }
            }
            if (!key) { out.push(page); continue; }
            const dataUrl = `data:${mime};base64,${base64}`;
            const res = await arkChat([
              { role: "system", content: "你是文档 OCR 与版式还原助手。把页面图片转成 Markdown，保留标题层级、列表、表格（Markdown 表格）和关键数字；只输出图上存在的内容，不要编造。" },
              { role: "user", content: [
                { type: "text", text: "请输出这一页的 Markdown。" },
                { type: "image_url", image_url: { url: dataUrl } },
              ] },
            ], { key, model: MODELS.chat, maxTokens: 2400, temperature: 0, timeoutMs: 120000 });
            const md = String(res.text || "").trim();
            if (md) { out.push({ ...page, markdown: md }); used = true; }
            else out.push(page);
          } catch (error) {
            logger?.warn?.(`[knowledge] 页面 VLM 识别失败 p${page.page_no}: ${String(error?.message || error)}`);
            out.push(page);
          }
        }
        return { pages: out, used };
      };
      const res = await ingestFile(
        db,
        { ...file, source: file.source },
        { embed: canEmbed(), arkKey: keyOf(), parse: parseDocument, vlm, ...opts }
      );
      await mirrorDocument(res?.docId, { vectors: opts.vectors });
      return res;
    },
    ingestText: async (doc, opts = {}) => {
      const res = await ingestText(db, doc, { embed: canEmbed(), arkKey: keyOf(), ...opts });
      await mirrorDocument(res?.docId, { vectors: opts.vectors });
      return res;
    },
    remove: async (docId) => {
      const res = removeDocument(db, docId);
      if (sagConfigOf().engine === "rust") {
        try {
          await getRust().removeDocument(String(docId));
        } catch (error) {
          logger?.warn?.(`[knowledge] 资料删除镜像失败：${error.code || "error"} ${error.message}`);
        }
      }
      return res;
    },
    engines: () => ({ ...engineConfigStore.public(), engines: registry.list() }),
    probeEngine: (name) => registry.probe(String(name || "")),
    setEngineConfig: ({ name, patch, defaultEngine, fallbackEngine } = {}) => {
      if (name) engineConfigStore.updateEngine(String(name), patch || {});
      const globalPatch = {};
      if (defaultEngine) globalPatch.defaultEngine = String(defaultEngine);
      if (fallbackEngine) globalPatch.fallbackEngine = String(fallbackEngine);
      if (Object.keys(globalPatch).length) engineConfigStore.save(globalPatch);
      registry.reload();
      return { ...engineConfigStore.public(), engines: registry.list() };
    },
    addEngine: (spec) => {
      engineConfigStore.addExtra(spec || {});
      registry.reload();
      return { ...engineConfigStore.public(), engines: registry.list() };
    },
    removeEngine: (name) => {
      engineConfigStore.removeExtra(String(name || ""));
      registry.reload();
      return { ...engineConfigStore.public(), engines: registry.list() };
    },
    engineConfigPath: engineConfigStore.file,
    parseDocument,
    markStale: (docId) => markStale(db, docId),
    hashFile,
    /** Rust 检索状态：不可用/未启动都如实给出，不阻塞 UI。 */
    sagStatus: () => {
      const current = sagConfigOf();
      return {
      config: { ...current, budget: { ...current.budget } },
      rust: rustRetriever ? rustRetriever.status() : { available: null, state: "idle" },
      shadow: shadowLog ? { file: shadowLog.file, entries: shadowLog.entries().length } : null,
      };
    },
    /** 影子对比记录（内存环 + 落盘）；不包含问题正文。 */
    sagShadow: () => shadowLog?.entries() ?? [],
    sagClearShadow: () => shadowLog?.clear(),
    warmUp,
    /**
     * Wiki 页面 / 资料进统一索引（v5）：Node 是唯一调用方，Rust 只写 chunks + chunk_fts。
     * 失败返回 false，不抛给 Notes 插件（页面保存不能因为索引不可用而失败）。
     */
    syncWikiSource: async ({ kind = "page", id, title = "", content = "" } = {}) => {
      if (!id) return { ok: false, reason: "missing-id" };
      if (sagConfigOf().engine !== "rust") return { ok: false, reason: "engine=node" };
      try {
        const res = await getRust().syncWikiSource({
          sourceType: kind === "source" ? "source" : "page",
          sourceId: String(id),
          title: String(title || ""),
          markdown: String(content || ""),
        });
        return { ok: true, ...res };
      } catch (error) {
        logger?.warn?.(`[knowledge] wiki 页面同步失败：${error.code || "error"} ${error.message}`);
        return { ok: false, reason: error.code || "error", message: error.message };
      }
    },
    removeWikiSource: async ({ kind = "page", id } = {}) => {
      if (!id) return { ok: false, reason: "missing-id" };
      if (sagConfigOf().engine !== "rust") return { ok: false, reason: "engine=node" };
      try {
        const res = await getRust().removeWikiSource({
          sourceType: kind === "source" ? "source" : "page",
          sourceId: String(id),
        });
        return { ok: true, ...res };
      } catch (error) {
        return { ok: false, reason: error.code || "error", message: error.message };
      }
    },
    /** Wiki 统一索引的规模（页面 / 资料各多少源、多少 chunk）。 */
    wikiIndexStats: async () => {
      if (sagConfigOf().engine !== "rust") return { ok: false, reason: "engine=node" };
      try {
        return { ok: true, ...(await getRust().wikiIndexStats()) };
      } catch (error) {
        return { ok: false, reason: error.code || "error", message: error.message };
      }
    },
    /** 索引里还差多少向量（0 = 齐全；未开云向量时恒为 0）。 */
    vectorGap: async () => {
      if (sagConfigOf().engine !== "rust") return { ok: false, reason: "engine=node", gap: 0 };
      try {
        return { ok: true, gap: await getRust().vectorGap() };
      } catch (error) {
        return { ok: false, reason: error.code || "error", message: error.message, gap: -1 };
      }
    },
    /** 全量对齐：Notes 把当前所有页面 / 资料推一遍（启动与切 engine 时用）。 */
    syncWikiAll: async ({ pages = [], sources = [] } = {}) => {
      if (sagConfigOf().engine !== "rust") return { ok: false, reason: "engine=node", synced: 0 };
      let synced = 0;
      const failed = [];
      for (const [kind, list] of [["page", pages], ["source", sources]]) {
        for (const item of list || []) {
          const res = await (async () => {
            try {
              await getRust().syncWikiSource({
                sourceType: kind,
                sourceId: String(item.id),
                title: String(item.title || ""),
                markdown: String(item.content || ""),
              });
              return { ok: true };
            } catch (error) {
              return { ok: false, message: error.message };
            }
          })();
          if (res.ok) synced += 1;
          else failed.push({ kind, id: item.id, message: res.message });
        }
      }
      return { ok: failed.length === 0, synced, failed: failed.slice(0, 10), total: pages.length + sources.length };
    },
    /** 页面 / 资料候选（统一索引，scope=pages|sources|all）。 */
    searchWiki: async (query, { limit = 6, sourceTypes = ["page"] } = {}) => {
      if (sagConfigOf().engine !== "rust") return { ok: false, reason: "engine=node", hits: [] };
      try {
        const res = await getRust().search(query, {
          limit,
          strategy: sagConfigOf().strategy,
          sourceTypes,
          ...indexStats(),
        });
        return { ok: true, ...res };
      } catch (error) {
        return { ok: false, reason: error.code || "error", hits: [], message: error.message };
      }
    },
    /** 显式重建 Rust 影子索引（kb2.db 永远可删、可重建）。 */
    sagRebuild: async () => getRust().ensureIndex({ ...indexStats(), force: true }),
    close: () => {
      // sidecar 关闭是异步的，不阻塞调用方；db 句柄同步释放（测试与退出路径都靠它）
      try {
        rustRetriever?.close?.();
      } catch (error) {
        logger?.warn?.(`[knowledge] 关闭 sagd 失败：${error.message}`);
      }
      db.close();
    },
  };
}
