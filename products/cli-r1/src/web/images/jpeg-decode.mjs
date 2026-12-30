/**
 * 纯 Node.js 基线 JPEG（SOF0/SOF1，8 位）解码器：仅使用 Buffer/TypedArray，不依赖任何 npm 包。
 * 支持常见 YCbCr（4:4:4 / 4:2:2 / 4:2:0 / 4:4:0）与灰度、DRI 重启间隔；
 * 渐进式（SOF2）、CMYK、12 位等不支持的特性抛错，由上层回退保存原图。
 */
import { ZIGZAG, buildDecodeTable, dctMatrix } from './jpeg-tables.mjs';

class BitReader {
  constructor(buf, pos) {
    this.buf = buf; this.pos = pos; this.bitBuf = 0; this.bitCount = 0;
  }

  bit() {
    if (this.bitCount === 0) {
      if (this.pos >= this.buf.length) return 0;
      let b = this.buf[this.pos];
      if (b === 0xff) {
        const n = this.buf[this.pos + 1];
        if (n === 0x00) { this.pos += 2; b = 0xff; } else { return 0; }
      } else {
        this.pos += 1;
      }
      this.bitBuf = b; this.bitCount = 8;
    }
    this.bitCount -= 1;
    return (this.bitBuf >> this.bitCount) & 1;
  }

  receive(count) {
    let value = 0;
    for (let i = 0; i < count; i += 1) value = (value << 1) | this.bit();
    return value;
  }

  decode(table) {
    let code = 0;
    for (let len = 1; len <= 16; len += 1) {
      code = (code << 1) | this.bit();
      const symbol = table[len].get(code);
      if (symbol !== undefined) return symbol;
    }
    throw new Error('JPEG Huffman 解码失败');
  }

  /** 对齐到字节边界并跳过 RSTn 标记（0xFFD0-0xFFD7）。 */
  skipRestart() {
    this.bitCount = 0;
    while (this.pos + 1 < this.buf.length) {
      if (this.buf[this.pos] === 0xff) {
        const marker = this.buf[this.pos + 1];
        if (marker === 0xff) { this.pos += 1; continue; }
        if (marker >= 0xd0 && marker <= 0xd7) { this.pos += 2; return; }
        if (marker === 0x00) { this.pos += 2; continue; }
        return;
      }
      this.pos += 1;
    }
  }
}

function parseDQT(segment, quantTables) {
  let p = 0;
  while (p < segment.length) {
    const pq = segment[p] >> 4; const tq = segment[p] & 15; p += 1;
    const table = new Uint16Array(64);
    for (let i = 0; i < 64; i += 1) {
      if (pq === 0) { table[ZIGZAG[i]] = segment[p]; p += 1; } else { table[ZIGZAG[i]] = (segment[p] << 8) | segment[p + 1]; p += 2; }
    }
    quantTables[tq] = table;
  }
}

function parseDHT(segment, dcTables, acTables) {
  let p = 0;
  while (p + 17 <= segment.length) {
    const tc = segment[p] >> 4; const th = segment[p] & 15; p += 1;
    const bits = Array.from(segment.subarray(p, p + 16)); p += 16;
    const total = bits.reduce((sum, n) => sum + n, 0);
    const vals = Array.from(segment.subarray(p, p + total)); p += total;
    const table = buildDecodeTable(bits, vals);
    if (tc === 0) dcTables[th] = table; else acTables[th] = table;
  }
}

function parseSOF(segment) {
  const precision = segment[0];
  if (precision !== 8) throw new Error(`不支持的 JPEG 精度 ${precision}`);
  const height = (segment[1] << 8) | segment[2];
  const width = (segment[3] << 8) | segment[4];
  const count = segment[5];
  if (!width || !height || count < 1) throw new Error('JPEG 尺寸非法');
  if (width * height > 40_000_000) throw new Error('JPEG 像素规模过大，跳过重编码');
  const comps = [];
  let maxH = 1; let maxV = 1;
  for (let i = 0; i < count; i += 1) {
    const id = segment[6 + i * 3]; const hv = segment[7 + i * 3]; const tq = segment[8 + i * 3];
    const h = hv >> 4; const v = hv & 15;
    comps.push({ id, h, v, tq, dc: 0, bx: 0, by: 0 });
    if (h > maxH) maxH = h;
    if (v > maxV) maxV = v;
  }
  return {
    width, height, comps, maxH, maxV,
    mcusX: Math.ceil(width / (8 * maxH)), mcusY: Math.ceil(height / (8 * maxV)),
  };
}

