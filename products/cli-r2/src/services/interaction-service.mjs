/**
 * FR-08 / FR-09 / FR-10: in-order messages, bilateral reviews with credit
 * updates, complaints with 24h SLA escalation. All writes are SQLite-backed.
 */
import { randomBytes } from 'node:crypto';
import {
  AUDIT_ACTIONS,
  AppError,
  COMPLAINT_STATUS,
  ERROR_CODES,
  OPEN_COMPLAINT_STATUSES,
  ORDER_STATUS,
  appendAuditLog,
  applyCreditDelta,
  assertMessageAccess,
  assertOrderAccess,
  complaintDueAt,
  creditDeltaForRating,
  invalid,
  optionalString,
  parseComplaintInput,
  parseMessageInput,
  parseReviewInput,
  publicComplaint,
  publicMessage,
  publicReview,
  requireString,
  withWriteTransaction,
} from '../shared/index.mjs';
import { findOrderRow } from './refund-service.mjs';

function compact(iso) {
  return iso.replace(/[-:TZ.]/g, '').slice(0, 14);
}

function makeNo(prefix, iso) {
  return `${prefix}${compact(iso)}${randomBytes(4).toString('hex').toUpperCase()}`;
}

export function listOrderMessages(db, { user, idOrOrderNo } = {}) {
  const order = findOrderRow(db, idOrOrderNo);
  assertMessageAccess(order, user);
  const rows = db.prepare('SELECT * FROM messages WHERE order_id = ? ORDER BY id').all(order.id);
  return rows.map(publicMessage);
}

export function sendOrderMessage(db, { user, idOrOrderNo, input, now = new Date() } = {}) {
  const order = findOrderRow(db, idOrOrderNo);
  assertMessageAccess(order, user);
  const parsed = parseMessageInput(input ?? {});
  const timestamp = new Date(now).toISOString();
  const result = db.prepare('INSERT INTO messages (order_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(order.id, Number(user.id), parsed.body, timestamp);
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(result.lastInsertRowid));
  return publicMessage(row);
}

