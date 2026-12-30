/**
 * P2.T1 · 账号与校园身份认证模块统一出口（src/auth/**）。
 *
 * 面向 HTTP 层/其他领域服务的稳定门面：
 *   - campus-identity.mjs   校园统一身份认证适配（sandbox / strict 票据）
 *   - account-repository.mjs 学号唯一绑定、PII 加密脱敏、角色白名单同步
 *   - session-repository.mjs SQLite 会话签发、解析、轮换、撤销与清理
 *   - auth-service.mjs      登录/刷新/登出/当前用户用例 + 同事务审计与结构化日志
 *   - access-control.mjs    角色/归属鉴权：越权 403 并写入只追加的 permission.denied 审计
 */
import { findAccountById } from './account-repository.mjs';
import {
  ACCESS_POLICIES,
  authorizeAdmin,
  authorizeOwnerOrAdmin,
  authorizeRole,
} from './access-control.mjs';
import {
  authenticate,
  clearCookieHeaders,
  cookieHeadersFor,
  currentUser,
  login,
  logout,
  refresh,
} from './auth-service.mjs';
import {
  listActiveSessions,
  purgeStaleSessions,
  revokeAllUserSessions,
} from './session-repository.mjs';

export * from './campus-identity.mjs';
export * from './account-repository.mjs';
export * from './session-repository.mjs';
export * from './auth-service.mjs';
export * from './access-control.mjs';

/**
 * 绑定一个已打开的 SQLite 连接与环境变量，返回认证模块门面。
 * 不持有任何会话/账号内存状态：每次调用都读写同一个 SQLite 文件。
 */
export function createAuthModule({ db, env = process.env } = {}) {
  if (!db) throw new TypeError('createAuthModule 需要已打开的数据库连接');
  return Object.freeze({
    db,
    env,
    login: (input, options = {}) => login(db, { env, input, ...options }),
    refresh: (refreshToken, options = {}) => refresh(db, { env, refreshToken, ...options }),
    logout: (headers, options = {}) => logout(db, { env, headers, ...options }),
    authenticate: (headers, options = {}) => authenticate(db, { env, headers, ...options }),
    me: (headers, options = {}) => currentUser(db, { env, headers, ...options }),
    account: (userId) => findAccountById(db, userId),
    authorizeRole: (user, roles, options = {}) => authorizeRole(db, user, roles, options),
    authorizeAdmin: (user, options = {}) => authorizeAdmin(db, user, options),
    authorizeOwnerOrAdmin: (user, ownerId, options = {}) =>
      authorizeOwnerOrAdmin(db, user, ownerId, options),
    activeSessions: (userId, options = {}) => listActiveSessions(db, userId, options),
    revokeAllSessions: (userId, options = {}) => revokeAllUserSessions(db, userId, options),
    purgeStaleSessions: (options = {}) => purgeStaleSessions(db, options),
    cookieHeadersFor,
    clearCookieHeaders,
    policies: ACCESS_POLICIES,
  });
}
