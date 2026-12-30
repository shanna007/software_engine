/**
 * FR-02 image storage helper: files are content-addressed (sha256) under an
 * upload directory next to DB_PATH (or UPLOAD_DIR), which can be pointed at
 * shared/object storage for horizontal scaling. Only metadata lives in SQLite.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  AppError,
  ERROR_CODES,
  LIMITS,
  assertImageConstraints,
  invalid,
  sha256Hex,
} from '../shared/index.mjs';

const STORAGE_KEY_RE = /^[a-f0-9]{64}$/;
/** JSON body budget for image upload routes: up to 9 images x 5 MB (~60 MB base64). */
export const IMAGE_JSON_MAX_BYTES = 64 * 1024 * 1024;

export function resolveUploadDir(env = process.env) {
  if (typeof env?.UPLOAD_DIR === 'string' && env.UPLOAD_DIR.trim()) {
    return path.resolve(env.UPLOAD_DIR.trim());
  }
  const dbPath = path.resolve(String(env?.DB_PATH ?? 'data/app.db'));
  return path.join(path.dirname(dbPath), 'uploads');
}

function decodeBase64(image) {
  const raw = image?.dataBase64;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw invalid('images.dataBase64', '必须提供 base64 编码的图片内容');
  }
  const comma = raw.indexOf(',');
  const payload = raw.startsWith('data:') && comma >= 0 ? raw.slice(comma + 1) : raw;
  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) throw invalid('images.dataBase64', '图片内容为空');
  return buffer;
}

/**
 * Validate (count, mime, <= 5 MB per file) and persist image buffers.
 * @returns {Array<{storageKey:string, mimeType:string, sizeBytes:number, sha256:string}>}
 */
export function storeImages(images, { env = process.env } = {}) {
  if (!Array.isArray(images)) throw invalid('images', '必须为图片数组');
  if (images.length === 0) return [];
  const decoded = images.map((image) => {
    if (!image || typeof image !== 'object') throw invalid('images', '图片必须为对象');
    const mimeType = String(image.mimeType ?? image.type ?? '').toLowerCase();
    const buffer = decodeBase64(image);
    assertImageConstraints(
      [{ mimeType, sizeBytes: buffer.length }],
      { existingCount: 0 },
    );
    return { image, buffer, mimeType };
  });
  assertImageConstraints(
    decoded.map((entry) => ({ mimeType: entry.mimeType, sizeBytes: entry.buffer.length })),
    { existingCount: 0 },
  );
  const dir = resolveUploadDir(env);
  fs.mkdirSync(dir, { recursive: true });
  return decoded.map(({ buffer, mimeType }) => {
    const digest = sha256Hex(buffer);
    const target = path.join(dir, digest);
    if (!fs.existsSync(target)) {
      const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(temp, buffer);
      fs.renameSync(temp, target);
    }
    return { storageKey: digest, mimeType, sizeBytes: buffer.length, sha256: digest };
  });
}

/** Read a stored image by content-addressed storage key. */
export function readStoredImage(storageKey, { env = process.env } = {}) {
  if (typeof storageKey !== 'string' || !STORAGE_KEY_RE.test(storageKey)) {
    throw new AppError(ERROR_CODES.NOT_FOUND, { message: '图片不存在' });
  }
  const file = path.join(resolveUploadDir(env), storageKey);
  if (!fs.existsSync(file)) throw new AppError(ERROR_CODES.NOT_FOUND, { message: '图片不存在' });
  return fs.readFileSync(file);
}

export { LIMITS as IMAGE_LIMITS };
