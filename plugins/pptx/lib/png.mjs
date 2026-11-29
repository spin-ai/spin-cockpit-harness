/**
 * 最小 PNG 解码 + 墨迹统计：给「渲染自检」用，不引第三方依赖。
 *
 * 为什么自己解：DeckCraft `render` 出的 PNG 是标准 8bit RGBA（无隔行），
 * 只需要知道「哪些像素和底稿不同」，用不着完整的图像库；
 * 插件跑在 utilityProcess 里，也不该为了这个把 sharp / canvas 塞进包体。
 *
 * 覆盖：bit depth 8/16、color type 0/2/4/6（灰度 / RGB / 带 alpha），隔行不支持（DeckCraft 不用）。
 */
import zlib from "node:zlib";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * @param {Buffer|Uint8Array} buffer PNG 字节
 * @returns {{width: number, height: number, data: Uint8Array}} data 为 RGBA（每像素 4 字节）
 */
export function decodePng(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.length < 8 || SIGNATURE.some((value, index) => bytes[index] !== value)) throw new Error("不是 PNG 文件");
  let offset = 8;
  let width = 0;
  let height = 0;
  let depth = 8;
  let colorType = 6;
  let interlace = 0;
  const idat = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (!width || !height) throw new Error("PNG 缺少 IHDR");
  if (interlace) throw new Error("不支持隔行 PNG");
  if (![8, 16].includes(depth)) throw new Error(`不支持位深 ${depth}`);
  if (![0, 2, 4, 6].includes(colorType)) throw new Error(`不支持颜色类型 ${colorType}`);

  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  const bytesPerSample = depth / 8;
  const stride = width * channels * bytesPerSample;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  let cursor = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const line = new Uint8Array(raw.subarray(cursor, cursor + stride));
    cursor += stride;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels * bytesPerSample ? line[i - channels * bytesPerSample] : 0;
      const up = previous[i];
      const upLeft = i >= channels * bytesPerSample ? previous[i - channels * bytesPerSample] : 0;
      let value = line[i];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) value += paeth(left, up, upLeft);
      line[i] = value & 0xff;
    }
    previous = line;

    for (let x = 0; x < width; x += 1) {
      const at = x * channels * bytesPerSample;
      const target = (y * width + x) * 4;
      const sample = (index) => (depth === 16 ? line[at + index * 2] : line[at + index]);
      if (colorType === 6) {
        out[target] = sample(0); out[target + 1] = sample(1); out[target + 2] = sample(2); out[target + 3] = sample(3);
      } else if (colorType === 2) {
        out[target] = sample(0); out[target + 1] = sample(1); out[target + 2] = sample(2); out[target + 3] = 255;
      } else if (colorType === 4) {
        const gray = sample(0);
        out[target] = gray; out[target + 1] = gray; out[target + 2] = gray; out[target + 3] = sample(1);
      } else {
        const gray = sample(0);
        out[target] = gray; out[target + 1] = gray; out[target + 2] = gray; out[target + 3] = 255;
      }
    }
  }
  return { width, height, data: out };
}

/**
 * 两张同尺寸渲染的像素差 → 墨迹掩码。
 * 用途：同一页渲染两次（带文字 / 去掉文字），差出来的就是「文字的真实墨迹」，
 * 这是第三方排版引擎给出的、不依赖我们宽度估算的度量。
 */
export function diffMask(a, b, { threshold = 24 } = {}) {
  if (a.width !== b.width || a.height !== b.height) throw new Error("两张图尺寸不同，不能比较");
  const mask = new Uint8Array(a.width * a.height);
  let count = 0;
  for (let i = 0, p = 0; i < mask.length; i += 1, p += 4) {
    const delta = Math.abs(a.data[p] - b.data[p]) + Math.abs(a.data[p + 1] - b.data[p + 1]) + Math.abs(a.data[p + 2] - b.data[p + 2]);
    if (delta > threshold) { mask[i] = 1; count += 1; }
  }
  return { mask, width: a.width, height: a.height, count };
}

/** 掩码的外接框（画布像素）；空掩码返回 null */
export function maskBounds({ mask, width, height }) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (!mask[row + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * 掩码落在给定盒子（像素坐标，可加容差）之外的像素数 + 外接框。
 * 页面级判定：文本墨迹必须落在本页某个文本框里 —— 落不进去就是真溢出。
 */
export function maskOutsideBoxes({ mask, width, height }, boxes, { tolerance = 3 } = {}) {
  let count = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (!mask[row + x]) continue;
      const inside = boxes.some((box) => x >= box.x - tolerance && x <= box.x + box.width + tolerance && y >= box.y - tolerance && y <= box.y + box.height + tolerance);
      if (inside) continue;
      count += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { count, bounds: maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } };
}

/** 页面上「非背景」像素比例：空白页检测用（不依赖文字掩码） */
export function inkRatio(png, { background = 1 } = {}) {
  const { data } = png;
  let ink = 0;
  for (let p = 0; p < data.length; p += 4) {
    const luminance = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
    if (Math.abs(luminance - background) > 6) ink += 1;
  }
  return ink / (png.width * png.height);
}
