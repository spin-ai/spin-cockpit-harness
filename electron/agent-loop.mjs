/**
 * Agent 侧的工具循环（BOT 回话 / 小A同学共用）。
 *
 * 一轮对话里模型可能要查几次再回答：这里负责「请求 → 并行工具 → 把结果拼回去」，
 * 并守着几条固定边界：
 *  - 只执行调用方给的 tools（不在表里的名字回 tool 错误，不执行）；
 *  - 同一工具同参数重复 3 次、或工具调用超过 24 次 → 停，返回 stopReason；
 *  - 网关不认 tools / 推理字段 → 自动退回纯对话（不把整轮打挂）；
 *  - 入参与结果都过一遍脱敏（工具层出口，见 bot/tools.mjs）。
 *
 * 纯运行时依赖注入：chatStream / key / runTool 都由调用方给，所以 tests/bot 里
 * 可以不碰 Electron 就覆盖循环保护。小A同学复用同一份实现 —— 不新增第二套循环。
 */
import { BOT_TOOL_META, parseToolArgs, redactToolArgs, redactToolResult } from "./bot/tools.mjs";
import { normalizeToolStatus, toolFamily } from "./tool-format.mjs";
import { reasoningParams } from "./bot/reasoning.mjs";

export const MAX_TOOL_ROUNDS = 8;
export const MAX_TOOL_ROUNDS_HARD = 16;
export const MAX_TOOL_CALLS = 24;
export const TOOL_REPEAT_LIMIT = 3;
export const DEFAULT_BUDGET = { tokensPerTurn: 2048, tokensPerHour: 12000 };

/** 工具轮低温、闲聊正常温：0.7 下模型更爱「聊」而不是「查」 */
export function temperatureFor(hasTools) {
  return hasTools ? 0.3 : 0.7;
}

/** 思考档：只改「最多查几轮 / 工具轮温度」，不改 token 上限（配额不被人一键绕过） */
export function effortPolicy(effort) {
  // 快速档：工具轮次压到 2 轮，优先首字和整轮时长；要多查就切「标准/深入」
  if (effort === "quick") return { rounds: 2, temperature: 0.4, label: "快速" };
  if (effort === "deep") return { rounds: 12, temperature: 0.2, label: "深入" };
  return { rounds: MAX_TOOL_ROUNDS, temperature: 0.3, label: "标准" };
}

/** 同一工具同参数重复 3 次 → 停：键序不影响签名（`{a,b}` 与 `{b,a}` 算同一次） */
export function toolSignature(name, rawArgs) {
  let args = rawArgs;
  try {
    args = typeof rawArgs === "string" ? JSON.parse(rawArgs || "{}") : (rawArgs || {});
  } catch { args = {}; }
  if (!args || typeof args !== "object" || Array.isArray(args)) return `${name}?`;
  const stable = Object.keys(args).sort().map((k) => `${k}=${JSON.stringify(args[k])}`).join("&");
  return `${name}?${stable}`;
}

