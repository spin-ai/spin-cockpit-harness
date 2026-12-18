/**
 * 扫码配置（局域网一次性配对页）
 *
 * 为什么不是"扫码拿 app_secret"：飞书不会通过二维码下发应用密钥，
 * 自建应用的 app_id / app_secret 只能在开放平台后台看到。所以这里做的是
 * 「让手机当输入设备」：桌面显示二维码 → 手机扫码打开本地表单 → 粘贴
 * app_id / app_secret / open_id → 提交写回桌面。
 *
 * 安全约束（都是硬要求）：
 *  - 只在这段时间内监听：start() 起、成功一次或 TTL 到就停；
 *  - 128-bit 一次性 token 放在 URL 里，校验失败直接 403；
 *  - 只接受 POST /pair?t=<token>，字段长度受限，secret 不进日志；
 *  - 不读、不列目录，除配对页和提交接口之外没有别的路由。
 *
 * 代价：同一局域网内的人理论上能扫到/猜到 token 的概率极低但不为零，
 * 所以页面顶部会写明「仅在可信网络下使用」，并在成功后立刻关闭监听。
 */
import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";

const TTL_MS = 10 * 60 * 1000;
const MAX_FIELD = 512;

/**
 * 手机能访问到的本机地址：挑真局域网接口，排除 TUN / 回环 / 链路本地 / 基准网段。
 * 顺序：en0/en1/eth/wlan 优先，其次私网（192.168 / 10 / 172.16–31）。
 * 只给一个地址是之前扫了打不开的原因之一（多网卡 / VPN 时第一个不一定是 Wi-Fi）。
 */
