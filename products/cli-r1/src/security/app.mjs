/**
 * 安全模块 HTTP 请求处理器：把鉴权、运营守卫、403 审计、订单资源权限接到真实 SQLite。
 * 可独立运行（src/security/server.mjs），也可被上层 Web 服务复用 createRequestHandler。
 */
import { readJson, readRequestUrl, sendError, sendJson } from '../shared/http.mjs';
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { clearSessionCookie, serializeSessionCookie } from '../shared/session.mjs';
import { SECURITY_SCHEMA_VERSION, getSchemaVersion } from './db.mjs';
import { login, logout, resolveSession, sessionRequiredError } from './auth.mjs';
import { listAuditLogs } from './audit.mjs';
import {
  authorizeAdminRequest, forbiddenError, isAdminPath, normalizePathname, requiredPermissionFor,
} from './permissions.mjs';
import { handleRequestError } from './guard.mjs';
import { applyOrderAction, assertOrderReadAccess, findOrder, orderView } from './orders.mjs';

function clientIpOf(req) {
  return req.socket?.remoteAddress ?? '';
}

function decodeSegment(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function ensureAuth(ctx) {
  if (ctx.user) return ctx.user;
  const resolved = resolveSession(ctx.db, ctx.req.headers);
  if (!resolved) throw sessionRequiredError();
  ctx.user = resolved.user;
  ctx.session = resolved.session;
  ctx.token = resolved.token;
  return ctx.user;
}

function readiness(ctx) {
  try {
    ctx.db.prepare('SELECT 1 AS ok').get();
    const migrations = getSchemaVersion(ctx.db);
    if (migrations >= SECURITY_SCHEMA_VERSION) {
      sendJson(ctx.res, 200, { status: 'ready', db: 'ok', migrations });
    } else {
      sendJson(ctx.res, 503, { status: 'not_ready', db: 'error' });
    }
  } catch {
    sendJson(ctx.res, 503, { status: 'not_ready', db: 'error' });
  }
}

async function route(ctx) {
  const { req, res, method, pathname, url, query, db, config, logger } = ctx;

  if (pathname === '/healthz' && method === 'GET') {
    const uptimeSeconds = Math.max(0, Math.floor((Date.now() - ctx.startedAt) / 1000));
    sendJson(res, 200, { status: 'ok', uptimeSeconds });
    return;
  }
  if (pathname === '/readyz' && method === 'GET') {
    readiness(ctx);
    return;
  }

  /* ------------------------------ 认证 ------------------------------ */
  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJson(req);
    const result = login(db, config, body, {
      ip: ctx.clientIp,
      userAgent: req.headers['user-agent'] ?? null,
      logger,
    });
    const maxAgeSeconds = Math.floor(config.sessionTtlMs / 1000);
    sendJson(res, 200, result, {
      'set-cookie': serializeSessionCookie(result.token, { maxAgeSeconds }),
    });
    return;
  }
  if (pathname === '/api/auth/me' && method === 'GET') {
    const user = ensureAuth(ctx);
    sendJson(res, 200, { user });
    return;
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    ensureAuth(ctx);
    logout(db, config, ctx.session, ctx.user, { ip: ctx.clientIp, logger });
    sendJson(res, 200, { ok: true }, { 'set-cookie': clearSessionCookie() });
    return;
  }

  /* --------------------- 运营后台守卫（先守卫再判 404） --------------------- */
  if (isAdminPath(pathname)) {
    ensureAuth(ctx);
    const { permission } = authorizeAdminRequest(ctx.user, method, pathname);
    ctx.requiredPermission = permission;
    if (pathname === '/api/admin/audit-logs' && method === 'GET') {
      const logs = listAuditLogs(db, {
        orderNo: query.get('orderNo') ?? undefined,
        action: query.get('action') ?? undefined,
        limit: query.get('limit') ?? undefined,
      });
      sendJson(res, 200, { logs });
      return;
    }
    throw new AppError(ERROR_CODES.NOT_FOUND, '资源不存在');
  }

  /* ------------------------ 订单资源：参与者隔离 ------------------------ */
  const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(pathname);
  if (orderMatch && method === 'GET') {
    const user = ensureAuth(ctx);
    const order = findOrder(db, decodeSegment(orderMatch[1]));
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在');
    ctx.orderNo = order.order_no;
    assertOrderReadAccess(order, user, { allowAdmin: true });
    sendJson(res, 200, { order: orderView(order) });
    return;
  }

  const actionMatch = /^\/api\/orders\/([^/]+)\/actions$/.exec(pathname);
  if (actionMatch && method === 'POST') {
    const user = ensureAuth(ctx);
    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      throw error;
    }
    const order = findOrder(db, decodeSegment(actionMatch[1]));
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在');
    ctx.orderNo = order.order_no;
    const updated = applyOrderAction(db, {
      order,
      user,
      action: body?.action,
      reason: body?.reason ?? null,
      ip: ctx.clientIp,
      logger,
    });
    sendJson(res, 200, { order: updated });
    return;
  }

  throw new AppError(ERROR_CODES.NOT_FOUND, '资源不存在');
}

/**
 * 构造 Node HTTP 请求处理器。
 * @param {{ db: import('node:sqlite').DatabaseSync, config: object, logger: object, startedAt?: number }} deps
 */
export function createRequestHandler({ db, config, logger, startedAt = Date.now() }) {
  return (req, res) => {
    const method = String(req.method ?? 'GET').toUpperCase();
    const url = readRequestUrl(req, `http://${req.headers.host ?? 'localhost'}`);
    const ctx = {
      req, res, url, method, pathname: normalizePathname(url.pathname), query: url.searchParams,
      db, config, logger, startedAt,
      clientIp: clientIpOf(req), user: null, session: null, token: null,
      forbiddenAudited: false, orderNo: null, requiredPermission: null,
    };
    Promise.resolve()
      .then(() => route(ctx))
      .catch((error) => {
        try {
          handleRequestError(ctx, error);
        } catch (nested) {
          if (!res.headersSent) {
            try { sendError(res, nested); } catch { res.statusCode = 500; res.end(); }
          } else {
            try { res.end(); } catch { /* socket 已关闭 */ }
          }
        }
      });
  };
}

export { forbiddenError, requiredPermissionFor };
