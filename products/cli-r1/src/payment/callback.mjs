/**
 * 支付回调与沙箱支付领域服务（FR-06 / NFR-03 / NFR-07）。
 *
 * 处理顺序与 HTTP 契约（POST /api/payments/callback）逐条一致：
 *   1) 基于「原始请求体字节」用 HMAC-SHA256 验签，失败抛 401 PAYMENT_INVALID_SIGNATURE（零写入、不消耗令牌）；
 *   2) 验签通过后才解析 JSON 并归一化报文（缺令牌 400 PAYMENT_TOKEN_MISSING / 非法字段 400 PAYMENT_CALLBACK_INVALID）；
 *   3) 调用 src/data/payments.mjs 的 applyPaymentCallback：在单个 BEGIN IMMEDIATE 写事务内按
 *      payment_callbacks.callback_token 主键幂等去重，首次成功回调入账并推进订单 pending_payment → paid；
 *      重复回调（并发 / 多连接 / 服务重启后）命中持久化幂等行，返回 duplicate，不重复入账、不重复发货；
 *   4) 按结果输出脱敏结构化日志（callbackToken 由日志器统一替换为 [REDACTED]），并返回 { statusCode, outcome, body }。
 *
 * 本模块不持有任何进程内业务状态或全局锁，幂等性完全由 SQLite 主键约束与写事务保证。
 */
import {
  AppError, ERROR_CODES, LOG_EVENTS, PAYMENT, assertCallbackSignature, normalizeCallbackPayload,
  verifyCallbackSignature,
} from '../shared/index.mjs';
import { applyPaymentCallback, payOrderSandbox } from '../data/payments.mjs';

export {
  PAYMENT_CALLBACK_FIELDS,
  PAYMENT_CALLBACK_PATH,
  PAYMENT_SANDBOX_PROVIDER,
  PAYMENT_SIGNATURE_HEADER,
  PAYMENT_TOKEN_HEADER,
  assertCallbackSignature,
  buildSandboxCallback,
  newCallbackToken,
  normalizeCallbackPayload,
  normalizeCallbackStatus,
  signCallbackBody,
  verifyCallbackSignature,
} from '../shared/payment.mjs';

/** 把原始请求体规范为 Buffer（签名必须对精确的原始字节计算，不能对重新序列化的 JSON 计算）。 */
function toRawBuffer(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody;
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8');
  if (rawBody === undefined || rawBody === null) return Buffer.alloc(0);
  throw new TypeError('rawBody 必须为原始请求体字符串或字节（Buffer / Uint8Array）');
}

/**
 * 读取请求头（不区分大小写；兼容 Node IncomingHttpHeaders 与 Fetch Headers）。
 * @param {Record<string, unknown> | { get(name: string): string | null } | null | undefined} headers
 */
export function readPaymentHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return value === null ? undefined : value;
  }
  const wanted = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/** 把调用方传入的 now（ISO 字符串或毫秒数）规范为 normalizeCallbackPayload 需要的毫秒数。 */
function toEpochMs(now) {
  if (now === undefined || now === null) return undefined;
  const ms = typeof now === 'number' ? now : Date.parse(String(now));
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * 验签 + 解析 + 归一化支付回调请求（先验签，后解析业务报文）。
 * @param {{ rawBody: string | Buffer | Uint8Array, headers?: object | null, secret: string,
 *   now?: string | number }} input
 * @returns {ReturnType<typeof normalizeCallbackPayload>}
 */
export function parseCallbackRequest({ rawBody, headers = null, secret, now } = {}) {
  const raw = toRawBuffer(rawBody);
  assertCallbackSignature(secret, raw, readPaymentHeader(headers, PAYMENT.SIGNATURE_HEADER));
  let json;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, '支付回调报文必须为合法 JSON');
  }
  const headerToken = readPaymentHeader(headers, PAYMENT.TOKEN_HEADER) ?? null;
  const nowMs = toEpochMs(now);
  return normalizeCallbackPayload(json, { headerToken, ...(nowMs === undefined ? {} : { now: nowMs }) });
}

