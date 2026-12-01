#!/usr/bin/env node
/**
 * 本地自签名：让「每次重装都要输一次登录密码」只发生一次。
 *
 * 为什么需要它（现象：钥匙串弹窗「Cockpit Harness 想要使用你储存在钥匙串的
 * "spin-cockpit-harness Safe Storage" 中的机密信息 → 请输入登录密码」）：
 * 1. Electron 的 `safeStorage`（存模型密钥、插件 secret）把加密密钥放在登录钥匙串里，
 *    钥匙串条目的 ACL 认的是**应用签名的身份**；
 * 2. 我们的 `build.mac.identity` 是 null，`install-mac.mjs` 每次装完都跑一次
 *    `codesign --sign -`（ad-hoc）。ad-hoc 签名的身份就是本次构建的 CDHash，
 *    换个包就换一个人，macOS 只能重新问你密码；
 * 3. 点「始终允许」记的是**当前这个** CDHash，下次重装又对不上 —— 于是每次都弹。
 * 更糟的是 `install-renderer.mjs` 换完 app.asar 不重新签名，连 ad-hoc 都不成立。
 *
 * 解法：用一张**稳定的**自签名证书签本地构建。签名身份变成
 * 「证书 + bundle id」，重装多少次都不变，钥匙串记住一次就够了。
 *
 *   node scripts/dev-signing.mjs --setup           # 一次性：建证书 + 加入代码签名信任设置
 *   node scripts/dev-signing.mjs --trust           # 只补信任设置（老机器）
 *   node scripts/dev-signing.mjs --sign "<app>"   # 签某个 .app（install-* 脚本会自动调用）
 *   COCKPIT_SIGN_IDENTITY="我的证书" node scripts/dev-signing.mjs --sign "<app>"
 *
 * 注意：
 * - 只给**本机开发包**用。发布包该走 Developer ID + 公证，不能拿这个顶替。
 * - 证书名默认 `Cockpit Local Dev`；换名字等于换身份，钥匙串会再问一次。
 * - 自签不改变 Gatekeeper 行为：本地包照旧去 quarantine（见 install-mac.mjs）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DEFAULT_IDENTITY = "Cockpit Local Dev";
export const IDENTITY = process.env.COCKPIT_SIGN_IDENTITY || DEFAULT_IDENTITY;
/**
 * p12 的导出密码：**只是密钥容器的口令，不是你的登录密码**。
 * 不能用空口令——`security import` 会把空口令当成「没给口令」，报 “MAC verification failed”。
 * 这张 p12 只活在临时目录里，导入钥匙串后立刻删掉。
 */
const P12_PASS = "cockpit-local-dev";
const IS_MAC = process.platform === "darwin";

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...opts });
}

/** 钥匙串里有没有这张证书（不要求已被信任：签名只需要私钥，验签时才看信任链） */
export function findIdentity(name = IDENTITY) {
  if (!IS_MAC) return false;
  const res = run("security", ["find-identity", "-p", "codesigning"]);
  if (res.status !== 0) return false;
  return String(res.stdout || "").includes(`"${name}"`);
}

/** 被信任的才算「valid identity」——钥匙串能不能记住「始终允许」看的就是这个 */
export function findIdentityValid(name = IDENTITY) {
  if (!IS_MAC) return false;
  const res = run("security", ["find-identity", "-v", "-p", "codesigning"]);
  if (res.status !== 0) return false;
  return String(res.stdout || "").includes(`"${name}"`);
}

/**
 * 把证书加进「用户信任设置」的代码签名锚点。
 *
 * 为什么必须做：只导入证书（不受信任）时，签名能用，但 macOS **记不住**「始终允许」——
 * 同一份二进制重启后还会再问一次（2026-11-30 实测：钥匙串密码框在同一次安装后重启又出现）。
 * 加上信任后 `security find-identity -v -p codesigning` 才会把它算作 valid identity，
 * 钥匙串才会按「证书 + bundle id」记住这个应用。
 * 用户域（不带 -d）通常不需要授权；万一系统弹授权框，点一次即可。
 */
