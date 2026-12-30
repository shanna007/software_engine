/**
 * 纯 Node.js 基线 JPEG 编码器（SOF0，YCbCr 4:2:0，标准 Huffman 表，8 位量化表）。
 * 输入 { width, height, data: Uint8Array(RGBA) } 与质量（1..100）；用于上传图片自动压缩（默认质量 80）。
 */
import {
  ZIGZAG, STD_LUMA_QUANT, STD_CHROMA_QUANT, DC_LUMA_BITS, DC_LUMA_VALS, DC_CHROMA_BITS, DC_CHROMA_VALS,
  AC_LUMA_BITS, AC_LUMA_VALS, AC_CHROMA_BITS, AC_CHROMA_VALS, buildEncodeTable, dctMatrix, scaleQuantTable,
} from './jpeg-tables.mjs';

const MATRIX = dctMatrix();
const TMP = new Float64Array(64);
const COEFS = new Float64Array(64);

class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.count = 0; }

  rawByte(byte) {
    this.bytes.push(byte);
    if (byte === 0xff) this.bytes.push(0x00);
  }

  write(value, bits) {
    for (let i = bits - 1; i >= 0; i -= 1) {
      this.acc = (this.acc << 1) | ((value >> i) & 1);
      this.count += 1;
      if (this.count === 8) { this.rawByte(this.acc & 0xff); this.acc = 0; this.count = 0; }
    }
  }

  finish() {
    if (this.count > 0) { this.rawByte((this.acc << (8 - this.count)) & 0xff); this.acc = 0; this.count = 0; }
    return Buffer.from(this.bytes);
  }
}

function segment(marker, payload) {
  const out = Buffer.alloc(4 + payload.length);
  out[0] = 0xff; out[1] = marker; out.writeUInt16BE(payload.length + 2, 2);
  payload.copy(out, 4);
  return out;
}

function bitLength(value) {
  let magnitude = Math.abs(value);
  let bits = 0;
  while (magnitude > 0) { magnitude >>= 1; bits += 1; }
  return bits;
}

function fdctQuantize(plane, stride, ox, oy, quant) {
  for (let y = 0; y < 8; y += 1) {
    const row = (oy + y) * stride + ox;
    for (let u = 0; u < 8; u += 1) {
      let sum = 0;
      for (let x = 0; x < 8; x += 1) sum += plane[row + x] * MATRIX[u * 8 + x];
      TMP[y * 8 + u] = sum;
    }
  }
  for (let v = 0; v < 8; v += 1) {
    for (let u = 0; u < 8; u += 1) {
      let sum = 0;
      for (let y = 0; y < 8; y += 1) sum += MATRIX[v * 8 + y] * TMP[y * 8 + u];
      COEFS[v * 8 + u] = sum;
    }
  }
  for (let i = 0; i < 64; i += 1) COEFS[i] = Math.round(COEFS[i] / quant[i]);
}

function encodeBlock(bw, coefs, dcTable, acTable, state) {
  const diff = coefs[0] - state.dc;
  state.dc = coefs[0];
  const size = bitLength(diff);
  const dcCode = dcTable[size];
  bw.write(dcCode.code, dcCode.length);
  if (size > 0) bw.write(diff < 0 ? diff + (1 << size) - 1 : diff, size);
  let zeros = 0;
  for (let k = 1; k < 64; k += 1) {
    const value = coefs[ZIGZAG[k]];
    if (value === 0) { zeros += 1; continue; }
    while (zeros > 15) {
      const zrl = acTable[0xf0];
      bw.write(zrl.code, zrl.length);
      zeros -= 16;
    }
    const bits = bitLength(value);
    const code = acTable[(zeros << 4) | bits];
    bw.write(code.code, code.length);
    bw.write(value < 0 ? value + (1 << bits) - 1 : value, bits);
    zeros = 0;
  }
  if (zeros > 0) {
    const eob = acTable[0x00];
    bw.write(eob.code, eob.length);
  }
}

