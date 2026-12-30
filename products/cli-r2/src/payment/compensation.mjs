/**
 * FR-07 refund compensation queue: retry a failed sandbox refund inside one
 * SQLite write transaction. Success settles the refund (refund, queue, payment,
 * order, order event, alert and audit in ONE transaction); another failure
 * increments attempts, schedules exponential backoff, raises a critical alert
 * and moves the queue entry to 'dead' once maxAttempts is reached.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  COMPENSATION_STATUS,
  ERROR_CODES,
  LOG_EVENTS,
  appendAuditLog,
  logEvent,
  withWriteTransaction,
} from '../shared/index.mjs';
import { loadPublicOrder, publicRefund } from './order-lookup.mjs';

const MAX_BACKOFF_MS = 60 * 60 * 1000;

function publicQueueEntry(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    refundId: Number(row.refund_id),
    orderId: Number(row.order_id),
    status: row.status,
    attempts: row.attempts,
    errorMessage: row.error_message,
    nextRetryAt: row.next_retry_at,
    lastAttemptAt: row.last_attempt_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** List compensation entries that are due for a retry attempt. */
export function listDueCompensations(db, { now = new Date(), limit = 20 } = {}) {
  const cap = Math.max(1, Math.min(100, Number(limit) || 20));
  return db.prepare(`
    SELECT * FROM refund_compensation_queue
    WHERE status IN ('pending', 'processing') AND next_retry_at <= ?
    ORDER BY next_retry_at ASC, id ASC
    LIMIT ?
  `).all(new Date(now).toISOString(), cap).map(publicQueueEntry);
}

/** Counts per queue status: `{ pending, processing, resolved, dead }`. */
export function compensationSummary(db) {
  const summary = { pending: 0, processing: 0, resolved: 0, dead: 0 };
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM refund_compensation_queue GROUP BY status').all()) {
    if (Object.hasOwn(summary, row.status)) summary[row.status] = Number(row.n);
  }
  return summary;
}

function resolveQueueRow(db, { refundId, refundNo }) {
  if (refundId !== undefined && refundId !== null && refundId !== '') {
    return db.prepare('SELECT * FROM refund_compensation_queue WHERE refund_id = ?').get(Number(refundId)) ?? null;
  }
  if (typeof refundNo === 'string' && refundNo.trim()) {
    return db.prepare(`
      SELECT q.* FROM refund_compensation_queue q
      JOIN refunds r ON r.id = q.refund_id
      WHERE r.refund_no = ?
    `).get(refundNo.trim()) ?? null;
  }
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, {
    message: '必须提供 refundId 或 refundNo', details: { field: 'refundId' },
  });
}