function clamp8(value) {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

function extend(value, bits) {
  return value < (1 << (bits - 1)) ? value - (1 << bits) + 1 : value;
}

const MATRIX = dctMatrix();
const SCRATCH = { coef: new Float64Array(64), tmp: new Float64Array(64) };

function idctAndStore(comp) {
  const block = SCRATCH.coef; const tmp = SCRATCH.tmp;
  const plane = comp.plane; const planeW = comp.planeW;
  const x0 = comp.bx * 8; const y0 = comp.by * 8;
  let hasAc = false;
  for (let i = 1; i < 64; i += 1) if (block[i] !== 0) { hasAc = true; break; }
  if (!hasAc) {
    const flat = clamp8(Math.round(block[0] / 8 + 128));
    for (let y = 0; y < 8; y += 1) {
      const start = (y0 + y) * planeW + x0;
      plane.fill(flat, start, start + 8);
    }
    return;
  }
  for (let v = 0; v < 8; v += 1) {
    const row = v * 8;
    let zero = true;
    for (let u = 0; u < 8; u += 1) if (block[row + u] !== 0) { zero = false; break; }
    if (zero) { for (let x = 0; x < 8; x += 1) tmp[row + x] = 0; continue; }
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let u = 0; u < 8; u += 1) sum += block[row + u] * MATRIX[u * 8 + x];
      tmp[row + x] = sum;
    }
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 0; y < 8; y += 1) {
      let sum = 0;
      for (let v = 0; v < 8; v += 1) sum += MATRIX[v * 8 + y] * tmp[v * 8 + x];
      plane[(y0 + y) * planeW + x0 + x] = clamp8(Math.round(sum + 128));
    }
  }
}

function decodeBlock(br, comp, quantTables) {
  const block = SCRATCH.coef;
  block.fill(0);
  const quant = quantTables[comp.tq];
  if (!quant) throw new Error('JPEG 缺少量化表');
  const dcBits = br.decode(comp.dcTable);
  const diff = dcBits === 0 ? 0 : extend(br.receive(dcBits), dcBits);
  comp.dc += diff;
  block[0] = comp.dc * quant[0];
  let k = 1;
  while (k < 64) {
    const rs = br.decode(comp.acTable);
    const run = rs >> 4; const size = rs & 15;
    if (size === 0) {
      if (run === 15) { k += 16; continue; }
      break;
    }
    k += run;
    if (k > 63) break;
    const index = ZIGZAG[k];
    block[index] = extend(br.receive(size), size) * quant[index];
    k += 1;
  }
  idctAndStore(comp);
}

