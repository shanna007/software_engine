/**
 * P2.T10 SQLite transaction primitives (NFR-03).
 *
 * Every business mutation in the data layer runs inside ONE synchronous
 * `BEGIN IMMEDIATE` transaction on the SQLite connection that owns the write
 * lock; there is no process-level lock anywhere in this module. Nested calls
 * become SAVEPOINTs (via src/shared/transaction.mjs), so repositories compose
 * inside a caller's transaction without committing early.
 *
 * On top of the shared helper this module adds a bounded, synchronous retry
 * for SQLITE_BUSY/SQLITE_LOCKED so several independent connections or server
 * processes can race on the same database file without surfacing transient
 * lock errors to the caller.
 */
import {
  AppError,
  ERROR_CODES,
  withReadTransaction,
  withWriteTransaction,
} from '../shared/index.mjs';

/**
 * True when an error thrown by node:sqlite indicates lock contention.
 * SQLITE_BUSY = 5, SQLITE_LOCKED = 6.
 * @param {unknown} error
 */
export function isBusyError(error) {
  if (!error || typeof error !== 'object') return false;
  const errcode = Number(error.errcode);
  if (errcode === 5 || errcode === 6) return true;
  const code = String(error.code ?? '');
  if (/SQLITE_(BUSY|LOCKED)/i.test(code)) return true;
  const message = String(error.message ?? '');
  return /database (table )?is locked|database is busy|SQLITE_BUSY|SQLITE_LOCKED/i.test(message);
}

/** Synchronous sleep used only between transaction retries (never busy-waits). */
export function sleepSync(ms) {
  const delay = Number(ms);
  if (!(delay > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
}

/**
 * Run `fn(db)` inside a SQLite write transaction. The callback MUST be
 * synchronous and free of non-database side effects: when a busy error is
 * retried the function runs again from the start after the failed transaction
 * has been rolled back.
 *
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(db: import('node:sqlite').DatabaseSync) => T} fn
 * @param {{ retries?: number, backoffMs?: number }} [options]
 * @returns {T}
 */
export function writeTransaction(db, fn, { retries = 5, backoffMs = 8 } = {}) {
  if (!db || typeof db.exec !== 'function') throw new TypeError('writeTransaction requires a SQLite database handle');
  if (typeof fn !== 'function') throw new TypeError('writeTransaction requires a function');
  if (fn.constructor?.name === 'AsyncFunction') {
    throw new AppError(ERROR_CODES.TRANSACTION_ASYNC_UNSUPPORTED, {
      message: 'SQLite 写事务回调必须同步；不要在事务中 await',
    });
  }
  const maxRetries = Number.isSafeInteger(retries) && retries >= 0 ? retries : 0;
  const delay = Number.isFinite(backoffMs) && backoffMs > 0 ? backoffMs : 0;
  // A nested call already holds the connection's write lock; never retry it.
  const nested = Boolean(db.isTransaction);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return withWriteTransaction(db, fn);
    } catch (error) {
      if (nested || attempt >= maxRetries || !isBusyError(error)) throw error;
      sleepSync(delay * (attempt + 1));
    }
  }
}

/**
 * Run `fn(db)` inside a read transaction so multi-statement reads see one
 * consistent snapshot. Nested inside an open transaction it simply runs `fn`.
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(db: import('node:sqlite').DatabaseSync) => T} fn
 * @returns {T}
 */
export function readTransaction(db, fn) {
  if (!db || typeof db.exec !== 'function') throw new TypeError('readTransaction requires a SQLite database handle');
  if (typeof fn !== 'function') throw new TypeError('readTransaction requires a function');
  return withReadTransaction(db, fn);
}
