/**
 * 只追加审计日志（FR-13 / FR-14）。
 *
 *  - 唯一写入口 `writeAudit` 只执行 INSERT；数据库触发器拒绝对 audit_logs 的 UPDATE/DELETE；
 *  - 每条记录含操作人、操作、对象、订单号（可关联时）、前后状态、原因、IP、UTC 时间；
 *  - 状态对象写入前统一 JSON 序列化并脱敏，避免学号/手机号/令牌等敏感值落入审计；
 *  - `listAuditLogs` 按 created_at DESC, id DESC 倒序，limit 默认 50、最大 200，orderNo 精确匹配走索引。
 */
import { redactSensitive } from '../shared/redaction.mjs';
import { nowIso } from '../shared/time.mjs';
import { AUDIT_ACTIONS } from '../shared/constants.mjs';
import { isBusyError } from './db.mjs';

export const AUDIT_LIMIT_DEFAULT = 50;
export const AUDIT_LIMIT_MAX = 200;
const AUDIT_WRITE_MAX_ATTEMPTS = 6;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 单条 INSERT 遇 SQLITE_BUSY 时有限退避重试（不改变只追加语义，非 BUSY 错误立即抛出）。 */
function insertWithBusyRetry(db, sql, params) {
  let attempt = 0;
  for (;;) {
    try {
      return db.prepare(sql).run(...params);
    } catch (error) {
      attempt += 1;
      if (!isBusyError(error) || attempt >= AUDIT_WRITE_MAX_ATTEMPTS) throw error;
      sleepSync(Math.min(200, 10 * (2 ** (attempt - 1))));
    }
  }
}

function pick(entry, camel, snake) {
  if (entry[camel] !== undefined) return entry[camel];
  return entry[snake];
}

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`writeAudit 缺少必填字段：${field}`);
  }
  return value.trim();
}

/**
 * 状态 → JSON 文本（对象/数组先脱敏再序列化；空值为 null）。
 * 字符串若是已序列化的 JSON 对象/数组，解析后同样脱敏再写回，避免绕过敏感键脱敏；
 * 其余普通文本（如原因说明）保持原样。
 */
export function serializeAuditState(state) {
  if (state === undefined || state === null) return null;
  if (typeof state === 'string') {
    const text = state.trim();
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text);
        if (parsed !== null && typeof parsed === 'object') {
          return JSON.stringify(redactSensitive(parsed));
        }
      } catch { /* 非合法 JSON 文本，原样保留 */ }
    }
    return state;
  }
  return JSON.stringify(redactSensitive(state));
}

function normalizeNullableText(value) {
  if (value === undefined || value === null) return null;
  return String(value);
}

function parseLimit(limit) {
  if (limit === undefined || limit === null || String(limit).trim() === '') return AUDIT_LIMIT_DEFAULT;
  const text = String(limit).trim();
  if (!/^\d+$/.test(text)) return AUDIT_LIMIT_DEFAULT;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return AUDIT_LIMIT_DEFAULT;
  return Math.min(parsed, AUDIT_LIMIT_MAX);
}

/**
 * 追加一条审计日志（只 INSERT）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, unknown>} entry 兼容 camelCase 与 snake_case 字段名
 */
export function writeAudit(db, entry) {
  if (!entry || typeof entry !== 'object') throw new Error('writeAudit 需要审计记录对象');
  const action = requireText(pick(entry, 'action', 'action'), 'action');
  const objectType = requireText(pick(entry, 'objectType', 'object_type'), 'objectType');
  const objectId = requireText(pick(entry, 'objectId', 'object_id'), 'objectId');
  const row = {
    actor_id: normalizeNullableText(pick(entry, 'actorId', 'actor_id')),
    actor_role: normalizeNullableText(pick(entry, 'actorRole', 'actor_role')),
    action,
    object_type: objectType,
    object_id: objectId,
    order_no: normalizeNullableText(pick(entry, 'orderNo', 'order_no')),
    before_state: serializeAuditState(pick(entry, 'beforeState', 'before_state')),
    after_state: serializeAuditState(pick(entry, 'afterState', 'after_state')),
    reason: normalizeNullableText(pick(entry, 'reason', 'reason')),
    ip: normalizeNullableText(pick(entry, 'ip', 'ip')),
    created_at: normalizeNullableText(pick(entry, 'createdAt', 'created_at')) ?? nowIso(),
  };
  const result = insertWithBusyRetry(
    db,
    `INSERT INTO audit_logs
       (actor_id, actor_role, action, object_type, object_id, order_no,
        before_state, after_state, reason, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.actor_id, row.actor_role, row.action, row.object_type, row.object_id, row.order_no,
      row.before_state, row.after_state, row.reason, row.ip, row.created_at,
    ],
  );
  return {
    id: Number(result.lastInsertRowid),
    actorId: row.actor_id,
    actorRole: row.actor_role,
    action: row.action,
    objectType: row.object_type,
    objectId: row.object_id,
    orderNo: row.order_no,
    beforeState: row.before_state,
    afterState: row.after_state,
    reason: row.reason,
    ip: row.ip,
    createdAt: row.created_at,
  };
}

function toAuditLog(row) {
  return {
    id: Number(row.id),
    actorId: row.actor_id ?? null,
    actorRole: row.actor_role ?? null,
    action: row.action,
    objectType: row.object_type,
    objectId: row.object_id,
    orderNo: row.order_no ?? null,
    beforeState: row.before_state ?? null,
    afterState: row.after_state ?? null,
    reason: row.reason ?? null,
    ip: row.ip ?? null,
    createdAt: row.created_at,
  };
}

/**
 * 检索审计日志（倒序）。orderNo 精确匹配并命中 (order_no, created_at) 索引。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ orderNo?: string, action?: string, limit?: number | string }} [filters]
 */
export function listAuditLogs(db, filters = {}) {
  const where = [];
  const params = [];
  const orderNo = filters.orderNo;
  if (orderNo !== undefined && orderNo !== null && String(orderNo) !== '') {
    where.push('order_no = ?');
    params.push(String(orderNo));
  }
  const action = filters.action;
  if (action !== undefined && action !== null && String(action) !== '') {
    where.push('action = ?');
    params.push(String(action));
  }
  const limit = parseLimit(filters.limit);
  const sql = `
    SELECT id, actor_id, actor_role, action, object_type, object_id, order_no,
           before_state, after_state, reason, ip, created_at
    FROM audit_logs
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `;
  return db.prepare(sql).all(...params, limit).map(toAuditLog);
}

/** 便捷：写入 authz.forbidden 之外业务动作审计的字段白名单（供调用方参考）。 */
export const AUDIT_ACTIONS_REF = AUDIT_ACTIONS;
