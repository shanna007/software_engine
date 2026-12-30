/**
 * Refund policy (FR-07), deterministic and integer-only.
 *
 * Policy:
 *  - Refund is computed from the order's paid amount minus amounts already refunded.
 *  - If the order has NOT been shipped/handed over (`shipped = 0`), the remaining
 *    amount is fully refundable.
 *  - If it HAS been shipped/handed over (`shipped = 1`), a one-time handling
 *    deduction (REFUND_POLICY.SHIPPED_DEDUCTION_CENTS) applies to the first refund.
 *  - Subsequent partial refunds never deduct the handling fee twice.
 *  - Refundable amount is never negative.
 *
 * The refund record, order status change, payment update, compensation queue entry
 * and alert must all be written inside one SQLite write transaction by the service.
 */
import { ORDER_STATUS, REFUND_POLICY, REFUND_STATUS } from './constants.mjs';
import { AppError, ERROR_CODES, invalid } from './errors.mjs';
import { assertCents } from './money.mjs';

export const SHIPPED_REFUND_DEDUCTION_CENTS = REFUND_POLICY.SHIPPED_DEDUCTION_CENTS;

/**
 * @param {{
 *   orderAmountCents: number,
 *   shipped?: boolean,
 *   alreadyRefundedCents?: number,
 *   shippedDeductionCents?: number
 * }} input
 * @returns {number} refundable integer cents (>= 0)
 */
export function calculateRefundableCents({
  orderAmountCents,
  shipped = false,
  alreadyRefundedCents = 0,
  shippedDeductionCents = SHIPPED_REFUND_DEDUCTION_CENTS,
} = {}) {
  assertCents(orderAmountCents, 'orderAmountCents');
  if (orderAmountCents <= 0) throw new AppError(ERROR_CODES.REFUND_AMOUNT_INVALID, { message: '订单金额必须大于 0' });
  assertCents(alreadyRefundedCents, 'alreadyRefundedCents');
  assertCents(shippedDeductionCents, 'shippedDeductionCents');
  if (alreadyRefundedCents > orderAmountCents) {
    throw new AppError(ERROR_CODES.REFUND_AMOUNT_INVALID, { message: '已退款金额不能超过订单金额' });
  }
  const remaining = orderAmountCents - alreadyRefundedCents;
  if (remaining === 0) return 0;
  if (!shipped || alreadyRefundedCents > 0) return remaining;
  return Math.max(0, remaining - shippedDeductionCents);
}

/**
 * Convenience wrapper around an order row (snake_case DB row or camelCase object).
 * `shipped` is the persistent order flag set when the seller prepares/hands over.
 */
export function calculateRefundableForOrder(order) {
  if (!order || typeof order !== 'object') throw invalid('order', '订单不能为空');
  const total = order.total_amount_cents ?? order.totalAmountCents;
  const refunded = order.refunded_amount_cents ?? order.refundedAmountCents ?? 0;
  const shipped = Boolean(order.shipped ?? order.shippedAt ?? order.shipped_at);
  return calculateRefundableCents({
    orderAmountCents: total,
    shipped,
    alreadyRefundedCents: refunded,
  });
}

/** Orders in these statuses may enter the after-sale/refund flow. */
export function isRefundEligibleStatus(status) {
  return [ORDER_STATUS.PAID, ORDER_STATUS.AWAITING_DELIVERY, ORDER_STATUS.COMPLETED, ORDER_STATUS.AFTER_SALE].includes(status);
}

/**
 * Validate a requested refund amount. Throws REFUND_NOT_ALLOWED / REFUND_AMOUNT_INVALID.
 * @returns {{ refundableCents: number, requestedCents: number }}
 */
export function assertRefundRequest(order, requestedCents) {
  if (!isRefundEligibleStatus(order.status)) {
    throw new AppError(ERROR_CODES.REFUND_NOT_ALLOWED, {
      message: `订单状态 ${order.status} 不允许申请退款`,
      details: { status: order.status },
    });
  }
  const refundableCents = calculateRefundableForOrder(order);
  const requested = requestedCents === undefined || requestedCents === null
    ? refundableCents
    : assertCents(requestedCents, 'requestedCents');
  if (requested <= 0 || requested > refundableCents) {
    throw new AppError(ERROR_CODES.REFUND_AMOUNT_INVALID, {
      message: `退款金额必须在 1 到 ${refundableCents} 分之间`,
      details: { refundableCents, requestedCents: requested },
    });
  }
  return { refundableCents, requestedCents: requested };
}

/** Refund states that count as "in flight or failed and waiting for compensation". */
export function needsCompensation(refundStatus) {
  return refundStatus === REFUND_STATUS.FAILED || refundStatus === REFUND_STATUS.COMPENSATING;
}
