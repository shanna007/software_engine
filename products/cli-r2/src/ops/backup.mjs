/**
 * Online SQLite backup for deployments (NFR-07). `VACUUM INTO` produces a
 * consistent, compacted snapshot of the live DB_PATH file (WAL included)
 * without stopping the server. The snapshot is re-opened read-only and
 * checked with `PRAGMA integrity_check` before it is reported as usable.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError, ERROR_CODES, openDatabase } from '../shared/index.mjs';

export const DEFAULT_BACKUP_DIR_NAME = 'backups';

/** Filesystem-safe snapshot name derived from a timestamp. */
export function defaultBackupName(now = new Date()) {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  return `campus-market-${stamp}.sqlite`;
}

function quoteSqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function inspectSnapshot(targetPath) {
  const snapshot = new DatabaseSync(targetPath, { readOnly: true });
  try {
    const integrityRow = snapshot.prepare('PRAGMA integrity_check').get();
    const integrity = integrityRow ? String(Object.values(integrityRow)[0]) : 'unknown';
    let schemaVersion = 0;
    try {
      const row = snapshot.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
      schemaVersion = Number(row?.version ?? 0) || 0;
    } catch {
      schemaVersion = 0;
    }
    let productCount = null;
    try {
      productCount = Number(snapshot.prepare('SELECT COUNT(*) AS n FROM products').get()?.n ?? 0);
    } catch {
      productCount = null;
    }
    return { integrity, schemaVersion, productCount };
  } finally {
    snapshot.close();
  }
}

/**
 * Create a verified snapshot of the SQLite file at `dbPath`.
 * @param {{ dbPath?: string, backupDir?: string, targetPath?: string, now?: Date }} [options]
 */
export function backupDatabase({
  dbPath = process.env.DB_PATH,
  backupDir,
  targetPath,
  now = new Date(),
} = {}) {
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new AppError(ERROR_CODES.DB_PATH_REQUIRED, {
      message: '备份需要 DB_PATH 指向 SQLite 文件',
    });
  }
  if (dbPath.trim() === ':memory:') {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '内存数据库不可备份' });
  }
  const sourcePath = path.resolve(dbPath.trim());
  if (!fs.existsSync(sourcePath)) {
    throw new AppError(ERROR_CODES.DB_OPEN_FAILED, {
      message: `待备份的 SQLite 文件不存在：${sourcePath}`,
      details: { dbPath: sourcePath },
    });
  }
  const dir = path.resolve(backupDir ?? path.join(path.dirname(sourcePath), DEFAULT_BACKUP_DIR_NAME));
  const target = path.resolve(targetPath ?? path.join(dir, defaultBackupName(now)));
  if (target === sourcePath) {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '备份目标不能覆盖正在使用的数据库文件' });
  }
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.rmSync(target, { force: true }); // VACUUM INTO refuses to overwrite
  } catch (cause) {
    throw new AppError(ERROR_CODES.DB_OPEN_FAILED, {
      message: `无法准备备份目标：${target}`,
      details: { targetPath: target },
      cause,
    });
  }

  const db = openDatabase(sourcePath);
  try {
    db.exec(`VACUUM INTO ${quoteSqlString(target)}`);
  } finally {
    db.close();
  }

  let info;
  try {
    info = inspectSnapshot(target);
  } catch (cause) {
    throw new AppError(ERROR_CODES.DB_OPEN_FAILED, {
      message: `备份校验失败：${target}`,
      details: { targetPath: target },
      cause,
    });
  }
  return {
    sourcePath,
    targetPath: target,
    bytes: fs.statSync(target).size,
    integrity: info.integrity,
    ok: info.integrity === 'ok',
    schemaVersion: info.schemaVersion,
    productCount: info.productCount,
    createdAt: new Date(now).toISOString(),
  };
}

/** Newest-first list of snapshots already present in a backup directory. */
export function listBackups(backupDir) {
  try {
    return fs.readdirSync(backupDir)
      .filter((name) => name.endsWith('.sqlite'))
      .map((name) => {
        const full = path.join(backupDir, name);
        const stat = fs.statSync(full);
        return { name, path: full, bytes: stat.size, modifiedAt: stat.mtime.toISOString() };
      })
      .sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : -1));
  } catch {
    return [];
  }
}
