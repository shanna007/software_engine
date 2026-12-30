/**
 * 账号敏感字段加密（NFR-04 / FR-01）：users 表不保存学号/手机号明文。
 *
 *  - 加密：AES-256-GCM，密钥由 PII_ENCRYPTION_KEY 经 HKDF-SHA256 派生，每次随机 12 字节 IV；
 *          密文格式 `v1:` + base64url(iv[12] || authTag[16] || ciphertext)，带版本前缀便于轮换。
 *  - 检索哈希：HMAC-SHA256（独立派生密钥，确定性），用于按学号查找与 UNIQUE 绑定。
 *  - 仅使用 node:crypto；不缓存密钥材料到业务状态中。
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

export const PII_VERSION_PREFIX = 'v1:';

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const HKDF_SALT = Buffer.from('campus-market-pii-salt-v1', 'utf8');
const ENC_INFO = 'campus-market-pii-enc-v1';
const HASH_INFO = 'campus-market-pii-hash-v1';

function deriveKey(secret, info) {
  const material = Buffer.from(String(secret ?? ''), 'utf8');
  if (material.length === 0) throw new Error('PII encryption key is empty');
  return Buffer.from(hkdfSync('sha256', material, HKDF_SALT, Buffer.from(info, 'utf8'), KEY_BYTES));
}

/** 是否为本模块生成的带版本前缀密文。 */
export function isEncryptedPii(value) {
  return typeof value === 'string' && value.startsWith(PII_VERSION_PREFIX);
}

/**
 * 加密敏感字段；空值返回 null。
 * @param {string | null | undefined} plaintext
 * @param {string} secret PII_ENCRYPTION_KEY
 * @returns {string | null}
 */
export function encryptPii(plaintext, secret) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return null;
  const key = deriveKey(secret, ENC_INFO);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, tag, ciphertext]);
  return `${PII_VERSION_PREFIX}${payload.toString('base64url')}`;
}

/**
 * 解密敏感字段；格式/密钥/认证标签不匹配时抛错（调用方决定降级策略）。
 * @param {string} value
 * @param {string} secret PII_ENCRYPTION_KEY
 * @returns {string}
 */
export function decryptPii(value, secret) {
  if (!isEncryptedPii(value)) throw new Error('Unsupported PII ciphertext format');
  const raw = Buffer.from(value.slice(PII_VERSION_PREFIX.length), 'base64url');
  if (raw.length < IV_BYTES + TAG_BYTES) throw new Error('PII ciphertext is truncated');
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  const key = deriveKey(secret, ENC_INFO);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * 确定性检索哈希（HMAC-SHA256 十六进制）：同一密钥 + 同一明文 → 同一哈希，用于 UNIQUE 绑定与查找。
 * @param {string} value
 * @param {string} secret PII_ENCRYPTION_KEY
 * @returns {string}
 */
export function hashPii(value, secret) {
  const key = deriveKey(secret, HASH_INFO);
  return createHmac('sha256', key).update(String(value ?? ''), 'utf8').digest('hex');
}
