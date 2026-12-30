/** 认证 API 路由：校园统一身份认证登录、会话刷新/撤销（均落 SQLite sessions 表）。 */
import { sendJson } from '../../shared/http.mjs';
import { clearSessionCookie, serializeSessionCookie } from '../../shared/session.mjs';
import { login, logoutSession, refreshSession } from '../../auth/service.mjs';
import { bodyOf, requireUser } from '../context.mjs';

function cookieFor(ctx, token) {
  return serializeSessionCookie(token, { maxAgeSeconds: Math.floor(ctx.config.sessionTtlMs / 1000) });
}

export const routes = [
  {
    method: 'POST',
    path: '/api/auth/login',
    handler(ctx) {
      const body = bodyOf(ctx);
      const result = login(ctx.db, ctx.config, body, {
        ip: ctx.clientIp,
        userAgent: ctx.req.headers['user-agent'] ?? null,
        logger: ctx.logger,
      });
      sendJson(ctx.res, 200, result, { 'set-cookie': cookieFor(ctx, result.token) });
    },
  },
  {
    method: 'POST',
    path: '/api/auth/refresh',
    handler(ctx) {
      const result = refreshSession(ctx.db, ctx.config, ctx.req.headers, {
        ip: ctx.clientIp,
        userAgent: ctx.req.headers['user-agent'] ?? null,
        logger: ctx.logger,
      });
      sendJson(ctx.res, 200, result, { 'set-cookie': cookieFor(ctx, result.token) });
    },
  },
  {
    method: 'POST',
    path: '/api/auth/logout',
    handler(ctx) {
      logoutSession(ctx.db, ctx.req.headers, { ip: ctx.clientIp, logger: ctx.logger });
      sendJson(ctx.res, 200, { ok: true }, { 'set-cookie': clearSessionCookie() });
    },
  },
  {
    method: 'GET',
    path: '/api/auth/me',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, { user });
    },
  },
];

export default { routes };
