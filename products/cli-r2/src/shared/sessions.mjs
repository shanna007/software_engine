/**
 * SQLite-backed session store contract (FR-01 / NFR-07).
 * Sessions are opaque random tokens; only HMAC hashes are persisted in `sessions`.
 * Login/refresh/logout and service restarts all go through this table, never a Map.
 */
import { TTL } from './constants.mjs';
import { generateSessionTokens, hashSessionToken } from './auth.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';
import { withWriteTransaction } from './transaction.mjs';

function nowMs(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(ms)) throw new TypeError('invalid timestamp');
  return ms;
}

/**
 * Insert a new session row. Returns raw tokens (send as HttpOnly cookies) plus
 * the session id and hashes (hashes are safe to keep/log as identifiers).
 */
export function createSession(db, {
  userId,
  secret,
  now = Date.now(),
  accessTtlMs = TTL.ACCESS_TOKEN_MS,
  refreshTtlMs = TTL.REFRESH_TOKEN_MS,
}) {
  const tokens = generateSessionTokens(secret, { now, accessTtlMs, refreshTtlMs });
  const result = db.prepare(`
    INSERT INTO sessions
      (user_id, access_token_hash, refresh_token_hash, created_at,
       access_expires_at, refresh_expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    tokens.accessTokenHash,
    tokens.refreshTokenHash,
    tokens.issuedAt,
    tokens.accessExpiresAt,
    tokens.refreshExpiresAt,
  );
  return { sessionId: Number(result.lastInsertRowid), userId, ...tokens };
}

/**
 * Resolve an access token to `{ sessionId, user }`, or null when missing,
 * revoked, expired or belonging to a disabled user.
 */
export function findSessionByAccessToken(db, accessToken, secret, { now = Date.now() } = {}) {
  if (typeof accessToken !== 'string' || !accessToken) return null;
  const nowIso = new Date(nowMs(now)).toISOString();
  const accessTokenHash = hashSessionToken(accessToken, secret);
  const row = db.prepare(`
    SELECT s.id AS session_id, s.user_id AS session_user_id, s.access_expires_at,
           s.refresh_expires_at, u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.access_token_hash = ?
      AND s.revoked_at IS NULL
      AND s.access_expires_at > ?
      AND u.status = 'active'
    LIMIT 1
  `).get(accessTokenHash, nowIso);
  if (!row) return null;
  const { session_id: sessionId, access_expires_at: accessExpiresAt, refresh_expires_at: refreshExpiresAt, ...user } = row;
  return { sessionId: Number(sessionId), accessExpiresAt, refreshExpiresAt, user };
}

/**
 * Rotate access+refresh tokens in place. The previous tokens stop working
 * immediately because the row stores only the new hashes. Throws
 * AUTH_REFRESH_INVALID when the refresh token is unknown/revoked/expired.
 */
export function rotateSessionByRefreshToken(db, refreshToken, secret, {
  now = Date.now(),
  accessTtlMs = TTL.ACCESS_TOKEN_MS,
  refreshTtlMs = TTL.REFRESH_TOKEN_MS,
} = {}) {
  if (typeof refreshToken !== 'string' || !refreshToken) {
    throw new AppError(ERROR_CODES.AUTH_REFRESH_INVALID);
  }
  const refreshTokenHash = hashSessionToken(refreshToken, secret);
  return withWriteTransaction(db, () => {
    const nowIso = new Date(nowMs(now)).toISOString();
    const existing = db.prepare(`
      SELECT s.id, s.user_id, u.status AS user_status
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.refresh_token_hash = ? AND s.revoked_at IS NULL AND s.refresh_expires_at > ?
      LIMIT 1
    `).get(refreshTokenHash, nowIso);
    if (!existing || existing.user_status !== 'active') {
      throw new AppError(ERROR_CODES.AUTH_REFRESH_INVALID);
    }
    const tokens = generateSessionTokens(secret, { now, accessTtlMs, refreshTtlMs });
    db.prepare(`
      UPDATE sessions
      SET access_token_hash = ?, refresh_token_hash = ?, access_expires_at = ?,
          refresh_expires_at = ?, last_seen_at = ?
      WHERE id = ? AND revoked_at IS NULL
    `).run(
      tokens.accessTokenHash,
      tokens.refreshTokenHash,
      tokens.accessExpiresAt,
      tokens.refreshExpiresAt,
      tokens.issuedAt,
      existing.id,
    );
    return { sessionId: Number(existing.id), userId: Number(existing.user_id), ...tokens };
  });
}

/** Revoke by access token (logout). Returns true when a live session was revoked. */
export function revokeSessionByAccessToken(db, accessToken, secret, { now = Date.now() } = {}) {
  if (typeof accessToken !== 'string' || !accessToken) return false;
  const result = db.prepare(`
    UPDATE sessions SET revoked_at = ? WHERE access_token_hash = ? AND revoked_at IS NULL
  `).run(new Date(nowMs(now)).toISOString(), hashSessionToken(accessToken, secret));
  return Number(result.changes) > 0;
}

/** Revoke by refresh token (logout when the access cookie already expired). */
export function revokeSessionByRefreshToken(db, refreshToken, secret, { now = Date.now() } = {}) {
  if (typeof refreshToken !== 'string' || !refreshToken) return false;
  const result = db.prepare(`
    UPDATE sessions SET revoked_at = ? WHERE refresh_token_hash = ? AND revoked_at IS NULL
  `).run(new Date(nowMs(now)).toISOString(), hashSessionToken(refreshToken, secret));
  return Number(result.changes) > 0;
}
