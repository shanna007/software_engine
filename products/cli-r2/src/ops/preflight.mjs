/**
 * Deployment preflight (FR-16 / NFR-07). Validates DB_PATH / PORT / HOST through
 * the shared runtime config, makes sure the SQLite parent directory and the
 * image upload directory exist and are writable, and refuses throwaway
 * `:memory:` databases so restarts can always recover from the SQLite file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { AppError, ERROR_CODES, getRuntimeConfig } from '../shared/index.mjs';

/** Resolve the upload directory exactly like the image service expects. */
export function resolveUploadDir(env, dbPath) {
  const explicit = env?.UPLOAD_DIR;
  if (typeof explicit === 'string' && explicit.trim()) return path.resolve(explicit.trim());
  return path.join(path.dirname(path.resolve(dbPath)), 'uploads');
}

function assertWritableDir(dir, fsImpl, errorCode, label) {
  try {
    fsImpl.mkdirSync(dir, { recursive: true });
    fsImpl.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
  } catch (cause) {
    throw new AppError(errorCode, {
      message: `${label}不可写：${dir}`,
      details: { dir },
      cause,
    });
  }
}

/**
 * Validate a deployment environment before any child process is spawned.
 * Pure filesystem checks; no database connection is opened here.
 *
 * @param {{ env?: Record<string, string|undefined>, fsImpl?: typeof fs, createDirs?: boolean }} [options]
 * @returns {{ config: object, dbPath: string, dbDir: string, uploadDir: string, freshDatabase: boolean, warnings: string[] }}
 */
export function runPreflight({ env = process.env, fsImpl = fs, createDirs = true } = {}) {
  const config = getRuntimeConfig(env); // throws DB_PATH_REQUIRED / CONFIG_ERROR
  const rawDbPath = config.dbPath;
  if (rawDbPath === ':memory:') {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, {
      message: '部署模式要求 DB_PATH 指向持久化 SQLite 文件，不能使用 :memory:',
    });
  }
  const dbPath = path.resolve(rawDbPath);
  const dbDir = path.dirname(dbPath);
  const uploadDir = resolveUploadDir(env, dbPath);
  const warnings = [];

  try {
    if (createDirs) fsImpl.mkdirSync(dbDir, { recursive: true });
    fsImpl.accessSync(dbDir, fs.constants.R_OK | fs.constants.W_OK);
  } catch (cause) {
    throw new AppError(ERROR_CODES.DB_OPEN_FAILED, {
      message: `SQLite 数据库目录不可写：${dbDir}`,
      details: { dbDir },
      cause,
    });
  }

  let freshDatabase = true;
  let dbExisted = false;
  try {
    dbExisted = fsImpl.existsSync(dbPath);
    freshDatabase = !dbExisted;
    if (dbExisted) {
      const stat = fsImpl.statSync(dbPath);
      if (!stat.isFile()) {
        throw new AppError(ERROR_CODES.DB_OPEN_FAILED, {
          message: `DB_PATH 不是普通文件：${dbPath}`,
          details: { dbPath },
        });
      }
      fsImpl.accessSync(dbPath, fs.constants.R_OK | fs.constants.W_OK);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(ERROR_CODES.DB_OPEN_FAILED, {
      message: `SQLite 数据库文件不可读写：${dbPath}`,
      details: { dbPath },
      cause: error,
    });
  }

  assertWritableDir(uploadDir, fsImpl, ERROR_CODES.CONFIG_ERROR, '图片上传目录');
  if (uploadDir === dbDir) {
    warnings.push('UPLOAD_DIR 与 DB_PATH 位于同一目录，生产环境建议分开存放');
  }
  if (env?.NODE_ENV === 'production') {
    for (const key of ['SESSION_SECRET', 'PII_ENCRYPTION_KEY', 'CAMPUS_SSO_SECRET', 'PAYMENT_CALLBACK_SECRET']) {
      if (!env?.[key] || !String(env[key]).trim()) {
        warnings.push(`生产环境未显式设置 ${key}（共享 config 会以 CONFIG_ERROR 启动失败）`);
      }
    }
  }
  return {
    config,
    dbPath,
    dbDir,
    uploadDir,
    freshDatabase,
    dbExisted,
    warnings,
  };
}
