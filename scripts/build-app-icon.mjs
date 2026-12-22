#!/usr/bin/env node
/**
 * 重新生成应用图标：resources/icon.png / icon.icns / icon.ico
 *
 * 图形口径（候选 2 · Gauge）：
 *  - 满画布深色圆角底座（微渐变 + 顶部柔光；Dock 里保持视觉尺寸）；
 *  - 粗实心仪表弧 + 指针 + 蓝色方块轮毂；
 *  - 蓝色取 src/design-system.css 的 --blue（暗色 #7aaaff）；
 *  - 1024px PNG 为源，macOS 用 iconutil 生成 .icns，Windows 用 magick 生成 .ico。
 *
 * 用法：npm run icon:build
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "resources");
const S = 1024;

function drawIcon() {
  const c = createCanvas(S, S);
  const ctx = c.getContext("2d");

  const r = 228;
  const tile = (g) => { g.beginPath(); g.roundRect(0, 0, S, S, r); };

  // 底座：满画布圆角 + 深色渐变 + 顶部柔光
  ctx.save();
  tile(ctx);
  ctx.clip();
  const bg = ctx.createLinearGradient(0, 0, S, S);
  bg.addColorStop(0, "#20232b");
  bg.addColorStop(0.5, "#14161b");
  bg.addColorStop(1, "#0b0c0f");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, S, S);

  const glow = ctx.createRadialGradient(S * 0.28, S * 0.12, 0, S * 0.28, S * 0.12, S * 0.72);
  glow.addColorStop(0, "rgba(255,255,255,0.12)");
  glow.addColorStop(0.55, "rgba(255,255,255,0.015)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, S, S);
  ctx.restore();

  ctx.save();
  ctx.lineWidth = 8;
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  tile(ctx);
  ctx.stroke();
  ctx.restore();

  // 前景：实心仪表弧 + 指针 + 蓝色方块轮毂
  const W = "#f4f6fb";
  const B = "#7aaaff";
  const cx = S / 2;
  const cy = S / 2 + 60;
  const R = 270;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.arc(cx, cy, R, (160 * Math.PI) / 180, (380 * Math.PI) / 180);
  ctx.lineWidth = 104;
  ctx.strokeStyle = W;
  ctx.stroke();

  const ang = (-52 * Math.PI) / 180;
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(ang) * 40, cy + Math.sin(ang) * 40);
  ctx.lineTo(cx + Math.cos(ang) * 188, cy + Math.sin(ang) * 188);
  ctx.lineWidth = 86;
  ctx.strokeStyle = W;
  ctx.stroke();

  ctx.beginPath();
  ctx.roundRect(cx - 88, cy - 88, 176, 176, 48);
  ctx.fillStyle = B;
  ctx.fill();
  ctx.restore();

  return c;
}

const png = path.join(OUT, "icon.png");
const icon = drawIcon();
fs.writeFileSync(png, icon.toBuffer("image/png"));
console.log(`✓ ${path.relative(ROOT, png)} · 1024×1024`);

// macOS .icns：iconset 需要固定文件名，用 sips 从 1024 源缩放
if (process.platform === "darwin") {
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cockpit-icon-"));
    const iconset = path.join(dir, "icon.iconset");
    fs.mkdirSync(iconset);
    const specs = [
      ["icon_16x16.png", 16], ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32], ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128], ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256], ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512], ["icon_512x512@2x.png", 1024],
    ];
    for (const [name, px] of specs) {
      execFileSync("sips", ["-z", String(px), String(px), png, "--out", path.join(iconset, name)], { stdio: "ignore" });
    }
    execFileSync("iconutil", ["-c", "icns", iconset, "-o", path.join(OUT, "icon.icns")], { stdio: "ignore" });
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("✓ resources/icon.icns");
  } catch (err) {
    console.warn(`! icon.icns 生成失败：${String(err?.message || err)}`);
  }
}

// Windows .ico（多尺寸）；没有 ImageMagick 时跳过，不挡 PNG 更新
try {
  execFileSync("magick", [
    png, "-define", "icon:auto-resize=256,128,64,48,32,24,16",
    path.join(OUT, "icon.ico"),
  ], { stdio: "ignore" });
  console.log("✓ resources/icon.ico");
} catch (err) {
  console.warn(`! icon.ico 生成失败：${String(err?.message || err)}`);
}