function toRgba(frame, comps) {
  const { width, height, comps: ordered, maxH, maxV } = frame;
  const data = new Uint8Array(width * height * 4);
  if (ordered.length === 1) {
    const c = comps[0];
    for (let y = 0; y < height; y += 1) {
      const sy = Math.floor((y * c.v) / maxV);
      for (let x = 0; x < width; x += 1) {
        const sx = Math.floor((x * c.h) / maxH);
        const value = c.plane[sy * c.planeW + sx];
        const o = (y * width + x) * 4;
        data[o] = value; data[o + 1] = value; data[o + 2] = value; data[o + 3] = 255;
      }
    }
    return { width, height, data };
  }
  if (ordered.length !== 3) throw new Error('仅支持 1 或 3 分量 JPEG');
  const [cy, ccb, ccr] = ordered.map((c) => comps.find((s) => s.id === c.id));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const Y = cy.plane[Math.floor((y * cy.v) / maxV) * cy.planeW + Math.floor((x * cy.h) / maxH)];
      const Cb = ccb.plane[Math.floor((y * ccb.v) / maxV) * ccb.planeW + Math.floor((x * ccb.h) / maxH)] - 128;
      const Cr = ccr.plane[Math.floor((y * ccr.v) / maxV) * ccr.planeW + Math.floor((x * ccr.h) / maxH)] - 128;
      const o = (y * width + x) * 4;
      data[o] = clamp8(Math.round(Y + 1.402 * Cr));
      data[o + 1] = clamp8(Math.round(Y - 0.344136 * Cb - 0.714136 * Cr));
      data[o + 2] = clamp8(Math.round(Y + 1.772 * Cb));
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

function decodeScan(buf, start, sos, decoder, restartInterval) {
  const { frame, quantTables, dcTables, acTables } = decoder;
  const ns = sos[0];
  if (ns !== frame.comps.length) throw new Error('不支持非交错 JPEG 扫描');
  const scanComps = [];
  for (let i = 0; i < ns; i += 1) {
    const id = sos[1 + i * 2];
    const tables = sos[2 + i * 2];
    const comp = frame.comps.find((c) => c.id === id);
    if (!comp) throw new Error('JPEG 扫描分量缺失');
    comp.dcTable = dcTables[tables >> 4];
    comp.acTable = acTables[tables & 15];
    if (!comp.dcTable || !comp.acTable) throw new Error('JPEG 缺少 Huffman 表');
    comp.dc = 0;
    comp.planeW = frame.mcusX * 8 * comp.h;
    comp.planeH = frame.mcusY * 8 * comp.v;
    comp.plane = new Uint8Array(comp.planeW * comp.planeH);
    scanComps.push(comp);
  }
  const br = new BitReader(buf, start);
  const totalMcus = frame.mcusX * frame.mcusY;
  let mcuIndex = 0;
  for (let my = 0; my < frame.mcusY; my += 1) {
    for (let mx = 0; mx < frame.mcusX; mx += 1) {
      for (const comp of scanComps) {
        for (let v = 0; v < comp.v; v += 1) {
          for (let h = 0; h < comp.h; h += 1) {
            comp.bx = mx * comp.h + h;
            comp.by = my * comp.v + v;
            decodeBlock(br, comp, quantTables);
          }
        }
      }
      mcuIndex += 1;
      if (restartInterval > 0 && mcuIndex % restartInterval === 0 && mcuIndex < totalMcus) {
        br.skipRestart();
        for (const comp of scanComps) comp.dc = 0;
      }
    }
  }
  return toRgba(frame, scanComps);
}

/** 解码基线 JPEG 为 { width, height, data: Uint8Array(RGBA) }。 */
export function decodeJpeg(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error('不是有效的 JPEG 文件');
  }
  const decoder = { frame: null, quantTables: [], dcTables: [], acTables: [] };
  let restartInterval = 0;
  let pos = 2;
  while (pos + 4 <= buffer.length) {
    if (buffer[pos] !== 0xff) { pos += 1; continue; }
    const marker = buffer[pos + 1];
    pos += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) break;
    const length = (buffer[pos] << 8) | buffer[pos + 1];
    if (length < 2) throw new Error('JPEG 段长度非法');
    const segment = buffer.subarray(pos + 2, pos + length);
    pos += length;
    if (marker === 0xdb) parseDQT(segment, decoder.quantTables);
    else if (marker === 0xc4) parseDHT(segment, decoder.dcTables, decoder.acTables);
    else if (marker === 0xdd) restartInterval = (segment[0] << 8) | segment[1];
    else if (marker === 0xc0 || marker === 0xc1) decoder.frame = parseSOF(segment);
    else if (marker === 0xc2 || marker === 0xc3 || marker === 0xc5 || marker === 0xc6 || marker === 0xc7
      || marker === 0xc9 || marker === 0xca || marker === 0xcb || marker === 0xcd || marker === 0xce || marker === 0xcf) {
      throw new Error('不支持渐进式/无损 JPEG');
    } else if (marker === 0xda) {
      if (!decoder.frame) throw new Error('JPEG 缺少 SOF');
      return decodeScan(buffer, pos, segment, decoder, restartInterval);
    }
  }
  throw new Error('JPEG 缺少扫描数据');
}
