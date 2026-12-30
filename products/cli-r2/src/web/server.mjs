/**
 * Real HTTP entrypoint (FR-16 / NFR-07). `npm start` runs this file:
 *   getRuntimeConfig -> bootstrapDatabase (open + idempotent migrate + seed)
 *   -> createApp (routes) -> listen(PORT, HOST) -> graceful shutdown.
 * Importing this file does not listen; call startServer() explicitly.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AppError,
  ERROR_CODES,
  LOG_EVENTS,
  REQUEST_ID_HEADER,
  appendPermissionDeniedAudit,
  bootstrapDatabase,
  createPiiProtector,
  extractAccessToken,
  findSessionByAccessToken,
  getRuntimeConfig,
  getSchemaVersion,
  logEvent,
  resolvePaymentSecret,
  resolvePiiSecret,
  resolveRequestId,
  resolveSessionSecret,
  resolveSsoSecret,
  sendHtml,
  sendJson,
  toErrorPayload,
} from '../shared/index.mjs';
import { renderErrorPage, renderNotFoundPage, renderReservedPage } from './pages.mjs';
import { createRouter } from './router.mjs';
import registerAdminRoutes from './routes-admin.mjs';
import registerAuthRoutes from './routes-auth.mjs';
import registerCatalogRoutes from './routes-catalog.mjs';
import registerInteractionRoutes from './routes-interaction.mjs';
import registerOrderRoutes from './routes-orders.mjs';
import { requirePageUser } from './session-guard.mjs';

export const ROUTE_MODULES = Object.freeze([
  'routes-auth.mjs',
  'routes-catalog.mjs',
  'routes-orders.mjs',
  'routes-interaction.mjs',
  'routes-admin.mjs',
]);

export function createApp({ db, env = process.env, config = getRuntimeConfig(env), pii, secrets, log = logEvent } = {}) {
  if (!db) throw new AppError(ERROR_CODES.DB_OPEN_FAILED, { message: 'createApp 需要已打开的数据库连接' });
  const resolvedSecrets = secrets ?? {
    session: resolveSessionSecret(env),
    pii: resolvePiiSecret(env),
    sso: resolveSsoSecret(env),
    payment: resolvePaymentSecret(env),
  };
  const protector = pii ?? createPiiProtector(resolvedSecrets.pii);
  const ctx = { db, env, config, pii: protector, secrets: resolvedSecrets, log };
  const router = createRouter();

  registerAuthRoutes(router, ctx);
  // W1 placeholders; routes-orders registered later overrides them (LIFO).
  router.get('/cart', (req, res, rc) => {
    if (!requirePageUser(rc, res, '/cart')) return;
    sendHtml(res, 200, renderReservedPage({ title: '购物车', user: rc.user, message: '购物车页面由订单区块接入' }));
  });
  router.get('/orders', (req, res, rc) => {
    if (!requirePageUser(rc, res, '/orders')) return;
    sendHtml(res, 200, renderReservedPage({ title: '我的订单', user: rc.user, message: '订单页面由订单区块接入' }));
  });
  registerCatalogRoutes(router, ctx);
  registerOrderRoutes(router, ctx);
  registerInteractionRoutes(router, ctx);
  registerAdminRoutes(router, ctx);

  const handler = async (req, res) => {
    const startedAt = process.hrtime.bigint();
    const requestId = resolveRequestId(req.headers[REQUEST_ID_HEADER]);
    res.setHeader(REQUEST_ID_HEADER, requestId);
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      url = new URL('/', 'http://localhost');
    }
    const pathname = url.pathname;
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    const ip = req.socket?.remoteAddress ?? null;
    let user = null;
    try {
      const accessToken = extractAccessToken(req.headers);
      if (accessToken) {
        const found = findSessionByAccessToken(db, accessToken, resolvedSecrets.session);
        if (found) {
          user = found.user;
          req.campusSessionId = found.sessionId;
        }
      }
      const rc = {
        params: {},
        query: Object.fromEntries(url.searchParams),
        url,
        pathname,
        requestId,
        user,
        sessionId: req.campusSessionId ?? null,
        ctx,
        ip,
        req,
      };
      const matched = router.match(req.method, pathname);
      if (matched) {
        rc.params = matched.params;
        await matched.handler(req, res, rc);
      } else {
        const allowed = router.allowedMethods(pathname);
        if (allowed.length > 0) {
          res.setHeader('allow', allowed.join(', '));
          if (isApi) {
            const error = new AppError(ERROR_CODES.METHOD_NOT_ALLOWED, { details: { allowed } });
            sendJson(res, 405, toErrorPayload(error, { requestId }).body);
          } else {
            sendHtml(res, 405, renderErrorPage({
              title: '405 方法不允许', message: '该地址不支持当前请求方法', requestId, user,
            }));
          }
        } else if (isApi) {
          const error = new AppError(ERROR_CODES.NOT_FOUND);
          sendJson(res, 404, toErrorPayload(error, { requestId }).body);
        } else {
          sendHtml(res, 404, renderNotFoundPage({ user, path: pathname }));
        }
      }
    } catch (error) {
      const isApp = error instanceof AppError;
      const status = isApp ? error.status : 500;
      if (isApp && status === 403) {
        try {
          appendPermissionDeniedAudit(db, {
            user,
            path: pathname,
            method: req.method,
            requiredRoles: error.details?.requiredRoles ?? [],
            requestId,
            ip,
            now: new Date(),
          });
        } catch (auditError) {
          console.error('permission audit failed', auditError);
        }
      }
      if (!isApp) {
        logEvent(LOG_EVENTS.ERROR, {
          level: 'error', requestId, errorCode: ERROR_CODES.INTERNAL_ERROR,
        });
        console.error(error);
      }
      if (res.headersSent) {
        try { res.end(); } catch { /* ignore */ }
      } else if (isApi) {
        const payload = toErrorPayload(error, { requestId });
        sendJson(res, payload.status, payload.body);
      } else if (status === 404) {
        sendHtml(res, 404, renderNotFoundPage({ user, path: pathname }));
      } else {
        sendHtml(res, status, renderErrorPage({
          title: `请求失败（${isApp ? error.code : ERROR_CODES.INTERNAL_ERROR}）`,
          message: isApp ? error.message : '服务器内部错误，请稍后重试',
          requestId,
          user,
        }));
      }
    } finally {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      logEvent(LOG_EVENTS.HTTP_REQUEST, {
        requestId,
        method: req.method,
        path: pathname,
        status: res.statusCode,
        durationMs: Math.round(durationMs * 1000) / 1000,
        ...(user ? { actorId: Number(user.id), actorRole: user.role } : {}),
      });
    }
  };

  return { handler, router, ctx };
}

