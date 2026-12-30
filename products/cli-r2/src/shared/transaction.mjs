/**
 * SQLite transaction helper (NFR-03). The callback MUST be synchronous because
 * node:sqlite is synchronous; returning a Promise is rejected so a transaction
 * can never be committed before its async work finishes.
 */
import { AppError, ERROR_CODES } from './errors.mjs';

let savepointCounter = 0;

function rollback(db, nested, savepoint) {
  try {
    if (nested) {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    } else if (db.isTransaction) {
      db.exec('ROLLBACK');
    }
  } catch {
    // Preserve the original error.
  }
}

/**
 * Run `fn(db)` inside `BEGIN IMMEDIATE` (or a nested SAVEPOINT when a transaction
 * is already active on this connection). Any throw rolls back and is rethrown.
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(db: import('node:sqlite').DatabaseSync) => T} fn
 * @returns {T}
 */
export function withWriteTransaction(db, fn) {
  if (typeof fn !== 'function') throw new TypeError('withWriteTransaction requires a function');
  if (fn.constructor?.name === 'AsyncFunction') {
    throw new AppError(ERROR_CODES.TRANSACTION_ASYNC_UNSUPPORTED, {
      message: 'withWriteTransaction 回调必须同步；不要在 SQLite 事务中 await',
    });
  }
  const nested = Boolean(db.isTransaction);
  const savepoint = nested ? `sp_shared_${++savepointCounter}` : null;
  db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE');
  let result;
  try {
    result = fn(db);
  } catch (error) {
    rollback(db, nested, savepoint);
    throw error;
  }
  if (result && typeof result.then === 'function') {
    rollback(db, nested, savepoint);
    throw new AppError(ERROR_CODES.TRANSACTION_ASYNC_UNSUPPORTED, {
      message: 'withWriteTransaction 回调返回了 Promise，事务已回滚',
    });
  }
  try {
    db.exec(nested ? `RELEASE SAVEPOINT ${savepoint}` : 'COMMIT');
  } catch (error) {
    rollback(db, nested, savepoint);
    throw error;
  }
  return result;
}

/** Read-only consistent snapshot for multi-statement reports. */
export function withReadTransaction(db, fn) {
  if (typeof fn !== 'function') throw new TypeError('withReadTransaction requires a function');
  if (db.isTransaction) return fn(db);
  db.exec('BEGIN DEFERRED');
  try {
    const result = fn(db);
    if (result && typeof result.then === 'function') {
      throw new AppError(ERROR_CODES.TRANSACTION_ASYNC_UNSUPPORTED, {
        message: 'withReadTransaction 回调必须同步',
      });
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    rollback(db, false, null);
    throw error;
  }
}
