/**
 * 运营后台审计日志查询与写入辅助。
 *
 * audit_logs 由迁移 003 的触发器保护为只追加（UPDATE/DELETE 会被拒绝），
 * 状态变更类审计必须与业务变更在同一事务中写入（见 moderation.mjs）。
 */
import {
  appendAuditLog,
  listAuditLogs,
  optionalString,
  parseInteger,
  publicAuditLog,
} from '../shared/index.mjs';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** 查询审计日志（最新在前），返回对外安全字段（含 before/after 解析后的对象）。 */
export function listAdminAuditLogs(db, filters = {}) {
  return listAuditLogs(db, filters ?? {}).map(publicAuditLog);
}

/** 分页查询审计日志，附带过滤后的总数，便于运营后台分页展示。 */
export function listAdminAuditLogsPage(db, filters = {}) {
  const input = filters ?? {};
  const where = ['1 = 1'];
  const params = [];
  const orderNo = optionalString(input.orderNo, 'orderNo', { max: 64 });
  const action = optionalString(input.action, 'action', { max: 80 });
  const objectType = optionalString(input.objectType, 'objectType', { max: 60 });
  const objectId = optionalString(
    input.objectId === undefined || input.objectId === null ? null : String(input.objectId),
    'objectId',
    { max: 120 },
  );
  if (orderNo) { where.push('order_no = ?'); params.push(orderNo); }
  if (action) { where.push('action = ?'); params.push(action); }
  if (objectType) { where.push('object_type = ?'); params.push(objectType); }
  if (objectId) { where.push('object_id = ?'); params.push(objectId); }
  if (input.actorId !== undefined && input.actorId !== null && input.actorId !== '') {
    where.push('actor_id = ?');
    params.push(parseInteger(input.actorId, 'actorId', { min: 1 }));
  }
  const limit = parseInteger(input.limit ?? DEFAULT_LIMIT, 'limit', { min: 1, max: MAX_LIMIT });
  const offset = parseInteger(input.offset ?? 0, 'offset', { min: 0 });
  const clause = where.join(' AND ');
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE ${clause}`).get(...params).n,
  );
  const rows = db.prepare(`
    SELECT * FROM audit_logs
    WHERE ${clause}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);
  return { items: rows.map(publicAuditLog), total, limit, offset };
}

/**
 * 运营后台敏感操作（查看看板、导出报表等）的审计写入辅助。
 * 调用方负责保证在写事务内或单条 INSERT 原子写入。
 */
export function recordAdminAudit(db, {
  admin,
  action,
  objectType,
  objectId = null,
  orderNo = null,
  before = null,
  after = null,
  reason = null,
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  return appendAuditLog(db, {
    actorId: Number.isSafeInteger(Number(admin?.id)) ? Number(admin.id) : null,
    actorRole: admin?.role ?? 'system',
    action,
    objectType,
    objectId,
    orderNo,
    before,
    after,
    reason,
    requestId,
    ip,
    now,
  });
}
