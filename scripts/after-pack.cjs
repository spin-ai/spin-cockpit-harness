/**
 * electron-builder afterPack：
 *   1. node-pty 的 spawn-helper 必须可执行（否则终端创建直接失败）；
 *   2. `sagd` sidecar 必须可执行（否则 `resolveSagdBinary` 认不出，Rust 检索永远回退 node）；
 *   3. macOS 有签名身份时对嵌套二进制补签，避免 Gatekeeper 拦下。
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function ensureExecutable(file) {
  if (!file || !fs.existsSync(file)) return false;
  const mode = fs.statSync(file).mode & 0o777;
  if ((mode & 0o111) === 0o111) return true;
  fs.chmodSync(file, mode | 0o755);
  return true;
}

exports.default = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  const exe = context.packager?.appInfo?.productFilename;
  // macOS 的 appOutDir 下才是 .app 目录
  const appPath = context.electronPlatformName === "darwin" ? path.join(appOutDir, `${exe}.app`) : appOutDir;
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, "fix-pty-perms.mjs"), "--app", appPath], { encoding: "utf8" });
    process.stdout.write(out);
  } catch (err) {
    console.warn(`[after-pack] pty perms: ${String(err?.message || err)}`);
  }

  // resources/bin/<os>-<arch>/sagd
  const resources = context.electronPlatformName === "darwin"
    ? path.join(appPath, "Contents", "Resources")
    : path.join(appPath, "resources");
  const binRoot = path.join(resources, "bin");
  if (fs.existsSync(binRoot)) {
    for (const dir of fs.readdirSync(binRoot)) {
      const file = path.join(binRoot, dir, context.electronPlatformName === "win32" ? "sagd.exe" : "sagd");
      if (ensureExecutable(file)) {
        console.log(`[after-pack] sagd 可执行：${path.relative(appPath, file)}`);
        // macOS：ad-hoc 签名，避免嵌套二进制哈希与父 app 不一致
        if (context.electronPlatformName === "darwin" && !context.packager?.appInfo?.mac?.identity) {
          try {
            execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: "ignore" });
          } catch (err) {
            console.warn(`[after-pack] sagd codesign: ${String(err?.message || err)}`);
          }
        }
      }
    }
  } else {
    console.log("[after-pack] 未内置 sagd（Rust 检索会在运行时回退 node）");
  }
};
