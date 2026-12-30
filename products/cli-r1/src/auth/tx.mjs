/**
 * SQLite 写事务助手（NFR-03 / NFR-07）——认证域使用。
 *
 * 语义与 `src/data/tx.mjs` 的 `withWriteTransaction` 保持一致：
 *  - 顶层以 `BEGIN IMMEDIATE` 开启写事务（立即取得写锁，避免读后升级写导致 SQLITE_BUSY 死锁），
 *    `fn(db)` 同步执行；成功 `COMMIT` 并返回结果，抛错 `ROLLBACK` 后原样抛出；
 *  - 仅对 SQLITE_BUSY / SQLITE_LOCKED 做有限指数退避重试，耗尽后抛 `AppError(DB_BUSY)`(503)；
 *  - 嵌套调用（同一连接，含调用方手工开启的事务）自动降级为 `SAVEPOINT`，内外层一起提交/回滚；
 *  - 不使用任何进程内全局锁或互斥量：并发正确性完全交给 SQLite 的写锁与唯一约束。
 */
import { AppError, ERROR_CODES } from '../shared/errors.mjs';

/** 每个连接仅记录事务嵌套深度与 savepoint 序号（不承载任何业务状态）。 */
const TX_STATE = new WeakMap();
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

function stateOf(db) {
  let state = TX_STATE.get(db);
  if (!state) {
    state = { depth: 0, seq: 0 };
    TX_STATE.set(db, state);
  }
  return state;
}

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

/** 判断异常是否属于可重试的数据库忙/锁错误（含 SQLITE_BUSY_SNAPSHOT 等扩展码）。 */
export function isBusyError(error) {
  if (!error) return false;
  const errcode = Number(error.errcode);
  if (Number.isInteger(errcode) && ((errcode & 0xff) === 5 || (errcode & 0xff) === 6)) return true;
  const code = String(error.code ?? '');
  const message = String(error.message ?? '');
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked|database schema is locked/i
    .test(`${code} ${message}`);
}

function backoffDelay(attempt, { baseDelayMs, maxDelayMs }) {
  const base = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(base / 2)));
  return base + jitter;
}

function assertThenableSync(result, method) {
  if (result && typeof result.then === 'function') {
    throw new TypeError(`${method} 的回调必须同步执行（禁止在 SQLite 事务中 await）`);
  }
}

function inTransaction(db, state) {
  return state.depth > 0 || db.isTransaction === true;
}

function runWithSavepoint(db, fn, state) {
  const name = `auth_sp_${++state.seq}`;
  db.exec(`SAVEPOINT ${name}`);
  state.depth += 1;
  try {
    const result = fn(db);
    assertThenableSync(result, 'withImmediateTransaction');
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    try { db.exec(`ROLLBACK TO ${name}`); } catch { /* 事务可能已被 SQLite 自动回滚 */ }
    try { db.exec(`RELEASE ${name}`); } catch { /* 同上 */ }
    throw error;
  } finally {
    state.depth -= 1;
  }
}

/**
 * 在 BEGIN IMMEDIATE 事务中同步执行 fn(db)，返回 fn 的结果。
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(db: import('node:sqlite').DatabaseSync) => T} fn
 * @param {{ maxAttempts?: number, baseDelayMs?: number, maxDelayMs?: number }} [options]
 * @returns {T}
 */
export function withImmediateTransaction(db, fn, { maxAttempts = 8, baseDelayMs = 10, maxDelayMs = 120 } = {}) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new TypeError('withImmediateTransaction(db, fn) 需要 node:sqlite DatabaseSync 实例');
  }
  if (typeof fn !== 'function') {
    throw new TypeError('withImmediateTransaction 的第二个参数必须为函数');
  }
  const state = stateOf(db);
  if (inTransaction(db, state)) return runWithSavepoint(db, fn, state);

  const attempts = Math.max(1, Number.isSafeInteger(maxAttempts) ? maxAttempts : 8);
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let open = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      open = true;
      state.depth = 1;
      const result = fn(db);
      assertThenableSync(result, 'withImmediateTransaction');
      db.exec('COMMIT');
      open = false;
      state.depth = 0;
      return result;
    } catch (error) {
      if (open) {
        try { db.exec('ROLLBACK'); } catch { /* 事务可能已被 SQLite 自动回滚 */ }
      }
      state.depth = 0;
      if (!isBusyError(error)) throw error;
      lastError = error;
      if (attempt >= attempts) break;
      sleepSync(backoffDelay(attempt, { baseDelayMs, maxDelayMs }));
    }
  }
  throw new AppError(ERROR_CODES.DB_BUSY, '数据库繁忙，写事务重试已耗尽，请稍后重试', {
    details: { attempts },
    cause: lastError,
  });
}
