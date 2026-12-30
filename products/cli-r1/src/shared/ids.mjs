/**
 * 标识符、随机令牌与签名原语（仅使用 node:crypto）。
 *  - 业务主键：`<prefix>_<32 位十六进制>`，全局唯一、URL 安全；
 *  - 订单号：`O<YYYYMMDD><12 位大写十六进制>`，可读、可用于审计日志按订单号检索（audit_logs.order_no 建索引）；
 *  - 支付回调签名：HMAC-SHA256(secret, rawBody) → hex，放在请求头 x-payment-signature，格式 `sha256=<hex>`。
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

/** 生成带前缀的唯一 ID，如 newId('ord') → 'ord_3f2a...'。 */
export function newId(prefix = 'id') {
  const raw = randomUUID().replace(/-/g, '');
  return prefix ? `${prefix}_${raw}` : raw;
}

/** 生成随机不透明令牌（base64url），默认 32 字节。 */
export function newToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

/** 生成随机请求/链路 ID（用于结构化日志串联）。 */
export function newRequestId() {
  return randomUUID();
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 生成订单号：O + UTC 日期 + 12 位大写十六进制随机数（例：O20261228A1B2C3D4E5F6）。 */
export function newOrderNo(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const ymd = `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
  const random = randomBytes(6).toString('hex').toUpperCase();
  return `O${ymd}${random}`;
}

export const ORDER_NO_PATTERN = /^O\d{8}[0-9A-F]{12}$/;

export function isOrderNo(value) {
  return typeof value === 'string' && ORDER_NO_PATTERN.test(value);
}

/** 生成带前缀的支付沙箱交易号，如 'sbx_tx_<32hex>'。 */
export function newProviderTransactionId() {
  return `sbx_tx_${randomUUID().replace(/-/g, '')}`;
}

/** sha256 十六进制摘要（字符串或 Buffer）。 */
export function sha256Hex(input) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(String(input ?? ''), 'utf8');
  return createHash('sha256').update(data).digest('hex');
}

/** HMAC-SHA256 十六进制签名（字符串或 Buffer 载荷）。 */
export function hmacSha256Hex(secret, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8');
  return createHmac('sha256', String(secret ?? '')).update(data).digest('hex');
}

/** 常量时间比较两个十六进制/ASCII 字符串（统一小写后比较）。 */
export function timingSafeEqualHex(a, b) {
  const left = Buffer.from(String(a ?? '').trim().toLowerCase(), 'utf8');
  const right = Buffer.from(String(b ?? '').trim().toLowerCase(), 'utf8');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
