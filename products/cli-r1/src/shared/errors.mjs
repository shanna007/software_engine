/**
 * 统一错误码目录与 AppError。
 *
 * HTTP 错误响应体（所有 /api/* 与表单错误共用）：
 *   { code, message, details?, error: { code, message, details? } }
 * 顶层 code/message 与 error 内字段保持一致，便于前端与测试用任意一种方式读取。
 * details 经 redactSensitive 脱敏后再输出（特权字段如 token/studentId 不会原样泄露）。
 */
import { redactSensitive } from './redaction.mjs';

/** @type {Record<string, { status: number, message: string }>} */
const DEFINITIONS = {
  /* 通用 */
  VALIDATION_ERROR: { status: 400, message: '请求参数不合法' },
  UNAUTHORIZED: { status: 401, message: '请先登录' },
  FORBIDDEN: { status: 403, message: '无权执行该操作' },
  NOT_FOUND: { status: 404, message: '资源不存在' },
  METHOD_NOT_ALLOWED: { status: 405, message: '请求方法不被允许' },
  CONFLICT: { status: 409, message: '资源状态冲突' },
  PAYLOAD_TOO_LARGE: { status: 413, message: '请求体过大' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, message: '不支持的媒体类型' },
  INTERNAL_ERROR: { status: 500, message: '服务器内部错误' },
  SERVICE_UNAVAILABLE: { status: 503, message: '服务暂时不可用' },
  DB_NOT_READY: { status: 503, message: '数据库未就绪' },
  DB_BUSY: { status: 503, message: '数据库繁忙，请稍后重试' },

  /* 认证与会话（FR-01） */
  AUTH_SESSION_REQUIRED: { status: 401, message: '请先登录' },
  AUTH_SESSION_INVALID: { status: 401, message: '会话无效' },
  AUTH_SESSION_EXPIRED: { status: 401, message: '会话已过期，请刷新或重新登录' },
  AUTH_SESSION_REVOKED: { status: 401, message: '会话已失效，请重新登录' },
  AUTH_IDENTITY_INVALID: { status: 401, message: '校园统一身份认证未通过' },
  AUTH_STUDENT_ALREADY_BOUND: { status: 409, message: '该学号已绑定其他账号' },
  AUTH_REFRESH_NOT_ALLOWED: { status: 401, message: '当前会话不可刷新' },

  /* 商品与图片（FR-02 / FR-03 / FR-11） */
  PRODUCT_NOT_FOUND: { status: 404, message: '商品不存在' },
  PRODUCT_NOT_AVAILABLE: { status: 409, message: '商品未上架或已下架' },
  PRODUCT_TOO_MANY_IMAGES: { status: 400, message: '图片数量超过上限（最多 9 张）' },
  PRODUCT_IMAGE_TOO_LARGE: { status: 413, message: '单张图片不能超过 5 MB' },
  PRODUCT_UNSUPPORTED_IMAGE_TYPE: { status: 415, message: '仅支持 JPEG/PNG/WebP 图片' },
  PRODUCT_INVALID_STATUS: { status: 409, message: '商品当前状态不允许该操作' },
  ADMIN_REASON_REQUIRED: { status: 400, message: '必须填写操作原因' },

  /* 购物车与订单（FR-04 / FR-05） */
  CART_EMPTY: { status: 400, message: '购物车为空，无法下单' },
  CART_ITEM_NOT_FOUND: { status: 404, message: '购物车中不存在该商品' },
  CART_INVALID_QUANTITY: { status: 400, message: '购买数量不合法' },
  ORDER_NOT_FOUND: { status: 404, message: '订单不存在' },
  ORDER_EMPTY: { status: 400, message: '订单商品不能为空' },
  ORDER_INSUFFICIENT_STOCK: { status: 409, message: '库存不足，下单已拒绝' },
  ORDER_INVALID_TRANSITION: { status: 409, message: '非法的订单状态迁移' },
  ORDER_INVALID_STATUS: { status: 400, message: '非法的订单状态' },
  ORDER_NOT_PAYABLE: { status: 409, message: '当前订单状态不可支付' },
  ORDER_ALREADY_PAID: { status: 409, message: '订单已支付，请勿重复支付' },
  ORDER_FULFILLMENT_UNSUPPORTED: { status: 400, message: '首版仅支持校内自提' },

  /* 支付回调（FR-06） */
  PAYMENT_INVALID_SIGNATURE: { status: 401, message: '支付回调签名校验失败' },
  PAYMENT_TOKEN_MISSING: { status: 400, message: '缺少支付回调令牌' },
  PAYMENT_CALLBACK_INVALID: { status: 400, message: '支付回调报文不合法' },
  PAYMENT_AMOUNT_MISMATCH: { status: 409, message: '支付金额与订单金额不一致' },
  PAYMENT_ORDER_MISMATCH: { status: 409, message: '支付回调与订单不匹配' },
  PAYMENT_NOT_FOUND: { status: 404, message: '支付记录不存在' },
  PAYMENT_PROVIDER_ERROR: { status: 502, message: '支付沙箱处理失败' },

  /* 退款与补偿（FR-07） */
  REFUND_NOT_ALLOWED: { status: 409, message: '当前订单状态不允许退款' },
  REFUND_AMOUNT_INVALID: { status: 400, message: '可退金额不合法' },
  REFUND_ALREADY_EXISTS: { status: 409, message: '该订单已存在处理中的退款' },
  REFUND_PROVIDER_FAILED: { status: 502, message: '退款通道失败，已进入补偿队列' },
  REFUND_NOT_FOUND: { status: 404, message: '退款记录不存在' },
  COMPENSATION_NOT_FOUND: { status: 404, message: '补偿任务不存在' },
  COMPENSATION_NOT_RETRYABLE: { status: 409, message: '补偿任务当前状态不可重试' },

  /* 站内消息（FR-08） */
  MESSAGE_EMPTY: { status: 400, message: '消息内容不能为空' },
  MESSAGE_TOO_LONG: { status: 400, message: '消息内容过长' },

  /* 评价（FR-09） */
  REVIEW_NOT_ALLOWED: { status: 409, message: '订单尚未完成，暂不能评价' },
  REVIEW_ALREADY_EXISTS: { status: 409, message: '同一订单每人只能评价一次' },
  REVIEW_INVALID_RATING: { status: 400, message: '评分必须为 1-5 的整数' },

  /* 投诉工单（FR-10） */
  COMPLAINT_NOT_FOUND: { status: 404, message: '投诉工单不存在' },
  COMPLAINT_INVALID_TARGET: { status: 400, message: '投诉对象不合法' },
  COMPLAINT_INVALID_TRANSITION: { status: 409, message: '工单状态不允许该操作' },
  COMPLAINT_RESOLUTION_REQUIRED: { status: 400, message: '必须填写处理结果' },

  /* 金额（NFR-02） */
  MONEY_INVALID_AMOUNT: { status: 400, message: '金额必须为非负整数分' },
  MONEY_OVERFLOW: { status: 400, message: '金额超出允许范围' },
};

