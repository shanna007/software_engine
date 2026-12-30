/**
 * 会话 Cookie 辅助（FR-01）：与 src/shared/session.mjs 的 Cookie 契约保持一致。
 *  - 签发：sid=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=<SESSION_TTL_MS/1000>（生产环境附加 Secure）；
 *  - 清除：sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0。
 */
import { SESSION } from '../shared/constants.mjs';
import { clearSessionCookie, serializeSessionCookie } from '../shared/session.mjs';

function ttlMsOf(config) {
  const ttl = config?.sessionTtlMs;
  return Number.isSafeInteger(ttl) && ttl > 0 ? ttl : SESSION.TTL_MS;
}

/** 生成登录/刷新响应的 Set-Cookie 头取值。 */
export function buildSessionCookie(token, config = {}) {
  return serializeSessionCookie(token, {
    maxAgeSeconds: Math.max(1, Math.floor(ttlMsOf(config) / 1000)),
    secure: Boolean(config?.isProduction),
    sameSite: 'Lax',
    path: '/',
  });
}

/** 生成登出/失效响应的清 Cookie 头取值。 */
export function buildClearSessionCookie() {
  return clearSessionCookie({ path: '/' });
}
