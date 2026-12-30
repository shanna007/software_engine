/**
 * Append-only audit trail service (FR-13 / FR-14).
 *
 * The SQLite `audit_logs` table is protected by BEFORE UPDATE / BEFORE DELETE
 * triggers installed by migration 003, so this module intentionally exposes
 * INSERT + SELECT operations only. State-changing services call recordAudit()
 * inside their own `withWriteTransaction` callback so the business mutation and
 * its audit row commit or roll back together. 403 denials are single INSERTs
 * performed before the HTTP layer writes the error response.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  appendAuditLog,
  appendPermissionDeniedAudit,
  listAuditLogs,
  optionalString,
  parseInteger,
  publicAuditLog,
  requireString,
} from '../shared/index.mjs';

export const AUDIT_TABLE = 'audit_logs';
/** Migration 003 installs these triggers to make audit_logs append-only. */
export const APPEND_ONLY_TRIGGERS = Object.freeze([
  'trg_audit_logs_no_update',
  'trg_audit_logs_no_delete',
]);

function normalizeRoles(requiredRoles) {
  if (requiredRoles === null || requiredRoles === undefined) return [];
  const list = Array.isArray(requiredRoles) ? requiredRoles : [requiredRoles];
  return [...new Set(list.filter((role) => typeof role === 'string' && role.length > 0))];
}

function cleanPath(pathname) {
  const raw = String(pathname ?? '').split('?')[0].split('#')[0];
  return raw || '/';
}

function resolveActor(entry) {
  const actor = entry.actor ?? null;
  return {
    actorId: entry.actorId ?? actor?.id ?? null,
    actorRole: entry.actorRole ?? actor?.role ?? undefined,
  };
}

/**
 * Append one audit entry. Works inside the caller's SQLite write transaction.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function recordAudit(db, entry = {}) {
  const { actorId, actorRole } = resolveActor(entry);
  const orderNo = entry.orderNo ?? entry.order?.order_no ?? entry.order?.orderNo ?? null;
  return appendAuditLog(db, {
    actorId,
    actorRole,
    action: entry.action,
    objectType: entry.objectType,
    objectId: entry.objectId,
    orderNo,
    before: entry.before,
    after: entry.after,
    reason: entry.reason ?? null,
    requestId: entry.requestId ?? null,
    ip: entry.ip ?? null,
    now: entry.now,
  });
}

/**
 * Append the mandatory `permission.denied` row for a 403 response. The object id
 * is `METHOD pathname` (query string stripped) so denials are groupable, and the
 * after_state carries the required/actual role for investigations.
 * @returns {number} inserted audit row id
 */
export function recordPermissionDenied(db, {
  user = null,
  method = null,
  pathname = null,
  path = null,
  requiredRoles = [],
  reason = null,
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const target = cleanPath(pathname ?? path);
  return appendPermissionDeniedAudit(db, {
    user,
    path: target,
    method: method ? String(method).toUpperCase() : null,
    requiredRoles: normalizeRoles(requiredRoles),
    requestId,
    ip,
    now,
  });
}

/** Record an order-scoped state change with before/after snapshots (FR-14). */
export function recordOrderAudit(db, {
  actor,
  order = null,
  orderId = null,
  orderNo = null,
  action = AUDIT_ACTIONS.ORDER_TRANSITION,
  before = null,
  after = null,
  reason = null,
  requestId = null,
  ip = null,
  now,
} = {}) {
  return recordAudit(db, {
    actor,
    action,
    objectType: 'order',
    objectId: order?.id ?? orderId,
    orderNo: order?.order_no ?? order?.orderNo ?? orderNo,
    before,
    after,
    reason,
    requestId,
    ip,
    now,
  });
}

function buildAuditQuery(filters = {}) {
  const where = ['1 = 1'];
  const params = [];
  const orderNo = optionalString(filters.orderNo, 'orderNo', { max: 64 });
  const action = optionalString(filters.action, 'action', { max: 80 });
  const objectType = optionalString(filters.objectType, 'objectType', { max: 60 });
  if (orderNo) { where.push('order_no = ?'); params.push(orderNo); }
  if (action) { where.push('action = ?'); params.push(action); }
  if (objectType) { where.push('object_type = ?'); params.push(objectType); }
  if (filters.actorId !== undefined && filters.actorId !== null && filters.actorId !== '') {
    where.push('actor_id = ?');
    params.push(parseInteger(filters.actorId, 'actorId', { min: 1 }));
  }
  const limit = parseInteger(filters.limit ?? 50, 'limit', { min: 1, max: 200 });
  const offset = parseInteger(filters.offset ?? 0, 'offset', { min: 0 });
  return { where, params, limit, offset };
}

/** Search audit logs newest-first, returning the public shape. */
export function searchAuditLogs(db, filters = {}) {
  return listAuditLogs(db, filters).map(publicAuditLog);
}

/** Paginated search with a total count (same filters as listAuditLogs). */
export function searchAuditLogsPage(db, filters = {}) {
  const { where, params, limit, offset } = buildAuditQuery(filters);
  const clause = where.join(' AND ');
  const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${AUDIT_TABLE} WHERE ${clause}`).get(...params).n);
  const rows = db.prepare(`
    SELECT * FROM ${AUDIT_TABLE}
    WHERE ${clause}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);
  return { items: rows.map(publicAuditLog), total, limit, offset };
}

/** FR-14: retrieve the audit trail of one order number (newest-first). */
export function searchAuditByOrderNo(db, orderNo, { limit = 200, offset = 0 } = {}) {
  const normalized = requireString(orderNo, 'orderNo', { max: 64 });
  const page = searchAuditLogsPage(db, { orderNo: normalized, limit, offset });
  return { orderNo: normalized, ...page };
}

/** Verify the append-only triggers are present; throws when schema is incomplete. */
export function assertAppendOnly(db) {
  const rows = db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?
  `).all(AUDIT_TABLE);
  const names = rows.map((row) => row.name);
  const missing = APPEND_ONLY_TRIGGERS.filter((name) => !names.includes(name));
  if (missing.length > 0) {
    throw new AppError(ERROR_CODES.DB_MIGRATION_FAILED, {
      message: `audit_logs 缺少只追加触发器：${missing.join(', ')}`,
    });
  }
  return { appendOnly: true, triggers: names };
}

/**
 * Convert a 403 AppError into exactly one `permission.denied` audit row.
 * Non-403 errors are ignored; repeated calls for the same error are idempotent.
 * @returns {number|null} inserted audit row id
 */
export function auditForbidden(db, error, context = {}) {
  if (!(error instanceof AppError) || error.status !== 403) return null;
  if (error.permissionAudited === true) return null;
  const user = context.user ?? null;
  const id = recordPermissionDenied(db, {
    user,
    method: context.method ?? null,
    pathname: context.pathname ?? context.path ?? null,
    requiredRoles: error.details?.requiredRoles ?? context.requiredRoles ?? [],
    requestId: context.requestId ?? null,
    ip: context.ip ?? null,
    now: context.now ?? new Date(),
  });
  error.permissionAudited = true;
  error.auditId = id;
  return id;
}
