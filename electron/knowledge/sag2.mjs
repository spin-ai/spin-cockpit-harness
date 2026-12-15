/**
 * SAG2 策略层：Node 门面与 Rust sidecar 之间的开关、索引同步、影子对比与结果归一。
 *
 * 默认值是「零回归」：`engine=node`、`strategy=hybrid`、`shadow=false`、`provider=heuristic`。
 * Rust 失败一律抛 `SagdError`，由 `index.mjs` 捕到后回退 Node 路径（degraded 里带原因）。
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSagdClient, resolveSagdBinary, SagdError } from "./rust-client.mjs";

export const SAG_BUDGET = Object.freeze({
  maxHops: 2,
  maxCandidatesPerHop: 24,
  maxDecisions: 32,
  deadlineMs: 2000,
  expansionTerms: 8,
  answerability: true,
  queryVariants: false,
  dynamicHops: true,
  smallCorpusChunks: 200,
  rareQuery: true,
  rareQuerySelective: false,
  rareQueryMinClauses: 2,
  rareQueryWeight: 0.5,
  rareQuerySlots: 1,
  laterHopSlots: 0,
  answerabilityFloor: 10,
  latinOovThreshold: 0.5,
});

export const STRATEGIES = Object.freeze(["hybrid", "sag2-local"]);
export const ENGINES = Object.freeze(["node", "rust"]);
export const DECISION_PROVIDERS = Object.freeze([
  "heuristic",
  "heuristic-uncalibrated",
  "host",
  "divina",
  "divina-uncalibrated",
  "remote",
]);

/** 本地 Divina 决策模型走 host 回调，但不需要开启远程开关（服务可只监听本机）。 */
export function isDivinaProvider(provider) {
  return provider === "divina" || provider === "divina-uncalibrated";
}

/**
 * 校准产物路径（方案 §6.4）：显式传入 → `<root>/calibration/<provider>.json` →
 * 仓库随包的 `resources/calibration/<provider>.json`。都没有就返回 null，
 * sagd 侧对远程 provider 会以 `no-calibration` 拒绝启用。
 */
export function resolveCalibrationPath({ root, provider = "heuristic", explicit, repoRoot, fsImpl = fs } = {}) {
  const base = repoRoot || path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
  if (explicit !== undefined) {
    if (!explicit) return null;
    const abs = path.isAbsolute(explicit) ? explicit : path.resolve(base, explicit);
    return fsImpl.existsSync(abs) ? abs : null;
  }
  const name = `${provider}.json`;
  const candidates = [];
  if (root) candidates.push(path.join(root, "calibration", name));
  candidates.push(path.join(base, "resources/calibration", name));
  for (const candidate of candidates) {
    if (fsImpl.existsSync(candidate)) return candidate;
  }
  return null;
}