export async function runToolLoop({
  messages, tools = [], toolMeta = BOT_TOOL_META,
  actor = null, actorId = "", model = "", maxTokens, maxRounds: maxRoundsCap, effort = "",
  temperatureForRef = temperatureFor, effortPolicyFn = effortPolicy,
  chatStream, key, runTool, now = Date.now, onDelta, onTool, onReasoning, signal,
  turnId = "", groupId = "", groupThreadId = "",
}) {
  const allowed = new Set(tools.map((t) => t.function.name));
  const resolvedMaxTokens = Number(maxTokens) || DEFAULT_BUDGET.tokensPerTurn;
  const policy = effortPolicyFn(effort);
  const maxRounds = Math.min(Math.max(Number(maxRoundsCap) || policy.rounds, 1), MAX_TOOL_ROUNDS_HARD);
  const resolvedModel = String(model || "").trim() || undefined;
  const trace = [];
  const events = [];
  const seen = new Map();
  let conversation = messages;
  let text = "";
  let toolCalls = 0;
  let stopReason = "";
  const rounds = { used: 0, max: maxRounds, calls: 0 };
  /** 思考档 → 网关字段（按模型家族给；不认的网关会 400，下面回退一次） */
    let reasoningOpts = reasoningParams({ model: String(resolvedModel || ""), effort: String(effort || "") });
  /** 这一轮所有思考文本（推理模型才有）；落库进 trace，轨迹里能回看 */
  let reasoning = "";

  for (let round = 0; round < maxRounds; round += 1) {
      rounds.used = round + 1;
      const roundAt = now();
      const callOnce = () => chatStream(conversation, {
        key: key(),
        model: resolvedModel,
        maxTokens: resolvedMaxTokens,
        temperature: tools.length ? policy.temperature : 0.7,
        onDelta,
        onReasoning: (delta) => { reasoning += delta; onReasoning?.(delta); },
        signal,
        ...(Object.keys(reasoningOpts.fields).length ? { extra: reasoningOpts.fields } : {}),
        tools: tools.length ? tools : null,
      });
      let res;
      try {
        res = await callOnce();
      } catch (err) {
        // 不认识推理字段的网关：去掉它们重试一次，别让「快速档」直接失败
        if (Object.keys(reasoningOpts.fields).length && /thinking|reasoning|400|invalid/i.test(String(err?.message || ""))) {
          reasoningOpts = { fields: {} };
          res = await callOnce();
        } else if (round === 0 && tools.length && /tools?|function|400/i.test(String(err?.message || ""))) {
          res = await chatStream(messages, {
            key: key(), model: resolvedModel, maxTokens: resolvedMaxTokens,
            temperature: temperatureForRef(false), onDelta, signal,
            onReasoning: (delta) => { reasoning += delta; onReasoning?.(delta); },
          });
          return { ...res, toolTrace: [], events, stopReason: "", toolFallback: true, rounds };
        }
        throw err;
      }
      events.push({
        kind: "request", round,
        at: roundAt, ms: Math.max(0, now() - roundAt),
        usage: res?.usage || {}, ttft: res?.ttft, text: String(res?.text || ""),
      });
      text += String(res?.text || "");
      // 兜底：网关在最终结果里给了整段 reasoning、却没走增量回调（非流式降级）
      if (!reasoning && res?.reasoning) { reasoning = String(res.reasoning); try { onReasoning?.(reasoning); } catch { /* 忽略 */ } }
      const calls = res?.toolCalls || [];
      if (!calls.length) {
        if (reasoning.trim()) events.push({ kind: "thought", at: now(), text: reasoning.slice(0, 1500) });
        return { ...res, text, reasoning, toolTrace: trace, events, stopReason, rounds };
      }

      // 模型可能编出工具表里没有的名字：照样回一条 tool 错误，让它自己改口，不执行。
      conversation = [
        ...conversation,
        {
          role: "assistant",
          content: String(res?.text || ""),
          tool_calls: calls.map((c) => ({ id: c.id || c.name, type: "function", function: { name: c.name, arguments: c.args || "{}" } })),
        },
      ];
      for (const call of calls) {
        toolCalls += 1;
        rounds.calls = toolCalls;
        if (toolCalls > MAX_TOOL_CALLS) { stopReason = `工具调用超过 ${MAX_TOOL_CALLS} 次`; break; }
        const sig = toolSignature(call.name, call.args);
        const repeats = (seen.get(sig) || 0) + 1;
        seen.set(sig, repeats);
        if (repeats > TOOL_REPEAT_LIMIT) { stopReason = `同一工具同参数调了 ${repeats} 次`; break; }
        let result;
        if (allowed.has(call.name)) {
          const parsedArgs = parseToolArgs(call.args);
          // 入参先封口：模型可能把一个 Bearer token 当参数传进来，它既没地方用也不该落库
          const cleanArgs = redactToolArgs(parsedArgs);
          const args = cleanArgs.args;
          const startedAt = now();
          try { onTool?.({ name: call.name, phase: "start" }); } catch { /* 回调失败不影响查询 */ }
          try { result = await runTool(call.name, args, { bot: actor, turnId, groupId, groupThreadId }); } catch (err) { result = { error: String(err?.message || err) }; }
          try { onTool?.({ name: call.name, phase: "done" }); } catch { /* 忽略 */ }
          // 结果同样封口：文件 / git / 运行内容里可能就写着 token
          result = redactToolResult(result).result;
          const failed = Boolean(result && typeof result === "object" && "error" in result);
          const cap = Number(toolMeta[call.name]?.maxResultChars) || 6000;
          const resultText = JSON.stringify(result).slice(0, cap);
          trace.push({
            name: call.name,
            args: JSON.stringify(args).slice(0, 240),
            argsRaw: JSON.stringify(args).slice(0, 6000),
            result: resultText,
            ms: Math.max(0, now() - startedAt),
            at: startedAt,
            ok: !failed,
            preview: String(failed ? result.error : resultText).slice(0, 240),
            // 和 ACP 侧同一套字段：前端按 family/status 选卡，不再靠工具名正则猜
            family: toolFamily({ title: call.name }),
            statusKind: normalizeToolStatus(failed ? "failed" : "completed", { failed }),
            durationMs: Math.max(0, now() - startedAt),
            agentId: actorId,
          });
          events.push({ kind: "tool", name: call.name, argsRaw: JSON.stringify(args).slice(0, 6000), result: resultText, ms: Math.max(0, now() - startedAt), at: startedAt, ok: !failed, family: toolFamily({ title: call.name }), statusKind: failed ? "failed" : "done" });
        } else {
          const rejectedAt = now();
          trace.push({ name: call.name, rejected: true, ok: false, at: rejectedAt, preview: "不在工具表里", family: toolFamily({ title: call.name }), statusKind: "denied", durationMs: 0, agentId: actorId });
          events.push({ kind: "tool", name: call.name, argsRaw: String(call.args || "{}").slice(0, 6000), result: "不在工具表里", at: rejectedAt, ms: 0, ok: false, rejected: true, family: toolFamily({ title: call.name }), statusKind: "denied" });
          result = { error: `工具 ${call.name} 不可用：可用的工具是 ${[...allowed].join(" / ")}；改文件 / 跑任意命令 / 改设置仍不允许。` };
        }
        conversation = [...conversation, {
          role: "tool", tool_call_id: call.id || call.name,
          content: JSON.stringify(result).slice(0, 4000),
        }];
      }
      if (stopReason) break;
    }
    if (reasoning.trim()) events.push({ kind: "thought", at: now(), text: reasoning.slice(0, 4000) });
    return {
      text, toolCalls: [], usage: {}, toolTrace: trace, events, rounds, reasoning,
      stopReason: stopReason || `达到 ${maxRounds} 轮工具上限`,
    };
  }
