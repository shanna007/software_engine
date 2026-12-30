/**
 * 个人敏感字段加密与确定性检索哈希（NFR-04）。
 *
 *  - 加密：AES-256-GCM，随机 96-bit IV，密文固定以 `v1:` 开头；
 *  - 密钥：HKDF-SHA256(PII_ENCRYPTION_KEY) 派生 32 字节加密密钥 + 32 字节 HMAC 密钥；
 *  - 哈希：HMAC-SHA256 十六进制（按作用域分离），用于学号/手机号等值查找与唯一绑定；
 *  - 本模块不缓存明文，也不把任何原始学号/手机号写入日志或错误 details。
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { maskPhone, maskStudentId } from '../shared/redaction.mjs';

export const PII_CIPHER_PREFIX = 'v1:';
const AAD = Buffer.from('campus-market:pii:v1', 'utf8');
const HKDF_SALT = Buffer.from('campus-market:pii:salt:v1', 'utf8');
const IV_BYTES = 12;
const TAG_BYTES = 16;

function deriveKeys(secret) {
  if (typeof secret !== 'string' || secret.trim() === '') {
    throw new Error('PII_ENCRYPTION_KEY 不能为空');
  }
  const okm = Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), HKDF_SALT, Buffer.from('campus-market:pii:keys:v1', 'utf8'), 64),
  );
  return { encKey: okm.subarray(0, 32), macKey: okm.subarray(32, 64) };
}

export function normalizePii(value) {
  return String(value ?? '').trim();
}

export function isEncryptedPii(value) {
  return typeof value === 'string' && value.startsWith(PII_CIPHER_PREFIX) && value.length > PII_CIPHER_PREFIX.length + 24;
}

/** 加密敏感字段；空值返回 null；输出 `v1:<base64url(iv|tag|ciphertext)>`。 */
export function encryptPii(plain, secret) {
  const text = normalizePii(plain);
  if (!text) return null;
  const { encKey } = deriveKeys(secret);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PII_CIPHER_PREFIX}${Buffer.concat([iv, tag, ciphertext]).toString('base64url')}`;
}

/** 解密敏感字段；格式错误、认证失败或密钥不匹配统一抛脱敏后的内部错误。 */
export function decryptPii(payload, secret) {
  if (!isEncryptedPii(payload)) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, '敏感字段密文格式不合法');
  }
  try {
    const { encKey } = deriveKeys(secret);
    const raw = Buffer.from(payload.slice(PII_CIPHER_PREFIX.length), 'base64url');
    if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error('payload too short');
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', encKey, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, '敏感字段解密失败');
  }
}

/** 作用域分离的确定性 HMAC-SHA256（十六进制），用于等值查询与唯一约束。 */
export function hashPii(value, secret, scope = 'pii') {
  const text = normalizePii(value);
  if (!text) return null;
  const { macKey } = deriveKeys(secret);
  return createHmac('sha256', macKey).update(`${scope}\u0000${text}`, 'utf8').digest('hex');
}

export function hashStudentId(studentId, secret) {
  return hashPii(studentId, secret, 'student_id');
}

export function hashPhone(phone, secret) {
  return hashPii(phone, secret, 'phone');
}

export function encryptStudentId(studentId, secret) {
  return encryptPii(validateStudentIdForPii(studentId), secret);
}

export function encryptPhone(phone, secret) {
  const normalized = normalizePii(phone);
  return normalized ? encryptPii(normalized, secret) : null;
}

function validateStudentIdForPii(studentId) {
  const text = normalizePii(studentId);
  if (!text) throw new Error('学号不能为空');
  return text;
}

export function maskedStudentId(studentId) {
  return maskStudentId(normalizePii(studentId));
}

export function maskedPhone(phone) {
  return maskPhone(normalizePii(phone));
}
