/**
 * P2.T10 identity repository: campus accounts and SQLite-backed sessions.
 *
 * users.student_id_hash is UNIQUE and no password column exists (campus SSO is
 * the only identity source). Sessions are opaque tokens whose HMAC hashes are
 * persisted in `sessions`, so logins survive restarts and can be rotated or
 * revoked by any process sharing the same SQLite file.
 */
import {
  AppError,
  ERROR_CODES,
  ROLE_VALUES,
  createSession,
  findSessionByAccessToken,
  invalid,
  parseEnum,
  parseId,
  provisionCampusUser,
  revokeSessionByAccessToken,
  revokeSessionByRefreshToken,
  rotateSessionByRefreshToken,
} from '../../shared/index.mjs';
import { writeTransaction } from '../transaction.mjs';

export {
  createSession,
  findSessionByAccessToken,
  revokeSessionByAccessToken,
  revokeSessionByRefreshToken,
  rotateSessionByRefreshToken,
};

function iso(now) {
  return new Date(now).toISOString();
}

function isUniqueStudentIdError(error) {
  return /UNIQUE constraint failed: users\.student_id_hash/i.test(String(error?.message ?? ''));
}

/** @returns {Record<string, any> | undefined} raw users row */
export function findUserById(db, userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(parseId(userId, 'userId'));
}

/** @returns {Record<string, any> | undefined} raw users row */
export function findUserByStudentIdHash(db, studentIdHash) {
  if (typeof studentIdHash !== 'string' || !studentIdHash) return undefined;
  return db.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(studentIdHash);
}

/** Resolve a campus account by plaintext studentId through the HMAC index. */
export function findUserByStudentId(db, studentId, pii) {
  if (!pii || typeof pii.hash !== 'function') throw new TypeError('findUserByStudentId requires a pii protector');
  return findUserByStudentIdHash(db, pii.hash(studentId));
}

export function countUsers(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
}

/**
 * Find or create the account bound to a verified campus identity inside a
 * write transaction. Existing studentId + different name raises
 * IDENTITY_MISMATCH (409) from the shared guard; a concurrent UNIQUE race is
 * mapped to STUDENT_ID_TAKEN (409).
 * @returns {{ user: Record<string, any>, created: boolean }}
 */
export function provisionUser(db, identity, { pii, now = new Date() } = {}) {
  const role = parseEnum(identity?.role ?? 'student', 'role', ROLE_VALUES);
  try {
    return provisionCampusUser(db, { ...identity, role }, { pii, now });
  } catch (error) {
    if (isUniqueStudentIdError(error)) {
      throw new AppError(ERROR_CODES.STUDENT_ID_TAKEN, { details: { field: 'studentId' } });
    }
    throw error;
  }
}

/** Change the server-side role (e.g. admin allowlist resolution on login). */
export function setUserRole(db, userId, role, { now = new Date() } = {}) {
  const id = parseId(userId, 'userId');
  const nextRole = parseEnum(role, 'role', ROLE_VALUES);
  return writeTransaction(db, () => {
    const result = db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?')
      .run(nextRole, iso(now), id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.NOT_FOUND, { message: '账号不存在', details: { userId: id } });
    }
    return findUserById(db, id);
  });
}

/**
 * Adjust credit_score atomically in SQLite, clamped to the schema's 0..1000
 * range. `delta` must be a safe integer (review policy uses -2..+2).
 */
export function adjustCreditScore(db, userId, delta, { now = new Date(), min = 0, max = 1000 } = {}) {
  const id = parseId(userId, 'userId');
  if (!Number.isSafeInteger(delta)) throw invalid('delta', '信用分变化必须为整数');
  return writeTransaction(db, () => {
    const result = db.prepare(`
      UPDATE users
      SET credit_score = CASE
            WHEN credit_score + ? < ? THEN ?
            WHEN credit_score + ? > ? THEN ?
            ELSE credit_score + ?
          END,
          updated_at = ?
      WHERE id = ?
    `).run(delta, min, min, delta, max, max, delta, iso(now), id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.NOT_FOUND, { message: '账号不存在', details: { userId: id } });
    }
    return findUserById(db, id);
  });
}

/** Sessions of one user without any token hashes (safe diagnostics view). */
export function listSessionsByUser(db, userId) {
  return db.prepare(`
    SELECT id, user_id, created_at, access_expires_at, refresh_expires_at,
           last_seen_at, revoked_at, replaced_by_session_id
    FROM sessions WHERE user_id = ? ORDER BY id DESC
  `).all(parseId(userId, 'userId'));
}

/** Count sessions that are still usable (not revoked, refresh not expired). */
export function countActiveSessions(db, { now = new Date() } = {}) {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM sessions
    WHERE revoked_at IS NULL AND refresh_expires_at > ?
  `).get(iso(now));
  return Number(row?.n ?? 0);
}

/** Revoke one session by primary key. Returns true when a live row changed. */
export function revokeSessionById(db, sessionId, { now = new Date() } = {}) {
  const id = parseId(sessionId, 'sessionId');
  return writeTransaction(db, () => {
    const result = db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(iso(now), id);
    return Number(result.changes) === 1;
  });
}

/** Record activity on a live session. Returns true when the row was updated. */
export function touchSession(db, sessionId, { now = new Date() } = {}) {
  const id = parseId(sessionId, 'sessionId');
  return writeTransaction(db, () => {
    const result = db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(iso(now), id);
    return Number(result.changes) === 1;
  });
}