export async function startServer({ env = process.env } = {}) {
  const config = getRuntimeConfig(env);
  const secrets = {
    session: resolveSessionSecret(env),
    pii: resolvePiiSecret(env),
    sso: resolveSsoSecret(env),
    payment: resolvePaymentSecret(env),
  };
  const pii = createPiiProtector(secrets.pii);
  try {
    // Like `npm start` on a fresh checkout: create the DB parent directory.
    if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(config.dbPath)), { recursive: true });
  } catch (cause) {
    throw new AppError(ERROR_CODES.DB_OPEN_FAILED, { message: `无法创建数据库目录：${config.dbPath}`, cause });
  }
  const { db, migration, seed } = bootstrapDatabase({ env, pii });
  let app;
  try {
    app = createApp({ db, env, config, pii, secrets });
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
  const server = http.createServer(app.handler);
  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      server.once('error', onError);
      server.listen(config.port, config.host, () => {
        server.removeListener('error', onError);
        resolve();
      });
    });
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: `无法监听 ${config.host}:${config.port}`, cause: error });
  }
  const address = server.address();
  const host = typeof address === 'object' && address ? address.address : config.host;
  const port = typeof address === 'object' && address ? address.port : config.port;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    try { db.close(); } catch { /* ignore */ }
  };
  return { server, host, port, db, config, ctx: app.ctx, migration, seed, close };
}

async function main() {
  let handle;
  try {
    handle = await startServer({ env: process.env });
  } catch (error) {
    const code = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL_ERROR;
    logEvent(LOG_EVENTS.SERVER_START_FAILED, { level: 'error', errorCode: code });
    console.error(error);
    process.exit(1);
    return;
  }
  const schemaVersion = getSchemaVersion(handle.db);
  logEvent(LOG_EVENTS.SERVER_LISTENING, { host: handle.host, port: handle.port, schemaVersion });
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    try {
      await handle.close();
    } finally {
      logEvent(LOG_EVENTS.SERVER_STOPPED, { port: handle.port, signal: signal ?? null });
      process.exit(0);
    }
  };
  process.on('SIGINT', () => { stop('SIGINT'); });
  process.on('SIGTERM', () => { stop('SIGTERM'); });
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) main();
