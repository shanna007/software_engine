/**
 * 会话契约（FR-01 / NFR-07）：不透明随机令牌 + SQLite 持久化哈希 + 可刷新 + 可撤销。
 *
 * 设计（禁止仅存内存 Map）：
 *  - 登录成功签发 sid=<token>（32 字节随机数 base64url），DB 的 sessions 表只保存 sha256(token) 十六进制；
 *  - 每次请求按 token_hash 查 sessions：revoked_at 为空且 expires_at > now 才有效；
 *  - 刷新：当前会话有效且剩余有效期 ≤ TTL/2 时，可轮换为新令牌（旧行写 revoked_at + rotated_to），新行继承 user_id；
 *  - 登出：写 revoked_at；服务重启后仍能校验与撤销；
 *  - 令牌可经 Cookie `sid` 或 `Authorization: Bearer <token>` 传递（便于测试与 API 客户端）。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SESSION } from './constants.mjs';
import { nowIso, toEpochMs } from './time.mjs';

export const SESSION_COOKIE_NAME = SESSION.COOKIE_NAME;
export const SESSION_BEARER_PATTERN = /^Bearer\s+(.+)$/i;

/** 生成新的会话令牌（不透明随机串，仅返回给客户端一次；服务端只存哈希）。 */
export function generateSessionToken() {
  return randomBytes(SESSION.TOKEN_BYTES).toString('base64url');
}

/** 令牌 → sha256 十六进制（写入 sessions.token_hash，并为其建唯一索引）。 */
export function hashSessionToken(token) {
  return createHash('sha256').update(String(token ?? ''), 'utf8').digest('hex');
}

/** 常量时间比较两个字符串（长度不同直接返回 false）。 */
export function timingSafeEqualString(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** 会话行是否有效：未撤销且未过期。兼容 camelCase 与 snake_case 行。 */
export function isSessionActive(row, nowMs = Date.now()) {
  if (!row || typeof row !== 'object') return false;
  if (row.revokedAt ?? row.revoked_at) return false;
  const expiresMs = toEpochMs(row.expiresAt ?? row.expires_at);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

/** 是否到达可刷新窗口（剩余有效期 ≤ TTL/2）。 */
export function sessionNeedsRefresh(row, nowMs = Date.now(), ttlMs = SESSION.TTL_MS) {
  if (!isSessionActive(row, nowMs)) return false;
  const expiresMs = toEpochMs(row.expiresAt ?? row.expires_at);
  return expiresMs - nowMs <= Math.floor(ttlMs / 2);
}

/** 计算新的过期时间（默认 now + TTL），返回 ISO-8601 UTC 字符串。 */
export function computeSessionExpiry(nowMs = Date.now(), ttlMs = SESSION.TTL_MS) {
  return nowIso(nowMs + ttlMs);
}

/** 生成 Set-Cookie 值：HttpOnly + SameSite=Lax + Path=/；HTTPS 部署时传 secure: true。 */
export function serializeSessionCookie(token, {
  maxAgeSeconds = Math.floor(SESSION.TTL_MS / 1000),
  secure = false,
  sameSite = 'Lax',
  path = '/',
} = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(String(token ?? ''))}`,
    `Path=${path}`,
    'HttpOnly',
    `SameSite=${sameSite}`,
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** 生成清除 Cookie 的 Set-Cookie 值（登出/会话失效时使用）。 */
export function clearSessionCookie({ path = '/' } = {}) {
  return `${SESSION_COOKIE_NAME}=; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** 解析 Cookie 请求头为普通对象（解码失败时保留原始值）。 */
export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    const raw = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

export function serializeCookies(cookies = {}) {
  return Object.entries(cookies)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join('; ');
}

/**
 * 从请求头提取会话令牌：优先 Authorization: Bearer，其次 Cookie sid。
 * @param {Record<string, string | string[] | undefined>} headers Node 的 req.headers
 */
export function extractSessionToken(headers = {}) {
  if (!headers || typeof headers !== 'object') return null;
  const auth = headers.authorization ?? headers.Authorization;
  const authValue = Array.isArray(auth) ? auth[0] : auth;
  if (typeof authValue === 'string') {
    const match = SESSION_BEARER_PATTERN.exec(authValue.trim());
    if (match) {
      const raw = match[1].trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  const cookie = headers.cookie ?? headers.Cookie;
  const cookieValue = Array.isArray(cookie) ? cookie.join('; ') : cookie;
  const cookies = parseCookies(cookieValue);
  return cookies[SESSION_COOKIE_NAME] ?? null;
}
