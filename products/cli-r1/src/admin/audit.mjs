/**
 * 运营审计检索与追加（FR-11 / FR-12 / FR-13）。
 * 底层沿用 data/audit.mjs：audit_logs 只追加（INSERT only），表上触发器拒绝 UPDATE/DELETE；
 * 列表默认 50 条、上限 200 条，按 created_at DESC, id DESC 倒序。
 */
import { AppError, ERROR_CODES } from '../shared/index.mjs';
import {
  listAuditLogs, writeAudit,
  AUDIT_DEFAULT_LIMIT, AUDIT_MAX_LIMIT,
} from '../data/audit.mjs';
import { get } from '../data/sql.mjs';

/** 导出类动作的固定审计对象标识。 */
export const REPORT_AUDIT_OBJECT_TYPE = 'report';
export const DAILY_CSV_OBJECT_ID = 'daily.csv';

/** 规整审计检索参数（仅保留白名单字段，空串视为未提供）。 */
export function normalizeAuditQuery(filters = {}) {
  const pick = (value) => {
    if (value === undefined || value === null) return undefined;
    const text = String(value).trim();
    return text === '' ? undefined : text;
  };
  return {
    orderNo: pick(filters.orderNo),
    action: pick(filters.action),
    objectType: pick(filters.objectType),
    objectId: pick(filters.objectId),
    limit: pick(filters.limit),
  };
}

/** 运营审计列表查询（倒序、分页上限由领域层约束）。 */
export function queryAuditLogs(db, filters = {}) {
  return listAuditLogs(db, normalizeAuditQuery(filters));
}

export function countAdminAuditLogs(db, filters = {}) {
  const normalized = normalizeAuditQuery(filters);
  const where = [];
  const params = [];
  for (const [key, column] of [
    ['orderNo', 'order_no'],
    ['action', 'action'],
    ['objectType', 'object_type'],
    ['objectId', 'object_id'],
  ]) {
    if (normalized[key] !== undefined) {
      where.push(`${column} = ?`);
      params.push(normalized[key]);
    }
  }
  const sql = `SELECT COUNT(*) AS total FROM audit_logs${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
  const row = get(db, sql, ...params);
  return Number(row?.total ?? 0);
}

/**
 * 写入一条运营动作审计（例如 report.exported）。只追加，不修改既有记录。
 */
export function appendAdminAudit(db, entry = {}) {
  const action = typeof entry.action === 'string' ? entry.action.trim() : '';
  const objectType = typeof entry.objectType === 'string' ? entry.objectType.trim() : '';
  if (!action || !objectType) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '运营审计需要 action 与 objectType', {
      details: { missing: [!action && 'action', !objectType && 'objectType'].filter(Boolean) },
    });
  }
  return writeAudit(db, {
    actorId: entry.actorId ?? null,
    actorRole: entry.actorRole ?? 'admin',
    action,
    objectType,
    objectId: entry.objectId ?? null,
    orderNo: entry.orderNo ?? null,
    beforeState: entry.beforeState ?? null,
    afterState: entry.afterState ?? null,
    reason: entry.reason ?? null,
    ip: entry.ip ?? null,
    createdAt: entry.createdAt,
  });
}

/** 记录一次日报表导出（对象 report / daily.csv，前后状态与区间）。 */
export function recordReportExport(db, { admin, range, rows, format = 'csv', ip = null, createdAt } = {}) {
  if (!admin?.id) throw new TypeError('recordReportExport 需要管理员身份');
  return appendAdminAudit(db, {
    actorId: admin.id,
    actorRole: admin.role ?? 'admin',
    action: 'report.exported',
    objectType: REPORT_AUDIT_OBJECT_TYPE,
    objectId: DAILY_CSV_OBJECT_ID,
    beforeState: null,
    afterState: { from: range.from, to: range.to, rows, format },
    reason: 'admin_export',
    ip,
    createdAt,
  });
}

export const audit = Object.freeze({
  AUDIT_DEFAULT_LIMIT,
  AUDIT_MAX_LIMIT,
  REPORT_AUDIT_OBJECT_TYPE,
  DAILY_CSV_OBJECT_ID,
  normalizeAuditQuery,
  queryAuditLogs,
  countAdminAuditLogs,
  appendAdminAudit,
  recordReportExport,
});

export default audit;
