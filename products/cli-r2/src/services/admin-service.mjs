/**
 * FR-11 / FR-12 / FR-14 admin operations: product moderation, dashboard
 * aggregation, CSV export and audit log queries. Every state change writes an
 * append-only audit_logs row inside the same SQLite write transaction.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  PRODUCT_STATUS_VALUES,
  appendAuditLog,
  dashboardToCsv,
  invalid,
  listAuditLogs,
  optionalString,
  parseEnum,
  parseId,
  publicAuditLog,
  queryDailyDashboard,
  withWriteTransaction,
} from '../shared/index.mjs';
import { serializeProduct } from './catalog-service.mjs';

export function adminListProducts(db, { status } = {}) {
  let rows;
  if (status === undefined || status === null || status === '') {
    rows = db.prepare('SELECT * FROM products ORDER BY created_at DESC, id DESC LIMIT 300').all();
  } else {
    const wanted = parseEnum(status, 'status', PRODUCT_STATUS_VALUES);
    rows = db.prepare('SELECT * FROM products WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT 300').all(wanted);
  }
  return rows.map((row) => serializeProduct(db, row));
}

const ALLOWED_FROM = Object.freeze({
  approve: ['draft', 'pending_review', 'rejected', 'off_shelf'],
  reject: ['pending_review', 'rejected'],
  off_shelf: ['published'],
});

export function moderateProduct(db, {
  admin,
  productId,
  action,
  input = {},
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const normalized = String(action ?? '').replace(/-/g, '_');
  if (!Object.hasOwn(ALLOWED_FROM, normalized)) throw invalid('action', '必须为 approve / reject / off_shelf');
  const id = parseId(productId, 'id');
  const reason = optionalString(input?.reason, 'reason', { max: 300 });
  if (normalized !== 'approve' && !reason) throw invalid('reason', '驳回或下架必须填写原因');
  const timestamp = new Date(now).toISOString();
  const auditAction = normalized === 'approve'
    ? AUDIT_ACTIONS.PRODUCT_APPROVE
    : normalized === 'reject' ? AUDIT_ACTIONS.PRODUCT_REJECT : AUDIT_ACTIONS.PRODUCT_OFF_SHELF;

  return withWriteTransaction(db, () => {
    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!row) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: id } });
    if (!ALLOWED_FROM[normalized].includes(row.status)) {
      throw new AppError(ERROR_CODES.PRODUCT_INVALID_STATUS, {
        message: `商品状态 ${row.status} 不允许执行 ${normalized}`,
        details: { from: row.status, action: normalized },
      });
    }
    if (normalized === 'approve') {
      db.prepare(`
        UPDATE products
        SET status = 'published', published_at = ?, reject_reason = NULL, off_shelf_reason = NULL,
            reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(timestamp, Number(admin.id), timestamp, timestamp, id);
    } else if (normalized === 'reject') {
      db.prepare(`
        UPDATE products
        SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(reason, Number(admin.id), timestamp, timestamp, id);
    } else {
      db.prepare(`
        UPDATE products
        SET status = 'off_shelf', off_shelf_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(reason, Number(admin.id), timestamp, timestamp, id);
    }
    appendAuditLog(db, {
      actorId: Number(admin.id),
      actorRole: admin.role,
      action: auditAction,
      objectType: 'product',
      objectId: id,
      before: { status: row.status, title: row.title },
      after: { status: normalized === 'approve' ? 'published' : normalized === 'reject' ? 'rejected' : 'off_shelf' },
      reason: reason ?? null,
      requestId,
      ip,
      now,
    });
    return serializeProduct(db, db.prepare('SELECT * FROM products WHERE id = ?').get(id));
  });
}

export function listAdminAuditLogs(db, filters = {}) {
  return listAuditLogs(db, filters).map(publicAuditLog);
}

export function getAdminDashboard(db, input = {}, { now = new Date() } = {}) {
  const data = queryDailyDashboard(db, input, { now });
  return { ...data, csv: undefined };
}

export function exportDashboardCsv(db, input = {}, { now = new Date() } = {}) {
  const data = queryDailyDashboard(db, input, { now });
  return { from: data.from, to: data.to, csv: dashboardToCsv(data.days) };
}
