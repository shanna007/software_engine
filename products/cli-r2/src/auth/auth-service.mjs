/**
 * P2.T1 · 账号与校园身份认证领域服务（FR-01 / NFR-07）。
 *
 * 对外提供登录、刷新、登出、会话解析四个用例：
 *   login      校园 SSO 校验 -> 事务内绑定账号 + 写入 sessions + 追加 auth.login 审计
 *   refresh    事务内就地轮换令牌哈希 + 追加 auth.refresh 审计
 *   logout     事务内整行撤销会话（access/refresh 任一命中即可）+ 追加 auth.logout 审计
 *   authenticate 按访问令牌读取 SQLite 会话（重启后仍有效），无效返回 null
 * 原始令牌只出现在返回值里供 HTTP 层写 HttpOnly Cookie，不写日志、不写审计、不回显。
 */
import {
  AUDIT_ACTIONS,
  AppError,
  LOG_EVENTS,
  TTL,
  appendAuditLog,
  buildAuthCookies,
  buildClearAuthCookies,
  createPiiProtector,
  extractAccessToken,
  extractRefreshToken,
  logEvent,
  publicUser,
  resolvePiiSecret,
  resolveSessionSecret,
  withWriteTransaction,
} from '../shared/index.mjs';
import { authenticateCampusIdentity } from './campus-identity.mjs';
import { bindCampusAccount, findAccountById } from './account-repository.mjs';
import {
  issueSessionTokens,
  resolveActiveSession,
  revokeSessionByTokens,
  rotateSession,
} from './session-repository.mjs';

function reasonCodeOf(error) {
  return error instanceof AppError ? error.code : 'INTERNAL_ERROR';
}

/**
 * 校园统一身份登录：不存在密码校验；同号同名复用账号，同号异名 409。
 * @returns {{user:Record<string,any>, publicUser:Record<string,any>, created:boolean,
 *   roleChanged:boolean, mode:string, session:Record<string,any>}}
 */
export function login(db, {
  env = process.env,
  input,
  now = new Date(),
  requestId = null,
  ip = null,
} = {}) {
  let mode = null;
  try {
    const identity = authenticateCampusIdentity(input, { env, now });
    mode = identity.mode;
    const pii = createPiiProtector(resolvePiiSecret(env));
    const secret = resolveSessionSecret(env);
    const result = withWriteTransaction(db, () => {
      const bound = bindCampusAccount(db, identity, { pii, now });
      const session = issueSessionTokens(db, { userId: Number(bound.user.id), secret, now });
      appendAuditLog(db, {
        actorId: Number(bound.user.id),
        actorRole: bound.user.role,
        action: AUDIT_ACTIONS.AUTH_LOGIN,
        objectType: 'user',
        objectId: bound.user.id,
        after: {
          role: bound.user.role,
          created: bound.created,
          roleChanged: bound.roleChanged,
          mode: identity.mode,
          via: identity.provider,
          sessionId: session.sessionId,
        },
        requestId,
        ip,
        now,
      });
      return { ...bound, session };
    });
    logEvent(LOG_EVENTS.AUTH_LOGIN, {
      actorId: Number(result.user.id),
      role: result.user.role,
      created: result.created,
      roleChanged: result.roleChanged,
      mode,
      requestId,
    });
    return {
      user: result.user,
      publicUser: publicUser(result.user),
      created: result.created,
      roleChanged: result.roleChanged,
      mode,
      session: result.session,
    };
  } catch (error) {
    logEvent(LOG_EVENTS.AUTH_LOGIN_FAILED, {
      level: 'warn',
      reasonCode: reasonCodeOf(error),
      mode,
      requestId,
    });
    throw error;
  }
}

