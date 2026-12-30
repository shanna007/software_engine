/**
 * 退款试算、退款申请与补偿告警领域服务（FR-07 / NFR-03 / NFR-07）。
 *
 * 规则与数据层（src/data/refunds.mjs）保持一致：
 *   - 可退金额按订单金额与发货状态计算（整数分）：未发货 100%；已发货/已交付扣 10% 履约手续费（90%）；
 *   - 退款成功：同一 SQLite 写事务内 refunds(succeeded) + 订单 after_sale → cancelled + refund.succeeded 审计；
 *   - 退款通道失败（simulateFailure）：同一事务内 refunds(compensating) + refund_compensations(queued)，
 *     订单保持 after_sale，并输出 refund.failed 与 refund.compensation.enqueued 两条 error 级告警；
 *   - 管理员重试补偿：queued → resolved、compensating → compensated、after_sale → cancelled 同一事务完成。
 *
 * 本模块只负责编排试算/事务调用/日志告警，不持有任何进程内业务状态或应用层锁。
 */
import {
  AppError, ERROR_CODES, LOG_EVENTS, ORDER_STATUS, quoteRefund,
} from '../shared/index.mjs';
import {
  createRefund, findActiveRefund, retryCompensation,
} from '../data/refunds.mjs';
import { findByIdOrNo } from '../data/orders.mjs';
import { get } from '../data/sql.mjs';

/** 允许发起退款的订单状态（待付款 / 已取消不可退）。 */
export const REFUNDABLE_ORDER_STATUSES = Object.freeze([
  ORDER_STATUS.PAID,
  ORDER_STATUS.PENDING_DELIVERY,
  ORDER_STATUS.COMPLETED,
  ORDER_STATUS.AFTER_SALE,
]);

/** 视为「已发货 / 已交付」、需扣除 10% 履约手续费的订单状态。 */
export const SHIPPED_ORDER_STATUSES = Object.freeze([
  ORDER_STATUS.PENDING_DELIVERY,
  ORDER_STATUS.COMPLETED,
]);

function orderKeyOf(input) {
  if (typeof input === 'string' || typeof input === 'number') return String(input);
  if (!input || typeof input !== 'object') return null;
  const key = input.orderId ?? input.idOrNo ?? input.orderNo;
  return key === undefined || key === null || key === '' ? null : String(key);
}

/** 订单状态是否属于已发货/已交付（决定 90% 或 100% 退款费率）。 */
export function isShippedOrderStatus(status) {
  return SHIPPED_ORDER_STATUSES.includes(status);
}

/**
 * 纯试算：按订单金额与发货状态计算可退金额/手续费（不读写数据库）。
 * @param {{ order: { total_cents?: number, totalCents?: number, status?: string }, alreadyRefundedCents?: number }} input
 */
export function quoteRefundForOrder({ order, alreadyRefundedCents = 0 } = {}) {
  const orderAmountCents = order?.total_cents ?? order?.totalCents;
  const shipped = isShippedOrderStatus(order?.status);
  return quoteRefund({ orderAmountCents, shipped, alreadyRefundedCents });
}

/**
 * 申请前试算（只读 SQLite）：读取订单当前状态、已成功退款金额与进行中退款，返回可退金额预览。
 * 实际入账仍以 createRefund 的写事务内重新读取与条件更新为准，避免并发下超退。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string | { orderId?: string, idOrNo?: string, orderNo?: string }} input
 */
export function previewRefund(db, input) {
  const key = orderKeyOf(input);
  if (!key) throw new TypeError('previewRefund 需要 orderId 或 orderNo');
  const order = findByIdOrNo(db, key);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key } });
  const active = findActiveRefund(db, order.id);
  const refunded = get(
    db,
    "SELECT COALESCE(SUM(amount_cents), 0) AS refunded FROM refunds WHERE order_id = ? AND status IN ('succeeded', 'compensated')",
    order.id,
  );
  const quote = quoteRefundForOrder({ order, alreadyRefundedCents: Number(refunded?.refunded ?? 0) });
  const refundableStatus = REFUNDABLE_ORDER_STATUSES.includes(order.status);
  return {
    orderId: order.id,
    orderNo: order.order_no,
    status: order.status,
    shipped: quote.shipped,
    quote,
    refundableCents: quote.refundableCents,
    feeCents: quote.feeCents,
    activeRefundId: active?.id ?? null,
    canRequestRefund: refundableStatus && !active && quote.refundableCents > 0,
  };
}

/**
 * 买家申请退款（成功 200 / 沙箱失败 202 入补偿队列并输出 error 级告警）。
 * 幂等与状态迁移在 src/data/refunds.mjs 的单个 BEGIN IMMEDIATE 写事务中完成。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ orderId?: string, idOrNo?: string, orderNo?: string, requestedBy?: string, reason?: string | null,
 *   simulateFailure?: boolean, ip?: string | null, now?: string, logger?: object | null }} input
 * @returns {{ statusCode: 200 | 202, result: object, body: object }}
 */
export function requestRefund(db, {
  orderId, idOrNo, orderNo, requestedBy, reason, simulateFailure = false, ip = null, now, logger = null,
} = {}) {
  const result = createRefund(db, {
    orderId, idOrNo, orderNo, requestedBy, reason, simulateFailure, ip, now,
  });

  if (result.events?.requested) logger?.info?.(LOG_EVENTS.REFUND_REQUESTED, result.events.requested);

  if (result.status === 'succeeded') {
    if (result.events?.succeeded) logger?.info?.(LOG_EVENTS.REFUND_SUCCEEDED, result.events.succeeded);
    return { statusCode: 200, result, body: { refund: result.refund, order: result.order } };
  }

  // 沙箱退款失败：补偿任务已在同一写事务内入队 queued，这里输出两条 error 级告警日志。
  const failed = result.events?.failed ?? null;
  if (failed) {
    logger?.error?.(LOG_EVENTS.REFUND_FAILED, failed);
    logger?.error?.(LOG_EVENTS.REFUND_COMPENSATION_ENQUEUED, {
      ...failed,
      compensationId: result.compensation?.id ?? failed.compensationId,
    });
  }
  return {
    statusCode: 202,
    result,
    body: { refund: result.refund, compensation: result.compensation, order: result.order },
  };
}

/**
 * 管理员重试 queued 补偿任务（单事务：补偿 resolved、退款 compensated、订单 after_sale → cancelled）。
 * 调用方需先完成管理员鉴权；非 queued 由数据层抛 409 COMPENSATION_NOT_RETRYABLE。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ compensationId: string, adminId?: string | null, actorRole?: string, reason?: string | null,
 *   ip?: string | null, now?: string, logger?: object | null }} input
 * @returns {{ statusCode: 200, result: object, body: { compensation: object, refund: object, order: object } }}
 */
export function retryRefundCompensation(db, {
  compensationId, adminId = null, actorRole, reason, ip = null, now, logger = null,
} = {}) {
  const result = retryCompensation(db, {
    compensationId, adminId, ...(actorRole ? { actorRole } : {}), reason, ip, now,
  });
  if (result.events) logger?.info?.(LOG_EVENTS.REFUND_COMPENSATED, result.events);
  return {
    statusCode: 200,
    result,
    body: { compensation: result.compensation, refund: result.refund, order: result.order },
  };
}

export const refundService = Object.freeze({
  REFUNDABLE_ORDER_STATUSES,
  SHIPPED_ORDER_STATUSES,
  isShippedOrderStatus,
  quoteRefundForOrder,
  previewRefund,
  requestRefund,
  retryRefundCompensation,
});

export default refundService;
