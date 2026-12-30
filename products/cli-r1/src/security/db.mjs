/**
 * 权限与审计模块的 SQLite 持久化：真实文件库 + WAL + 幂等迁移 + 写事务助手。
 *
 * 说明：本模块只创建安全切片自用/测试所需的最小业务表集合（users/sessions/orders/audit_logs），
 * 表名与列名对齐 src/shared/contracts.md §3；与完整应用的其他领域模块共用同一 DB_PATH 时，
 * 使用 IF NOT EXISTS 避免破坏既有表，并通过 schema_migrations 记录已应用版本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { nowIso } from '../shared/time.mjs';

export const SECURITY_SCHEMA_VERSION = 2;

/**
 * 审计检索索引 + 只追加守卫（BEFORE UPDATE / BEFORE DELETE）。
 * 独立成常量以便启动时幂等补齐：即使 schema_migrations 已记录版本，缺失的索引/触发器也会被重建。
 */
const SECURITY_AUDIT_GUARD_SQL = `
CREATE INDEX IF NOT EXISTS idx_audit_logs_order_created ON audit_logs(order_no, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created ON audit_logs(action, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_object ON audit_logs(object_type, object_id);
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only: UPDATE forbidden');
END;
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only: DELETE forbidden');
END;
`;

const SECURITY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  student_id_enc TEXT NOT NULL,
  student_id_hash TEXT NOT NULL UNIQUE,
  student_id_masked TEXT NOT NULL,
  name TEXT NOT NULL,
  phone_enc TEXT,
  phone_hash TEXT,
  phone_masked TEXT,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
  credit_score INTEGER NOT NULL DEFAULT 100 CHECK (credit_score BETWEEN 0 AND 150),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_users_role ON users(role);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  rotated_to TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_security_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_security_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES users(id),
  seller_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'paid', 'pending_delivery', 'completed', 'after_sale', 'cancelled')),
  fulfillment TEXT NOT NULL DEFAULT 'campus_pickup' CHECK (fulfillment = 'campus_pickup'),
  items_total_cents INTEGER NOT NULL DEFAULT 0 CHECK (items_total_cents >= 0),
  total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents = items_total_cents),
  pickup_campus TEXT NOT NULL DEFAULT '主校区',
  item_count INTEGER NOT NULL DEFAULT 1 CHECK (item_count >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT,
  delivery_started_at TEXT,
  completed_at TEXT,
  after_sale_at TEXT,
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_security_orders_buyer ON orders(buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_orders_seller ON orders(seller_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  order_no TEXT,
  before_state TEXT,
  after_state TEXT,
  reason TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
${SECURITY_AUDIT_GUARD_SQL}
`;

/**
 * 版本 2：审计只追加加固。
 * SQLite 的 INSERT OR REPLACE / REPLACE 在命中主键冲突时会先删除旧行再插入，
 * 默认 recursive_triggers=OFF 时不会触发 BEFORE DELETE 触发器；这里用 BEFORE INSERT
 * 触发器显式拒绝任何复用既有审计 id 的写入，确保 audit_logs 只能追加新行。
 */
const SECURITY_AUDIT_HARDENING_SQL = `
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_replace
BEFORE INSERT ON audit_logs
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM audit_logs WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only: REPLACE forbidden');
END;
`;

export const SECURITY_MIGRATIONS = Object.freeze([
  Object.freeze({ version: 1, name: 'security_core_schema', sql: SECURITY_SCHEMA_SQL }),
  Object.freeze({ version: 2, name: 'security_audit_append_only_hardening', sql: SECURITY_AUDIT_HARDENING_SQL }),
]);

function isBusyError(error) {
  const message = String(error?.message ?? error ?? '');
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(message);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 有限退避重试写事务：BEGIN IMMEDIATE → fn → COMMIT；任何异常 ROLLBACK 后原样抛出。 */
export function withWriteTransaction(db, fn, { maxAttempts = 8 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let begun = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      begun = true;
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (begun) {
        try { db.exec('ROLLBACK'); } catch { /* 事务可能已被 SQLite 自动回滚 */ }
      }
      if (!isBusyError(error)) throw error;
      lastError = error;
      sleepSync(Math.min(200, 10 * (2 ** attempt)));
    }
  }
  throw new AppError(ERROR_CODES.DB_BUSY, '数据库繁忙，请稍后重试', { cause: lastError });
}

export function getSchemaVersion(db) {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!table) return 0;
  const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get();
  return Number(row?.version ?? 0);
}

function ensureMigrationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
}

const AUDIT_GUARD_OBJECTS = Object.freeze([
  'idx_audit_logs_order_created',
  'idx_audit_logs_action_created',
  'idx_audit_logs_object',
  'trg_audit_logs_no_update',
  'trg_audit_logs_no_delete',
  'trg_audit_logs_no_replace',
]);

/** 仅当 schema_migrations 的版本 1 由本模块创建时才补齐守卫，避免向主应用自有的完整库注入额外 DDL。 */
function isSecurityOwnedSchema(db) {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!table) return false;
  const row = db.prepare('SELECT name FROM schema_migrations WHERE version = 1').get();
  return row?.name === SECURITY_MIGRATIONS[0].name;
}

/**
 * 幂等校验并补齐 audit_logs 的检索索引与只追加触发器（不新增迁移行）。
 * 防御：schema_migrations 已标记版本但索引/触发器因旧版本、部分恢复等原因缺失。
 * @returns {string[]} 本次被补齐的对象名（全部齐全时为空数组）
 */
export function ensureAuditGuards(db) {
  if (!isSecurityOwnedSchema(db)) return [];
  return withWriteTransaction(db, (tx) => {
    const present = new Set(
      tx.prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'audit_logs' AND type IN ('index', 'trigger')").all()
        .map((row) => row.name),
    );
    const missing = AUDIT_GUARD_OBJECTS.filter((name) => !present.has(name));
    if (missing.length === 0) return [];
    tx.exec(SECURITY_AUDIT_GUARD_SQL);
    tx.exec(SECURITY_AUDIT_HARDENING_SQL);
    return missing;
  });
}

export function runSecurityMigrations(db) {
  ensureMigrationsTable(db);
  for (const migration of SECURITY_MIGRATIONS) {
    const exists = db.prepare('SELECT 1 AS ok FROM schema_migrations WHERE version = ?').get(migration.version);
    if (exists) continue;
    withWriteTransaction(db, (tx) => {
      const raced = tx.prepare('SELECT 1 AS ok FROM schema_migrations WHERE version = ?').get(migration.version);
      if (raced) return;
      tx.exec(migration.sql);
      tx.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, nowIso());
    });
  }
  ensureAuditGuards(db);
  return getSchemaVersion(db);
}

/** 打开（或创建）真实 SQLite 文件，设置 WAL/外键/busy_timeout 并执行幂等迁移。 */
export function openSecurityDatabase(config) {
  const dbPath = config?.dbPath;
  if (!dbPath) throw new Error('openSecurityDatabase 需要 config.dbPath');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  runSecurityMigrations(db);
  return db;
}

export function closeDatabase(db) {
  if (!db) return;
  try { db.close(); } catch { /* 已关闭 */ }
}

export { isBusyError };