/**
 * 处理一次支付回调请求（验签 → 归一化 → 事务内幂等入账 → 日志 → HTTP 语义）。
 * 非法签名/报文/订单不存在/状态迁移非法直接抛出对应 AppError（不产生任何写入）；
 * 金额不符等 rejected 结果会先在事务内落 rejected 幂等行，再由本函数输出 warn 日志并抛出 409 AppError。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ rawBody: string | Buffer | Uint8Array, headers?: object | null, secret: string,
 *   ip?: string | null, now?: string, logger?: object | null }} input
 * @returns {{ statusCode: 200, outcome: object, body: object }}
 */
export function handlePaymentCallback(db, { rawBody, headers = null, secret, ip = null, now, logger = null } = {}) {
  const normalized = parseCallbackRequest({ rawBody, headers, secret, now });
  logger?.info?.(LOG_EVENTS.PAYMENT_CALLBACK_RECEIVED, {
    callbackToken: normalized.callbackToken,
    orderNo: normalized.orderNo,
    amountCents: normalized.amountCents,
    status: normalized.status,
  });

  const outcome = applyPaymentCallback(db, normalized, { ip, now });

  if (outcome.result === 'duplicate') {
    logger?.info?.(LOG_EVENTS.PAYMENT_CALLBACK_DUPLICATE, {
      orderNo: outcome.orderNo,
      callbackToken: normalized.callbackToken,
      firstSeenAt: outcome.firstSeenAt,
    });
    return {
      statusCode: 200,
      outcome,
      body: {
        result: 'duplicate',
        duplicate: true,
        orderNo: outcome.orderNo,
        status: outcome.status,
        callbackResult: outcome.callbackResult,
        firstSeenAt: outcome.firstSeenAt,
        order: outcome.order ?? null,
      },
    };
  }

  if (outcome.result === 'rejected') {
    logger?.warn?.(LOG_EVENTS.PAYMENT_CALLBACK_REJECTED, {
      orderNo: outcome.orderNo,
      callbackToken: normalized.callbackToken,
      code: outcome.code,
      reason: outcome.message,
    });
    throw new AppError(outcome.code, outcome.message, { details: outcome.details });
  }

  if (outcome.status === PAYMENT.CALLBACK_STATUS.FAILED) {
    return {
      statusCode: 200,
      outcome,
      body: { result: 'applied', duplicate: false, orderNo: outcome.orderNo, status: 'failed', order: outcome.order },
    };
  }

  logger?.info?.(LOG_EVENTS.PAYMENT_CALLBACK_APPLIED, {
    orderNo: outcome.orderNo,
    callbackToken: normalized.callbackToken,
    providerTransactionId: outcome.providerTransactionId,
    amountCents: outcome.amountCents,
    from: 'pending_payment',
    to: 'paid',
  });
  return {
    statusCode: 200,
    outcome,
    body: {
      result: 'applied',
      duplicate: false,
      orderNo: outcome.orderNo,
      status: 'paid',
      providerTransactionId: outcome.providerTransactionId,
      amountCents: outcome.amountCents,
      paidAt: outcome.paidAt,
      order: outcome.order,
    },
  };
}

/**
 * 沙箱支付（POST /api/orders/:id/pay）：签发一条合法回调并走与 webhook 完全相同的
 * applyPaymentCallback 幂等入账路径。调用方需先完成登录/买家鉴权与越权审计。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ orderId?: string, idOrNo?: string, orderNo?: string, buyerId?: string | null, secret: string,
 *   ip?: string | null, now?: string, logger?: object | null }} input
 * @returns {{ statusCode: 200, outcome: object, body: { order: object, payment: object } }}
 */
export function payWithSandbox(db, {
  orderId, idOrNo, orderNo, buyerId = null, secret, ip = null, now, logger = null,
} = {}) {
  const outcome = payOrderSandbox(db, {
    orderId, idOrNo, orderNo, ...(buyerId ? { buyerId } : {}), secret, ip, now,
  });
  logger?.info?.(LOG_EVENTS.PAYMENT_CALLBACK_APPLIED, {
    orderNo: outcome.orderNo,
    providerTransactionId: outcome.providerTransactionId,
    amountCents: outcome.amountCents,
    from: 'pending_payment',
    to: 'paid',
  });
  return {
    statusCode: 200,
    outcome,
    body: { order: outcome.order, payment: outcome.payment },
  };
}

export const paymentCallbackService = Object.freeze({
  readPaymentHeader,
  parseCallbackRequest,
  handlePaymentCallback,
  payWithSandbox,
  verifyCallbackSignature,
});

export default paymentCallbackService;
