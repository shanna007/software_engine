/**
 * Environment contract. No secrets are stored in source control; production
 * deployments must provide real values, while development/tests get clearly
 * labelled sandbox fallbacks so `npm start` works out of the box.
 */
import { AppError, ERROR_CODES } from './errors.mjs';

export const DEV_FALLBACKS = Object.freeze({
  SESSION_SECRET: 'dev-only-session-secret-change-me',
  PII_ENCRYPTION_KEY: 'dev-only-pii-encryption-key-change-me',
  CAMPUS_SSO_SECRET: 'dev-only-campus-sso-secret-change-me',
  PAYMENT_CALLBACK_SECRET: 'dev-only-payment-callback-secret-change-me',
});

export function isProduction(env = process.env) {
  return String(env?.NODE_ENV ?? '').toLowerCase() === 'production';
}

function readSecret(env, name, fallbackName = name) {
  const candidates = [name, fallbackName].filter(Boolean);
  for (const key of candidates) {
    const value = env?.[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  if (isProduction(env)) {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, {
      message: `生产环境必须设置环境变量 ${name}`,
    });
  }
  return DEV_FALLBACKS[name] ?? 'dev-only-secret';
}

/** Session cookie token hashing (opaque tokens are stored hashed in SQLite). */
export function resolveSessionSecret(env = process.env) {
  return readSecret(env, 'SESSION_SECRET');
}

/** AES-256-GCM key material for studentId / phone (NFR-04). */
export function resolvePiiSecret(env = process.env) {
  const explicit = env?.PII_ENCRYPTION_KEY;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const session = env?.SESSION_SECRET;
  if (typeof session === 'string' && session.trim()) return session.trim();
  if (isProduction(env)) {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, {
      message: '生产环境必须设置 PII_ENCRYPTION_KEY 或 SESSION_SECRET',
    });
  }
  return DEV_FALLBACKS.PII_ENCRYPTION_KEY;
}

/** Campus unified identity ticket HMAC key. */
export function resolveSsoSecret(env = process.env) {
  return readSecret(env, 'CAMPUS_SSO_SECRET', 'SESSION_SECRET');
}

/** Payment sandbox callback HMAC key. */
export function resolvePaymentSecret(env = process.env) {
  return readSecret(env, 'PAYMENT_CALLBACK_SECRET');
}

/** `ADMIN_STUDENT_IDS=admin001,ops002` grants the admin role on campus SSO login. */
export function resolveAdminStudentIds(env = process.env) {
  const raw = env?.ADMIN_STUDENT_IDS;
  if (typeof raw !== 'string' || !raw.trim()) return Object.freeze([]);
  return Object.freeze(
    [...new Set(raw.split(',').map((item) => item.trim()).filter(Boolean))],
  );
}

export function isAdminStudentId(studentId, env = process.env) {
  return resolveAdminStudentIds(env).includes(String(studentId).trim());
}

/**
 * `CAMPUS_SSO_MODE=sandbox` (default outside production) accepts studentId+name
 * as a campus sandbox assertion. `strict` requires a signed `ssoTicket`.
 */
export function resolveSsoMode(env = process.env) {
  const mode = String(env?.CAMPUS_SSO_MODE ?? '').trim().toLowerCase();
  if (mode === 'strict' || mode === 'sandbox') return mode;
  return isProduction(env) ? 'strict' : 'sandbox';
}

export function resolvePort(env = process.env) {
  const raw = env?.PORT;
  if (raw === undefined || raw === '') return 3000;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: 'PORT 必须是 0-65535 的整数' });
  }
  return port;
}

export function resolveHost(env = process.env) {
  const host = env?.HOST;
  return typeof host === 'string' && host.trim() ? host.trim() : '127.0.0.1';
}

export function isCookieSecure(env = process.env) {
  return String(env?.COOKIE_SECURE ?? '').toLowerCase() === 'true';
}

/** Basic runtime settings used by src/web/server.mjs. DB_PATH is mandatory. */
export function getRuntimeConfig(env = process.env) {
  const dbPath = env?.DB_PATH;
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new AppError(ERROR_CODES.DB_PATH_REQUIRED, {
      message: '必须设置环境变量 DB_PATH 指向 SQLite 文件',
    });
  }
  return Object.freeze({
    nodeEnv: env?.NODE_ENV ?? 'development',
    port: resolvePort(env),
    host: resolveHost(env),
    dbPath: dbPath.trim(),
    cookieSecure: isCookieSecure(env),
    ssoMode: resolveSsoMode(env),
    adminStudentIds: resolveAdminStudentIds(env),
  });
}
