/**
 * P2.T10 payment / refund repository: payments, payment_callbacks, refunds and
 * the refund compensation queue. Idempotency is anchored in SQLite:
 * payment_callbacks UNIQUE(provider, callback_token), payments UNIQUE(order_id)
 * and conditional UPDATEs inside write transactions, so replays across
 * processes/restarts return the stored outcome and never credit twice.
 */
import {
  AppError,
  ERROR_CODES,
  PAYMENT_PROVIDER_SANDBOX,
  REFUND_STATUS_VALUES,
  invalid,
  parseEnum,
  parseId,
  parseInteger,
  requireString,
} from '../../shared/index.mjs';
import { positiveCents } from '../money.mjs';
import { writeTransaction } from '../transaction.mjs';
import { insertAlert } from './governance.mjs';

export { insertAlert };

const CALLBACK_RESULTS = Object.freeze(['applied', 'rejected']);

function iso(now) {
  return new Date(now).toISOString();
}

export function findPaymentByOrderId(db, orderId) {
  return db.prepare('SELECT * FROM payments WHERE order_id = ?').get(parseId(orderId, 'orderId')) ?? null;
}

/** Idempotently create the single pending payment of an order (UNIQUE(order_id) + ON CONFLICT DO NOTHING); amount must equal order total. */
export function ensurePaymentForOrder(db, {
  orderId,
  amountCents,
  provider = PAYMENT_PROVIDER_SANDBOX,
  now = new Date(),
} = {}) {
  const id = parseId(orderId, 'orderId');
  const amount = positiveCents(amountCents, 'amountCents');
  const cleanProvider = requireString(provider, 'provider', { min: 1, max: 64 });
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const order = db.prepare('SELECT id, total_amount_cents FROM orders WHERE id = ?').get(id);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: id } });
    if (Number(order.total_amount_cents) !== amount) {
      throw new AppError(ERROR_CODES.PAYMENT_AMOUNT_MISMATCH, {
        message: '支付金额与订单金额不一致',
        details: { expectedCents: Number(order.total_amount_cents), receivedCents: amount },
      });
    }
    db.prepare(`
      INSERT INTO payments (order_id, provider, status, amount_cents, created_at, updated_at)
      VALUES (?, ?, 'pending', ?, ?, ?)
      ON CONFLICT(order_id) DO NOTHING
    `).run(id, cleanProvider, amount, stamp, stamp);
    const payment = findPaymentByOrderId(db, id);
    if (Number(payment.amount_cents) !== amount) {
      throw new AppError(ERROR_CODES.PAYMENT_AMOUNT_MISMATCH, {
        details: { expectedCents: Number(payment.amount_cents), receivedCents: amount },
      });
    }
    return payment;
  });
}

/** Move a pending/failed payment to succeeded exactly once. */
export function markPaymentSucceeded(db, {
  orderId,
  providerTxnId = null,
  paidAt = null,
  now = new Date(),
} = {}) {
  const id = parseId(orderId, 'orderId');
  const stamp = iso(now);
  const paidStamp = paidAt === null || paidAt === undefined ? stamp : iso(paidAt);
  return writeTransaction(db, () => {
    const result = db.prepare(`
      UPDATE payments
      SET status = 'succeeded', provider_txn_id = ?, paid_at = ?, updated_at = ?
      WHERE order_id = ? AND status IN ('pending', 'failed')
    `).run(providerTxnId, paidStamp, stamp, id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.PAYMENT_ORDER_NOT_PAYABLE, {
        message: '支付单不存在或已处理',
        details: { orderId: id },
      });
    }
    return findPaymentByOrderId(db, id);
  });
}

/** Record a failed payment attempt; only a pending payment row changes state. */
export function markPaymentFailed(db, { orderId, now = new Date() } = {}) {
  const id = parseId(orderId, 'orderId');
  return writeTransaction(db, () => {
    const result = db.prepare("UPDATE payments SET status = 'failed', updated_at = ? WHERE order_id = ? AND status = 'pending'")
      .run(iso(now), id);
    return { updated: Number(result.changes) === 1, payment: findPaymentByOrderId(db, id) };
  });
}