/** 环境变量只是为了评测/排障，生产默认仍由调用方显式传参。 */
export function resolveSagConfig({ engine, sag } = {}, env = process.env) {
  // engine / sag 既可以是字面值，也可以是函数（设置页改完即时生效，不重建 store）
  const pick = (value, fallback) => {
    const resolved = typeof value === "function" ? value() : value;
    return resolved === undefined || resolved === null || resolved === "" ? fallback : resolved;
  };
  const engineValue = String(pick(engine, env.COCKPIT_KNOWLEDGE_ENGINE ?? "node"));
  if (!ENGINES.includes(engineValue)) throw new Error(`未知 knowledge engine：${engineValue}`);
  const resolvedSag = typeof sag === "function" ? sag() || {} : sag || {};
  const strategy = String(resolvedSag.strategy ?? env.COCKPIT_KNOWLEDGE_RETRIEVAL ?? "hybrid");
  if (!STRATEGIES.includes(strategy)) throw new Error(`未知检索策略：${strategy}`);
  const shadow = Boolean(resolvedSag.shadow ?? ["1", "true", "yes"].includes(String(env.COCKPIT_KNOWLEDGE_SAG2_SHADOW || "")));
  const requestedProvider = String(resolvedSag.provider ?? env.COCKPIT_KNOWLEDGE_DECISION_PROVIDER ?? "heuristic-uncalibrated");
  if (!DECISION_PROVIDERS.includes(requestedProvider)) throw new Error(`未知决策 provider：${requestedProvider}`);
  // 远程决策必须显式开启；没开就退回 heuristic，不报错（设置页可以只读展示）
  const remote = Boolean(resolvedSag.remote ?? ["1", "true", "yes"].includes(String(env.COCKPIT_KNOWLEDGE_REMOTE_DECISION || "")));
  const localProvider = requestedProvider === "heuristic" || requestedProvider === "heuristic-uncalibrated";
  const localModelProvider = isDivinaProvider(requestedProvider);
  const provider = localProvider || localModelProvider || remote ? requestedProvider : "heuristic-uncalibrated";
  return {
    engine: engineValue,
    strategy,
    shadow,
    provider,
    remote: provider === "heuristic" || provider === "heuristic-uncalibrated" ? false : remote,
    // Divina 本地服务地址：设置页可改；默认对齐 `python -m divina serve --port 8080`
    divinaUrl: String(resolvedSag.divinaUrl ?? env.COCKPIT_KNOWLEDGE_DIVINA_URL ?? "http://127.0.0.1:8080/v1/systemone"),
    divinaModel: String(resolvedSag.divinaModel ?? env.COCKPIT_KNOWLEDGE_DIVINA_MODEL ?? "divina"),
    budget: { ...SAG_BUDGET, ...(resolvedSag.budget || {}) },
    // 不传就交给 sagd：未校准 → 0.5，已校准 → 产物里验证集挑出的 τ
    tau: Number.isFinite(Number(resolvedSag.tau)) ? Number(resolvedSag.tau) : undefined,
    // 显式校准产物路径；undefined → root/calibration/<provider>.json 或随包 resources/calibration/
    calibration: resolvedSag.calibration,
    // 级联：只用 heuristic 筛出 [low, high) 的候选送远程；默认关闭
    cascadeLow: Number.isFinite(Number(resolvedSag.cascadeLow)) ? Number(resolvedSag.cascadeLow) : undefined,
    cascadeHigh: Number.isFinite(Number(resolvedSag.cascadeHigh)) ? Number(resolvedSag.cascadeHigh) : undefined,
    expansion: resolvedSag.expansion !== false,
    limit: Number(resolvedSag.limit) || 8,
    trace: Boolean(resolvedSag.trace),
  };
}

/**
 * 影子对比：同一批查询、同一份索引，两条路各取 topK，算命中差异。
 * 只记录指标，不改变用户看到的结果。
 */
export function compareResults(nodeResult, rustResult, limit = 8) {
  const nodeIds = (nodeResult?.hits || []).slice(0, limit).map((hit) => hit.chunk_id);
  const rustIds = (rustResult?.hits || []).slice(0, limit).map((hit) => hit.chunk_id);
  const nodeSet = new Set(nodeIds);
  const rustSet = new Set(rustIds);
  const onlyNode = nodeIds.filter((id) => !rustSet.has(id));
  const onlyRust = rustIds.filter((id) => !nodeSet.has(id));
  const union = new Set([...nodeIds, ...rustIds]);
  return {
    nodeIds,
    rustIds,
    onlyNode,
    onlyRust,
    jaccard: union.size ? (nodeIds.length - onlyNode.length) / union.size : 1,
    nodeHits: nodeIds.length,
    rustHits: rustIds.length,
    found: { node: Boolean(nodeResult?.found ?? nodeIds.length), rust: Boolean(rustResult?.found ?? rustIds.length) },
  };
}

/**
 * 影子日志：内存环 + 可选 JSONL 落盘（`userData/knowledge/sag-shadow.jsonl`）。
 * 只写指标与 chunk id，不写问题正文（方案 §9.3 的隐私要求）。
 */
export function createShadowLog({ file, limit = 200, logger = console } = {}) {
  const entries = [];
  function record(entry) {
    entries.push(entry);
    if (entries.length > limit) entries.shift();
    if (file) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
      } catch (error) {
        logger?.warn?.(`[knowledge] 影子日志写入失败：${error.message}`);
      }
    }
  }
  return {
    file,
    record,
    entries: () => entries.slice(),
    clear: () => {
      entries.length = 0;
    },
  };
}

/**
 * Rust 检索器：懒启动 sidecar、按 Node 索引重建 `kb2.db`、把 RPC 结果归一成 Node 的 `search()` 形状。
 *
 * 单写者：Node 仍写 `kb.db`；Rust 只读 `kb.db`、写 `kb2.db`（方案 §4.3 阶段 1–3）。
 */
