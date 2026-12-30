/**
 * FR-02 media pipeline: decode base64 -> enforce count/MIME/<=5 MB -> probe
 * real magic bytes and dimensions -> losslessly auto-compress PNG (zlib level 9)
 * -> store bytes as content-addressed objects on disk (sha256 file names).
 * SQLite only keeps image metadata; UPLOAD_DIR may point at shared storage.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AppError, ERROR_CODES, LIMITS, assertImageConstraints, invalid, sha256Hex,
} from '../shared/index.mjs';

/** JSON body budget for upload routes: 9 images x 5 MB (~60 MB base64) + metadata. */
export const IMAGE_JSON_MAX_BYTES = 64 * 1024 * 1024;
const STORAGE_KEY_RE = /^[a-f0-9]{64}$/;
const MAX_INFLATED_PNG_BYTES = 64 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Upload directory: UPLOAD_DIR wins, otherwise `uploads/` next to DB_PATH. */
export function resolveMediaDir(env = process.env) {
  if (typeof env?.UPLOAD_DIR === 'string' && env.UPLOAD_DIR.trim()) {
    return path.resolve(env.UPLOAD_DIR.trim());
  }
  const dbPath = path.resolve(String(env?.DB_PATH ?? 'data/app.db'));
  return path.join(path.dirname(dbPath), 'uploads');
}

/* ------------------------------------------------------------------ PNG */
let crcTable = null;
function crc32(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer) >>> 0;
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function readPngChunks(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const dataEnd = offset + 8 + length;
    if (dataEnd + 4 > buffer.length) return null;
    if (buffer.readUInt32BE(dataEnd) !== crc32(buffer.subarray(offset + 4, dataEnd))) return null;
    chunks.push({ type, raw: buffer.subarray(offset, dataEnd + 4), data: buffer.subarray(offset + 8, dataEnd) });
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }
  return chunks.length && chunks[chunks.length - 1].type === 'IEND' ? chunks : null;
}

function buildPngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function readIdatStream(chunks) {
  const idat = chunks.filter((c) => c.type === 'IDAT').map((c) => c.data);
  return idat.length ? zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: MAX_INFLATED_PNG_BYTES }) : null;
}

/**
 * Losslessly recompress a PNG: inflate all IDAT streams, deflate them again at
 * level 9 into one IDAT chunk, keep every other chunk byte-for-byte.
 * Returns the smaller buffer, or null when invalid or when nothing is saved.
 */
export function recompressPng(buffer) {
  const chunks = readPngChunks(buffer);
  if (!chunks || chunks[0].type !== 'IHDR' || chunks[0].data.length < 13) return null;
  try {
    const raw = readIdatStream(chunks);
    if (!raw) return null;
    const rebuilt = Buffer.concat([
      PNG_SIGNATURE,
      ...chunks.flatMap((c, index) => {
        if (c.type !== 'IDAT') return [c.raw];
        const first = chunks.findIndex((entry) => entry.type === 'IDAT') === index;
        return first ? [buildPngChunk('IDAT', zlib.deflateSync(raw, { level: 9, memLevel: 9 }))] : [];
      }),
    ]);
    if (rebuilt.length >= buffer.length) return null;
    const check = readPngChunks(rebuilt);
    // Verify the rebuilt stream still inflates to exactly the original pixels.
    return check && readIdatStream(check)?.equals(raw) ? rebuilt : null;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- probe */
function probePng(buffer) {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return { width: buffer.readUInt32BE(16) || null, height: buffer.readUInt32BE(20) || null };
}

function probeJpeg(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) break;
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof && offset + 9 <= buffer.length) {
      return { width: buffer.readUInt16BE(offset + 7) || null, height: buffer.readUInt16BE(offset + 5) || null };
    }
    offset += 2 + length;
  }
  return { width: null, height: null };
}

function probeGif(buffer) {
  if (buffer.length < 10) return null;
  const magic = buffer.toString('latin1', 0, 6);
  if (magic !== 'GIF87a' && magic !== 'GIF89a') return null;
  return { width: buffer.readUInt16LE(6) || null, height: buffer.readUInt16LE(8) || null };
}

