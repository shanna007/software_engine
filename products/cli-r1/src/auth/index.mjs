/**
 * src/auth 统一出口：账号与校园身份认证领域模块（FR-01 / NFR-07）。
 * 路由与中间件只需从本文件（或 service.mjs）导入，不直接拼装 SQL。
 */
export {
  login, authenticate, refreshSession, logoutSession, requireSession, resolveSessionRow,
} from './service.mjs';
export { toPublicUserFromRow, toPublicSession } from './repo.mjs';
export { verifyCampusIdentity, resolveIdentityAccount } from './identity.mjs';
export {
  PII_VERSION_PREFIX, encryptPii, decryptPii, hashPii, isEncryptedPii,
} from './pii.mjs';
export { buildSessionCookie, buildClearSessionCookie } from './cookies.mjs';
export { withImmediateTransaction, isBusyError } from './tx.mjs';
export {
  SESSION_COOKIE_NAME, generateSessionToken, hashSessionToken, extractSessionToken,
  serializeSessionCookie, clearSessionCookie, isSessionActive,
} from '../shared/session.mjs';