export function trustIdentity(certPath) {
  if (!IS_MAC) return { ok: false, message: "非 macOS" };
  const keychain = path.join(os.homedir(), "Library/Keychains/login.keychain-db");
  const res = run("security", ["add-trusted-cert", "-r", "trustRoot", "-p", "codeSign", "-k", keychain, certPath], { timeout: 120000 });
  if (res.error || res.status !== 0) {
    return { ok: false, message: `加入信任设置失败（可能需要手动授权）：${String(res.stderr || res.error?.message || "").trim().split("\n")[0]}` };
  }
  return { ok: true, message: "已加入代码签名信任设置" };
}

/** 只需要「信任」时用：从钥匙串导出证书再加信任（已有身份的老机器补这一步） */
export function trustExistingIdentity(name = IDENTITY) {
  if (!IS_MAC) return { ok: false, message: "非 macOS" };
  if (!findIdentity(name)) return { ok: false, message: `钥匙串里没有「${name}」` };
  if (findIdentityValid(name)) return { ok: true, message: `「${name}」已被信任` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-trust-"));
  const cert = path.join(dir, "cert.pem");
  try {
    const ex = run("security", ["find-certificate", "-c", name, "-p"]);
    if (ex.status !== 0 || !String(ex.stdout || "").includes("BEGIN CERTIFICATE")) {
      return { ok: false, message: `导出证书失败：${String(ex.stderr || "").trim().split("\n")[0]}` };
    }
    fs.writeFileSync(cert, String(ex.stdout));
    return trustIdentity(cert);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 建一张自签名代码签名证书并导入登录钥匙串。
 * `-T /usr/bin/codesign` 让 codesign 直接用，不用每次点「允许」。
 */
export function createIdentity(name = IDENTITY) {
  if (!IS_MAC) return { ok: false, message: "非 macOS" };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-sign-"));
  const cfg = path.join(dir, "openssl.cnf");
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  const p12 = path.join(dir, "identity.p12");
  fs.writeFileSync(cfg, `[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = ${name}
[v3]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
`);
  try {
    const gen = run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650",
      "-keyout", key, "-out", cert, "-config", cfg]);
    if (gen.status !== 0) return { ok: false, message: `openssl 生成失败：${String(gen.stderr || "").trim().split("\n")[0]}` };
    // `-legacy`：macOS 的 Security 框架读不了 OpenSSL 3 默认的 PBES2/AES 容器
    const pack = run("openssl", ["pkcs12", "-export", "-legacy", "-inkey", key, "-in", cert, "-out", p12, "-passout", `pass:${P12_PASS}`, "-name", name]);
    if (pack.status !== 0) return { ok: false, message: `openssl 打包失败：${String(pack.stderr || "").trim().split("\n")[0]}` };
    const keychain = path.join(os.homedir(), "Library/Keychains/login.keychain-db");
    const imp = run("security", ["import", p12, "-k", keychain, "-P", P12_PASS, "-T", "/usr/bin/codesign", "-T", "/usr/bin/security"]);
    if (imp.status !== 0) return { ok: false, message: `导入钥匙串失败：${String(imp.stderr || "").trim().split("\n")[0]}` };
    if (!findIdentity(name)) return { ok: false, message: `导入后仍找不到「${name}」；请在「钥匙串访问」里确认` };
    const trusted = trustIdentity(cert);
    return trusted.ok
      ? { ok: true, message: `已创建「${name}」并加入代码签名信任设置` }
      : { ok: false, message: `已导入「${name}」，但${trusted.message}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 没有就建一张（`--setup` 和 install-* 脚本共用）。
 * 只自动创建**默认名**这张：环境变量写了别的名字时，说明用户想用自己已有的证书，
 * 名字打错不该顺手在他钥匙串里再塞一张证书（身份一变，钥匙串又要重新授权）。
 */
export function ensureIdentity(name = IDENTITY) {
  if (!IS_MAC) return { ok: false, message: "非 macOS" };
  if (findIdentity(name)) {
    // 老机器上可能只有证书、没有信任设置：那种状态钥匙串记不住授权，每次重启都问密码
    if (findIdentityValid(name)) return { ok: true, message: `已有签名身份「${name}」` };
    const trusted = trustExistingIdentity(name);
    return trusted.ok ? { ok: true, message: `已把「${name}」加入代码签名信任设置` } : trusted;
  }
  if (name !== DEFAULT_IDENTITY) {
    return { ok: false, message: `钥匙串里没有「${name}」；这张是自定义身份，不自动创建（先 npm run sign:setup 或改对名字）` };
  }
  console.log(`[sign] 没有「${name}」，创建一张本地自签名证书（只建一次）…`);
  return createIdentity(name);
}

/** 用稳定身份签整个 bundle；返回 { ok, message, requirement } */
export function signApp(appPath, name = IDENTITY) {
  if (!IS_MAC) return { ok: false, message: "非 macOS" };
  if (!fs.existsSync(appPath)) return { ok: false, message: `找不到 ${appPath}` };
  const sign = run("codesign", ["--force", "--deep", "--sign", name, "--timestamp=none", appPath]);
  if (sign.status !== 0) return { ok: false, message: `签名失败：${String(sign.stderr || "").trim().split("\n")[0]}` };
  const verify = run("codesign", ["--verify", "--deep", "--strict", appPath]);
  if (verify.status !== 0) return { ok: false, message: `签名校验未过：${String(verify.stderr || "").trim().split("\n")[0]}` };
  const req = run("codesign", ["-d", "-r-", appPath]);
  // designated requirement 应该是「certificate leaf = H"…"」——按证书认人，不再按本次构建的 CDHash
  // `codesign -d -r-` 把 Executable= 放 stderr、designated => 放 stdout，两边都要看
  const designated = `${req.stdout || ""}${req.stderr || ""}`.split("\n").find((line) => line.includes("designated =>"))?.trim();
  return { ok: true, message: `已用「${name}」签名`, requirement: designated || "" };
}

/** install-* 脚本用：有稳定身份就用它，没有则回落 ad-hoc，并把原因说清楚（不阻断安装） */
export function signWithFallback(appPath) {
  if (!IS_MAC) return { ok: true, message: "非 macOS，跳过签名" };
  const ready = ensureIdentity();
  if (ready.ok) {
    const signed = signApp(appPath);
    if (signed.ok) {
      console.log(`[sign] ${signed.message}（钥匙串弹窗只需允许一次）`);
      return signed;
    }
    console.log(`[sign] ${signed.message}`);
  } else {
    console.log(`[sign] ${ready.message}`);
  }
  const adhoc = run("codesign", ["--force", "--deep", "--sign", "-", appPath]);
  if (adhoc.status !== 0) {
    console.log(`[sign] ad-hoc 签名失败（不影响运行，但每次重装都会再问一次钥匙串密码）：${String(adhoc.stderr || "").trim().split("\n")[0]}`);
    return { ok: false, message: "ad-hoc 签名失败" };
  }
  console.log("[sign] 已 ad-hoc 签名；要摆脱每次重装都输密码，跑一次：npm run sign:setup");
  return { ok: true, message: "ad-hoc" };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes("--setup")) {
    const res = ensureIdentity();
    console.log(`[sign] ${res.message}`);
    process.exit(res.ok ? 0 : 1);
  }
  if (argv.includes("--trust")) {
    const res = trustExistingIdentity();
    console.log(`[sign] ${res.message}`);
    process.exit(res.ok ? 0 : 1);
  }
  const signAt = argv.indexOf("--sign");
  if (signAt >= 0 && argv[signAt + 1]) {
    const res = signWithFallback(path.resolve(argv[signAt + 1]));
    if (res.requirement) console.log(`[sign] designated requirement：${res.requirement}`);
    process.exit(res.ok ? 0 : 1);
  }
  console.log("用法：\n  node scripts/dev-signing.mjs --setup\n  node scripts/dev-signing.mjs --sign \"/Applications/Cockpit Harness.app\"");
}
