/**
 * Payment sandbox callback contract (FR-06).
 *
 * Request: POST /api/payments/callback
 *   Header: x-payment-signature: sha256=<hex(HMAC_SHA256(secret, exactRawBody))>
 *   Body (JSON):
 *   {
 *     "provider": "campus-sandbox-pay",
 *     "callbackToken": "unique-idempotency-token",
 *     "orderNo": "ORD...",
 *     "amountCents": 2800,
 *     "status": "succeeded" | "failed",
 *     "providerTxnId": "sandbox-txn-1",
 *     "paidAt": "2026-01-01T00:00:00.000Z"
 *   }
 *
 * The service MUST verify the signature over the raw body bytes, then inside one
 * SQLite write transaction insert into payment_callbacks (UNIQUE provider+callback_token).
 * A duplicate token returns the persisted first result without crediting or shipping again,
 * including after a process restart.
 */
import { PAYMENT_PROVIDER_SANDBOX, PAYMENT_SIGNATURE_HEADER } from './constants.mjs';
import { hmacHex, randomToken, safeEqual, sha256Hex } from './crypto.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';

export const CALLBACK_STATUS = Object.freeze({ SUCCEEDED: 'succeeded', FAILED: 'failed' });

function toBuffer(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody);
  return Buffer.from(String(rawBody ?? ''), 'utf8');
}

/** Sign the exact UTF-8 request body bytes. Returns `sha256=<hex>`. */
export function signPaymentCallback(rawBody, secret) {
  if (typeof secret !== 'string' || !secret) throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '支付回调密钥不能为空' });
  return `sha256=${hmacHex(secret, toBuffer(rawBody))}`;
}

/**
 * Constant-time signature verification. Accepts `sha256=<hex>` or raw 64-char hex.
 * @returns {boolean}
 */
export function verifyPaymentCallbackSignature({ rawBody, signature, secret }) {
  if (typeof signature !== 'string' || typeof secret !== 'string' || !secret) return false;
  const value = signature.trim();
  const hex = value.toLowerCase().startsWith('sha256=') ? value.slice(7).trim().toLowerCase() : value.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  const expected = hmacHex(secret, toBuffer(rawBody));
  return safeEqual(hex, expected);
}

export function assertPaymentCallbackSignature({ rawBody, signature, secret }) {
  if (!verifyPaymentCallbackSignature({ rawBody, signature, secret })) {
    throw new AppError(ERROR_CODES.PAYMENT_SIGNATURE_INVALID, {
      details: { header: PAYMENT_SIGNATURE_HEADER, present: Boolean(signature) },
    });
  }
  return true;
}

/**
 * Parse + validate a callback body. Does NOT verify the signature; call
 * assertPaymentCallbackSignature first with the raw bytes.
 */
export function parsePaymentCallback(input) {
  let source = input;
  let rawBuffer;
  if (typeof input === 'string' || Buffer.isBuffer(input) || input instanceof Uint8Array) {
    rawBuffer = toBuffer(input);
    try {
      source = JSON.parse(rawBuffer.toString('utf8'));
    } catch (cause) {
      throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, { message: '支付回调请求体不是合法 JSON', cause });
    }
  } else {
    rawBuffer = Buffer.from(JSON.stringify(input ?? {}), 'utf8');
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, { message: '支付回调请求体必须为 JSON 对象' });
  }

  const provider = source.provider ?? PAYMENT_PROVIDER_SANDBOX;
  if (typeof provider !== 'string' || provider.length > 64 || !provider.trim()) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, { message: 'provider 必须为 1-64 个字符', details: { field: 'provider' } });
  }
  const callbackToken = source.callbackToken ?? source.callback_token ?? source.token ?? source.idempotencyKey;
  if (typeof callbackToken !== 'string' || !callbackToken.trim() || callbackToken.trim().length > 200) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, {
      message: 'callbackToken 必须为 1-200 个字符的字符串',
      details: { field: 'callbackToken' },
    });
  }
  const orderNo = source.orderNo ?? source.order_no;
  if (typeof orderNo !== 'string' || !orderNo.trim() || orderNo.trim().length > 64) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, {
      message: 'orderNo 必须为 1-64 个字符的字符串',
      details: { field: 'orderNo' },
    });
  }
  const amountCents = source.amountCents ?? source.amount_cents;
  if (typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, {
      message: 'amountCents 必须为正整数分',
      details: { field: 'amountCents' },
    });
  }
  const status = String(source.status ?? '').trim().toLowerCase();
  if (status !== CALLBACK_STATUS.SUCCEEDED && status !== CALLBACK_STATUS.FAILED) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, {
      message: 'status 必须为 succeeded 或 failed',
      details: { field: 'status' },
    });
  }
  let providerTxnId = source.providerTxnId ?? source.provider_txn_id ?? null;
  if (providerTxnId !== null) {
    if (typeof providerTxnId !== 'string' || providerTxnId.length > 128) {
      throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, { message: 'providerTxnId 必须为不超过 128 字符的字符串', details: { field: 'providerTxnId' } });
    }
    providerTxnId = providerTxnId.trim() || null;
  }
  let paidAt = source.paidAt ?? source.paid_at ?? null;
  if (paidAt !== null) {
    const parsed = new Date(paidAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, { message: 'paidAt 必须为合法时间', details: { field: 'paidAt' } });
    }
    paidAt = parsed.toISOString();
  }
  return {
    provider: provider.trim(),
    callbackToken: callbackToken.trim(),
    orderNo: orderNo.trim(),
    amountCents,
    status,
    providerTxnId,
    paidAt,
    rawHash: sha256Hex(rawBuffer),
  };
}

/** Build a signed sandbox callback; used by the "模拟支付" endpoint and tests. */
export function createSandboxCallback({ orderNo, amountCents, callbackToken, status = CALLBACK_STATUS.SUCCEEDED, now = Date.now() }, secret) {
  const payload = {
    provider: PAYMENT_PROVIDER_SANDBOX,
    callbackToken: callbackToken ?? `sandbox-${randomToken(16)}`,
    orderNo,
    amountCents,
    status,
    providerTxnId: `sandbox-txn-${randomToken(8)}`,
    paidAt: new Date(now).toISOString(),
  };
  const rawBody = JSON.stringify(payload);
  return { rawBody, signature: signPaymentCallback(rawBody, secret), payload };
}
