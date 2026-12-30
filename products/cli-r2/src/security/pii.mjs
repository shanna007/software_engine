/**
 * PII protection for personal sensitive fields (NFR-04).
 *
 * Storage rules (enforced by migration 001 columns):
 *  - `student_id_hash` / `phone_hash`: deterministic HMAC for lookup only
 *  - `student_id_enc` / `phone_enc`: AES-256-GCM ciphertext (never plaintext)
 *  - `student_id_masked` / `phone_masked`: display masks safe for responses
 *
 * Response rules:
 *  - API payloads are passed through sanitizePayload(): raw studentId/phone
 *    keys are replaced by masks, encrypted/hash columns and credentials are
 *    dropped entirely. assertNoRawPii() is available for leak regression tests.
 */
import {
  AppError,
  ERROR_CODES,
  createPiiProtector,
  invalid,
  parseId,
  resolvePiiSecret,
  withWriteTransaction,
} from '../shared/index.mjs';

/** Keys (normalized: lowercase, no `_`/`-`/spaces) that must never leave the server. */
const DROP_KEYS = new Set([
  'studentidenc', 'studentidhash',
  'phoneenc', 'phonehash',
  'password', 'passwordhash', 'passwordplain',
  'accesstoken', 'refreshtoken', 'accesstokenhash', 'refreshtokenhash', 'tokenhash', 'token',
  'ssoticket', 'cookie', 'setcookie', 'authorization',
  'secret', 'clientsecret', 'apikey', 'privatekey',
]);

const STUDENT_MASK_KEYS = new Set(['studentid', 'studentno', 'studentnumber']);
const PHONE_MASK_KEYS = new Set(['phone', 'phonenumber', 'mobile', 'mobilenumber', 'telephone', 'tel']);

const normalizeKey = (key) => String(key).replace(/[_\-\s]/g, '').toLowerCase();

function maskValue(kind, value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return '[MASKED]';
  const text = String(value).trim();
  if (!text) return '';
  if (kind === 'student') {
    if (text.length <= 2) return `${text.slice(0, 1)}***`;
    if (text.length <= 4) return `${text.slice(0, 1)}***${text.slice(-1)}`;
    return `${text.slice(0, 2)}****${text.slice(-2)}`;
  }
  if (text.length <= 4) return '****';
  if (text.length <= 7) return `${text.slice(0, 1)}****${text.slice(-2)}`;
  return `${text.slice(0, 3)}****${text.slice(-4)}`;
}

function sanitizeValue(value, seen) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, seen));
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    const normalized = normalizeKey(key);
    if (DROP_KEYS.has(normalized)) continue;
    if (STUDENT_MASK_KEYS.has(normalized)) { out[key] = maskValue('student', child); continue; }
    if (PHONE_MASK_KEYS.has(normalized)) { out[key] = maskValue('phone', child); continue; }
    out[key] = sanitizeValue(child, seen);
  }
  return out;
}

/**
 * Deep-clone a response payload with raw PII masked and credentials removed.
 * Safe for any JSON-shaped value; non-object values pass through unchanged.
 */
export function sanitizePayload(payload) {
  return sanitizeValue(payload, new WeakSet());
}

export function scrubResponse(payload) {
  return sanitizePayload(payload);
}

/** True when any known raw value still appears verbatim in a serialized payload. */
export function containsRawPii(payload, rawValues = []) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
  return rawValues.some((value) => {
    if (value === null || value === undefined) return false;
    const needle = String(value);
    return needle.length > 0 && text.includes(needle);
  });
}

export function assertNoRawPii(payload, rawValues = []) {
  if (containsRawPii(payload, rawValues)) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, { message: '响应包含未脱敏的个人敏感字段' });
  }
  return payload;
}

export function createPiiService(env = process.env) {
  return createPiiProtector(resolvePiiSecret(env));
}

function hasValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

/**
 * Convert plaintext identity fields into the encrypted/hashed/masked columns
 * stored in `users`. Null inputs stay null so optional phone is supported.
 */
export function protectIdentity(pii, { studentId = null, phone = null } = {}) {
  if (!pii || typeof pii.encrypt !== 'function' || typeof pii.hash !== 'function') {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: 'protectIdentity 需要 pii protector' });
  }
  const hasStudent = hasValue(studentId);
  const hasPhone = hasValue(phone);
  return {
    student_id_hash: hasStudent ? pii.hash(studentId) : null,
    student_id_enc: hasStudent ? pii.encrypt(String(studentId).trim()) : null,
    student_id_masked: hasStudent
      ? (typeof pii.maskStudentId === 'function' ? pii.maskStudentId(studentId) : maskValue('student', studentId))
      : null,
    phone_hash: hasPhone ? pii.hash(phone) : null,
    phone_enc: hasPhone ? pii.encrypt(String(phone).trim()) : null,
    phone_masked: hasPhone
      ? (typeof pii.maskPhone === 'function' ? pii.maskPhone(phone) : maskValue('phone', phone))
      : null,
  };
}

/** Internal-only decryption for authorized workflows (never return this object). */
export function revealIdentity(pii, row = {}) {
  if (!pii || typeof pii.decrypt !== 'function') {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: 'revealIdentity 需要 pii protector' });
  }
  const studentEnc = row.student_id_enc ?? row.studentIdEnc ?? null;
  const phoneEnc = row.phone_enc ?? row.phoneEnc ?? null;
  return {
    studentId: studentEnc ? pii.decrypt(studentEnc) : null,
    phone: phoneEnc ? pii.decrypt(phoneEnc) : null,
  };
}

const PHONE_PATTERN = /^[0-9+\-\s]{5,20}$/;

/**
 * Persist a user's phone in encrypted form inside a SQLite write transaction.
 * Returns only masked metadata; plaintext and ciphertext never leave this call.
 */
export function updateUserPhone(db, { userId, phone, pii, now = new Date() } = {}) {
  const id = parseId(userId, 'userId');
  if (!pii || typeof pii.encrypt !== 'function') {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: 'updateUserPhone 需要 pii protector' });
  }
  const raw = phone === null || phone === undefined ? '' : String(phone).trim();
  if (raw && !PHONE_PATTERN.test(raw)) throw invalid('phone', '必须为 5-20 位电话号码');
  const updatedAt = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
    if (!existing) throw new AppError(ERROR_CODES.NOT_FOUND, { message: '用户不存在' });
    const columns = raw
      ? {
        phone_hash: pii.hash(raw),
        phone_enc: pii.encrypt(raw),
        phone_masked: typeof pii.maskPhone === 'function' ? pii.maskPhone(raw) : maskValue('phone', raw),
      }
      : { phone_hash: null, phone_enc: null, phone_masked: null };
    db.prepare(`
      UPDATE users SET phone_hash = ?, phone_enc = ?, phone_masked = ?, updated_at = ? WHERE id = ?
    `).run(columns.phone_hash, columns.phone_enc, columns.phone_masked, updatedAt, id);
    return { userId: id, phoneMasked: columns.phone_masked, updatedAt };
  });
}
