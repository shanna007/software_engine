/**
 * Cryptography helpers built only on node:crypto.
 *  - PII (studentId, phone) is encrypted at rest with AES-256-GCM and indexed
 *    through a deterministic HMAC hash (NFR-04).
 *  - Session tokens, payment callbacks and SSO tickets use HMAC-SHA256.
 *  - No password hashing exists because the product has no password system.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { AppError, ERROR_CODES } from './errors.mjs';

const PII_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function assertSecret(secret) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '加密密钥不能为空' });
  }
  return secret;
}

/** Domain-separated 32-byte key derivation. */
export function deriveKey(secret, purpose) {
  assertSecret(secret);
  return createHmac('sha256', secret).update(String(purpose)).digest();
}

function encryptWithKey(plaintext, key) {
  if (plaintext === null || plaintext === undefined) return null;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PII_VERSION}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decryptWithKey(payload, key) {
  if (payload === null || payload === undefined) return null;
  try {
    const parts = String(payload).split('.');
    if (parts.length !== 4 || parts[0] !== PII_VERSION) throw new Error('unsupported format');
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('bad iv/tag');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch (cause) {
    throw new AppError(ERROR_CODES.CRYPTO_ERROR, { message: '敏感字段解密失败', cause });
  }
}

/** Encrypt one PII value with AES-256-GCM. Null/undefined pass through as null. */
export function encryptPii(plaintext, secret) {
  return encryptWithKey(plaintext, deriveKey(secret, 'campus-market:pii-encrypt:v1'));
}

/** Decrypt a value produced by encryptPii. */
export function decryptPii(payload, secret) {
  return decryptWithKey(payload, deriveKey(secret, 'campus-market:pii-encrypt:v1'));
}

/** Deterministic lookup hash for encrypted PII columns (never reversible). */
export function hashPii(value, secret) {
  if (value === null || value === undefined) return null;
  const key = deriveKey(secret, 'campus-market:pii-index:v1');
  return createHmac('sha256', key).update(String(value).trim()).digest('hex');
}

export function maskStudentId(studentId) {
  if (studentId === null || studentId === undefined) return null;
  const text = String(studentId).trim();
  if (text.length <= 2) return `${text.slice(0, 1)}***`;
  if (text.length <= 4) return `${text.slice(0, 1)}***${text.slice(-1)}`;
  return `${text.slice(0, 2)}****${text.slice(-2)}`;
}

export function maskPhone(phone) {
  if (phone === null || phone === undefined) return null;
  const text = String(phone).trim();
  if (text.length <= 4) return '****';
  if (text.length <= 7) return `${text.slice(0, 1)}****${text.slice(-2)}`;
  return `${text.slice(0, 3)}****${text.slice(-4)}`;
}

/**
 * Create a reusable PII protector (keys derived once). Services should keep one
 * instance per process and pass it to repositories.
 */
export function createPiiProtector(secret) {
  assertSecret(secret);
  const encryptKey = deriveKey(secret, 'campus-market:pii-encrypt:v1');
  const indexKey = deriveKey(secret, 'campus-market:pii-index:v1');
  return Object.freeze({
    encrypt: (plaintext) => encryptWithKey(plaintext, encryptKey),
    decrypt: (payload) => decryptWithKey(payload, encryptKey),
    hash: (value) => (value === null || value === undefined
      ? null
      : createHmac('sha256', indexKey).update(String(value).trim()).digest('hex')),
    maskStudentId,
    maskPhone,
  });
}

/** Cryptographically random URL-safe token. */
export function randomToken(bytes = 32) {
  if (!Number.isInteger(bytes) || bytes < 8) throw new RangeError('token must be at least 8 bytes');
  return randomBytes(bytes).toString('base64url');
}

export function hmacHex(secret, data) {
  assertSecret(secret);
  return createHmac('sha256', secret).update(data).digest('hex');
}

export function hmacBase64Url(secret, data) {
  assertSecret(secret);
  return createHmac('sha256', secret).update(data).digest('base64url');
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Constant-time string comparison (length differences return false). */
export function safeEqual(left, right) {
  const a = Buffer.from(String(left), 'utf8');
  const b = Buffer.from(String(right), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Sign a JSON payload as `<base64url(json)>.<base64url(hmac)>` (HS256-like).
 * Used for campus SSO tickets; session tokens are opaque random values instead.
 */
export function signToken(payload, secret, { ttlMs, now = Date.now() } = {}) {
  assertSecret(secret);
  const nowSec = Math.floor(now / 1000);
  const body = { ...payload, iat: payload.iat ?? nowSec };
  if (ttlMs !== undefined) body.exp = Math.floor((now + ttlMs) / 1000);
  if (!Number.isInteger(body.exp)) throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '签名令牌必须包含 exp' });
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const signature = hmacBase64Url(secret, `token:${encoded}`);
  return `${encoded}.${signature}`;
}

/**
 * Verify a token created by signToken. Throws AUTH_TICKET_INVALID by default.
 * @returns {Record<string, any>} decoded payload
 */
export function verifyToken(token, secret, { now = Date.now(), errorCode = ERROR_CODES.AUTH_TICKET_INVALID } = {}) {
  const fail = (reason) => new AppError(errorCode, { message: '令牌无效或已过期', details: { reason } });
  if (typeof token !== 'string') throw fail('missing');
  const parts = token.split('.');
  if (parts.length !== 2) throw fail('format');
  const [encoded, signature] = parts;
  const expected = hmacBase64Url(secret, `token:${encoded}`);
  if (!safeEqual(signature, expected)) throw fail('signature');
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw fail('payload');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw fail('payload');
  const nowSec = Math.floor(now / 1000);
  if (!Number.isInteger(payload.exp) || payload.exp <= nowSec) throw fail('expired');
  if (Number.isInteger(payload.iat) && payload.iat > nowSec + 300) throw fail('iat');
  return payload;
}