/** Bilateral review of a completed order; updates reviewee credit atomically. */
export function createReview(db, { user, idOrOrderNo, input, now = new Date() } = {}) {
  const order = findOrderRow(db, idOrOrderNo);
  assertOrderAccess(order, user);
  const isBuyer = Number(order.buyer_id) === Number(user.id);
  const isSeller = Number(order.seller_id) === Number(user.id);
  if (!isBuyer && !isSeller) {
    throw new AppError(ERROR_CODES.ORDER_FORBIDDEN, {
      message: '只有订单买卖双方可以评价',
      details: { requiredRoles: ['buyer', 'seller'], actualRole: user.role },
    });
  }
  if (order.status !== ORDER_STATUS.COMPLETED) {
    throw new AppError(ERROR_CODES.REVIEW_NOT_ALLOWED, {
      message: '订单完成后才能评价',
      details: { status: order.status },
    });
  }
  const parsed = parseReviewInput(input ?? {});
  const reviewerRole = isBuyer ? 'buyer' : 'seller';
  const revieweeId = isBuyer ? Number(order.seller_id) : Number(order.buyer_id);
  const delta = creditDeltaForRating(parsed.rating);
  const timestamp = new Date(now).toISOString();

  return withWriteTransaction(db, () => {
    const existing = db.prepare('SELECT id FROM reviews WHERE order_id = ? AND (reviewer_id = ? OR reviewer_role = ?)')
      .get(order.id, Number(user.id), reviewerRole);
    if (existing) {
      throw new AppError(ERROR_CODES.REVIEW_ALREADY_EXISTS, { details: { orderId: Number(order.id) } });
    }
    let reviewId;
    try {
      const inserted = db.prepare(`
        INSERT INTO reviews (order_id, reviewer_id, reviewee_id, reviewer_role, rating, comment, credit_delta, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(order.id, Number(user.id), revieweeId, reviewerRole, parsed.rating, parsed.comment, delta, timestamp);
      reviewId = Number(inserted.lastInsertRowid);
    } catch (error) {
      if (String(error?.message ?? '').includes('UNIQUE')) {
        throw new AppError(ERROR_CODES.REVIEW_ALREADY_EXISTS, { details: { orderId: Number(order.id) } });
      }
      throw error;
    }
    const reviewee = db.prepare('SELECT id, credit_score FROM users WHERE id = ?').get(revieweeId);
    if (reviewee) {
      const nextScore = applyCreditDelta(reviewee.credit_score, delta);
      db.prepare('UPDATE users SET credit_score = ?, updated_at = ? WHERE id = ?').run(nextScore, timestamp, revieweeId);
    }
    return publicReview(db.prepare('SELECT * FROM reviews WHERE id = ?').get(reviewId));
  });
}

export function createComplaint(db, {
  user, input, requestId = null, ip = null, now = new Date(),
} = {}) {
  const parsed = parseComplaintInput(input ?? {});
  const timestamp = new Date(now).toISOString();
  let sellerId = parsed.sellerId;
  if (sellerId === null && parsed.productId !== null) {
    const product = db.prepare('SELECT id, seller_id FROM products WHERE id = ?').get(parsed.productId);
    if (!product) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: parsed.productId } });
    sellerId = Number(product.seller_id);
  }
  if (sellerId === null) throw invalid('sellerId', '投诉卖家时必须能确定卖家');
  const complaintNo = makeNo('CMP', timestamp);
  const dueAt = complaintDueAt(now);
  return withWriteTransaction(db, () => {
    const inserted = db.prepare(`
      INSERT INTO complaints
        (complaint_no, complainant_id, target_type, product_id, seller_id, order_id, subject,
         description, status, priority, due_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 'normal', ?, ?, ?)
    `).run(
      complaintNo, Number(user.id), parsed.targetType, parsed.productId, sellerId,
      parsed.orderId, parsed.subject, parsed.description, dueAt, timestamp, timestamp,
    );
    const complaintId = Number(inserted.lastInsertRowid);
    db.prepare('INSERT INTO complaint_events (complaint_id, actor_id, type, note, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(complaintId, Number(user.id), 'created', parsed.subject, timestamp);
    appendAuditLog(db, {
      actorId: Number(user.id), actorRole: user.role, action: AUDIT_ACTIONS.COMPLAINT_CREATE,
      objectType: 'complaint', objectId: complaintId, orderNo: null,
      after: { complaintNo, status: 'open', dueAt, targetType: parsed.targetType },
      requestId, ip, now,
    });
    return publicComplaint(db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId));
  });
}

export function listComplaints(db, { user, all = false } = {}) {
  const rows = all
    ? db.prepare('SELECT * FROM complaints ORDER BY id DESC LIMIT 200').all()
    : db.prepare('SELECT * FROM complaints WHERE complainant_id = ? ORDER BY id DESC LIMIT 200').all(user.id);
  return rows.map(publicComplaint);
}

/** Escalate open/processing complaints whose SLA deadline has passed. */
export function sweepOverdueComplaints(db, { now = new Date(), requestId = null } = {}) {
  const timestamp = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const rows = db.prepare(`
      SELECT * FROM complaints
      WHERE status IN (${OPEN_COMPLAINT_STATUSES.map(() => '?').join(',')}) AND due_at <= ?
    `).all(...OPEN_COMPLAINT_STATUSES, timestamp);
    for (const row of rows) {
      db.prepare("UPDATE complaints SET status = 'escalated', escalated_at = ?, updated_at = ? WHERE id = ?")
        .run(timestamp, timestamp, row.id);
      db.prepare("INSERT INTO complaint_events (complaint_id, actor_id, type, note, created_at) VALUES (?, NULL, 'escalated', ?, ?)")
        .run(row.id, '超过 24 小时处理时限自动升级', timestamp);
      appendAuditLog(db, {
        actorId: null, actorRole: 'system', action: AUDIT_ACTIONS.COMPLAINT_ESCALATE,
        objectType: 'complaint', objectId: row.id,
        before: { status: row.status }, after: { status: 'escalated', escalatedAt: timestamp },
        requestId, now,
      });
    }
    return rows.length;
  });
}

const RESOLVE_TARGETS = Object.freeze({
  resolve: COMPLAINT_STATUS.RESOLVED,
  reject: COMPLAINT_STATUS.REJECTED,
  close: COMPLAINT_STATUS.CLOSED,
});

export function resolveComplaint(db, {
  admin, id, input, requestId = null, ip = null, now = new Date(),
} = {}) {
  const complaintId = Number(id);
  if (!Number.isSafeInteger(complaintId) || complaintId < 1) throw new AppError(ERROR_CODES.COMPLAINT_NOT_FOUND);
  const action = requireString(input?.action, 'action', { min: 1, max: 20 });
  const nextStatus = RESOLVE_TARGETS[action];
  if (!nextStatus) throw invalid('action', '必须为 resolve / reject / close');
  const resolution = optionalString(input?.resolution ?? input?.note, 'resolution', { max: 500 });
  const timestamp = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const row = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId);
    if (!row) throw new AppError(ERROR_CODES.COMPLAINT_NOT_FOUND, { details: { complaintId } });
    if (![COMPLAINT_STATUS.OPEN, COMPLAINT_STATUS.PROCESSING, COMPLAINT_STATUS.ESCALATED].includes(row.status)) {
      throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TRANSITION, {
        message: `投诉工单状态 ${row.status} 不允许该操作`,
        details: { from: row.status, action },
      });
    }
    db.prepare('UPDATE complaints SET status = ?, resolution = ?, resolved_at = ?, updated_at = ? WHERE id = ?')
      .run(nextStatus, resolution, timestamp, timestamp, row.id);
    db.prepare('INSERT INTO complaint_events (complaint_id, actor_id, type, note, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, Number(admin.id), nextStatus, resolution, timestamp);
    appendAuditLog(db, {
      actorId: Number(admin.id), actorRole: admin.role, action: AUDIT_ACTIONS.COMPLAINT_RESOLVE,
      objectType: 'complaint', objectId: row.id,
      before: { status: row.status }, after: { status: nextStatus, resolution },
      reason: resolution, requestId, ip, now,
    });
    return publicComplaint(db.prepare('SELECT * FROM complaints WHERE id = ?').get(row.id));
  });
}
