/**
 * 支付回调契约（FR-06 / 沙箱支付，不接入任何付费第三方服务）。
 *
 * 回调请求：POST /api/payments/callback
 *   Header  x-payment-signature: sha256=<hex(HMAC-SHA256(secret, 原始请求体字节))>
 *           x-payment-token: <callbackToken>（可选；body.callbackToken 缺失时使用）
 *   Body    { callbackToken, orderNo, amountCents, providerTransactionId, status: 'succeeded'|'failed', paidAt? }
 *
 * 幂等规则：
 *  - 验签必须基于「原始请求体字节」且先于任何业务处理；验签失败不消耗令牌、不改订单；
 *  - payment_callbacks.callback_token 为主键/唯一键，首次合法回调在写事务内落库并推进订单；
 *  - 相同 callbackToken 的后续回调一律返回 { result: 'duplicate', duplicate: true }，不重复入账、不重复发货；
 *  - 幂等记录持久化在 SQLite 中，服务重启后重复回调仍命中去重。
 */
import { PAYMENT } from './constants.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';
import { hmacSha256Hex, newId, newProviderTransactionId, newToken, timingSafeEqualHex } from './ids.mjs';
import { isCents } from './money.mjs';
import { nowIso } from './time.mjs';
import { isPlainObject } from './validation.mjs';

export const PAYMENT_SANDBOX_PROVIDER = PAYMENT.PROVIDER_SANDBOX;
export const PAYMENT_SIGNATURE_HEADER = PAYMENT.SIGNATURE_HEADER;
export const PAYMENT_TOKEN_HEADER = PAYMENT.TOKEN_HEADER;
export const PAYMENT_CALLBACK_PATH = '/api/payments/callback';
export const PAYMENT_CALLBACK_FIELDS = Object.freeze([
  'callbackToken', 'orderNo', 'amountCents', 'providerTransactionId', 'status', 'paidAt',
]);

const CALLBACK_STATUS_ALIASES = new Map([
  ['succeeded', 'succeeded'], ['success', 'succeeded'], ['paid', 'succeeded'], ['ok', 'succeeded'], ['successful', 'succeeded'],
  ['failed', 'failed'], ['fail', 'failed'], ['error', 'failed'], ['cancelled', 'failed'], ['canceled', 'failed'],
]);

const CALLBACK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function toBuffer(rawBody) {
  return Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8');
}

/** 计算签名头取值：`sha256=<hex>`。测试可用等价代码 createHmac('sha256', secret).update(rawBody).digest('hex') 复算。 */
export function signCallbackBody(secret, rawBody) {
  return `${PAYMENT.SIGNATURE_PREFIX}${hmacSha256Hex(secret, toBuffer(rawBody))}`;
}

/** 校验签名头（允许带或不带 `sha256=` 前缀），常量时间比较。 */
export function verifyCallbackSignature(secret, rawBody, signatureHeader) {
  if (typeof signatureHeader !== 'string') return false;
  let provided = signatureHeader.trim();
  if (provided.toLowerCase().startsWith(PAYMENT.SIGNATURE_PREFIX)) {
    provided = provided.slice(PAYMENT.SIGNATURE_PREFIX.length).trim();
  }
  if (!/^[0-9a-fA-F]{64}$/.test(provided)) return false;
  return timingSafeEqualHex(hmacSha256Hex(secret, toBuffer(rawBody)), provided);
}

/** 验签失败抛 PAYMENT_INVALID_SIGNATURE（401），不产生任何副作用。 */
export function assertCallbackSignature(secret, rawBody, signatureHeader) {
  if (!verifyCallbackSignature(secret, rawBody, signatureHeader)) {
    throw new AppError(ERROR_CODES.PAYMENT_INVALID_SIGNATURE);
  }
}

export function normalizeCallbackStatus(value) {
  if (typeof value !== 'string') return null;
  return CALLBACK_STATUS_ALIASES.get(value.trim().toLowerCase()) ?? null;
}

/**
 * 归一化回调报文（应在验签通过之后调用）。
 * @param {unknown} payload 已解析的 JSON 对象
 * @param {{ headerToken?: string | null, now?: number }} [options]
 */
export function normalizeCallbackPayload(payload, { headerToken = null, now = Date.now() } = {}) {
  if (!isPlainObject(payload)) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, '支付回调报文必须为 JSON 对象');
  }
  const callbackToken = String(payload.callbackToken ?? payload.token ?? headerToken ?? '').trim();
  if (!callbackToken) throw new AppError(ERROR_CODES.PAYMENT_TOKEN_MISSING);
  if (!CALLBACK_TOKEN_PATTERN.test(callbackToken)) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, 'callbackToken 格式不合法', { details: { field: 'callbackToken' } });
  }
  const orderNo = String(payload.orderNo ?? '').trim();
  if (!orderNo) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, '缺少 orderNo', { details: { field: 'orderNo' } });
  }
  if (!isCents(payload.amountCents) || payload.amountCents < 1) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, 'amountCents 必须为正整数分', { details: { field: 'amountCents' } });
  }
  const status = normalizeCallbackStatus(payload.status);
  if (!status) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, 'status 必须为 succeeded 或 failed', { details: { field: 'status' } });
  }
  const providerTransactionId = String(payload.providerTransactionId ?? '').trim() || null;
  if (status === PAYMENT.CALLBACK_STATUS.SUCCEEDED && !providerTransactionId) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, '支付成功回调必须携带 providerTransactionId', {
      details: { field: 'providerTransactionId' },
    });
  }
  const paidAtMs = payload.paidAt === undefined || payload.paidAt === null ? now : Date.parse(String(payload.paidAt));
  return {
    callbackToken,
    orderNo,
    amountCents: payload.amountCents,
    providerTransactionId,
    status,
    paidAt: nowIso(Number.isFinite(paidAtMs) ? paidAtMs : now),
  };
}

/**
 * 沙箱支付：构造一条已签名的合法回调（供 /api/orders/:id/pay 与测试复用同一签名逻辑）。
 * @returns {{ payload: object, rawBody: string, headers: Record<string,string> }}
 */
export function buildSandboxCallback({
  secret,
  orderNo,
  amountCents,
  status = PAYMENT.CALLBACK_STATUS.SUCCEEDED,
  callbackToken = newToken(18),
  providerTransactionId = newProviderTransactionId(),
  paidAt = Date.now(),
} = {}) {
  const payload = {
    callbackToken,
    orderNo,
    amountCents,
    providerTransactionId,
    status,
    paidAt: nowIso(paidAt),
  };
  const rawBody = JSON.stringify(payload);
  return {
    payload,
    rawBody,
    headers: {
      'content-type': 'application/json',
      [PAYMENT.SIGNATURE_HEADER]: signCallbackBody(secret, rawBody),
      [PAYMENT.TOKEN_HEADER]: callbackToken,
    },
  };
}

/** 生成新的回调令牌（沙箱下单时由服务端生成，客户端不可预测）。 */
export function newCallbackToken() {
  return `${newId('cb').slice(0, 11)}_${newToken(18)}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}
