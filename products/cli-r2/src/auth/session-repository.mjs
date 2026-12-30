/**
 * P2.T1 · SQLite 会话仓储（FR-01 / NFR-07）。
 *
 * 会话状态完全落在 sessions 表：access/refresh 令牌只保存 HMAC 哈希，
 * 因此服务重启后仍可校验、刷新与撤销；进程内没有任何 Map/数组保存会话。
 * 所有写操作都在 withWriteTransaction 内执行（嵌套时自动降级为 SAVEPOINT）。
 */
import {
  AppError,
  ERROR_CODES,
  createSession,
  findSessionByAccessToken,
  hashSessionToken,
  rotateSessionByRefreshToken,
  withWriteTransaction,
} from '../shared/index.mjs';

function toMillis(value) {
  const ms = value instanceof Date
    ? value.getTime()
    : (typeof value === 'number' ? value : new Date(value).getTime());
  if (!Number.isFinite(ms)) throw new TypeError('invalid timestamp');
  return ms;
}

/** 新建一行会话并签发一对不透明令牌（原始令牌只返回给调用方写 HttpOnly Cookie）。 */
export function issueSessionTokens(db, {
  userId,
  secret,
  now = Date.now(),
  accessTtlMs,
  refreshTtlMs,
} = {}) {
  if (!userId) throw new AppError(ERROR_CODES.AUTH_INVALID, { message: '签发会话需要有效账号' });
  return createSession(db, {
    userId: Number(userId),
    secret,
    now: toMillis(now),
    accessTtlMs,
    refreshTtlMs,
  });
}

/** 通过访问令牌解析活跃会话；未知/过期/已撤销/账号停用一律返回 null。 */
export function resolveActiveSession(db, accessToken, secret, { now = Date.now() } = {}) {
  if (typeof accessToken !== 'string' || !accessToken) return null;
  const found = findSessionByAccessToken(db, accessToken, secret, { now: toMillis(now) });
  if (!found) return null;
  return {
    sessionId: Number(found.sessionId),
    user: found.user,
    accessExpiresAt: found.accessExpiresAt,
    refreshExpiresAt: found.refreshExpiresAt,
  };
}

/** 用刷新令牌就地轮换 access+refresh 哈希；旧令牌立即失效。 */
export function rotateSession(db, refreshToken, secret, {
  now = Date.now(),
  accessTtlMs,
  refreshTtlMs,
} = {}) {
  return rotateSessionByRefreshToken(db, refreshToken, secret, {
    now: toMillis(now),
    accessTtlMs,
    refreshTtlMs,
  });
}

/**
 * 登出：按访问令牌和/或刷新令牌定位会话行，整行写入 revoked_at。
 * 只带 access 或只带 refresh 也能撤销同一会话，避免“半个登出”。
 * @returns {{revoked:boolean, revokedSessionIds:number[], matchedSessionIds:number[], actor:{user:Record<string,any>,sessionId:number}|null}}
 */
export function revokeSessionByTokens(db, {
  accessToken,
  refreshToken,
  secret,
  now = Date.now(),
} = {}) {
  const nowIso = new Date(toMillis(now)).toISOString();
  const probes = [];
  if (typeof accessToken === 'string' && accessToken) {
    probes.push({ column: 'access_token_hash', hash: hashSessionToken(accessToken, secret) });
  }
  if (typeof refreshToken === 'string' && refreshToken) {
    probes.push({ column: 'refresh_token_hash', hash: hashSessionToken(refreshToken, secret) });
  }
  if (probes.length === 0) {
    return { revoked: false, revokedSessionIds: [], matchedSessionIds: [], actor: null };
  }

  return withWriteTransaction(db, () => {
    const matched = new Map();
    for (const probe of probes) {
      // probe.column 仅来自上面两个固定字面量，不接收外部输入。
      const row = db.prepare(`
        SELECT s.id AS session_id, s.user_id AS session_user_id,
               s.revoked_at AS session_revoked_at, u.*
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.${probe.column} = ?
        LIMIT 1
      `).get(probe.hash);
      if (!row) continue;
      const sessionId = Number(row.session_id);
      if (matched.has(sessionId)) continue;
      const {
        session_id: _sessionId,
        session_user_id: _sessionUserId,
        session_revoked_at: _sessionRevokedAt,
        ...user
      } = row;
      matched.set(sessionId, { sessionId, user });
    }

    const revokedSessionIds = [];
    for (const sessionId of matched.keys()) {
      const result = db.prepare(
        'UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
      ).run(nowIso, sessionId);
      if (Number(result.changes) > 0) revokedSessionIds.push(sessionId);
    }
    const first = matched.values().next().value ?? null;
    return {
      revoked: revokedSessionIds.length > 0,
      revokedSessionIds,
      matchedSessionIds: [...matched.keys()],
      actor: first ? { user: first.user, sessionId: first.sessionId } : null,
    };
  });
}

/** 列出账号当前活跃会话（只返回元数据，不含任何令牌哈希）。 */
export function listActiveSessions(db, userId, { now = Date.now() } = {}) {
  const nowIso = new Date(toMillis(now)).toISOString();
  return db.prepare(`
    SELECT id, user_id, created_at, access_expires_at, refresh_expires_at, last_seen_at
    FROM sessions
    WHERE user_id = ? AND revoked_at IS NULL AND refresh_expires_at > ?
    ORDER BY id DESC
  `).all(userId, nowIso).map((row) => ({
    sessionId: Number(row.id),
    userId: Number(row.user_id),
    createdAt: row.created_at,
    accessExpiresAt: row.access_expires_at,
    refreshExpiresAt: row.refresh_expires_at,
    lastSeenAt: row.last_seen_at,
  }));
}

/** 撤销某账号的全部活跃会话（可保留当前会话），用于停用账号/强制重新登录。 */
export function revokeAllUserSessions(db, userId, { now = Date.now(), exceptSessionId = null } = {}) {
  const nowIso = new Date(toMillis(now)).toISOString();
  return withWriteTransaction(db, () => {
    const result = exceptSessionId === null || exceptSessionId === undefined
      ? db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .run(nowIso, userId)
      : db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?')
        .run(nowIso, userId, exceptSessionId);
    return Number(result.changes);
  });
}

/** 清理早已过期的会话行（保留最近 retentionMs 内的记录，默认 7 天）。 */
export function purgeStaleSessions(db, { now = Date.now(), retentionMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
  const cutoff = new Date(toMillis(now) - retentionMs).toISOString();
  return withWriteTransaction(db, () => {
    const result = db.prepare(
      'DELETE FROM sessions WHERE refresh_expires_at <= ? AND revoked_at IS NOT NULL',
    ).run(cutoff);
    return Number(result.changes);
  });
}
