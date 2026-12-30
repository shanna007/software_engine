/**
 * SQLite data-access helpers for FR-10 complaint tickets, their event trail
 * and the operations-facing SLA queue. All SQL is parameterized; mutations are
 * wrapped in a write transaction by complaint-service.mjs.
 */
import { parseId, parseInteger } from '../shared/index.mjs';

export function selectProductSeller(db, productId) {
  const row = db.prepare('SELECT id, seller_id, title FROM products WHERE id = ?')
    .get(parseId(productId, 'productId'));
  return row ?? null;
}

export function selectUserExists(db, userId) {
  const row = db.prepare('SELECT id FROM users WHERE id = ?').get(parseId(userId, 'userId'));
  return Boolean(row);
}

export function insertComplaintRow(db, {
  complaintNo, complainantId, targetType, productId, sellerId, orderId,
  subject, description, priority, dueAt, createdAt,
}) {
  const result = db.prepare(`
    INSERT INTO complaints
      (complaint_no, complainant_id, target_type, product_id, seller_id, order_id,
       subject, description, status, priority, due_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)
  `).run(
    complaintNo, complainantId, targetType, productId, sellerId, orderId,
    subject, description, priority, dueAt, createdAt, createdAt,
  );
  return Number(result.lastInsertRowid);
}

export function selectComplaintById(db, complaintId) {
  return db.prepare('SELECT * FROM complaints WHERE id = ?').get(parseId(complaintId, 'complaintId')) ?? null;
}

export function selectComplaintByNo(db, complaintNo) {
  return db.prepare('SELECT * FROM complaints WHERE complaint_no = ?').get(String(complaintNo ?? '')) ?? null;
}

/**
 * List complaints newest first. `complainantId === null` lists every ticket
 * (operations queue); `status` optionally narrows to one lifecycle state.
 */
export function selectComplaintRows(db, { complainantId = null, status = null, limit = 200 } = {}) {
  const max = parseInteger(limit, 'limit', { min: 1, max: 500 });
  const where = [];
  const params = [];
  if (complainantId !== null && complainantId !== undefined) {
    where.push('complainant_id = ?');
    params.push(parseId(complainantId, 'complainantId'));
  }
  if (status !== null && status !== undefined) {
    where.push('status = ?');
    params.push(status);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db.prepare(`SELECT * FROM complaints ${clause} ORDER BY id DESC LIMIT ?`).all(...params, max);
}

/** Open/processing tickets whose SLA deadline is at or before `timestamp`. */
export function selectOverdueComplaints(db, statuses, timestamp) {
  const placeholders = statuses.map(() => '?').join(', ');
  return db.prepare(`
    SELECT * FROM complaints
    WHERE status IN (${placeholders}) AND due_at <= ?
    ORDER BY due_at ASC, id ASC
  `).all(...statuses, timestamp);
}

export function markComplaintEscalated(db, { id, escalatedAt }) {
  return db.prepare(`
    UPDATE complaints
    SET status = 'escalated', escalated_at = ?, updated_at = ?
    WHERE id = ? AND status IN ('open', 'processing')
  `).run(escalatedAt, escalatedAt, parseId(id, 'complaintId')).changes;
}

export function updateComplaintResolution(db, { id, status, resolution, resolvedAt }) {
  return db.prepare(`
    UPDATE complaints
    SET status = ?, resolution = ?, resolved_at = ?, updated_at = ?
    WHERE id = ?
  `).run(status, resolution, resolvedAt, resolvedAt, parseId(id, 'complaintId')).changes;
}

export function insertComplaintEventRow(db, {
  complaintId, actorId = null, type, note = null, createdAt,
}) {
  const result = db.prepare(`
    INSERT INTO complaint_events (complaint_id, actor_id, type, note, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    parseId(complaintId, 'complaintId'),
    actorId === null || actorId === undefined ? null : parseId(actorId, 'actorId'),
    type,
    note,
    createdAt,
  );
  return Number(result.lastInsertRowid);
}

export function selectComplaintEvents(db, complaintId) {
  return db.prepare('SELECT * FROM complaint_events WHERE complaint_id = ? ORDER BY id')
    .all(parseId(complaintId, 'complaintId'));
}

/** Counts per lifecycle status for operations dashboards. */
export function selectComplaintStatusCounts(db) {
  const rows = db.prepare('SELECT status, COUNT(*) AS count FROM complaints GROUP BY status').all();
  const counts = {};
  for (const row of rows) counts[row.status] = Number(row.count);
  return counts;
}

export function selectOverdueCount(db, statuses, timestamp) {
  const placeholders = statuses.map(() => '?').join(', ');
  return Number(db.prepare(`
    SELECT COUNT(*) AS n FROM complaints WHERE status IN (${placeholders}) AND due_at <= ?
  `).get(...statuses, timestamp).n);
}
