/**
 * Authentication contract (FR-01), built on the campus unified identity system.
 * There is NO password credential anywhere: sandbox logins assert studentId+name,
 * strict deployments require a campus-signed `ssoTicket`.
 *
 * Sessions are opaque random tokens. Only their HMAC hashes are stored in the
 * `sessions` table, so sessions survive restarts and can be revoked server-side.
 */
import {
  REFRESH_COOKIE,
  ROLES,
  SESSION_COOKIE,
  TTL,
} from './constants.mjs';
import { isAdminStudentId, resolveSsoMode, resolveSsoSecret } from './config.mjs';
import { hmacHex, randomToken, signToken, verifyToken } from './crypto.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';
import { parseLoginInput } from './parsers.mjs';
import { assertObject, optionalString } from './validation.mjs';

function toMillis(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(ms)) throw new TypeError('invalid timestamp');
  return ms;
}

export function hashSessionToken(token, secret) {
  if (typeof token !== 'string' || token.length === 0) throw new AppError(ERROR_CODES.AUTH_TOKEN_INVALID);
  return hmacHex(secret, `session:${token}`);
}

/**
 * Issue one access+refresh pair. The caller inserts a `sessions` row containing
 * the two hashes; raw tokens are only sent to the client via HttpOnly cookies.
 */
export function generateSessionTokens(secret, {
  now = Date.now(),
  accessTtlMs = TTL.ACCESS_TOKEN_MS,
  refreshTtlMs = TTL.REFRESH_TOKEN_MS,
} = {}) {
  const nowMs = toMillis(now);
  const accessToken = randomToken(32);
  const refreshToken = randomToken(32);
  return {
    accessToken,
    refreshToken,
    accessTokenHash: hashSessionToken(accessToken, secret),
    refreshTokenHash: hashSessionToken(refreshToken, secret),
    issuedAt: new Date(nowMs).toISOString(),
    accessExpiresAt: new Date(nowMs + accessTtlMs).toISOString(),
    refreshExpiresAt: new Date(nowMs + refreshTtlMs).toISOString(),
  };
}

/** Compute the new expiry timestamps when rotating tokens during refresh. */
export function refreshExpiry(now = Date.now(), ttlMs = TTL.ACCESS_TOKEN_MS) {
  return new Date(toMillis(now) + ttlMs).toISOString();
}

/** Parse a Cookie header into a null-prototype dictionary. */
export function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      cookies[name] = raw;
    }
  }
  return cookies;
}

export function getHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === wanted) {
      const value = headers[key];
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

/** Access token from `Authorization: Bearer ...` or the session cookie. */
export function extractAccessToken(headers) {
  const authorization = getHeader(headers, 'authorization');
  if (typeof authorization === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (match) return match[1].trim();
  }
  return parseCookies(getHeader(headers, 'cookie'))[SESSION_COOKIE] ?? null;
}

/** Refresh token from the dedicated refresh cookie. */
export function extractRefreshToken(headers) {
  return parseCookies(getHeader(headers, 'cookie'))[REFRESH_COOKIE] ?? null;
}

export function serializeCookie(name, value, {
  maxAgeSec,
  httpOnly = true,
  sameSite = 'Lax',
  path = '/',
  secure = false,
} = {}) {
  const parts = [`${name}=${encodeURIComponent(value ?? '')}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (Number.isFinite(maxAgeSec)) parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`);
  return parts.join('; ');
}

export function buildAuthCookies({
  accessToken,
  refreshToken,
  accessTtlMs = TTL.ACCESS_TOKEN_MS,
  refreshTtlMs = TTL.REFRESH_TOKEN_MS,
  secure = false,
}) {
  return [
    serializeCookie(SESSION_COOKIE, accessToken, { maxAgeSec: accessTtlMs / 1000, secure }),
    serializeCookie(REFRESH_COOKIE, refreshToken, { maxAgeSec: refreshTtlMs / 1000, secure }),
  ];
}

export function buildClearAuthCookies({ secure = false } = {}) {
  return [
    serializeCookie(SESSION_COOKIE, '', { maxAgeSec: 0, secure }),
    serializeCookie(REFRESH_COOKIE, '', { maxAgeSec: 0, secure }),
  ];
}

export function resolveRole(studentId, env = process.env) {
  return isAdminStudentId(studentId, env) ? ROLES.ADMIN : ROLES.STUDENT;
}

/** Create a campus SSO ticket for strict mode / integration tests. */
export function signCampusTicket({ studentId, name, role }, secret, {
  ttlMs = TTL.SANDBOX_TICKET_MS,
  now = Date.now(),
} = {}) {
  const identity = parseLoginInput({ studentId, name });
  const payload = { studentId: identity.studentId, name: identity.name, provider: 'campus-sso' };
  if (role === ROLES.ADMIN || role === ROLES.STUDENT) payload.role = role;
  return signToken(payload, secret, { ttlMs, now });
}

/**
 * Verify campus identity.
 *  - With `ssoTicket`/`ticket`: verifies the campus HMAC signature and expiry.
 *  - Without a ticket: only allowed when CAMPUS_SSO_MODE=sandbox (default in dev/test).
 * Admin privileges are always resolved from the server-side ADMIN_STUDENT_IDS allowlist.
 * @returns {{ studentId: string, name: string, role: string, provider: string, mode: string }}
 */
export function verifyCampusIdentity(input, env = process.env, { now = Date.now() } = {}) {
  assertObject(input);
  const ticket = optionalString(input.ssoTicket ?? input.ticket, 'ssoTicket', { max: 4096 });
  let identity;
  let mode;
  if (ticket) {
    const payload = verifyToken(ticket, resolveSsoSecret(env), { now });
    identity = parseLoginInput({ studentId: payload.studentId, name: payload.name });
    mode = 'ticket';
  } else {
    if (resolveSsoMode(env) === 'strict') {
      throw new AppError(ERROR_CODES.AUTH_SSO_REQUIRED, {
        message: '当前环境要求校园统一身份认证票据（ssoTicket）',
      });
    }
    identity = parseLoginInput(input);
    mode = 'sandbox';
  }
  return {
    studentId: identity.studentId,
    name: identity.name,
    role: resolveRole(identity.studentId, env),
    provider: 'campus-sso',
    mode,
  };
}

/** Same studentId must always resolve to the same real-name identity. */
export function assertIdentityBinding(existingUser, identity) {
  if (!existingUser) return;
  const normalize = (value) => String(value ?? '').trim().toLowerCase();
  if (normalize(existingUser.name) !== normalize(identity.name)) {
    throw new AppError(ERROR_CODES.IDENTITY_MISMATCH, {
      message: '该学号已绑定其他姓名，不能重复绑定',
    });
  }
}
