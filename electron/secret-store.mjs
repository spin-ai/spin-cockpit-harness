/**
 * 本机密文存储：AES-256-GCM + 用户目录里的密钥文件（0600）。
 *
 * 为什么不用 `safeStorage`（它背后是登录钥匙串）：
 * 钥匙串条目的 ACL 认的是**应用签名身份**。本地构建要么 ad-hoc（身份 = 本次构建的 CDHash，
 * 换个包就换人），要么自签名证书（macOS 不认它做 ACL 基准，实测同样每换一次包就再问一次密码）。
 * 表现就是每次重装都要输一遍登录密码，`始终允许` 记不住。
 *
 * 取舍（写在 docs/guides/USAGE-local-signing.md）：
 * - 保护边界是「同一台机器、同一个用户之外」：别的用户读不到（目录 0700 / 文件 0600），
 *   但**同一用户下的其他进程可以**。钥匙串能挡住后者，代价是每次重装弹窗。
 * - 想让模型密钥继续留在钥匙串：`COCKPIT_SECRET_STORE=keychain`。
 *
 * 格式：`enc2:<base64(iv[12] | tag[16] | ciphertext)>`。
 * 老的 `enc:<base64>`（safeStorage）只读不写，交给调用方提供的 `legacyOpen` 解一次，迁移后不再出现。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PREFIX = "enc2:";
const LEGACY_PREFIX = "enc:";
const KEY_FILE = "secret.key";

export function createSecretStore({ dir, legacyOpen = null, log = () => {} } = {}) {
  const keyPath = path.join(dir, KEY_FILE);
  let key = null;

  function loadKey() {
    if (key) return key;
    try {
      const hex = fs.readFileSync(keyPath, "utf8").trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) { key = Buffer.from(hex, "hex"); return key; }
    } catch { /* 下面新建 */ }
    key = crypto.randomBytes(32);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(keyPath, key.toString("hex"), { mode: 0o600 });
      fs.chmodSync(keyPath, 0o600);
      log(`[secrets] 新建本机密钥 ${keyPath}（0600）：密钥不再进钥匙串，重装不再弹密码`);
    } catch (err) {
      // 写不了就只在本次进程内有效：宁可这一轮能跑，也不要静默把密钥当明文存
      log(`[secrets] 写不了密钥文件 ${keyPath}：${String(err?.message || err)}`);
    }
    return key;
  }

  const isSealed = (value) => typeof value === "string" && (value.startsWith(PREFIX) || value.startsWith(LEGACY_PREFIX));

  return {
    keyPath,
    isSealed,
    /** 已密封的原样返回，避免二次加密（enc: / enc2: 都算） */
    seal(text) {
      const value = String(text ?? "");
      if (!value) return "";
      if (isSealed(value)) return value;
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", loadKey(), iv);
      const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return `${PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
    },
    /** 解不开就返回空串（和原来的 decSecret 行为一致：宁可当没配，也不把密文当明文用） */
    open(value) {
      const raw = String(value ?? "");
      if (!isSealed(raw)) return raw;
      if (raw.startsWith(LEGACY_PREFIX)) {
        try { return legacyOpen ? String(legacyOpen(raw) ?? "") : ""; } catch { return ""; }
      }
      try {
        const buf = Buffer.from(raw.slice(PREFIX.length), "base64");
        if (buf.length < 29) return "";
        const decipher = crypto.createDecipheriv("aes-256-gcm", loadKey(), buf.subarray(0, 12));
        decipher.setAuthTag(buf.subarray(12, 28));
        return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
      } catch { return ""; }
    },
  };
}