export const ERROR_CODES = Object.freeze(
  Object.fromEntries(Object.keys(DEFINITIONS).map((code) => [code, code])),
);
export const ERROR_CATALOG = Object.freeze(
  Object.fromEntries(Object.entries(DEFINITIONS).map(([code, def]) => [code, Object.freeze({ code, ...def })])),
);

/** 业务错误：携带稳定错误码、HTTP 状态码与可序列化 details。 */
export class AppError extends Error {
  /**
   * @param {string} code ERROR_CODES 中的错误码
   * @param {string | { message?: string, details?: unknown, status?: number, cause?: unknown }} [messageOrOptions]
   * @param {{ details?: unknown, status?: number, cause?: unknown }} [maybeOptions]
   */
  constructor(code, messageOrOptions, maybeOptions) {
    let message;
    let options = {};
    if (typeof messageOrOptions === 'string') {
      message = messageOrOptions;
      options = maybeOptions ?? {};
    } else if (messageOrOptions && typeof messageOrOptions === 'object') {
      options = messageOrOptions;
      message = options.message;
    }
    const def = ERROR_CATALOG[code];
    super(message ?? def?.message ?? String(code), options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.status = options.status ?? def?.status ?? 500;
    this.details = options.details;
    if (Error.captureStackTrace) Error.captureStackTrace(this, AppError);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details !== undefined ? { details: redactSensitive(this.details) } : {}),
    };
  }
}

export function isAppError(value) {
  return value instanceof AppError
    || (value !== null && typeof value === 'object' && value.name === 'AppError' && typeof value.code === 'string');
}

/** 构造统一错误响应体（见文件头注释）。 */
export function formatErrorBody(code, message, details) {
  const safeDetails = details === undefined ? undefined : redactSensitive(details);
  const error = { code, message };
  if (safeDetails !== undefined) error.details = safeDetails;
  return {
    code,
    message,
    ...(safeDetails !== undefined ? { details: safeDetails } : {}),
    error,
  };
}

/** 任意异常 → { status, body }；非 AppError 一律脱敏为 INTERNAL_ERROR，内部细节只进日志。 */
export function toHttpError(error) {
  if (isAppError(error)) {
    const code = ERROR_CATALOG[error.code] ? error.code : ERROR_CODES.INTERNAL_ERROR;
    const status = Number.isInteger(error.status) ? error.status : ERROR_CATALOG[code].status;
    const message = code === ERROR_CODES.INTERNAL_ERROR ? ERROR_CATALOG.INTERNAL_ERROR.message : error.message;
    return { status, body: formatErrorBody(code, message, error.details) };
  }
  return {
    status: ERROR_CATALOG.INTERNAL_ERROR.status,
    body: formatErrorBody(ERROR_CODES.INTERNAL_ERROR, ERROR_CATALOG.INTERNAL_ERROR.message),
  };
}

/* 常用工厂（可选糖，直接 new AppError(code, ...) 等价） */
export function badRequest(message, details) {
  return new AppError(ERROR_CODES.VALIDATION_ERROR, { message, details });
}
export function unauthorized(message, details) {
  return new AppError(ERROR_CODES.UNAUTHORIZED, { message, details });
}
export function forbidden(message, details) {
  return new AppError(ERROR_CODES.FORBIDDEN, { message, details });
}
export function notFound(message, details) {
  return new AppError(ERROR_CODES.NOT_FOUND, { message, details });
}
export function conflict(message, details) {
  return new AppError(ERROR_CODES.CONFLICT, { message, details });
}
export function payloadTooLarge(message, details) {
  return new AppError(ERROR_CODES.PAYLOAD_TOO_LARGE, { message, details });
}