function applyCompensationSuccess(db, { queue, refund, order, providerRefundId, actorId, requestId, now }) {
  const timestamp = new Date(now).toISOString();
  const refundedTotal = order.refunded_amount_cents + refund.amount_cents;
  if (refundedTotal > order.total_amount_cents) {
    throw new AppError(ERROR_CODES.REFUND_AMOUNT_INVALID, {
      message: '补偿退款金额超过订单可退余额',
      details: { refundedAmountCents: order.refunded_amount_cents, requestedCents: refund.amount_cents },
    });
  }
  const fullyRefunded = refundedTotal >= order.total_amount_cents;
  const nextOrderStatus = fullyRefunded || order.status === 'after_sale' ? 'cancelled' : order.status;
  db.prepare(`
    UPDATE refunds
    SET status = 'succeeded', provider_refund_id = COALESCE(?, provider_refund_id),
        failure_reason = NULL, attempts = attempts + 1, updated_at = ?
    WHERE id = ?
  `).run(providerRefundId ?? `sandbox-refund-retry-${refund.refund_no}`, timestamp, refund.id);
  db.prepare(`
    UPDATE refund_compensation_queue
    SET status = 'resolved', attempts = attempts + 1, last_attempt_at = ?, updated_at = ?
    WHERE id = ?
  `).run(timestamp, timestamp, queue.id);
  db.prepare(`
    UPDATE payments SET status = ?, updated_at = ? WHERE order_id = ? AND status <> 'pending'
  `).run(fullyRefunded ? 'refunded' : 'partially_refunded', timestamp, order.id);
  db.prepare(`
    UPDATE orders
    SET refunded_amount_cents = ?, status = ?, cancelled_at = ?, updated_at = ?, version = version + 1
    WHERE id = ?
  `).run(
    refundedTotal, nextOrderStatus,
    nextOrderStatus === 'cancelled' ? timestamp : order.cancelled_at,
    timestamp, order.id,
  );
  db.prepare(`
    INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
    VALUES (?, ?, ?, 'refund', ?, 'system', ?, ?)
  `).run(order.id, order.status, nextOrderStatus, actorId, '退款补偿重试成功', timestamp);
  db.prepare(`
    UPDATE alerts SET status = 'resolved', resolved_at = ?
    WHERE type = 'refund_failed' AND ref_type = 'refund' AND ref_id = ? AND status <> 'resolved'
  `).run(timestamp, refund.refund_no);
  appendAuditLog(db, {
    actorId, actorRole: 'system', action: AUDIT_ACTIONS.REFUND_COMPLETE,
    objectType: 'refund', objectId: refund.refund_no, orderNo: order.order_no,
    before: { status: order.status, refundedAmountCents: order.refunded_amount_cents },
    after: { status: nextOrderStatus, refundedAmountCents: refundedTotal, refundStatus: 'succeeded', compensated: true },
    reason: '退款补偿重试成功', requestId, now,
  });
  const updatedRefund = db.prepare('SELECT * FROM refunds WHERE id = ?').get(refund.id);
  const updatedQueue = db.prepare('SELECT * FROM refund_compensation_queue WHERE id = ?').get(queue.id);
  return {
    resolved: true, dead: false, alreadyResolved: false, compensated: true,
    refund: publicRefund(updatedRefund, order.order_no),
    order: loadPublicOrder(db, order.id),
    queue: publicQueueEntry(updatedQueue),
    orderNo: order.order_no, refundNo: refund.refund_no,
  };
}

