/**
 * P2.T10 governance repository: order messages, bilateral reviews with credit
 * updates, complaints with SLA due dates, alerts and append-only audit rows.
 *
 * Uniqueness and integrity are enforced by SQLite constraints (reviews UNIQUE
 * per order+reviewer, audit_logs append-only triggers) and mapped to the
 * shared error codes so concurrent callers behave identically.
 */
import { randomBytes } from 'node:crypto';
import {
  AppError,
  COMPLAINT_TARGETS,
  ERROR_CODES,
  LIMITS,
  appendAuditLog,
  appendPermissionDeniedAudit,
  complaintDueAt,
  creditDeltaForRating,
  invalid,
  listAuditLogs,
  optionalString,
  parseEnum,
  parseId,
  parseInteger,
  requireString,
} from '../../shared/index.mjs';
import { writeTransaction } from '../transaction.mjs';
import { adjustCreditScore } from './identity.mjs';

export { appendAuditLog, appendPermissionDeniedAudit, listAuditLogs };

const REVIEW_ROLES = Object.freeze(['buyer', 'seller']);
const ALERT_SEVERITIES = Object.freeze(['info', 'warning', 'critical']);
const COMPLAINT_EVENT_TYPES = Object.freeze(['created', 'assigned', 'escalated', 'resolved', 'rejected', 'closed', 'note']);

function iso(now) {
  return new Date(now).toISOString();
}

function requireOrder(db, orderId) {
  const id = parseId(orderId, 'orderId');
  const row = db.prepare('SELECT id, buyer_id, seller_id, status FROM orders WHERE id = ?').get(id);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: id } });
  return row;
}

/** Persist one in-order message. Only the order's buyer or seller may send. */
export function insertMessage(db, { orderId, senderId, body, now = new Date() } = {}) {
  const order = parseId(orderId, 'orderId');
  const sender = parseId(senderId, 'senderId');
  if (typeof body !== 'string' || !body.trim()) throw new AppError(ERROR_CODES.MESSAGE_EMPTY);
  const text = requireString(body, 'body', { min: 1, max: LIMITS.MESSAGE_MAX });
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const orderRow = requireOrder(db, order);
    if (sender !== Number(orderRow.buyer_id) && sender !== Number(orderRow.seller_id)) {
      throw new AppError(ERROR_CODES.MESSAGE_FORBIDDEN, {
        message: '只有订单买卖双方可以发送消息',
        details: { orderId: order },
      });
    }
    const result = db.prepare('INSERT INTO messages (order_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)')
      .run(order, sender, text, stamp);
    return db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(result.lastInsertRowid));
  });
}

export function listMessages(db, orderId) {
  return db.prepare('SELECT * FROM messages WHERE order_id = ? ORDER BY id')
    .all(parseId(orderId, 'orderId'));
}

function isUniqueReviewError(error) {
  return /UNIQUE constraint failed: reviews\./i.test(String(error?.message ?? ''));
}

/**
 * Insert a review for a completed order and update the reviewee's credit score
 * in the same write transaction. The credit delta always follows the shared
 * rating policy (5→+2, 4→+1, 3→0, 2→-1, 1→-2). Duplicate reviews map to
 * REVIEW_ALREADY_EXISTS (409) via the reviews UNIQUE constraints.
 * @returns {{ review: Record<string, any>, reviewee: Record<string, any> }}
 */