export function createRustRetriever({
  root,
  sourceDbFile,
  binary,
  sag: sagOption = {},
  logger = console,
  spawnImpl,
  clientFactory,
  onDecisionCall,
  // 向量补齐：重建后 Wiki 页面 chunk / 缺向量的资料 chunk 由 Node embedding 补写
  embed,
  embedBatch = 16,
} = {}) {
  // sag 允许传函数：provider / 远端开关改了不用重建 sidecar
  const sagOf = () => (typeof sagOption === "function" ? sagOption() || {} : sagOption);
  const sag = sagOf();
  const rustDbFile = path.join(root, "kb2.db");
  const resolvedBinary = binary ?? resolveSagdBinary();
  // 只有校准 provider / 远程 provider 才加载产物；未校准 ablation 不读它，
  // 避免产物里的 tau 反过来改掉 0.5 的手工阈值。
  const calibrationPathOf = () => {
    const current = sagOf();
    const providerName = current.provider || "heuristic-uncalibrated";
    if (!["heuristic", "host", "divina", "remote"].includes(providerName)) return null;
    return resolveCalibrationPath({
      root,
      provider: providerName === "heuristic" ? "heuristic" : providerName,
      explicit: current.calibration,
      repoRoot: current.repoRoot,
    });
  };
  let client = null;
  let indexPromise = null;
  let closed = false;
  /** 源库 chunk / 向量数：同步前比对用；读不到就返回 -1（强制重建）。 */
  function sourceIndexStats() {
    try {
      const db = new DatabaseSync(sourceDbFile, { readOnly: true });
      try {
        const chunks = Number(db.prepare("SELECT COUNT(*) AS n FROM chunks").get()?.n || 0);
        const vectors = Number(db.prepare("SELECT COUNT(*) AS n FROM chunk_vec").get()?.n || 0);
        return { sourceChunks: chunks, sourceVectors: vectors };
      } finally {
        db.close();
      }
    } catch {
      return { sourceChunks: -1, sourceVectors: 0 };
    }
  }
  const sourceChunkCount = () => sourceIndexStats().sourceChunks;

  function getClient() {
    if (client) return client;
    client = clientFactory
      ? clientFactory({ db: rustDbFile, binary: resolvedBinary, sag, logger })
      : createSagdClient({
          binary: resolvedBinary,
          db: rustDbFile,
          spawnImpl,
          logger,
          onCall: onDecisionCall,
        });
    return client;
  }

  /** 把当前策略 / provider 下发到 sagd；index.rebuild 会重开连接，调用方要重新配一次。 */
  async function configure(rpc = getClient()) {
    const current = sagOf();
    return rpc.request("configure", {
      strategy: current.strategy || "sag2-local",
      provider: current.provider || "heuristic-uncalibrated",
      // Divina 只监听本机时不需要“远程决策”总开关；host/remote 仍必须显式开启。
      allowRemote: Boolean(current.remote) || isDivinaProvider(current.provider),
      calibrationPath: calibrationPathOf(),
      budget: { ...SAG_BUDGET, ...(current.budget || {}) },
      tau: current.tau,
      cascadeLow: current.cascadeLow,
      cascadeHigh: current.cascadeHigh,
      expansion: current.expansion !== false,
      limit: current.limit || 8,
      trace: Boolean(current.trace),
    });
  }

  async function ensureIndex({ sourceChunks = 0, sourceVectors = 0, force = false } = {}) {
    if (closed) throw new SagdError("closed", "Rust 检索器已关闭");
    if (indexPromise) return indexPromise;
    indexPromise = (async () => {
      if (!resolvedBinary) throw new SagdError("no-binary", "找不到 sagd 二进制");
      const rpc = getClient();
      await rpc.start();
      // provider 每次 ensureIndex 都重配：设置页切 provider 后不用重启 sidecar
      await configure(rpc);
      const health = await rpc.request("health", {});
      const stats = health?.stats || null;
      // 文件被手删 / 被清理工具删掉时，health 里的旧统计仍可能等于源规模；必须看文件在不在。
      const upToDate =
        !force && fs.existsSync(rustDbFile) && stats
        && Number(stats.chunks) === Number(sourceChunks) && Number(stats.vectors) === Number(sourceVectors);
      if (upToDate) return { rebuilt: false, health, db: rustDbFile };
      const report = await rpc.request(
        "index.rebuild",
        { from: sourceDbFile, to: rustDbFile },
        // 重建是 O(chunks) 的 FTS 重建；10 万 chunk 在低配机上可能 1–2 分钟
        { timeoutMs: Math.max(60_000, Math.min(300_000, Number(sourceChunks) * 2)) },
      );
      // rebuild 会重开索引连接并清掉 provider / 预算，必须重配后再返回健康状态
      await configure(rpc);
      const filled = await fillVectors(rpc, report);
      return { rebuilt: true, report, health: await rpc.request("health", {}), vectorFilled: filled };
    })().catch((error) => {
      indexPromise = null;
      throw error;
    });
    return indexPromise;
  }

  /**
   * v5：重建后把缺向量的 chunk 补上（Node 侧 embedding）。
   * 没开云向量 / 没有 key 时直接跳过；失败只记日志，不阻塞检索（FTS 仍可用）。
   */
  async function fillVectors(rpc, report) {
    const plan = report?.vectorPlan || report?.vector_plan || null;
    if (!Array.isArray(plan) || !plan.length || typeof embed !== "function") return 0;
    let written = 0;
    for (let offset = 0; offset < plan.length; offset += embedBatch) {
      const batch = plan.slice(offset, offset + embedBatch);
      try {
        const res = await embed(batch.map((item) => item.text));
        const vectors = res?.vectors || [];
        if (!vectors.length) continue;
        const dim = vectors[0].length;
        const rows = batch
          .map((item, index) => [item.chunkId, Array.from(vectors[index] || [])])
          .filter(([, vector]) => vector.length === dim);
        const out = await rpc.request(
          "index.vectors.put",
          { dim, rows },
          { timeoutMs: 30_000 },
        );
        written += Number(out?.written || 0);
      } catch (error) {
        logger?.warn?.(`[knowledge] 向量补齐失败：${error.code || "error"} ${error.message}`);
        break;
      }
    }
    return written;
  }

  /**
   * P4：资料摄入后把 documents + chunks 镜像到索引（Node 仍是唯一写者）。
   * `chunks` 带向量时一并写入；失败只返回 error，不影响 Node 侧摄入结果。
   */
  async function upsertDocument({ document, chunks = [], vectors = [] } = {}) {
    const rpc = getClient();
    await rpc.start();
    await ensureFreshIndex(rpc);
    const res = await rpc.request("index.doc.upsert", {
      document,
      chunks: chunks.map((chunk) => [
        Number(chunk.page_no ?? 1),
        String(chunk.heading || ""),
        Number(chunk.char_start ?? 0),
        Number(chunk.char_end ?? 0),
        String(chunk.text || ""),
      ]),
    });
    if (Array.isArray(vectors) && vectors.length) {
      try {
        const gap = await rpc.request("index.wiki.vectors", { sourceType: "doc", sourceId: document.id });
        const plan = Array.isArray(gap?.plan) ? gap.plan : [];
        if (plan.length) {
          const dim = vectors[0]?.length || 0;
          const rows = plan
            .map((item) => {
              const match = chunks.findIndex((chunk) => String(chunk.text || "") === item.text);
              const vector = match >= 0 ? vectors[match] : null;
              return vector && vector.length === dim ? [item.chunkId, Array.from(vector)] : null;
            })
            .filter(Boolean);
          if (rows.length) await rpc.request("index.vectors.put", { dim, rows }, { timeoutMs: 30_000 });
        }
      } catch (error) {
        logger?.warn?.(`[knowledge] 资料向量镜像失败：${error.code || "error"} ${error.message}`);
      }
    }
    return res;
  }

  async function removeDocument(docId) {
    const rpc = getClient();
    await rpc.start();
    return rpc.request("index.doc.remove", { docId });
  }

  /** 重建后还缺多少向量（0 = 向量齐全；未开启云向量时恒为 0）。 */
  async function vectorGap() {
    const rpc = getClient();
    await rpc.start();
    const health = await rpc.request("health", {});
    return Number(health?.stats?.vectorGap ?? 0);
  }

  /** v5：Wiki 页面 / 资料进同一份索引（按 sourceType 区分），Node 是唯一调用方。 */
  /**
   * 写类操作（页面 / 资料同步、全量对齐）前：磁盘上的 `kb.db` 可能比上次重建更新
   * （Node 是唯一写者），所以先按当前 chunk 数比对一次再重建；重建后连接换过，
   * 需要 `configure` 再执行写。
   */
  async function ensureFreshIndex(rpc) {
    const health = await rpc.request("health", {});
    const indexed = Number(health?.stats?.chunks || 0);
    if (indexed === Number(sourceChunkCount())) {
      await configure(rpc);
      return { rebuilt: false };
    }
    await ensureIndex({ ...sourceIndexStats(), force: true });
    await configure(rpc);
    return { rebuilt: true };
  }

  async function syncWikiSource({ sourceType, sourceId, title = "", markdown = "" } = {}) {
    const rpc = getClient();
    await rpc.start();
    await ensureFreshIndex(rpc);
    const res = await rpc.request("index.wiki.upsert", { sourceType, sourceId, title, markdown });
    // 开了云向量才补：页面 chunk 的向量必须由 Node 算（模型 / 密钥都在 Node）
    if (res?.chunks > 0 && typeof embed === "function") {
      const plan = await rpc.request("index.wiki.vectors", { sourceType, sourceId });
      const pending = Array.isArray(plan?.plan) ? plan.plan : [];
      if (pending.length) await fillVectors(rpc, { vectorPlan: pending });
    }
    return res;
  }

  async function removeWikiSource({ sourceType, sourceId } = {}) {
    const rpc = getClient();
    await rpc.start();
    await ensureFreshIndex(rpc);
    return rpc.request("index.wiki.remove", { sourceType, sourceId });
  }

  async function wikiIndexStats() {
    const rpc = getClient();
    await rpc.start();
    await ensureFreshIndex(rpc);
    return rpc.request("index.wiki.stats", {});
  }

  async function search(query, opts = {}) {
    const { sourceChunks, sourceVectors, ...searchOpts } = opts;
    // 没传源规模就自己读一次：否则 `upToDate` 会把 0 当成期望值，每次查询都触发全量重建
    const totals = sourceChunks === undefined ? sourceIndexStats() : { sourceChunks, sourceVectors };
    await ensureIndex(totals);
    const rpc = getClient();
    const currentSag = sagOf();
    const budget = { ...SAG_BUDGET, ...(currentSag.budget || {}), ...(searchOpts.budget || {}) };
    const result = await rpc.request(
      "search.query",
      {
        query,
        limit: searchOpts.limit || currentSag.limit || 8,
        strategy: searchOpts.strategy || currentSag.strategy || "sag2-local",
        queryVec: searchOpts.queryVec || null,
        kb: searchOpts.kb || null,
        docIds: searchOpts.docIds || [],
        sourceTypes: searchOpts.sourceTypes || [],
        // 未校准 heuristic 的真正「关掉决策」是 budget.answerability=false + τ=0：
        // 否则 τ=0.5 的保守阈值会把小语料里的正确证据整批丢掉。
        ...(searchOpts.raw
          ? { budget: { ...budget, answerability: false }, tau: 0 }
          : {}),
        tau: searchOpts.tau ?? currentSag.tau,
        expansion: searchOpts.expansion ?? currentSag.expansion,
        budget,
        trace: Boolean(searchOpts.trace),
      },
      { timeoutMs: Number(budget.deadlineMs || 2000) * 2 + 1500 },
    );
    const hits = (result?.hits || []).map((hit) => ({
      ...hit,
      source: hit.source || hit.sources?.[0] || "fts",
    }));
    return {
      hits,
      found: Boolean(result?.found),
      ftsCount: Number(result?.ftsCount || 0),
      vecCount: Number(result?.vecCount || 0),
      degraded: result?.degraded ?? null,
      sag: result?.sag ?? null,
      trace: result?.trace ?? null,
    };
  }

  function status() {
    const current = sagOf();
    const base = {
      available: Boolean(resolvedBinary),
      binary: resolvedBinary || null,
      db: rustDbFile,
      engine: "rust",
      strategy: current.strategy || "sag2-local",
      provider: current.provider || "heuristic-uncalibrated",
      calibration: calibrationPathOf(),
      remote: Boolean(current.remote),
      divinaUrl: current.divinaUrl || null,
      indexBytes: fileSize(rustDbFile),
    };
    if (!client) return { ...base, state: "idle" };
    return { ...base, ...client.status() };
  }

  async function close() {
    closed = true;
    indexPromise = null;
    if (client) await client.close();
  }

  return {
    ensureIndex,
    search,
    syncWikiSource,
    removeWikiSource,
    wikiIndexStats,
    upsertDocument,
    removeDocument,
    vectorGap,
    status,
    close,
    rustDbFile,
    binary: resolvedBinary,
    calibrationPath: calibrationPathOf(),
    getClient,
  };
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}
