/**
 * SQLite bootstrap contract (NFR-07):
 *  - The database file path comes from DB_PATH (or an explicit argument).
 *  - WAL + foreign keys + busy_timeout are enabled for every connection.
 *  - migrate() is idempotent and safe when several connections start together:
 *    each pending migration runs inside BEGIN IMMEDIATE and is recorded in
 *    schema_migrations before COMMIT.
 */
import { DatabaseSync } from 'node:sqlite';
import { AppError, ERROR_CODES } from './errors.mjs';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from './schema/index.mjs';

const SCHEMA_MIGRATIONS_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`;

export function openDatabase(dbPath = process.env.DB_PATH) {
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new AppError(ERROR_CODES.DB_PATH_REQUIRED, {
      message: '必须设置环境变量 DB_PATH 指向 SQLite 文件',
    });
  }
  const path = dbPath.trim();
  let db;
  try {
    db = new DatabaseSync(path, { timeout: 5000 });
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  } catch (cause) {
    try {
      db?.close();
    } catch {
      // ignore close failure
    }
    throw new AppError(ERROR_CODES.DB_OPEN_FAILED, {
      message: `无法打开 SQLite 数据库：${path}`,
      details: { dbPath: path, reason: cause?.message },
      cause,
    });
  }
  return db;
}

export function getSchemaVersion(db) {
  try {
    const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
    return Number(row?.version ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Apply every pending migration exactly once.
 * @param {DatabaseSync} db
 * @param {{ now?: Date|string|number }} [options]
 * @returns {{ applied: number[], currentVersion: number, latestVersion: number, alreadyCurrent: boolean }}
 */
export function migrate(db, { now = new Date() } = {}) {
  const appliedAt = new Date(now).toISOString();
  db.exec(SCHEMA_MIGRATIONS_SQL);
  const alreadyApplied = new Set(
    db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => Number(row.version)),
  );
  const newlyApplied = [];

  for (const migration of MIGRATIONS) {
    if (alreadyApplied.has(migration.version)) continue;
    try {
      db.exec('BEGIN IMMEDIATE');
      const present = db.prepare('SELECT 1 AS present FROM schema_migrations WHERE version = ?').get(migration.version);
      if (!present) {
        for (const statement of migration.statements) db.exec(statement);
        db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
          migration.version,
          migration.name,
          appliedAt,
        );
        newlyApplied.push(migration.version);
      }
      db.exec('COMMIT');
    } catch (cause) {
      try {
        if (db.isTransaction) db.exec('ROLLBACK');
      } catch {
        // preserve the migration error
      }
      throw new AppError(ERROR_CODES.DB_MIGRATION_FAILED, {
        message: `数据库迁移 ${migration.version}（${migration.name}）失败：${cause?.message ?? cause}`,
        details: { version: migration.version, name: migration.name, reason: cause?.message },
        cause,
      });
    }
  }

  const currentVersion = getSchemaVersion(db);
  return {
    applied: newlyApplied,
    currentVersion,
    latestVersion: LATEST_SCHEMA_VERSION,
    alreadyCurrent: newlyApplied.length === 0,
  };
}