function lanAddresses() {
  const scored = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    const badIf = /^(lo|utun|tun|ipsec|tap|docker|veth|br-|vmnet|bridge|awdl|llw|anpi)/i.test(name);
    for (const item of list || []) {
      if (item.family !== "IPv4" || item.internal) continue;
      const addr = String(item.address || "");
      if (!addr || addr.startsWith("127.") || addr.startsWith("169.254.")) continue;
      if (/^198\.1[89]\./.test(addr)) continue; // 198.18/15 基准网段（常见于 TUN 代理）
      let score = 0;
      if (/^(en\d+|eth\d+|wlan\d+|wl\w*)/i.test(name)) score += 8;
      if (!badIf) score += 2; else score -= 8;
      if (addr.startsWith("192.168.")) score += 4;
      else if (addr.startsWith("10.")) score += 3;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) score += 3;
      scored.push({ address: addr, score });
    }
  }
  return [...new Set(scored.sort((a, b) => b.score - a.score).map((x) => x.address))];
}

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function page({ token, title, body, note = "" }) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escape(title)}</title>
<style>
  :root{color-scheme:light dark}
  body{margin:0;padding:24px 18px 40px;font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#fafafa;color:#111}
  @media (prefers-color-scheme:dark){body{background:#0a0a0a;color:#f0f0f0}input{background:#171717!important;border-color:#333!important;color:#f0f0f0!important}}
  main{max-width:520px;margin:0 auto}
  h1{font-size:20px;margin:0 0 4px;letter-spacing:-.02em}
  p.sub{margin:0 0 18px;color:#6b6b6b;font-size:13px}
  label{display:block;margin:14px 0 4px;font-size:12px;color:#6b6b6b}
  input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #dcdcdc;border-radius:8px;font:15px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:#fff}
  button{margin-top:18px;width:100%;padding:12px;border:0;border-radius:8px;background:#111;color:#fff;font-size:16px;font-weight:600}
  .note{margin-top:16px;padding:10px 12px;border:1px solid #e5e5e5;border-radius:8px;font-size:12px;color:#6b6b6b;line-height:1.6}
  .warn{border-color:#f2e3c4;background:#fdf8ee;color:#8a6420}
  .ok{border-color:#d5eedf;background:#edf8f2;color:#256e4a}
  input[type=hidden]{display:none}
</style></head><body><main>
<h1>${escape(title)}</h1>
${note}
${body}
</main></body></html>`;
}

export function createPairing({ onSave, ttlMs = TTL_MS, log = console } = {}) {
  let server = null;
  let token = "";
  let expiresAt = 0;
  let timer = null;
  let saved = false;

  function stop() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (server) { try { server.close(); } catch { /* ignore */ } server = null; }
    token = "";
    expiresAt = 0;
  }

  function status() {
    return { active: Boolean(server), expiresAt, saved };
  }

  async function start() {
    stop();
    token = crypto.randomBytes(16).toString("hex");
    expiresAt = Date.now() + ttlMs;
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const send = (code, html) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(html); };

      if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      if (url.pathname !== "/pair") { send(404, page({ title: "没有这个页面", body: "<p class=note>这个地址只在扫码配置期间有效。</p>" })); return; }
      if (url.searchParams.get("t") !== token) { send(403, page({ title: "链接已失效", body: "<p class=note>二维码只能用一次，或已过期。回到桌面端点「重新生成」。</p>" })); return; }

      if (req.method === "GET") {
        send(200, page({
          title: "扫码配置飞书助手",
          note: `<div class="note warn">仅在可信网络下使用。提交成功后这个页面立刻失效。</div>`,
          body: `<p class="sub">在飞书开放平台 → 应用 →「凭证与基础信息」里复制 App ID 和 App Secret；提交后会自动写入、验证并创建一个飞书助手（已启用飞书通道）。</p>
<form method="POST" action="/pair?t=${escape(token)}">
  <label>App ID</label><input name="app_id" placeholder="cli_xxxxxxxx" maxlength="${MAX_FIELD}" autocomplete="off" required>
  <label>App Secret</label><input name="app_secret" type="password" placeholder="只写到本机，加密存储" maxlength="${MAX_FIELD}" autocomplete="off" required>
  <label>助手名字（可选）</label><input name="bot_name" placeholder="留空就叫「飞书助手」" maxlength="40" autocomplete="off">
  <label>允许的 open_id / chat_id（可选，逗号分隔；留空自动接第一个单聊）</label><input name="allow_ids" placeholder="ou_xxx, oc_xxx" maxlength="${MAX_FIELD}" autocomplete="off">
  <button type="submit">写入并创建飞书助手</button>
</form>
<script>
  document.querySelector("form")?.addEventListener("submit", (event) => {
    const button = event.target.querySelector("button[type=submit]");
    if (button) { button.disabled = true; button.textContent = "正在验证并创建助手…"; }
  });
</script>`,
        }));
        return;
      }

      if (req.method === "POST") {
        if (saved) { send(409, page({ title: "已经用过了", body: "<p class=note>一个二维码只能配置一次。</p>" })); return; }
        let raw = "";
        for await (const chunk of req) { raw += chunk; if (raw.length > 8 * 1024) break; }
        const form = new URLSearchParams(raw);
        const appId = String(form.get("app_id") || "").trim().slice(0, MAX_FIELD);
        const appSecret = String(form.get("app_secret") || "").trim().slice(0, MAX_FIELD);
        const allowIds = String(form.get("allow_ids") || "").trim().slice(0, MAX_FIELD);
        const botName = String(form.get("bot_name") || "").trim().slice(0, 40);
        const back = `<p class=note><a href="/pair?t=${escape(token)}">← 返回修改</a></p>`;
        if (!/^cli_[A-Za-z0-9]+$/.test(appId) || appSecret.length < 8) {
          send(400, page({ title: "格式不对", body: `<p class=note>App ID 应以 <code>cli_</code> 开头；App Secret 至少 8 位。</p>${back}` }));
          return;
        }
        try {
          const out = await onSave?.({ appId, appSecret, allowIds, botName }) || {};
          saved = true;
          const name = String(out.botName || botName || "飞书助手");
          const action = out.created === false ? "已复用现有飞书助手" : "已自动创建飞书助手";
          const warning = String(out.warning || "").trim();
          const warnHtml = warning ? `<div class="note warn">${escape(warning).slice(0, 300)}<br/>桌面会继续重试；也可以回到桌面 → 设置 → 即时通信 → 飞书 重新验证。</div>` : "";
          send(200, page({
            title: warning ? "助手已创建（凭据待验证）" : "飞书助手已就绪",
            body: `<div class=note ok>凭据已保存（secret 加密落盘）。${action}「${escape(name)}」，飞书通道已启用。<br/>回到飞书给机器人发一句话就会自动接上当前会话；桌面「机器人」页可以改名 / 调人格。</div>${warnHtml}`,
          }));
          log.info?.(`[pairing] feishu credentials saved for ${appId}`);
          setTimeout(stop, 400);
        } catch (err) {
          // 不关监听：页面给「返回修改」，用户可以填对再提交（之前 400ms 就 stop 会把重试一起关掉）
          send(500, page({ title: "写入失败", body: `<p class=note>${escape(String(err?.message || err)).slice(0, 300)}</p>${back}` }));
        }
        return;
      }

      send(405, page({ title: "不支持的方法", body: "" }));
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "0.0.0.0", resolve);
    });
    const port = server.address().port;
    const hosts = lanAddresses();
    if (!hosts.length) hosts.push("127.0.0.1");
    const urls = hosts.slice(0, 5).map((host) => `http://${host}:${port}/pair?t=${token}`);
    // .local（Bonjour）作为备用地址：多网卡 / VPN / 换网时 IP 可能被手机拒连，mDNS 由系统选接口
    try {
      const hn = String(os.hostname() || "").trim();
      if (/\.local$/i.test(hn)) urls.push(`http://${hn}:${port}/pair?t=${token}`);
    } catch { /* hostname 拿不到就不加 */ }
    timer = setTimeout(() => { stop(); log.info?.("[pairing] expired"); }, ttlMs);
    timer.unref?.();
    return { url: urls[0], urls, port, expiresAt };
  }

  return { start, stop, status };
}
