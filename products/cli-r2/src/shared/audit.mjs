/**
 * Append-only audit log helper (FR-13 / FR-14). Migration 003 installs triggers
 * that abort every UPDATE and DELETE on audit_logs. Call appendAuditLog inside
 * the same SQLite write transaction as the business mutation whenever possible.
 */
import { AUDIT_ACTIONS, SYSTEM_ACTOR } from './constants.mjs';
import { invalid } from './errors.mjs';
import { assertObject, optionalString, parseInteger } from './validation.mjs';

const serialize = (value) => (value === null || value === undefined ? null : JSON.stringify(value));

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   actorId?: number|null, actorRole?: string, action: string,
 *   objectType: string, objectId?: string|number|null, orderNo?: string|null,
 *   before?: unknown, after?: unknown, reason?: string|null,
 *   requestId?: string|null, ip?: string|null, now?: Date|string|number
 * }} entry
 * @returns {number} inserted audit log id
 */
export function appendAuditLog(db, entry) {
  assertObject(entry, 'auditEntry');
  if (typeof entry.action !== 'string' || !entry.action.trim()) throw invalid('action', '审计动作不能为空');
  if (typeof entry.objectType !== 'string' || !entry.objectType.trim()) throw invalid('objectType', '审计对象类型不能为空');
  const now = entry.now === undefined ? new Date() : new Date(entry.now);
  const result = db.prepare(`
    INSERT INTO audit_logs
      (actor_id, actor_role, action, object_type, object_id, order_no,
       before_state, after_state, reason, request_id, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.actorId ?? SYSTEM_ACTOR.id,
    entry.actorRole ?? SYSTEM_ACTOR.role,
    entry.action.trim(),
    entry.objectType.trim(),
    entry.objectId === undefined || entry.objectId === null ? null : String(entry.objectId),
    entry.orderNo ?? null,
    serialize(entry.before),
    serialize(entry.after),
    optionalString(entry.reason, 'reason', { max: 500 }),
    entry.requestId ?? null,
    entry.ip ?? null,
    now.toISOString(),
  );
  return Number(result.lastInsertRowid);
}

/**
 * Query audit logs, newest first; `orderNo` supports FR-14 order-number search.
 * @returns {Record<string, any>[]}
 */
export function listAuditLogs(db, filters = {}) {
  const where = ['1 = 1'];
  const params = [];
  const orderNo = optionalString(filters.orderNo, 'orderNo', { max: 64 });
  const action = optionalString(filters.action, 'action', { max: 80 });
  const objectType = optionalString(filters.objectType, 'objectType', { max: 60 });
  if (orderNo) {
    where.push('order_no = ?');
    params.push(orderNo);
  }
  if (action) {
    where.push('action = ?');
    params.push(action);
  }
  if (objectType) {
    where.push('object_type = ?');
    params.push(objectType);
  }
  if (filters.actorId !== undefined && filters.actorId !== null && filters.actorId !== '') {
    where.push('actor_id = ?');
    params.push(parseInteger(filters.actorId, 'actorId', { min: 1 }));
  }
  const limit = parseInteger(filters.limit ?? 50, 'limit', { min: 1, max: 200 });
  const offset = parseInteger(filters.offset ?? 0, 'offset', { min: 0 });
  return db.prepare(`
    SELECT * FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?
  `).all(...params, limit, offset);
}

/** Convenience for the mandatory 403 audit entry (FR-13). */
export function appendPermissionDeniedAudit(db, {
  user = null,
  path = null,
  method = null,
  requiredRoles = [],
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  return appendAuditLog(db, {
    actorId: user?.id ?? null,
    actorRole: user?.role ?? 'anonymous',
    action: AUDIT_ACTIONS.PERMISSION_DENIED,
    objectType: 'endpoint',
    objectId: `${method ?? 'GET'} ${path ?? ''}`.trim(),
    after: { denied: true, requiredRoles, actualRole: user?.role ?? 'anonymous' },
    requestId,
    ip,
    now,
  });
}