/** Mirror an order refund onto its settled payment (refunded / partially_refunded). */
export function applyPaymentRefundState(db, { orderId, fullyRefunded, now = new Date() } = {}) {
  const id = parseId(orderId, 'orderId');
  return writeTransaction(db, () => {
    const result = db.prepare("UPDATE payments SET status = ?, updated_at = ? WHERE order_id = ? AND status <> 'pending'")
      .run(fullyRefunded ? 'refunded' : 'partially_refunded', iso(now), id);
    return { updated: Number(result.changes) === 1, payment: findPaymentByOrderId(db, id) };
  });
}

/** Look up a persisted payment callback by its unique (provider, token) pair. */
export function findPaymentCallback(db, { provider, callbackToken } = {}) {
  if (typeof provider !== 'string' || !provider || typeof callbackToken !== 'string' || !callbackToken) return null;
  return db.prepare('SELECT * FROM payment_callbacks WHERE provider = ? AND callback_token = ?')
    .get(provider, callbackToken) ?? null;
}

export function listPaymentCallbacksByOrder(db, orderNo) {
  if (typeof orderNo !== 'string' || !orderNo) return [];
  return db.prepare('SELECT * FROM payment_callbacks WHERE order_no = ? ORDER BY id').all(orderNo);
}

/**
 * Persist one callback outcome exactly once: new token -> {duplicate:false, record};
 * same token + same payload hash -> {duplicate:true, record}; same token + other payload -> 409.
 */
export function recordPaymentCallback(db, {
  provider = PAYMENT_PROVIDER_SANDBOX,
  callbackToken,
  orderId = null,
  orderNo,
  amountCents,
  payloadHash,
  result,
  httpStatus = 200,
  response = null,
  receivedAt = null,
  processedAt = null,
  now = new Date(),
} = {}) {
  const cleanProvider = requireString(provider, 'provider', { min: 1, max: 64 });
  const token = requireString(callbackToken, 'callbackToken', { min: 1, max: 128 });
  const cleanOrderNo = requireString(orderNo, 'orderNo', { min: 1, max: 64 });
  const order = orderId === null || orderId === undefined ? null : parseId(orderId, 'orderId');
  const amount = positiveCents(amountCents, 'amountCents');
  const hash = requireString(payloadHash, 'payloadHash', { min: 8, max: 128 });
  const outcome = parseEnum(result, 'result', CALLBACK_RESULTS);
  const status = parseInteger(httpStatus, 'httpStatus', { min: 100, max: 599 });
  const received = receivedAt === null || receivedAt === undefined ? iso(now) : iso(receivedAt);
  const processed = processedAt === null || processedAt === undefined ? iso(now) : iso(processedAt);
  const responseJson = JSON.stringify(response ?? null);

  return writeTransaction(db, () => {
    const existing = findPaymentCallback(db, { provider: cleanProvider, callbackToken: token });
    if (existing) {
      if (existing.payload_hash !== hash) {
        throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_TOKEN_CONFLICT, {
          message: '回调令牌已被不同载荷使用',
          details: { callbackToken: token },
        });
      }
      return { duplicate: true, record: existing };
    }
    if (order !== null) {
      const orderRow = db.prepare('SELECT id FROM orders WHERE id = ?').get(order);
      if (!orderRow) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: order } });
    }
    const inserted = db.prepare(`
      INSERT INTO payment_callbacks
        (provider, callback_token, order_id, order_no, amount_cents, payload_hash, result,
         http_status, response_json, received_at, processed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(cleanProvider, token, order, cleanOrderNo, amount, hash, outcome, status, responseJson, received, processed);
    const record = db.prepare('SELECT * FROM payment_callbacks WHERE id = ?').get(Number(inserted.lastInsertRowid));
    return { duplicate: false, record };
  });
}

export function findRefundById(db, refundId) {
  return db.prepare('SELECT * FROM refunds WHERE id = ?').get(parseId(refundId, 'refundId')) ?? null;
}

export function listRefundsByOrder(db, orderId) {
  return db.prepare('SELECT * FROM refunds WHERE order_id = ? ORDER BY id DESC')
    .all(parseId(orderId, 'orderId'));
}

/** Sum of succeeded refunds for an order, as integer cents. */
export function sumSucceededRefunds(db, orderId) {
  const row = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM refunds WHERE order_id = ? AND status = 'succeeded'")
    .get(parseId(orderId, 'orderId'));
  return Number(row?.total ?? 0);
}

/** Insert one refund record with integer-cent amount and validated status. */
export function insertRefund(db, {
  refundNo,
  orderId,
  paymentId = null,
  requestedBy = null,
  amountCents,
  reason = null,
  status = 'pending',
  providerRefundId = null,
  failureReason = null,
  attempts = 0,
  now = new Date(),
} = {}) {
  const no = requireString(refundNo, 'refundNo', { min: 1, max: 64 });
  const order = parseId(orderId, 'orderId');
  const payment = paymentId === null || paymentId === undefined ? null : parseId(paymentId, 'paymentId');
  const requester = requestedBy === null || requestedBy === undefined ? null : parseId(requestedBy, 'requestedBy');
  const amount = positiveCents(amountCents, 'amountCents');
  const state = parseEnum(status, 'status', REFUND_STATUS_VALUES);
  const tries = parseInteger(attempts, 'attempts', { min: 0 });
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const result = db.prepare(`
      INSERT INTO refunds
        (refund_no, order_id, payment_id, requested_by, amount_cents, reason, status,
         provider_refund_id, failure_reason, attempts, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(no, order, payment, requester, amount, reason, state, providerRefundId, failureReason, tries, stamp, stamp);
    return findRefundById(db, Number(result.lastInsertRowid));
  });
}

