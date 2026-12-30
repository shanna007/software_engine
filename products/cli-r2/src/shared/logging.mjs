/**
 * NFR-06 structured logging contract shared by every service.
 *
 * Envelope (one JSON object per line on stdout):
 *   { ts: ISO-8601, level: "info"|"warn"|"error", event: string, ...fields }
 *
 * - `sanitizeLogFields` recursively replaces sensitive keys with "[REDACTED]"
 *   (case/underscore/dash insensitive), is cycle-safe and depth-limited.
 * - `logEvent` never throws: a broken stream or serializer can never break a
 *   business request. Diagnostics belong on stderr; this module only emits the
 *   structured stdout stream.
 * - `src/services/logger.mjs` is expected to be a thin re-export of this file.
 */
import { randomUUID } from 'node:crypto';

export const LOG_LEVELS = Object.freeze(['info', 'warn', 'error']);
export const LOG_LEVEL = Object.freeze({ INFO: 'info', WARN: 'warn', ERROR: 'error' });

/** Canonical event names (w1/1.0 §4.2). Services must reuse these, not invent strings. */
export const LOG_EVENTS = Object.freeze({
  SERVER_LISTENING: 'server.listening',
  SERVER_STOPPED: 'server.stopped',
  SERVER_START_FAILED: 'server.start.failed',
  HTTP_REQUEST: 'http.request',
  AUTH_LOGIN: 'auth.login',
  AUTH_LOGIN_FAILED: 'auth.login.failed',
  AUTH_REFRESH: 'auth.refresh',
  AUTH_REFRESH_FAILED: 'auth.refresh.failed',
  AUTH_LOGOUT: 'auth.logout',
  ERROR: 'error',
  ORDER_CREATED: 'order.created',
  ORDER_CANCELLED: 'order.cancelled',
  PAYMENT_CALLBACK: 'payment.callback',
  REFUND_REQUESTED: 'refund.requested',
  REFUND_SUCCEEDED: 'refund.succeeded',
  REFUND_FAILED: 'refund.failed',
});

export const REDACTED_VALUE = '[REDACTED]';
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_SANITIZE_DEPTH = 8;

/** Keys whose values must never reach stdout (matched after normalization). */
const SENSITIVE_KEY_SOURCES = Object.freeze([
  'studentId', 'student_id', 'student_id_enc', 'student_id_hash',
  'phone', 'phone_enc', 'phone_hash', 'phone_number',
  'password', 'passwordHash', 'password_hash',
  'accessToken', 'refreshToken', 'access_token', 'refresh_token',
  'access_token_hash', 'refresh_token_hash', 'tokenHash',
  'cookie', 'set-cookie', 'authorization', 'headers',
  'ssoTicket', 'ticket_hash',
  'secret', 'clientSecret', 'session_secret', 'pii_encryption_key',
  'campus_sso_secret', 'payment_callback_secret', 'apiKey', 'api_key',
  'signature', 'x-payment-signature', 'rawBody', 'raw_body',
]);

const normalizeKey = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');

const SENSITIVE_KEYS = new Set(SENSITIVE_KEY_SOURCES.map(normalizeKey));

/** Original spellings kept for documentation and tests. */
export const REDACTED_KEYS = SENSITIVE_KEY_SOURCES;

export function isSensitiveLogKey(key) {
  return typeof key === 'string' || typeof key === 'number' ? SENSITIVE_KEYS.has(normalizeKey(key)) : false;
}

