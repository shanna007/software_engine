/**
 * Session guards shared by page and API handlers. `safeNextPath` blocks open
 * redirects (absolute URLs, protocol-relative paths, backslashes, control
 * characters and auth endpoints).
 */
import { AppError, ERROR_CODES, ROLES, assertAdmin, redirect } from '../shared/index.mjs';

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function safeNextPath(raw, fallback = '/profile') {
  if (typeof raw !== 'string') return fallback;
  const value = raw.trim();
  if (!value || value.length > 512) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  if (value.includes('\\') || CONTROL_CHARS.test(value)) return fallback;
  if (value.startsWith('/auth/') || value === '/auth') return fallback;
  if (/^\/[a-z][a-z0-9+.-]*:/i.test(value)) return fallback;
  return value;
}

export function requireApiUser(rc) {
  if (!rc?.user) throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  return rc.user;
}

export function requireAdminUser(rc) {
  const user = requireApiUser(rc);
  assertAdmin(user);
  return user;
}

export function requirePageUser(rc, res, nextPath = '/profile') {
  if (rc?.user) return rc.user;
  const safe = safeNextPath(nextPath, '/profile');
  redirect(res, `/profile?next=${encodeURIComponent(safe)}&notice=login_required`, 303);
  return null;
}

export function loginRedirect(res, nextPath = '/profile') {
  const safe = safeNextPath(nextPath, '/profile');
  redirect(res, `/profile?next=${encodeURIComponent(safe)}&notice=login_required`, 303);
}

export { ROLES };