function probeWebp(buffer) {
  if (buffer.length < 30) return null;
  if (buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return null;
  const format = buffer.toString('latin1', 12, 16);
  if (format === 'VP8X') return { width: buffer.readUIntLE(24, 3) + 1, height: buffer.readUIntLE(27, 3) + 1 };
  if (format === 'VP8 ') {
    if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return null;
    return { width: (buffer.readUInt16LE(26) & 0x3fff) || null, height: (buffer.readUInt16LE(28) & 0x3fff) || null };
  }
  if (format === 'VP8L') {
    if (buffer[20] !== 0x2f) return null;
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** Verify the declared MIME type against real bytes and return dimensions. */
export function probeImage(buffer, mimeType, index = 0) {
  const probes = { 'image/png': probePng, 'image/jpeg': probeJpeg, 'image/gif': probeGif, 'image/webp': probeWebp };
  const dims = probes[mimeType]?.(buffer);
  if (!dims) {
    throw new AppError(ERROR_CODES.IMAGE_TYPE_UNSUPPORTED, {
      details: { index, mimeType, reason: '文件内容与声明的图片格式不符' },
    });
  }
  return { width: dims.width ?? null, height: dims.height ?? null };
}

/* --------------------------------------------------------------- decode */
function decodeBase64Image(image, index) {
  if (!image || typeof image !== 'object' || Array.isArray(image)) throw invalid(`images[${index}]`, '图片必须为对象');
  const mimeType = String(image.mimeType ?? image.type ?? image.mime ?? '').split(';')[0].trim().toLowerCase();
  if (!LIMITS.IMAGE_MIME_TYPES.includes(mimeType)) {
    throw new AppError(ERROR_CODES.IMAGE_TYPE_UNSUPPORTED, { details: { index, mimeType, allowed: LIMITS.IMAGE_MIME_TYPES } });
  }
  const raw = image.dataBase64 ?? image.data ?? image.base64;
  if (typeof raw !== 'string' || !raw.trim()) throw invalid(`images[${index}].dataBase64`, '必须提供 base64 编码的图片内容');
  const comma = raw.indexOf(',');
  const compact = (raw.startsWith('data:') && comma >= 0 ? raw.slice(comma + 1) : raw).replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) {
    throw invalid(`images[${index}].dataBase64`, '不是合法的 base64 图片数据');
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length === 0) throw invalid(`images[${index}].dataBase64`, '图片内容为空');
  return { mimeType, buffer };
}

function declaredSize(image) {
  const value = image?.sizeBytes ?? image?.size;
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * Validate and normalize one image without touching disk.
 * @returns {{mimeType:string, buffer:Buffer, width:number|null, height:number|null,
 *   originalBytes:number, storedBytes:number, compressed:boolean, sha256:string}}
 */
export function prepareImage(image, index = 0) {
  const { mimeType, buffer } = decodeBase64Image(image, index);
  const originalBytes = buffer.length;
  if (originalBytes > LIMITS.IMAGE_MAX_BYTES) {
    throw new AppError(ERROR_CODES.IMAGE_TOO_LARGE, { details: { index, sizeBytes: originalBytes, maxBytes: LIMITS.IMAGE_MAX_BYTES } });
  }
  const { width, height } = probeImage(buffer, mimeType, index);
  const smaller = mimeType === 'image/png' ? recompressPng(buffer) : null;
  const stored = smaller && smaller.length < originalBytes ? smaller : buffer;
  return {
    mimeType, buffer: stored, width, height, originalBytes,
    storedBytes: stored.length, compressed: stored !== buffer, sha256: sha256Hex(stored),
  };
}

/**
 * Enforce count (<= 9 total) / MIME / size (<= 5 MB each) on the declared shape,
 * then decode, probe and auto-compress every image.
 */
export function prepareImages(images, { existingCount = 0 } = {}) {
  if (!Array.isArray(images)) throw invalid('images', '必须为图片数组');
  assertImageConstraints(
    images.map((image) => ({
      mimeType: String(image?.mimeType ?? image?.type ?? image?.mime ?? '').split(';')[0].trim().toLowerCase(),
      sizeBytes: declaredSize(image),
    })),
    { existingCount },
  );
  const prepared = images.map((image, index) => prepareImage(image, index));
  // Re-check with the real (possibly compressed) byte sizes before any DB write.
  assertImageConstraints(
    prepared.map((image) => ({ mimeType: image.mimeType, sizeBytes: image.storedBytes })),
    { existingCount },
  );
  return prepared;
}

/* -------------------------------------------------------------- storage */
function assertStorageKey(storageKey) {
  if (typeof storageKey !== 'string' || !STORAGE_KEY_RE.test(storageKey)) {
    throw new AppError(ERROR_CODES.NOT_FOUND, { message: '图片不存在' });
  }
}

/** Derive a deterministic 64-hex alias key when the canonical sha256 key is taken. */
export function deriveStorageKey(digest, productId, sortOrder, attempt = 0) {
  return sha256Hex(`${digest}:${productId}:${sortOrder}:${attempt}`);
}

/** Atomically write bytes under `uploads/<storageKey>` (idempotent for same content). */
export function writeContentObject(buffer, storageKey, { env = process.env } = {}) {
  assertStorageKey(storageKey);
  const dir = resolveMediaDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, storageKey);
  if (fs.existsSync(target)) return storageKey;
  const temp = path.join(dir, `.${storageKey}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  fs.writeFileSync(temp, buffer);
  fs.renameSync(temp, target);
  return storageKey;
}

/** Read an object by storage key; 404 when the metadata key or the file is missing. */
export function readStoredImage(storageKey, { env = process.env } = {}) {
  assertStorageKey(storageKey);
  const file = path.join(resolveMediaDir(env), storageKey);
  if (!fs.existsSync(file)) throw new AppError(ERROR_CODES.NOT_FOUND, { message: '图片不存在' });
  return fs.readFileSync(file);
}

/** Best-effort cleanup used when a surrounding SQLite transaction rolls back. */
export function removeStoredObjects(storageKeys, { env = process.env } = {}) {
  for (const key of storageKeys ?? []) {
    if (typeof key !== 'string' || !STORAGE_KEY_RE.test(key)) continue;
    try {
      fs.unlinkSync(path.join(resolveMediaDir(env), key));
    } catch {
      // Already gone or never written; nothing to clean up.
    }
  }
}

export { LIMITS as IMAGE_LIMITS };
