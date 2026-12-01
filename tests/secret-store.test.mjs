#!/usr/bin/env node
/**
 * 本机密文存储（electron/secret-store.mjs）。
 *
 * 它替代 `safeStorage` 存模型密钥 / 插件 secret：钥匙串按应用签名认 ACL，本地包每次重装签名都变，
 * 于是每次都要输登录密码（见 docs/guides/USAGE-local-signing.md）。这里守四件事：
 * 往返一致、密钥文件权限 0600、篡改不返回垃圾明文、老的 enc: 只经 legacyOpen 解一次。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSecretStore } from "../electron/secret-store.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-secret-"));
const store = createSecretStore({ dir });

// 往返
const sealed = store.seal("sk-test-123");
assert.ok(sealed.startsWith("enc2:"), `密文要以 enc2: 开头：${sealed.slice(0, 12)}`);
assert.equal(store.open(sealed), "sk-test-123");
assert.equal(store.open("plain-value"), "plain-value", "非密文原样返回");
assert.equal(store.seal(""), "", "空值不加密");
assert.equal(store.seal(sealed), sealed, "已密封的不要二次加密");
assert.equal(store.open(sealed), store.open(sealed), "同一密文可解多次");

// 密钥文件：0600，且跨实例稳定（重启后还能解）
const keyPath = path.join(dir, "secret.key");
const mode = fs.statSync(keyPath).mode & 0o777;
assert.equal(mode, 0o600, `密钥文件权限应为 0600，实际 ${mode.toString(8)}`);
const again = createSecretStore({ dir });
assert.equal(again.open(sealed), "sk-test-123", "换一个实例（模拟重启）要能解密");

// 篡改：GCM 认证失败 → 空串，不吐垃圾
const raw = Buffer.from(sealed.slice(5), "base64");
raw[raw.length - 1] ^= 0xff;
assert.equal(store.open(`enc2:${raw.toString("base64")}`), "");
assert.equal(store.open("enc2:not-base64"), "");
assert.equal(store.open("enc2:"), "");

// 老的钥匙串值：只经注入的 legacyOpen 解，且不会被再次写回 enc:
let legacyCalls = 0;
const withLegacy = createSecretStore({
  dir: fs.mkdtempSync(path.join(os.tmpdir(), "ch-secret-legacy-")),
  legacyOpen: (value) => { legacyCalls += 1; return `decoded(${value.slice(0, 5)})`; },
});
assert.equal(withLegacy.open("enc:AAAA"), "decoded(enc:A)");
assert.equal(legacyCalls, 1);
assert.equal(withLegacy.open("enc:AAAA"), "decoded(enc:A)", "同一实例可重复解");
const legacyAgain = createSecretStore({ dir: withLegacy.keyPath.replace(/\/secret\.key$/, ""), legacyOpen: () => "again" });
assert.equal(legacyAgain.open("enc:AAAA"), "again", "换实例（重装/重启）仍然只走 legacyOpen");
const migrated = withLegacy.seal(withLegacy.open("enc:AAAA"));
assert.ok(migrated.startsWith("enc2:"), "迁移后应该是 enc2:");
assert.equal(withLegacy.open(migrated), "decoded(enc:A)");

// 没有 legacyOpen（无钥匙串环境）：老值给空串，不要假装是明文
const bare = createSecretStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "ch-secret-bare-")) });
assert.equal(bare.open("enc:AAAA"), "");

fs.rmSync(dir, { recursive: true, force: true });
console.log("✓ secret-store · 往返 / 0600 / 跨实例 / 篡改 / 老 enc: 迁移均符合预期");
