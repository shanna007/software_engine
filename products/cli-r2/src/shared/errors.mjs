/**
 * Error contract: every expected failure is an AppError carrying a stable
 * machine-readable code, an HTTP status and optional structured details.
 * The HTTP layer only needs toErrorPayload() to produce `{ ok:false, error }`.
 */

/** @type {Record<string, [number, string]>} code -> [httpStatus, defaultMessage] */
const DEFINITIONS = Object.freeze({
  VALIDATION_ERROR: [400, '请求参数无效'],
  INVALID_JSON: [400, '请求体不是合法的 JSON'],
  PAYLOAD_TOO_LARGE: [413, '请求体超过大小限制'],
  AUTH_REQUIRED: [401, '请先登录'],
  AUTH_INVALID: [401, '登录凭证无效'],
  AUTH_SSO_REQUIRED: [401, '需要校园统一身份认证票据'],
  AUTH_TICKET_INVALID: [401, '校园统一身份认证票据无效或已过期'],
  AUTH_TOKEN_INVALID: [401, '会话令牌无效'],
  AUTH_TOKEN_EXPIRED: [401, '会话令牌已过期'],
  AUTH_REFRESH_INVALID: [401, '刷新令牌无效或已过期'],
  FORBIDDEN: [403, '无权执行该操作'],
  NOT_FOUND: [404, '资源不存在'],
  METHOD_NOT_ALLOWED: [405, '请求方法不被支持'],
  CONFLICT: [409, '资源状态冲突'],
  STUDENT_ID_TAKEN: [409, '该学号已绑定其他账号'],
  IDENTITY_MISMATCH: [409, '学号与已绑定身份不一致'],
  PRODUCT_NOT_FOUND: [404, '商品不存在'],
  PRODUCT_NOT_PUBLISHED: [409, '商品当前不可购买'],
  PRODUCT_INVALID_STATUS: [409, '商品状态不允许该操作'],
  STOCK_INSUFFICIENT: [409, '库存不足，下单已拒绝'],
  IMAGE_COUNT_EXCEEDED: [400, '图片数量超过上限'],
  IMAGE_TOO_LARGE: [413, '单张图片超过 5 MB'],
  IMAGE_TYPE_UNSUPPORTED: [415, '不支持的图片类型'],
  CART_EMPTY: [400, '购物车为空'],
  CART_ITEM_NOT_FOUND: [404, '购物车中不存在该商品'],
  CART_PRODUCT_UNAVAILABLE: [409, '商品已下架或不可购买'],
  ORDER_NOT_FOUND: [404, '订单不存在'],
  ORDER_INVALID_TRANSITION: [409, '订单状态不允许该迁移'],
  ORDER_FORBIDDEN: [403, '无权访问该订单'],
  ORDER_AMOUNT_MISMATCH: [409, '订单金额不一致'],
  PAYMENT_SIGNATURE_INVALID: [401, '支付回调签名校验失败'],
  PAYMENT_CALLBACK_INVALID: [400, '支付回调载荷无效'],
  PAYMENT_AMOUNT_MISMATCH: [409, '支付金额与订单金额不一致'],
  PAYMENT_ORDER_NOT_PAYABLE: [409, '订单当前不可支付'],
  PAYMENT_CALLBACK_TOKEN_CONFLICT: [409, '回调令牌已被不同载荷使用'],
  REFUND_NOT_ALLOWED: [409, '当前订单不允许退款'],
  REFUND_AMOUNT_INVALID: [400, '退款金额无效'],
  MESSAGE_EMPTY: [400, '消息内容不能为空'],
  MESSAGE_FORBIDDEN: [403, '无权查看或发送该订单的消息'],
  REVIEW_NOT_ALLOWED: [409, '订单未完成，暂不能评价'],
  REVIEW_ALREADY_EXISTS: [409, '同一订单每人只能评价一次'],
  COMPLAINT_NOT_FOUND: [404, '投诉工单不存在'],
  COMPLAINT_INVALID_TRANSITION: [409, '投诉工单状态不允许该操作'],
  DB_PATH_REQUIRED: [500, '必须通过 DB_PATH 指定 SQLite 文件路径'],
  DB_OPEN_FAILED: [500, '无法打开 SQLite 数据库'],
  DB_MIGRATION_FAILED: [500, '数据库迁移失败'],
  TRANSACTION_ASYNC_UNSUPPORTED: [500, 'SQLite 写事务回调必须同步执行'],
  CONFIG_ERROR: [500, '服务配置错误'],
  CRYPTO_ERROR: [500, '敏感字段加解密失败'],
  INTERNAL_ERROR: [500, '服务器内部错误'],
});

export const ERROR_CODES = Object.freeze(
  Object.fromEntries(Object.keys(DEFINITIONS).map((code) => [code, code])),
);

/** Immutable code -> { code, status, message } registry for docs, gates and tests. */
export const ERROR_DEFINITIONS = Object.freeze(
  Object.fromEntries(
    Object.entries(DEFINITIONS).map(([code, [status, message]]) => [
      code,
      Object.freeze({ code, status, message }),
    ]),
  ),
);

/** True only for codes registered in DEFINITIONS (unknown codes collapse to INTERNAL_ERROR). */
export function isKnownErrorCode(code) {
  return typeof code === 'string' && Object.hasOwn(DEFINITIONS, code);
}

/** All registered error codes in declaration order. */
export function listErrorCodes() {
  return Object.keys(DEFINITIONS);
}

/** Registered error codes grouped by HTTP status, e.g. `{ 400: [...], 401: [...] }`. */
export function errorCodesByStatus() {
  const grouped = {};
  for (const [code, [status]] of Object.entries(DEFINITIONS)) {
    if (!grouped[status]) grouped[status] = [];
    grouped[status].push(code);
  }
  return Object.freeze(
    Object.fromEntries(Object.entries(grouped).map(([status, codes]) => [status, Object.freeze(codes)])),
  );
}

export class AppError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {{ message?: string, details?: unknown, status?: number, cause?: unknown }} [options]
   */
  constructor(code, options = {}) {
    const known = isKnownErrorCode(code);
    const definition = known ? DEFINITIONS[code] : DEFINITIONS.INTERNAL_ERROR;
    const resolvedCode = known ? code : 'INTERNAL_ERROR';
    super(options.message ?? definition[1], options.cause ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = resolvedCode;
    this.status = options.status ?? definition[0];
    this.details = options.details;
    this.expose = true;
  }
}

export function isAppError(value) {
  return value instanceof AppError;
}

export function httpStatusForCode(code, fallback = 500) {
  return DEFINITIONS[code]?.[0] ?? fallback;
}

/**
 * Convert any thrown value into the stable API error envelope body.
 * Unknown errors never leak their message to clients.
 * @param {unknown} error
 * @param {{ requestId?: string }} [options]
 */
export function toErrorPayload(error, { requestId } = {}) {
  if (isAppError(error)) {
    const body = {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
        ...(requestId ? { requestId } : {}),
      },
    };
    return { status: error.status, body };
  }
  const body = {
    ok: false,
    error: {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: DEFINITIONS.INTERNAL_ERROR[1],
      ...(requestId ? { requestId } : {}),
    },
  };
  return { status: 500, body };
}

/** Small helper for validation-style failures from any module. */
export function invalid(field, reason, message) {
  return new AppError(ERROR_CODES.VALIDATION_ERROR, {
    message: message ?? `参数 ${field} 无效：${reason}`,
    details: { field, reason },
  });
}
