/**
 * P2.T7 模块自有 schema 的幂等迁移（FR-08）。
 *
 * 共享迁移 001–003 已创建 `messages` 表；本模块只追加两张表 + 索引：
 *  - `notice_order_reads`：每个 (订单, 用户) 的已读消息游标，用于未读数与会话摘要；
 *  - `notice_notifications`：站内通知（订单消息/订单状态/系统），
 *    以部分唯一索引 (message_id, user_id) WHERE message_id IS NOT NULL 保证
 *    同一条消息对同一接收人最多产生一条通知（数据库级幂等，重启/并发均有效）。
 *
 * `ensureNoticeSchema` 可重复调用；DDL 在 BEGIN IMMEDIATE 写事务中执行，
 * 多个连接同时启动也只会安全地建表一次。不修改 schema_migrations / 共享模型。
 */
import { withWriteTransaction } from '../shared/index.mjs';
import {
  NOTICE_INDEXES,
  NOTICE_SCHEMA_VERSION,
  NOTICE_TABLES,
} from './constants.mjs';

const DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS notice_order_reads (
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_message_id INTEGER NOT NULL DEFAULT 0
      CHECK (last_read_message_id >= 0 AND typeof(last_read_message_id) = 'integer'),
    read_at TEXT NOT NULL,
    PRIMARY KEY (order_id, user_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_notice_order_reads_user ON notice_order_reads(user_id, order_id)',
  `CREATE TABLE IF NOT EXISTS notice_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('order.message', 'order.status', 'system')),
    title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
    body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 1000),
    order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    read_at TEXT,
    CHECK (type <> 'order.message' OR (order_id IS NOT NULL AND message_id IS NOT NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_notice_notifications_user
    ON notice_notifications(user_id, read_at, id DESC)`,
  'CREATE INDEX IF NOT EXISTS idx_notice_notifications_order ON notice_notifications(order_id, id)',
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_notice_notifications_message_user
    ON notice_notifications(message_id, user_id) WHERE message_id IS NOT NULL`,
]);

function placeholders(count) {
  return Array.from({ length: count }, () => '?').join(', ');
}

function namesOf(db, type, wanted) {
  try {
    return db.prepare(
      `SELECT name FROM sqlite_master WHERE type = ? AND name IN (${placeholders(wanted.length)})`,
    ).all(type, ...wanted).map((row) => row.name);
  } catch {
    return [];
  }
}

/** True when both module tables exist in this SQLite file. */
export function noticeSchemaReady(db) {
  return namesOf(db, 'table', NOTICE_TABLES).length === NOTICE_TABLES.length;
}

/**
 * Idempotent DDL for the notice module. Safe to call on every boot/request path;
 * a single sqlite_master probe is used once the schema is present.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ created: boolean, version: number }}
 */
export function ensureNoticeSchema(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('ensureNoticeSchema 需要一个已打开的 SQLite 连接');
  }
  if (noticeSchemaReady(db)) return { created: false, version: NOTICE_SCHEMA_VERSION };
  withWriteTransaction(db, () => {
    for (const statement of DDL) db.exec(statement);
  });
  return { created: true, version: NOTICE_SCHEMA_VERSION };
}

/** Read-only readiness snapshot for health/docs/tests (never throws). */
export function describeNoticeSchema(db) {
  try {
    const tables = namesOf(db, 'table', NOTICE_TABLES);
    const indexes = namesOf(db, 'index', NOTICE_INDEXES);
    return {
      version: NOTICE_SCHEMA_VERSION,
      ready: tables.length === NOTICE_TABLES.length && indexes.length === NOTICE_INDEXES.length,
      tables,
      indexes,
    };
  } catch (error) {
    return {
      version: NOTICE_SCHEMA_VERSION,
      ready: false,
      tables: [],
      indexes: [],
      error: String(error?.message ?? error),
    };
  }
}
