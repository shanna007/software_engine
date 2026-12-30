/**
 * 结构化日志契约（NFR-06）：关键路径（下单、支付、退款）必须输出可回放的单行 JSON 日志。
 * 每行字段：{ ts, level, event, ...fields }，fields 经 redactSensitive 脱敏；
 * ts/level/event 为保留字段不可被业务字段覆盖；默认 sink 下 debug/info → stdout，warn/error → stderr。
 * 关键事件名统一取自 LOG_EVENTS，且必须携带可回放字段（结果类事件只在对应 SQLite 写事务 COMMIT 后输出）：
 *   order.created            → requestId, orderId, orderNo, buyerId, sellerId, totalCents, itemCount, items
 *   order.cancelled          → orderId, orderNo, actorId, from: 'pending_payment', to: 'cancelled'
 *   order.status_changed     → orderId, orderNo, actorId, action, from, to
 *   payment.callback.received→ callbackToken(脱敏), orderNo, amountCents, status
 *   payment.callback.applied → orderNo, providerTransactionId, amountCents, from: 'pending_payment', to: 'paid'
 *                              （webhook 路径另带 callbackToken，值恒为 [REDACTED]；沙箱 /pay 路径不输出）
 *   payment.callback.duplicate → orderNo, callbackToken, firstSeenAt
 *   payment.callback.rejected→ level=warn, orderNo, callbackToken, code, reason
 *   refund.requested         → orderId, orderNo, refundableCents, shipped(布尔), feeCents
 *   refund.succeeded         → refundId, orderId, orderNo, amountCents, from: 'after_sale', to: 'cancelled'
 *   refund.failed            → level=error（告警）, refundId, compensationId, orderId, orderNo, amountCents, reason
 *   refund.compensation.enqueued → level=error（告警）, 同 refund.failed 字段
 *   refund.compensated       → refundId, compensationId, orderId, orderNo, amountCents
 *   complaint.escalated      → complaintId, slaDueAt, escalatedAt
 *   authz.forbidden          → actorId, role, method, path, requiredPermission
 */
import { redactSensitive } from './redaction.mjs';

export const LOG_LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });

export const LOG_EVENTS = Object.freeze({
  SERVER_STARTED: 'server.started',
  SERVER_STOPPED: 'server.stopped',
  DB_MIGRATED: 'db.migrated',
  AUTH_LOGIN: 'auth.login',
  AUTH_LOGOUT: 'auth.logout',
  AUTHZ_FORBIDDEN: 'authz.forbidden',
  PRODUCT_SUBMITTED: 'product.submitted',
  PRODUCT_APPROVED: 'product.approved',
  PRODUCT_REJECTED: 'product.rejected',
  PRODUCT_DELISTED: 'product.delisted',
  ORDER_CREATED: 'order.created',
  ORDER_CANCELLED: 'order.cancelled',
  ORDER_STATUS_CHANGED: 'order.status_changed',
  PAYMENT_CALLBACK_RECEIVED: 'payment.callback.received',
  PAYMENT_CALLBACK_APPLIED: 'payment.callback.applied',
  PAYMENT_CALLBACK_DUPLICATE: 'payment.callback.duplicate',
  PAYMENT_CALLBACK_REJECTED: 'payment.callback.rejected',
  REFUND_REQUESTED: 'refund.requested',
  REFUND_SUCCEEDED: 'refund.succeeded',
  REFUND_FAILED: 'refund.failed',
  REFUND_COMPENSATION_ENQUEUED: 'refund.compensation.enqueued',
  REFUND_COMPENSATED: 'refund.compensated',
  COMPLAINT_ESCALATED: 'complaint.escalated',
  COMPLAINT_RESOLVED: 'complaint.resolved',
});

/** 退款失败/补偿类事件属于告警，必须以 error 级别输出。 */
export const ALERT_EVENTS = Object.freeze([
  LOG_EVENTS.REFUND_FAILED,
  LOG_EVENTS.REFUND_COMPENSATION_ENQUEUED,
]);

function normalizeError(value) {
  if (!(value instanceof Error)) return value;
  return {
    name: value.name,
    message: value.message,
    ...(value.code ? { code: value.code } : {}),
    ...(value.stack ? { stack: String(value.stack).split('\n').slice(0, 6).join('\n') } : {}),
  };
}

function normalizeFields(fields) {
  const out = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [key, value] of Object.entries(fields)) {
    out[key] = value instanceof Error ? normalizeError(value) : value;
  }
  return out;
}

/** 保留字段不可被业务字段覆盖（ts/level/event 由日志器统一写入）。 */
const RESERVED_KEYS = new Set(['ts', 'level', 'event']);

/** 默认 sink 的输出流路由：warn/error 写 stderr，debug/info 写 stdout（与 contracts/w1 契约一致）。 */
const STDERR_LEVELS = new Set(['warn', 'error']);

function writeLine(sink, line, levelName) {
  const text = `${line}\n`;
  if (sink === null || sink === undefined) {
    (STDERR_LEVELS.has(levelName) ? process.stderr : process.stdout).write(text);
  } else if (typeof sink === 'function') {
    sink(line);
  } else if (typeof sink.log === 'function') {
    sink.log(line);
  } else if (typeof sink.write === 'function') {
    sink.write(text);
  } else {
    (STDERR_LEVELS.has(levelName) ? process.stderr : process.stdout).write(text);
  }
}

/**
 * 创建结构化日志器。
 * @param {{ level?: string, sink?: { log?: Function, write?: Function } | Function, base?: Record<string, unknown> }} [options]
 */
export function createLogger({ level = 'info', sink = null, base = {} } = {}) {
  const threshold = LOG_LEVELS[String(level).toLowerCase()] ?? LOG_LEVELS.info;
  const safeBase = base && typeof base === 'object' ? base : {};

  const logger = {
    level,
    /** 派生带固定字段的子日志器（如 { requestId }）。 */
    child(extra = {}) {
      return createLogger({ level, sink, base: { ...safeBase, ...(extra && typeof extra === 'object' ? extra : {}) } });
    },
  };

  for (const [name, weight] of Object.entries(LOG_LEVELS)) {
    if (name === 'silent') continue;
    logger[name] = (event, fields = {}) => {
      if (weight < threshold) return;
      const merged = redactSensitive({ ...safeBase, ...normalizeFields(fields) });
      const record = { ts: new Date().toISOString(), level: name, event: String(event) };
      for (const [key, value] of Object.entries(merged)) {
        if (!RESERVED_KEYS.has(key)) record[key] = value;
      }
      writeLine(sink, JSON.stringify(record), name);
    };
  }
  return logger;
}

/** 静默日志器（测试或工具脚本使用）。 */
export function createNullLogger() {
  return createLogger({ level: 'silent', sink: { log() {} } });
}