export function insertReview(db, {
  orderId,
  reviewerId,
  revieweeId,
  reviewerRole,
  rating,
  comment = '',
  now = new Date(),
} = {}) {
  const order = parseId(orderId, 'orderId');
  const reviewer = parseId(reviewerId, 'reviewerId');
  const reviewee = parseId(revieweeId, 'revieweeId');
  const role = parseEnum(reviewerRole, 'reviewerRole', REVIEW_ROLES);
  const score = parseInteger(rating, 'rating', { min: 1, max: 5 });
  const text = optionalString(comment, 'comment', { max: LIMITS.REVIEW_COMMENT_MAX, defaultValue: '' });
  if (reviewer === reviewee) throw invalid('revieweeId', '不能评价自己');
  const delta = creditDeltaForRating(score);
  const stamp = iso(now);

  try {
    return writeTransaction(db, () => {
      const orderRow = requireOrder(db, order);
      if (orderRow.status !== 'completed') {
        throw new AppError(ERROR_CODES.REVIEW_NOT_ALLOWED, {
          message: '订单完成后才能评价',
          details: { status: orderRow.status },
        });
      }
      const expectedReviewer = role === 'buyer' ? Number(orderRow.buyer_id) : Number(orderRow.seller_id);
      const expectedReviewee = role === 'buyer' ? Number(orderRow.seller_id) : Number(orderRow.buyer_id);
      if (reviewer !== expectedReviewer || reviewee !== expectedReviewee) {
        throw invalid('reviewerRole', '评价人与被评人必须与该订单的买卖双方一致');
      }
      const result = db.prepare(`
        INSERT INTO reviews
          (order_id, reviewer_id, reviewee_id, reviewer_role, rating, comment, credit_delta, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(order, reviewer, reviewee, role, score, text, delta, stamp);
      const review = db.prepare('SELECT * FROM reviews WHERE id = ?').get(Number(result.lastInsertRowid));
      const revieweeRow = adjustCreditScore(db, reviewee, delta, { now });
      return { review, reviewee: revieweeRow };
    });
  } catch (error) {
    if (isUniqueReviewError(error)) {
      throw new AppError(ERROR_CODES.REVIEW_ALREADY_EXISTS, { details: { orderId: order, reviewerId: reviewer } });
    }
    throw error;
  }
}

export function listReviewsByOrder(db, orderId) {
  return db.prepare('SELECT * FROM reviews WHERE order_id = ? ORDER BY id')
    .all(parseId(orderId, 'orderId'));
}

export function listReviewsForReviewee(db, userId, { limit = 100 } = {}) {
  return db.prepare('SELECT * FROM reviews WHERE reviewee_id = ? ORDER BY id DESC LIMIT ?')
    .all(parseId(userId, 'userId'), parseInteger(limit, 'limit', { min: 1, max: 500 }));
}

/** CMP + UTC timestamp + random hex complaint number. */
export function generateComplaintNo(now = new Date()) {
  const stamp = iso(now).replace(/[-:TZ.]/g, '').slice(0, 14);
  return `CMP${stamp}${randomBytes(4).toString('hex').toUpperCase()}`;
}

function insertComplaintEventRow(db, { complaintId, actorId = null, type, note = null, now = new Date() }) {
  const result = db.prepare(`
    INSERT INTO complaint_events (complaint_id, actor_id, type, note, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    parseId(complaintId, 'complaintId'),
    actorId === null || actorId === undefined ? null : parseId(actorId, 'actorId'),
    parseEnum(type, 'type', COMPLAINT_EVENT_TYPES),
    optionalString(note, 'note', { max: 500 }),
    iso(now),
  );
  return Number(result.lastInsertRowid);
}

/** Append one complaint_events row inside a (possibly nested) write transaction. */
export function appendComplaintEvent(db, entry) {
  return writeTransaction(db, () => insertComplaintEventRow(db, entry ?? {}));
}

export function findComplaintById(db, complaintId) {
  return db.prepare('SELECT * FROM complaints WHERE id = ?').get(parseId(complaintId, 'complaintId')) ?? null;
}

/** Create a complaint ticket (status open, due_at = now + 24h by default) plus its 'created' event. */
export function insertComplaint(db, {
  complaintNo,
  complainantId,
  targetType,
  productId = null,
  sellerId = null,
  orderId = null,
  subject,
  description,
  priority = 'normal',
  dueAt = null,
  now = new Date(),
} = {}) {
  const no = requireString(complaintNo ?? generateComplaintNo(now), 'complaintNo', { min: 1, max: 64 });
  const complainant = parseId(complainantId, 'complainantId');
  const target = parseEnum(targetType, 'targetType', COMPLAINT_TARGETS);
  const product = productId === null || productId === undefined ? null : parseId(productId, 'productId');
  const seller = sellerId === null || sellerId === undefined ? null : parseId(sellerId, 'sellerId');
  const order = orderId === null || orderId === undefined ? null : parseId(orderId, 'orderId');
  if (target === 'product' && product === null) throw invalid('productId', '投诉商品时必须提供 productId');
  const cleanSubject = requireString(subject, 'subject', { min: 1, max: LIMITS.COMPLAINT_SUBJECT_MAX });
  const cleanDescription = requireString(description, 'description', { min: 1, max: LIMITS.COMPLAINT_DESCRIPTION_MAX });
  const level = parseEnum(priority, 'priority', ['normal', 'high']);
  const due = dueAt === null || dueAt === undefined ? complaintDueAt(new Date(now)) : iso(dueAt);
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const result = db.prepare(`
      INSERT INTO complaints
        (complaint_no, complainant_id, target_type, product_id, seller_id, order_id,
         subject, description, status, priority, due_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)
    `).run(no, complainant, target, product, seller, order, cleanSubject, cleanDescription, level, due, stamp, stamp);
    const complaintId = Number(result.lastInsertRowid);
    insertComplaintEventRow(db, { complaintId, actorId: complainant, type: 'created', note: null, now });
    return findComplaintById(db, complaintId);
  });
}

export function listComplaintsByComplainant(db, userId) {
  return db.prepare('SELECT * FROM complaints WHERE complainant_id = ? ORDER BY id DESC')
    .all(parseId(userId, 'userId'));
}

/** Persist an operational alert (e.g. refund_failed) and return the inserted row. */
export function insertAlert(db, {
  type,
  severity = 'warning',
  title,
  message,
  refType = null,
  refId = null,
  now = new Date(),
} = {}) {
  const kind = requireString(type, 'type', { min: 1, max: 60 });
  const level = parseEnum(severity, 'severity', ALERT_SEVERITIES);
  const cleanTitle = requireString(title, 'title', { min: 1, max: 200 });
  const cleanMessage = requireString(message, 'message', { min: 1, max: 2000 });
  const ref = optionalString(refType, 'refType', { max: 60 });
  const refKey = refId === null || refId === undefined ? null : String(refId);
  return writeTransaction(db, () => {
    const result = db.prepare(`
      INSERT INTO alerts (type, severity, title, message, ref_type, ref_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(kind, level, cleanTitle, cleanMessage, ref, refKey, iso(now));
    return db.prepare('SELECT * FROM alerts WHERE id = ?').get(Number(result.lastInsertRowid));
  });
}

export function listOpenAlerts(db, { limit = 100 } = {}) {
  return db.prepare("SELECT * FROM alerts WHERE status = 'open' ORDER BY id DESC LIMIT ?")
    .all(parseInteger(limit, 'limit', { min: 1, max: 500 }));
}