function buildPlanes(width, height, data, mcuX, mcuY) {
  const pw = mcuX * 16; const ph = mcuY * 16;
  const yPlane = new Float32Array(pw * ph);
  const cw = mcuX * 8; const ch = mcuY * 8;
  const cbPlane = new Float32Array(cw * ch);
  const crPlane = new Float32Array(cw * ch);
  for (let y = 0; y < ph; y += 1) {
    const sy = y < height ? y : height - 1;
    for (let x = 0; x < pw; x += 1) {
      const sx = x < width ? x : width - 1;
      const s = (sy * width + sx) * 4;
      const r = data[s]; const g = data[s + 1]; const b = data[s + 2];
      yPlane[y * pw + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
    }
  }
  for (let cy = 0; cy < ch; cy += 1) {
    for (let cx = 0; cx < cw; cx += 1) {
      let r = 0; let g = 0; let b = 0; let n = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        const sy = Math.min(cy * 2 + dy, height - 1);
        for (let dx = 0; dx < 2; dx += 1) {
          const sx = Math.min(cx * 2 + dx, width - 1);
          const s = (sy * width + sx) * 4;
          r += data[s]; g += data[s + 1]; b += data[s + 2]; n += 1;
        }
      }
      r /= n; g /= n; b /= n;
      cbPlane[cy * cw + cx] = -0.168736 * r - 0.331264 * g + 0.5 * b;
      crPlane[cy * cw + cx] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
  }
  return { yPlane, pw, ph, cbPlane, crPlane, cw, ch };
}

/** 编码为基线 JPEG Buffer。 */
export function encodeJpeg(image, quality = 80) {
  const { width, height, data } = image;
  if (!width || !height || width > 65535 || height > 65535) throw new Error('JPEG 尺寸非法');
  if (!data || data.length < width * height * 4) throw new Error('JPEG 像素数据不足');
  const qLuma = scaleQuantTable(STD_LUMA_QUANT, quality);
  const qChroma = scaleQuantTable(STD_CHROMA_QUANT, quality);
  const dcLuma = buildEncodeTable(DC_LUMA_BITS, DC_LUMA_VALS);
  const acLuma = buildEncodeTable(AC_LUMA_BITS, AC_LUMA_VALS);
  const dcChroma = buildEncodeTable(DC_CHROMA_BITS, DC_CHROMA_VALS);
  const acChroma = buildEncodeTable(AC_CHROMA_BITS, AC_CHROMA_VALS);

  const mcuX = Math.ceil(width / 16); const mcuY = Math.ceil(height / 16);
  const { yPlane, pw, cbPlane, crPlane, cw, ch } = buildPlanes(width, height, data, mcuX, mcuY);
  const bw = new BitWriter();
  const yState = { dc: 0 }; const cbState = { dc: 0 }; const crState = { dc: 0 };

  for (let my = 0; my < mcuY; my += 1) {
    for (let mx = 0; mx < mcuX; mx += 1) {
      for (let by = 0; by < 2; by += 1) {
        for (let bx = 0; bx < 2; bx += 1) {
          fdctQuantize(yPlane, pw, mx * 16 + bx * 8, my * 16 + by * 8, qLuma);
          encodeBlock(bw, COEFS, dcLuma, acLuma, yState);
        }
      }
      fdctQuantize(cbPlane, cw, mx * 8, my * 8, qChroma);
      encodeBlock(bw, COEFS, dcChroma, acChroma, cbState);
      fdctQuantize(crPlane, cw, mx * 8, my * 8, qChroma);
      encodeBlock(bw, COEFS, dcChroma, acChroma, crState);
    }
  }
  const entropy = bw.finish();

  const app0 = segment(0xe0, Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  const dqtLuma = Buffer.alloc(65); dqtLuma[0] = 0x00;
  const dqtChroma = Buffer.alloc(65); dqtChroma[0] = 0x01;
  for (let i = 0; i < 64; i += 1) {
    dqtLuma[1 + i] = qLuma[ZIGZAG[i]];
    dqtChroma[1 + i] = qChroma[ZIGZAG[i]];
  }
  const sof = Buffer.alloc(15);
  sof[0] = 8; sof.writeUInt16BE(height, 1); sof.writeUInt16BE(width, 3);
  sof[5] = 3; sof[6] = 1; sof[7] = 0x22; sof[8] = 0; sof[9] = 2; sof[10] = 0x11; sof[11] = 1;
  sof[12] = 3; sof[13] = 0x11; sof[14] = 1;
  const dht = (cls, id, bits, vals) => {
    const payload = Buffer.alloc(1 + 16 + vals.length);
    payload[0] = (cls << 4) | id;
    for (let i = 0; i < 16; i += 1) payload[1 + i] = bits[i];
    for (let i = 0; i < vals.length; i += 1) payload[17 + i] = vals[i];
    return segment(0xc4, payload);
  };
  const sos = Buffer.from([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);

  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), app0, segment(0xdb, dqtLuma), segment(0xdb, dqtChroma), segment(0xc0, sof),
    dht(0, 0, DC_LUMA_BITS, DC_LUMA_VALS), dht(1, 0, AC_LUMA_BITS, AC_LUMA_VALS),
    dht(0, 1, DC_CHROMA_BITS, DC_CHROMA_VALS), dht(1, 1, AC_CHROMA_BITS, AC_CHROMA_VALS),
    segment(0xda, sos), entropy, Buffer.from([0xff, 0xd9]),
  ]);
}
