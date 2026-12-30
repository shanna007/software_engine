/**
 * FR-06 raw-body callback signature primitives (node:crypto only).
 *
 * The sandbox payment provider signs the exact UTF-8 bytes it posts:
 *   x-payment-signature: sha256=<hex(HMAC_SHA256(secret, rawBody))>
 * Verification is constant-time and never accepts a re-serialized JSON body.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { PAYMENT_SIGNATURE_HEADER } from '../shared/constants.mjs';

const HEX64 = /^[0-9a-f]{64}$/;

/** Normalize any raw body input to the exact bytes that were received. */
export function toRawBytes(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody);
  return Buffer.from(String(rawBody ?? ''), 'utf8');
}

function hmacHex(secret, bytes) {
  return createHmac('sha256', String(secret)).update(bytes).digest('hex');
}

/** Extract the 64-char lowercase hex digest from `sha256=<hex>` or a bare hex string. */
export function parseSignatureHeader(signature) {
  if (typeof signature !== 'string') return null;
  const value = signature.trim();
  if (!value) return null;
  const hex = value.toLowerCase().startsWith('sha256=') ? value.slice(7).trim() : value;
  const lower = hex.toLowerCase();
  return HEX64.test(lower) ? lower : null;
}

/** Sign the exact raw body bytes. Returns `sha256=<hex>`. */
export function signCallbackBody(rawBody, secret) {
  if (typeof secret !== 'string' || !secret) {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '支付回调密钥不能为空' });
  }
  return `sha256=${hmacHex(secret, toRawBytes(rawBody))}`;
}

/** Constant-time verification; false for missing/invalid signature or empty secret. */
export function verifyCallbackSignature({ rawBody, signature, secret } = {}) {
  if (typeof secret !== 'string' || !secret) return false;
  const provided = parseSignatureHeader(signature);
  if (!provided) return false;
  const expected = hmacHex(secret, toRawBytes(rawBody));
  return timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
}

/** Throw 401 PAYMENT_SIGNATURE_INVALID unless the raw-body signature matches. */
export function assertCallbackSignature({ rawBody, signature, secret } = {}) {
  if (!verifyCallbackSignature({ rawBody, signature, secret })) {
    throw new AppError(ERROR_CODES.PAYMENT_SIGNATURE_INVALID, {
      details: { header: PAYMENT_SIGNATURE_HEADER, present: Boolean(signature) },
    });
  }
  return true;
}
