/**
 * HTTP security layer wiring the security slice into a Node HTTP app.
 *
 * `createSecurityLayer()` binds together:
 *  - session resolution from SQLite (reusing src/shared/sessions, no Map)
 *  - route authorization (authorization.mjs)
 *  - mandatory `permission.denied` auditing for every 403 (audit.mjs)
 *  - response sanitization so raw studentId/phone never leave the server (pii.mjs)
 *
 * The object is route-agnostic: `wrap(handler)` protects any `(req, res, rc)`
 * handler, while `guard`, `handleError`, `recordAudit`, `searchAudit` and
 * `sendSanitizedJson` can be called individually by an existing pipeline.
 */
import {
  AppError,
  ERROR_CODES,
  createPiiProtector,
  extractAccessToken,
  findSessionByAccessToken,
  resolvePiiSecret,
  resolveSessionSecret,
  sendJson as sendRawJson,
} from '../shared/index.mjs';
import { authorizeRequest } from './authorization.mjs';
import {
  auditForbidden,
  recordAudit,
  recordPermissionDenied,
  searchAuditByOrderNo,
  searchAuditLogs,
  searchAuditLogsPage,
} from './audit.mjs';
import {
  protectIdentity,
  revealIdentity,
  sanitizePayload,
  updateUserPhone,
} from './pii.mjs';

function requestContext(source, overrides = {}) {
  const req = source?.req ?? source?.request ?? source ?? null;
  const headers = req?.headers ?? {};
  return {
    method: req?.method ?? overrides.method ?? 'GET',
    pathname: source?.pathname ?? overrides.pathname ?? '/',
    requestId: source?.requestId ?? overrides.requestId ?? null,
    ip: source?.ip ?? req?.socket?.remoteAddress ?? overrides.ip ?? null,
    user: source?.user ?? overrides.user ?? null,
    now: overrides.now ?? new Date(),
  };
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, env?: NodeJS.ProcessEnv, secrets?: {session?: string, pii?: string}, pii?: object }} options
 */
export function createSecurityLayer({ db, env = process.env, secrets = {}, pii } = {}) {
  if (!db) throw new AppError(ERROR_CODES.DB_OPEN_FAILED, { message: '安全层需要已打开的数据库连接' });
  const sessionSecret = secrets.session ?? resolveSessionSecret(env);
  const piiSecret = secrets.pii ?? resolvePiiSecret(env);
  const protector = pii ?? createPiiProtector(piiSecret);

  /** Resolve the current user from Authorization: Bearer or the session cookie. */
  function authenticate(source) {
    const req = source?.req ?? source?.request ?? source ?? null;
    const headers = req?.headers ?? req ?? {};
    try {
      const token = extractAccessToken(headers);
      if (!token) return null;
      const found = findSessionByAccessToken(db, token, sessionSecret);
      return found ? { user: found.user, sessionId: found.sessionId } : null;
    } catch {
      return null;
    }
  }

  /** Enforce route policy; any 403 is audited before the error is rethrown. */
  function guard(context = {}) {
    const normalized = requestContext(context, context);
    try {
      return authorizeRequest(normalized.user, normalized);
    } catch (error) {
      auditForbidden(db, error, normalized);
      throw error;
    }
  }

  /** Audit an unexpected 403 thrown deeper in a handler; returns the same error. */
  function handleError(error, context = {}) {
    const normalized = requestContext(context, context);
    auditForbidden(db, error, normalized);
    return error;
  }

  /** Wrap an `(req, res, rc)` route handler with policy enforcement + 403 audit. */
  function wrap(handler) {
    if (typeof handler !== 'function') throw new TypeError('handler 必须是函数');
    return async function securedHandler(req, res, rc) {
      const normalized = requestContext({
        req,
        user: rc?.user ?? null,
        pathname: rc?.pathname,
        requestId: rc?.requestId,
        ip: rc?.ip,
      });
      guard(normalized);
      try {
        return await handler(req, res, rc);
      } catch (error) {
        handleError(error, normalized);
        throw error;
      }
    };
  }

  function sendSanitizedJson(res, status, payload, headers = {}) {
    return sendRawJson(res, status, sanitizePayload(payload), headers);
  }

  const layer = {
    db,
    pii: protector,
    authenticate,
    guard,
    handleError,
    wrap,
    authorize: (user, request = {}) => authorizeRequest(user, request),
    deny: (entry) => recordPermissionDenied(db, entry),
    audit: (entry) => recordAudit(db, { ...entry, now: entry?.now ?? new Date() }),
    searchAudit: (filters) => searchAuditLogs(db, filters),
    searchAuditPage: (filters) => searchAuditLogsPage(db, filters),
    orderAuditTrail: (orderNo, options) => searchAuditByOrderNo(db, orderNo, options),
    protectIdentity: (identity) => protectIdentity(protector, identity),
    revealIdentity: (row) => revealIdentity(protector, row),
    updateUserPhone: (input) => updateUserPhone(db, { ...input, pii: protector }),
    sanitize: (payload) => sanitizePayload(payload),
    sendSanitizedJson,
  };
  return Object.freeze(layer);
}

export const createSecurityGuard = createSecurityLayer;
export const createSecurityContext = createSecurityLayer;
