/**
 * FR-07 refund service (integer cents).
 *
 * Refundable amount = remaining paid amount, minus the one-time shipped
 * deduction (REFUND_POLICY.SHIPPED_DEDUCTION_CENTS) when the order has already
 * been handed over. Success writes the refund, payment mirror, order totals,
 * order event and audit log in ONE SQLite write transaction. Failure writes a
 * 'compensating' refund, a compensation-queue row and a critical alert in the
 * SAME transaction so a crash can never drop the alert or queue entry.
 */
import { randomBytes } from 'node:crypto';
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  LOG_EVENTS,
  appendAuditLog,
  assertRefundRequest,
  logEvent,
  parseRefundRequestInput,
  withWriteTransaction,
} from '../shared/index.mjs';
import { findOrderRow, loadPublicOrder, publicRefund } from './order-lookup.mjs';

const compact = (iso) => iso.replace(/[-:TZ.]/g, '').slice(0, 14);

/** Core refund logic; caller must already hold a write transaction. */
export function refundOrderCore(db, {
  user,
  order,
  input = {},
  requestId = null,
  ip = null,
  now = new Date(),
}) {
  const isBuyer = Number(order.buyer_id) === Number(user.id);
  if (!isBuyer && user.role !== 'admin') {
    throw new AppError(ERROR_CODES.ORDER_FORBIDDEN, {
      message: '只有买家或管理员可以申请退款',
      details: { requiredRoles: ['buyer', 'admin'], actualRole: user.role },
    });
  }
  const parsed = parseRefundRequestInput(input ?? {});
  const { requestedCents } = assertRefundRequest(order, parsed.amountCents);
  const timestamp = new Date(now).toISOString();
  const refundNo = `RFD${compact(timestamp)}${randomBytes(4).toString('hex').toUpperCase()}`;
  const reason = parsed.reason ?? null;
  const simulateFailure = input?.simulateFailure === true || input?.simulateFailure === 'true';

  if (simulateFailure) {
    const failure = 'sandbox refund provider failure';
    const inserted = db.prepare(`
      INSERT INTO refunds
        (refund_no, order_id, requested_by, amount_cents, reason, status, failure_reason, attempts, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'compensating', ?, 1, ?, ?)
    `).run(refundNo, order.id, Number(user.id), requestedCents, reason, failure, timestamp, timestamp);
    const refundId = Number(inserted.lastInsertRowid);
    const retryAt = new Date(new Date(now).getTime() + 5 * 60 * 1000).toISOString();
    db.prepare(`
      INSERT INTO refund_compensation_queue
        (refund_id, order_id, error_message, attempts, status, next_retry_at, created_at, updated_at)
      VALUES (?, ?, ?, 0, 'pending', ?, ?, ?)
    `).run(refundId, order.id, failure, retryAt, timestamp, timestamp);
    const alert = db.prepare(`
      INSERT INTO alerts (type, severity, title, message, ref_type, ref_id, created_at)
      VALUES ('refund_failed', 'critical', '退款失败待补偿', ?, 'refund', ?, ?)
    `).run(`订单 ${order.order_no} 退款 ${refundNo} 失败：${failure}`, refundNo, timestamp);
    appendAuditLog(db, {
      actorId: Number(user.id),
      actorRole: user.role,
      action: AUDIT_ACTIONS.REFUND_FAILED,
      objectType: 'refund',
      objectId: refundNo,
      orderNo: order.order_no,
      before: { status: order.status, refundedAmountCents: order.refunded_amount_cents },
      after: { status: 'compensating', requestedCents, failureReason: failure },
      reason,
      requestId,
      ip,
      now,
    });
    const refundRow = db.prepare('SELECT * FROM refunds WHERE id = ?').get(refundId);
    return {
      refund: publicRefund(refundRow, order.order_no),
      order: loadPublicOrder(db, order.id),
      compensationQueued: true,
      alert: { id: Number(alert.lastInsertRowid), type: 'refund_failed', severity: 'critical', status: 'open' },
      logFields: { refundNo, orderNo: order.order_no, amountCents: requestedCents, result: 'failed', errorCode: 'REFUND_COMPENSATION_QUEUED' },
    };
  }

  const refundedTotal = order.refunded_amount_cents + requestedCents;
  const fullyRefunded = refundedTotal >= order.total_amount_cents;
  const nextOrderStatus = fullyRefunded || order.status === 'after_sale' ? 'cancelled' : order.status;
  const inserted = db.prepare(`
    INSERT INTO refunds
      (refund_no, order_id, requested_by, amount_cents, reason, status, provider_refund_id, attempts, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'succeeded', ?, 1, ?, ?)
  `).run(
    refundNo, order.id, Number(user.id), requestedCents, reason,
    `sandbox-refund-${randomBytes(6).toString('hex')}`, timestamp, timestamp,
  );
  const refundId = Number(inserted.lastInsertRowid);
  db.prepare(`
    UPDATE payments SET status = ?, updated_at = ? WHERE order_id = ? AND status <> 'pending'
  `).run(fullyRefunded ? 'refunded' : 'partially_refunded', timestamp, order.id);
  db.prepare(`
    UPDATE orders
    SET refunded_amount_cents = ?, status = ?, cancelled_at = ?, updated_at = ?, version = version + 1
    WHERE id = ?
  `).run(
    refundedTotal,
    nextOrderStatus,
    nextOrderStatus === 'cancelled' ? timestamp : order.cancelled_at,
    timestamp,
    order.id,
  );
  db.prepare(`
    INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
    VALUES (?, ?, ?, 'refund', ?, ?, ?, ?)
  `).run(order.id, order.status, nextOrderStatus, Number(user.id), isBuyer ? 'buyer' : 'admin', reason, timestamp);
  appendAuditLog(db, {
    actorId: Number(user.id),
    actorRole: user.role,
    action: AUDIT_ACTIONS.REFUND_COMPLETE,
    objectType: 'refund',
    objectId: refundNo,
    orderNo: order.order_no,
    before: { status: order.status, refundedAmountCents: order.refunded_amount_cents },
    after: { status: nextOrderStatus, refundedAmountCents: refundedTotal, refundStatus: 'succeeded' },
    reason,
    requestId,
    ip,
    now,
  });
  const refundRow = db.prepare('SELECT * FROM refunds WHERE id = ?').get(refundId);
  return {
    refund: publicRefund(refundRow, order.order_no),
    order: loadPublicOrder(db, order.id),
    compensationQueued: false,
    alert: null,
    logFields: { refundNo, orderNo: order.order_no, amountCents: requestedCents, result: 'succeeded' },
  };
}

/** Transaction-wrapped refund with structured request/succeeded/failed logs. */
export function refundOrder(db, {
  user,
  idOrOrderNo,
  input = {},
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const result = withWriteTransaction(db, () => {
    const order = findOrderRow(db, idOrOrderNo);
    return refundOrderCore(db, { user, order, input, requestId, ip, now });
  });
  const { logFields, ...publicResult } = result;
  logEvent(LOG_EVENTS.REFUND_REQUESTED, {
    refundNo: logFields.refundNo,
    orderNo: logFields.orderNo,
    amountCents: logFields.amountCents,
    requestId,
  });
  logEvent(
    result.compensationQueued ? LOG_EVENTS.REFUND_FAILED : LOG_EVENTS.REFUND_SUCCEEDED,
    { ...logFields, requestId, ...(result.compensationQueued ? { level: 'error' } : {}) },
  );
  return publicResult;
}
