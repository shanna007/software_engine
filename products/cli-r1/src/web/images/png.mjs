/**
 * 纯 Node.js PNG 编解码与缩放（用于上传图片自动压缩，不依赖任何 npm 包）。
 * 支持 8 位非隔行 PNG：灰度(0)、RGB(2)、索引色(3)、灰度+Alpha(4)、RGBA(6)。
 * 解码输出统一为 RGBA；编码根据是否含透明像素选择 RGB(2) 或 RGBA(6) 并以 zlib level 9 + 自适应滤波压缩。
 */
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}

function crc32(buffer) {
  const table = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = table[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[offset];
    offset += 1;
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    if (offset + stride > raw.length) throw new Error('PNG 数据长度不足');
    for (let x = 0; x < stride; x += 1) {
      const value = raw[offset + x];
      const a = x >= bpp ? out[rowStart + x - bpp] : 0;
      const b = y > 0 ? out[prevStart + x] : 0;
      const c = x >= bpp && y > 0 ? out[prevStart + x - bpp] : 0;
      let recon;
      switch (filter) {
        case 0: recon = value; break;
        case 1: recon = value + a; break;
        case 2: recon = value + b; break;
        case 3: recon = value + ((a + b) >> 1); break;
        case 4: recon = value + paeth(a, b, c); break;
        default: throw new Error(`PNG 未知滤波器 ${filter}`);
      }
      out[rowStart + x] = recon & 0xff;
    }
    offset += stride;
  }
  return out;
}

/** 解码 PNG 为 { width, height, data: Uint8Array(RGBA) }；不支持的特性抛错（调用方回退原图）。 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('不是有效的 PNG 文件');
  }
  let width = 0; let height = 0; let bitDepth = 0; let colorType = 0; let interlace = 0;
  let palette = null; let trns = null;
  const idat = [];
  let pos = 8;
  while (pos + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!width || !height) throw new Error('PNG 缺少 IHDR');
  if (width * height > 40_000_000) throw new Error('PNG 像素规模过大，跳过重编码');
  if (bitDepth !== 8 || interlace !== 0 || !(colorType in CHANNELS)) {
    throw new Error(`不支持的 PNG 格式（bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}）`);
  }
  const channels = CHANNELS[colorType];
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const pixels = unfilter(raw, width, height, channels);
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i += 1, p += channels) {
    const o = i * 4;
    if (colorType === 0) {
      const g = pixels[p]; data[o] = g; data[o + 1] = g; data[o + 2] = g; data[o + 3] = 255;
    } else if (colorType === 2) {
      data[o] = pixels[p]; data[o + 1] = pixels[p + 1]; data[o + 2] = pixels[p + 2]; data[o + 3] = 255;
    } else if (colorType === 3) {
      const index = pixels[p];
      if (!palette || index * 3 + 2 >= palette.length) throw new Error('PNG 索引色缺少调色板');
      data[o] = palette[index * 3]; data[o + 1] = palette[index * 3 + 1]; data[o + 2] = palette[index * 3 + 2];
      data[o + 3] = trns && index < trns.length ? trns[index] : 255;
    } else if (colorType === 4) {
      const g = pixels[p]; data[o] = g; data[o + 1] = g; data[o + 2] = g; data[o + 3] = pixels[p + 1];
    } else {
      data[o] = pixels[p]; data[o + 1] = pixels[p + 1]; data[o + 2] = pixels[p + 2]; data[o + 3] = pixels[p + 3];
    }
  }
  return { width, height, data };
}

function hasTransparency(data, pixelCount) {
  for (let i = 3; i < pixelCount * 4; i += 4) if (data[i] !== 255) return true;
  return false;
}

/** 编码 RGBA 像素为 PNG Buffer（自适应行滤波 + zlib 最高压缩级别）。 */
export function encodePng({ width, height, data }) {
  const channels = hasTransparency(data, width * height) ? 4 : 3;
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(stride));
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const s = (y * width + x) * 4;
      const d = x * channels;
      cur[d] = data[s]; cur[d + 1] = data[s + 1]; cur[d + 2] = data[s + 2];
      if (channels === 4) cur[d + 3] = data[s + 3];
    }
    let bestFilter = 0;
    let bestScore = Infinity;
    for (let f = 0; f < 5; f += 1) {
      const out = candidates[f];
      let score = 0;
      for (let x = 0; x < stride; x += 1) {
        const a = x >= channels ? cur[x - channels] : 0;
        const b = prev[x];
        const c = x >= channels ? prev[x - channels] : 0;
        let predictor = 0;
        if (f === 1) predictor = a; else if (f === 2) predictor = b; else if (f === 3) predictor = (a + b) >> 1; else if (f === 4) predictor = paeth(a, b, c);
        const v = (cur[x] - predictor) & 0xff;
        out[x] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) { bestScore = score; bestFilter = f; }
    }
    const rowOffset = y * (stride + 1);
    raw[rowOffset] = bestFilter;
    raw.set(candidates[bestFilter], rowOffset + 1);
    prev.set(cur);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const compressed = zlib.deflateSync(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength), { level: 9 });
  return Buffer.concat([
    SIGNATURE, makeChunk('IHDR', ihdr), makeChunk('IDAT', compressed), makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 等比缩放到最长边 ≤ maxDim（盒式平均下采样）；未超限时返回原图副本引用。 */
export function resizeRgba(image, maxDim) {
  const { width: sw, height: sh, data: src } = image;
  const longest = Math.max(sw, sh);
  if (longest <= maxDim) return { width: sw, height: sh, data: src };
  const scale = maxDim / longest;
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  const dst = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y += 1) {
    const y0 = Math.floor((y * sh) / dh);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / dh));
    for (let x = 0; x < dw; x += 1) {
      const x0 = Math.floor((x * sw) / dw);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * sw) / dw));
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      for (let sy = y0; sy < y1 && sy < sh; sy += 1) {
        for (let sx = x0; sx < x1 && sx < sw; sx += 1) {
          const s = (sy * sw + sx) * 4;
          r += src[s]; g += src[s + 1]; b += src[s + 2]; a += src[s + 3]; n += 1;
        }
      }
      const d = (y * dw + x) * 4;
      dst[d] = Math.round(r / n); dst[d + 1] = Math.round(g / n); dst[d + 2] = Math.round(b / n); dst[d + 3] = Math.round(a / n);
    }
  }
  return { width: dw, height: dh, data: dst };
}