/** 刷新会话：旧 access/refresh 立即失效，新令牌仅在本次返回值中出现。 */
export function refresh(db, {
  env = process.env,
  refreshToken,
  now = new Date(),
  requestId = null,
  ip = null,
} = {}) {
  try {
    const secret = resolveSessionSecret(env);
    const result = withWriteTransaction(db, () => {
      const session = rotateSession(db, refreshToken, secret, { now });
      const user = findAccountById(db, session.userId);
      if (!user || user.status !== 'active') {
        throw new AppError('AUTH_REFRESH_INVALID', { message: '账号不可用，刷新令牌已失效' });
      }
      appendAuditLog(db, {
        actorId: Number(user.id),
        actorRole: user.role,
        action: AUDIT_ACTIONS.AUTH_REFRESH,
        objectType: 'user',
        objectId: user.id,
        before: { sessionId: session.sessionId },
        after: { sessionId: session.sessionId, rotated: true },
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
    return {
      user: result.user,
      publicUser: publicUser(result.user),
      session: result.session,
    };
  } catch (error) {
    logEvent(LOG_EVENTS.AUTH_REFRESH_FAILED, {
      level: 'warn',
      reasonCode: reasonCodeOf(error),
      requestId,
    });
    throw error;
  }
}

/**
 * 登出：Cookie（cm_session / cm_refresh）或 Authorization: Bearer 均可，幂等。
 * 同一会话无论命中哪个令牌都会整行写 revoked_at，旧 access 与 refresh 同时失效。
 */
export function logout(db, {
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
    const revocation = revokeSessionByTokens(db, { accessToken, refreshToken, secret, now });
    if (revocation.actor) {
      const { user, sessionId } = revocation.actor;
      appendAuditLog(db, {
        actorId: Number(user.id),
        actorRole: user.role,
        action: AUDIT_ACTIONS.AUTH_LOGOUT,
        objectType: 'user',
        objectId: user.id,
        before: { sessionId, active: true },
        after: {
          sessionId,
          active: false,
          revoked: revocation.revoked,
          revokedSessionIds: revocation.revokedSessionIds,
        },
        requestId,
        ip,
        now,
      });
    }
    return revocation;
  });
  logEvent(LOG_EVENTS.AUTH_LOGOUT, {
    actorId: result.actor ? Number(result.actor.user.id) : null,
    revoked: result.revoked,
    requestId,
  });
  return { revoked: result.revoked, revokedSessionIds: result.revokedSessionIds };
}

/** 从请求头解析当前会话；未登录/未知/过期/已撤销/账号停用统一返回 null。 */
export function authenticate(db, { env = process.env, headers, now = new Date() } = {}) {
  const token = extractAccessToken(headers);
  if (!token) return null;
  const found = resolveActiveSession(db, token, resolveSessionSecret(env), { now });
  if (!found) return null;
  return {
    sessionId: found.sessionId,
    user: found.user,
    accessExpiresAt: found.accessExpiresAt,
    refreshExpiresAt: found.refreshExpiresAt,
  };
}

/** 必须已登录：返回脱敏用户与会话元数据，否则 401 AUTH_REQUIRED。 */
export function currentUser(db, { env = process.env, headers, now = new Date() } = {}) {
  const found = authenticate(db, { env, headers, now });
  if (!found) throw new AppError('AUTH_REQUIRED');
  return {
    sessionId: found.sessionId,
    user: publicUser(found.user),
    accessExpiresAt: found.accessExpiresAt,
    refreshExpiresAt: found.refreshExpiresAt,
  };
}

/** 登录/刷新成功后写入响应的 Set-Cookie 头（HttpOnly + SameSite=Lax）。 */
export function cookieHeadersFor(session, { secure = false } = {}) {
  return {
    'set-cookie': buildAuthCookies({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      accessTtlMs: TTL.ACCESS_TOKEN_MS,
      refreshTtlMs: TTL.REFRESH_TOKEN_MS,
      secure,
    }),
  };
}

/** 登出时清除两个会话 Cookie。 */
export function clearCookieHeaders({ secure = false } = {}) {
  return { 'set-cookie': buildClearAuthCookies({ secure }) };
}