/** Update a refund's status and optional provider fields. Returns updated row. */
export function updateRefundStatus(db, {
  refundId,
  status,
  providerRefundId,
  failureReason,
  incrementAttempts = false,
  now = new Date(),
} = {}) {
  const id = parseId(refundId, 'refundId');
  const state = parseEnum(status, 'status', REFUND_STATUS_VALUES);
  const sets = ['status = ?', 'updated_at = ?'];
  const params = [state, iso(now)];
  if (providerRefundId !== undefined) {
    sets.push('provider_refund_id = ?');
    params.push(providerRefundId);
  }
  if (failureReason !== undefined) {
    sets.push('failure_reason = ?');
    params.push(failureReason);
  }
  if (incrementAttempts) sets.push('attempts = attempts + 1');
  return writeTransaction(db, () => {
    const result = db.prepare(`UPDATE refunds SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.NOT_FOUND, { message: '退款单不存在', details: { refundId: id } });
    }
    return findRefundById(db, id);
  });
}

/** Upsert the compensation queue entry for a failed refund (UNIQUE(refund_id)). */
export function enqueueRefundCompensation(db, {
  refundId,
  orderId,
  errorMessage,
  nextRetryAt,
  now = new Date(),
} = {}) {
  const refund = parseId(refundId, 'refundId');
  const order = parseId(orderId, 'orderId');
  const message = requireString(errorMessage, 'errorMessage', { min: 1, max: 500 });
  if (typeof nextRetryAt !== 'string' && !(nextRetryAt instanceof Date) && typeof nextRetryAt !== 'number') {
    throw invalid('nextRetryAt', '必须为时间');
  }
  const retryAt = iso(nextRetryAt);
  const stamp = iso(now);
  return writeTransaction(db, () => {
    db.prepare(`
      INSERT INTO refund_compensation_queue
        (refund_id, order_id, error_message, attempts, status, next_retry_at, created_at, updated_at)
      VALUES (?, ?, ?, 0, 'pending', ?, ?, ?)
      ON CONFLICT(refund_id) DO UPDATE SET
        error_message = excluded.error_message,
        status = 'pending',
        next_retry_at = excluded.next_retry_at,
        updated_at = excluded.updated_at
    `).run(refund, order, message, retryAt, stamp, stamp);
    return db.prepare('SELECT * FROM refund_compensation_queue WHERE refund_id = ?').get(refund);
  });
}