function sanitizeEntryValue(value, ancestors, depth) {
  if (value === null || value === undefined) return value;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? value : String(value);
  if (type === 'bigint') return value.toString();
  if (type === 'function' || type === 'symbol') return undefined;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? value.toISOString() : 'Invalid Date';
  }
  if (depth >= MAX_SANITIZE_DEPTH) return '[TRUNCATED]';
  if (value instanceof Error) {
    // Only AppError-style exposed messages are safe to echo; raw error messages
    // may contain user input, so they stay out of stdout (stack goes to stderr).
    const safe = { name: String(value.name ?? 'Error') };
    if (typeof value.code === 'string') safe.errorCode = value.code;
    if (value.expose === true && typeof value.message === 'string') safe.message = value.message;
    return safe;
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return `[BINARY ${value.byteLength ?? 0} bytes]`;
  }
  if (ancestors.has(value)) return '[CIRCULAR]';
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const sanitized = sanitizeEntryValue(item, ancestors, depth + 1);
        return sanitized === undefined ? null : sanitized;
      });
    }
    if (value instanceof Set) {
      return [...value].map((item) => sanitizeEntryValue(item, ancestors, depth + 1) ?? null);
    }
    if (value instanceof Map) {
      const out = {};
      for (const [rawKey, rawValue] of value) {
        const key = String(rawKey);
        out[key] = isSensitiveLogKey(key)
          ? REDACTED_VALUE
          : sanitizeEntryValue(rawValue, ancestors, depth + 1);
      }
      return out;
    }
    const out = {};
    for (const key of Object.keys(value)) {
      if (isSensitiveLogKey(key)) {
        out[key] = REDACTED_VALUE;
        continue;
      }
      let child;
      try {
        child = sanitizeEntryValue(value[key], ancestors, depth + 1);
      } catch {
        child = '[UNSERIALIZABLE]';
      }
      if (child !== undefined) out[key] = child;
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Return a JSON-safe copy of `fields` with sensitive keys replaced by
 * "[REDACTED]". Non-object input yields an empty object; never throws.
 * @param {unknown} fields
 * @returns {Record<string, unknown>}
 */
export function sanitizeLogFields(fields) {
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) return {};
  try {
    const sanitized = sanitizeEntryValue(fields, new WeakSet(), 0);
    return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized) ? sanitized : {};
  } catch {
    return {};
  }
}

function toIsoTimestamp(now) {
  try {
    const date = now instanceof Date ? now : new Date(now);
    const ms = date.getTime();
    return Number.isFinite(ms) ? date.toISOString() : new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function normalizeEventName(event) {
  if (typeof event !== 'string') return 'log.event';
  const trimmed = event.trim();
  return trimmed ? trimmed.slice(0, 120) : 'log.event';
}

/**
 * Build the structured record without writing it anywhere. Reserved keys
 * (`ts`, `level`, `event`) can never be overridden by `fields`.
 * @param {string} event
 * @param {Record<string, unknown>} [fields]
 * @param {{ level?: string, now?: Date|string|number }} [options]
 */
export function createLogRecord(event, fields = {}, { level, now = new Date() } = {}) {
  const rawFields = fields !== null && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  const requestedLevel = level ?? rawFields.level;
  const resolvedLevel = LOG_LEVELS.includes(requestedLevel) ? requestedLevel : LOG_LEVEL.INFO;
  const safeFields = sanitizeLogFields(rawFields);
  delete safeFields.ts;
  delete safeFields.level;
  delete safeFields.event;
  return {
    ts: toIsoTimestamp(now),
    level: resolvedLevel,
    event: normalizeEventName(event),
    ...safeFields,
  };
}

/** Serialize one record to a single line (no trailing newline); never throws. */
export function formatLogRecord(record) {
  try {
    return JSON.stringify(record);
  } catch {
    return JSON.stringify({
      ts: new Date().toISOString(),
      level: LOG_LEVEL.ERROR,
      event: 'log.serialization.failed',
    });
  }
}

function writeLine(stream, line) {
  const payload = `${line}\n`;
  try {
    if (stream && typeof stream.write === 'function') {
      stream.write(payload);
      return;
    }
  } catch {
    // fall through to stdout / silent ignore
  }
  try {
    if (stream !== process.stdout) process.stdout.write(payload);
  } catch {
    // logging must never throw into business code
  }
}

/**
 * Write one JSON line to `stream` (default stdout) and return the record.
 * Never throws; `fields.level` (if valid) selects the level when `options.level`
 * is omitted.
 * @param {string} event
 * @param {Record<string, unknown>} [fields]
 * @param {{ stream?: { write(chunk: string): unknown }, level?: string, now?: Date|string|number }} [options]
 */
export function logEvent(event, fields = {}, { stream = process.stdout, level, now } = {}) {
  const record = createLogRecord(event, fields, { level, now });
  let line;
  try {
    line = formatLogRecord(record);
  } catch {
    line = '{"level":"error","event":"log.serialization.failed"}';
  }
  writeLine(stream, line);
  return record;
}

/** Fresh request id (UUID v4) for every HTTP request without a valid inbound id. */
export function newRequestId() {
  return randomUUID();
}

/** Inbound `x-request-id` is honoured only when it matches the safe pattern. */
export function isValidRequestId(value) {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value);
}

/** Pick the inbound request id when valid, otherwise generate a fresh one. */
export function resolveRequestId(incoming) {
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  return isValidRequestId(candidate) ? candidate : newRequestId();
}