function applyCompensationFailure(db, { queue, refund, order, failureReason, attempts, maxAttempts, baseBackoffMs, actorId, requestId, now }) {
  const timestamp = new Date(now).toISOString();
  const reason = (typeof failureReason === 'string' && failureReason.trim())
    ? failureReason.trim().slice(0, 500)
    : 'sandbox refund provider failure (retry)';
  const dead = attempts >= maxAttempts;
  const delay = Math.min(baseBackoffMs * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
  const nextRetryAt = new Date(new Date(now).getTime() + delay).toISOString();
  db.prepare(`
    UPDATE refunds SET status = ?, failure_reason = ?, attempts = attempts + 1, updated_at = ?
    WHERE id = ?
  `).run(dead ? 'failed' : 'compensating', reason, timestamp, refund.id);
  db.prepare(`
    UPDATE refund_compensation_queue
    SET status = ?, attempts = ?, error_message = ?, next_retry_at = ?, last_attempt_at = ?, updated_at = ?
    WHERE id = ?
  `).run(dead ? COMPENSATION_STATUS.DEAD : COMPENSATION_STATUS.PENDING, attempts, reason, nextRetryAt, timestamp, timestamp, queue.id);
  const alert = db.prepare(`
    INSERT INTO alerts (type, severity, title, message, ref_type, ref_id, created_at)
    VALUES ('refund_failed', 'critical', ?, ?, 'refund', ?, ?)
  `).run(
    dead ? '退款补偿重试耗尽' : '退款补偿重试失败',
    `订单 ${order.order_no} 退款 ${refund.refund_no} 第 ${attempts} 次补偿失败：${reason}`,
    refund.refund_no, timestamp,
  );
  appendAuditLog(db, {
    actorId, actorRole: 'system', action: AUDIT_ACTIONS.REFUND_FAILED,
    objectType: 'refund', objectId: refund.refund_no, orderNo: order.order_no,
    before: { refundStatus: refund.status, attempts: queue.attempts },
    after: { refundStatus: dead ? 'failed' : 'compensating', attempts, queueStatus: dead ? 'dead' : 'pending', nextRetryAt },
    reason, requestId, now,
  });
  const updatedRefund = db.prepare('SELECT * FROM refunds WHERE id = ?').get(refund.id);
  const updatedQueue = db.prepare('SELECT * FROM refund_compensation_queue WHERE id = ?').get(queue.id);
  return {
    resolved: false, dead, alreadyResolved: false, compensated: false,
    attempts, maxAttempts, nextRetryAt,
    refund: publicRefund(updatedRefund, order.order_no),
    order: loadPublicOrder(db, order.id),
    queue: publicQueueEntry(updatedQueue),
    alert: { id: Number(alert.lastInsertRowid), type: 'refund_failed', severity: 'critical', status: 'open' },
    orderNo: order.order_no, refundNo: refund.refund_no,
  };
}

/**
 * Retry one compensation-queue entry. Re-running on a resolved entry is a
 * no-op that returns `{ alreadyResolved: true }` without touching money.
 */
export function retryRefundCompensation(db, {
  refundId = null,
  refundNo = null,
  success = false,
  providerRefundId = null,
  failureReason = null,
  actorId = null,
  maxAttempts = 5,
  baseBackoffMs = 5 * 60 * 1000,
  requestId = null,
  now = new Date(),
} = {}) {
  const cap = Math.max(1, Number(maxAttempts) || 5);
  const backoff = Math.max(1, Number(baseBackoffMs) || 5 * 60 * 1000);
  const result = withWriteTransaction(db, () => {
    const queue = resolveQueueRow(db, { refundId, refundNo });
    if (!queue) {
      throw new AppError(ERROR_CODES.NOT_FOUND, {
        message: '退款补偿队列中不存在该记录', details: { refundId, refundNo },
      });
    }
    const refund = db.prepare('SELECT * FROM refunds WHERE id = ?').get(queue.refund_id);
    if (!refund) throw new AppError(ERROR_CODES.NOT_FOUND, { message: '退款单不存在', details: { refundId: queue.refund_id } });
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(refund.order_id);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: refund.order_id } });
    if (queue.status === COMPENSATION_STATUS.RESOLVED || refund.status === 'succeeded') {
      return {
        resolved: true, dead: false, alreadyResolved: true, compensated: false,
        refund: publicRefund(refund, order.order_no),
        order: loadPublicOrder(db, order.id),
        queue: publicQueueEntry(queue),
        orderNo: order.order_no, refundNo: refund.refund_no,
      };
    }
    const attempts = queue.attempts + 1;
    return success
      ? applyCompensationSuccess(db, { queue, refund, order, providerRefundId, actorId, requestId, now })
      : applyCompensationFailure(db, { queue, refund, order, failureReason, attempts, maxAttempts: cap, baseBackoffMs: backoff, actorId, requestId, now });
  });

  const fields = { refundNo: result.refundNo, orderNo: result.orderNo, amountCents: result.refund?.amountCents, requestId };
  if (result.resolved && !result.alreadyResolved) {
    logEvent(LOG_EVENTS.REFUND_SUCCEEDED, { ...fields, result: 'compensated' });
  } else if (!result.resolved) {
    logEvent(LOG_EVENTS.REFUND_FAILED, { ...fields, level: 'error', result: result.dead ? 'dead' : 'retry_failed', attempts: result.attempts });
  }
  const { orderNo, refundNo: _refundNo, ...rest } = result;
  return rest;
}
