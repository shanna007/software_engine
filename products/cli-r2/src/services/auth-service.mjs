/**
 * FR-01 campus identity + SQLite session service.
 * No password store: identity is asserted through the campus SSO contract.
 * Sessions are persisted as HMAC token hashes in `sessions`, survive restarts
 * and can be revoked server-side. Every login/refresh/logout writes audit_logs
 * inside the same SQLite write transaction as the state change.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  LOG_EVENTS,
  appendAuditLog,
  createPiiProtector,
  createSession,
  extractAccessToken,
  extractRefreshToken,
  findSessionByAccessToken,
  findUserById,
  hashSessionToken,
  logEvent,
  parseLoginInput,
  provisionCampusUser,
  publicUser,
  resolvePiiSecret,
  resolveSessionSecret,
  revokeSessionByAccessToken,
  revokeSessionByRefreshToken,
  rotateSessionByRefreshToken,
  verifyCampusIdentity,
  withWriteTransaction,
} from '../shared/index.mjs';

function errorCode(error) {
  return error instanceof AppError ? error.code : 'INTERNAL_ERROR';
}

/** Resolve the actor of a logout request before revoking its tokens. */
function findLogoutActor(db, { accessToken, refreshToken, secret, now }) {
  if (accessToken) {
    const found = findSessionByAccessToken(db, accessToken, secret, { now });
    if (found) return { user: found.user, sessionId: found.sessionId };
  }
  if (refreshToken) {
    const row = db.prepare(`
      SELECT s.id AS session_id, s.user_id
      FROM sessions s
      WHERE s.refresh_token_hash = ? AND s.revoked_at IS NULL
      LIMIT 1
    `).get(hashSessionToken(refreshToken, secret));
    if (row) {
      return { user: findUserById(db, Number(row.user_id)) ?? null, sessionId: Number(row.session_id) };
    }
  }
  return { user: null, sessionId: null };
}

export function loginWithCampusIdentity(db, {
  env = process.env,
  input,
  now = new Date(),
  requestId = null,
  ip = null,
} = {}) {
  let mode = null;
  try {
    const parsed = parseLoginInput(input ?? {});
    const identity = verifyCampusIdentity(
      { studentId: parsed.studentId, name: parsed.name, ssoTicket: parsed.ssoTicket },
      env,
      { now: new Date(now).getTime() },
    );
    mode = identity.mode;
    const pii = createPiiProtector(resolvePiiSecret(env));
    const secret = resolveSessionSecret(env);
    const result = withWriteTransaction(db, () => {
      const { user, created } = provisionCampusUser(db, identity, { pii, now });
      const session = createSession(db, { userId: Number(user.id), secret, now });
      appendAuditLog(db, {
        actorId: Number(user.id),
        actorRole: user.role,
        action: AUDIT_ACTIONS.AUTH_LOGIN,
        objectType: 'user',
        objectId: user.id,
        after: { role: user.role, created, mode: identity.mode },
        requestId,
        ip,
        now,
      });
      return { user, created, session };
    });
    logEvent(LOG_EVENTS.AUTH_LOGIN, {
      actorId: Number(result.user.id),
      role: result.user.role,
      created: result.created,
      mode,
      requestId,
    });
    return {
      user: result.user,
      publicUser: publicUser(result.user),
      created: result.created,
      session: result.session,
    };
  } catch (error) {
    logEvent(LOG_EVENTS.AUTH_LOGIN_FAILED, {
      level: 'warn',
      reasonCode: errorCode(error),
      requestId,
    });
    throw error;
  }
}

export function refreshSession(db, {
  env = process.env,
  refreshToken,
  now = new Date(),
  requestId = null,
  ip = null,
} = {}) {
  try {
    const secret = resolveSessionSecret(env);
    const result = withWriteTransaction(db, () => {
      const session = rotateSessionByRefreshToken(db, refreshToken, secret, { now });
      const user = findUserById(db, session.userId);
      if (!user) throw new AppError('AUTH_REFRESH_INVALID');
      appendAuditLog(db, {
        actorId: Number(user.id),
        actorRole: user.role,
        action: AUDIT_ACTIONS.AUTH_REFRESH,
        objectType: 'user',
        objectId: user.id,
        after: { sessionId: session.sessionId },
        requestId,
        ip,
        now,
      });
      return { session, user };
    });
    logEvent(LOG_EVENTS.AUTH_REFRESH, {
      actorId: Number(result.user.id),
      role: result.user.role,
      requestId,
    });
    return { user: result.user, publicUser: publicUser(result.user), session: result.session };
  } catch (error) {
    logEvent(LOG_EVENTS.AUTH_REFRESH_FAILED, {
      level: 'warn',
      reasonCode: errorCode(error),
      requestId,
    });
    throw error;
  }
}

export function logoutSession(db, {
  env = process.env,
  headers,
  now = new Date(),
  requestId = null,
  ip = null,
} = {}) {
  const secret = resolveSessionSecret(env);
  const accessToken = extractAccessToken(headers);
  const refreshToken = extractRefreshToken(headers);
  const result = withWriteTransaction(db, () => {
    const actor = findLogoutActor(db, { accessToken, refreshToken, secret, now });
    let revoked = false;
    if (accessToken) revoked = revokeSessionByAccessToken(db, accessToken, secret, { now }) || revoked;
    if (refreshToken) revoked = revokeSessionByRefreshToken(db, refreshToken, secret, { now }) || revoked;
    if (actor.user) {
      appendAuditLog(db, {
        actorId: Number(actor.user.id),
        actorRole: actor.user.role,
        action: AUDIT_ACTIONS.AUTH_LOGOUT,
        objectType: 'user',
        objectId: actor.user.id,
        before: { sessionId: actor.sessionId, active: true },
        after: { sessionId: actor.sessionId, active: false, revoked },
        requestId,
        ip,
        now,
      });
    }
    return { revoked, actor };
  });
  logEvent(LOG_EVENTS.AUTH_LOGOUT, {
    actorId: result.actor.user ? Number(result.actor.user.id) : null,
    revoked: result.revoked,
    requestId,
  });
  return { revoked: result.revoked };
}

/** Resolve the current user from request headers; never throws for bad tokens. */
export function resolveSession(db, { headers, env = process.env, now = new Date() } = {}) {
  const token = extractAccessToken(headers);
  if (!token) return null;
  const found = findSessionByAccessToken(db, token, resolveSessionSecret(env), {
    now: new Date(now).getTime(),
  });
  return found ? { user: found.user, sessionId: found.sessionId } : null;
}
