/**
 * W1/W2 auth + health routes: campus login pages/API, token refresh, logout,
 * /healthz and /readyz. Pages never expose passwords or raw student ids.
 */
import {
  AppError,
  ERROR_CODES,
  LATEST_SCHEMA_VERSION,
  LIMITS,
  buildAuthCookies,
  buildClearAuthCookies,
  extractRefreshToken,
  getSchemaVersion,
  ok,
  publicUser,
  readFormBody,
  readJsonBody,
  redirect,
  sendHtml,
  sendJson,
} from '../shared/index.mjs';
import {
  loginWithCampusIdentity,
  logoutSession,
  refreshSession,
} from '../services/auth-service.mjs';
import { renderHomePage, renderProfilePage } from './pages.mjs';
import { requireApiUser, safeNextPath } from './session-guard.mjs';

function sessionCookies(ctx, session) {
  return {
    'set-cookie': buildAuthCookies({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      secure: ctx.config.cookieSecure,
    }),
  };
}

export default function register(router, ctx) {
  router.get('/healthz', (req, res) => {
    sendJson(res, 200, { ok: true, status: 'ok' });
  });

  router.get('/readyz', (req, res) => {
    try {
      ctx.db.prepare('SELECT 1 AS ok').get();
      const schemaVersion = getSchemaVersion(ctx.db);
      if (schemaVersion >= LATEST_SCHEMA_VERSION) {
        sendJson(res, 200, { ok: true, status: 'ready', schemaVersion });
      } else {
        sendJson(res, 503, { ok: false, status: 'not_ready', schemaVersion });
      }
    } catch {
      sendJson(res, 503, { ok: false, status: 'not_ready', schemaVersion: 0 });
    }
  });

  router.get('/', (req, res, rc) => {
    sendHtml(res, 200, renderHomePage({ user: rc.user }));
  });

  router.get('/profile', (req, res, rc) => {
    const notice = typeof rc.query.notice === 'string' ? rc.query.notice : null;
    const next = safeNextPath(rc.query.next, '/profile');
    sendHtml(res, 200, renderProfilePage({ user: rc.user, next, notice }));
  });

  router.post('/auth/login', async (req, res, rc) => {
    let form = {};
    try {
      form = await readFormBody(req, { maxBytes: LIMITS.FORM_BODY_MAX_BYTES });
      const result = loginWithCampusIdentity(ctx.db, {
        env: ctx.env,
        input: { studentId: form.studentId, name: form.name, ssoTicket: form.ssoTicket },
        requestId: rc.requestId,
        ip: rc.ip,
      });
      redirect(res, safeNextPath(form.next, '/profile'), 303, sessionCookies(ctx, result.session));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const next = safeNextPath(form.next, '/profile');
      // Never echo the submitted student id back into HTML.
      const html = renderProfilePage({
        user: null,
        next,
        notice: form.notice ?? null,
        error: error.message,
        form: {},
      });
      sendHtml(res, error.status, html);
    }
  });

  router.post('/auth/logout', async (req, res, rc) => {
    logoutSession(ctx.db, { env: ctx.env, headers: req.headers, requestId: rc.requestId, ip: rc.ip });
    redirect(res, '/profile', 303, {
      'set-cookie': buildClearAuthCookies({ secure: ctx.config.cookieSecure }),
    });
  });

  const apiLogin = async (req, res, rc) => {
    const body = await readJsonBody(req, { maxBytes: LIMITS.JSON_BODY_MAX_BYTES });
    const result = loginWithCampusIdentity(ctx.db, {
      env: ctx.env,
      input: { studentId: body?.studentId, name: body?.name, ssoTicket: body?.ssoTicket },
      requestId: rc.requestId,
      ip: rc.ip,
    });
    sendJson(
      res,
      200,
      ok({
        user: result.publicUser,
        created: result.created,
        accessExpiresAt: result.session.accessExpiresAt,
        refreshExpiresAt: result.session.refreshExpiresAt,
      }),
      sessionCookies(ctx, result.session),
    );
  };
  router.post('/api/auth/login', apiLogin);
  router.post('/api/login', apiLogin);

  router.post('/api/auth/refresh', async (req, res, rc) => {
    const refreshToken = extractRefreshToken(req.headers);
    const result = refreshSession(ctx.db, { env: ctx.env, refreshToken, requestId: rc.requestId, ip: rc.ip });
    sendJson(
      res,
      200,
      ok({
        user: result.publicUser,
        accessExpiresAt: result.session.accessExpiresAt,
        refreshExpiresAt: result.session.refreshExpiresAt,
      }),
      sessionCookies(ctx, result.session),
    );
  });

  router.post('/api/auth/logout', async (req, res, rc) => {
    const result = logoutSession(ctx.db, { env: ctx.env, headers: req.headers, requestId: rc.requestId, ip: rc.ip });
    sendJson(res, 200, ok({ revoked: result.revoked }), {
      'set-cookie': buildClearAuthCookies({ secure: ctx.config.cookieSecure }),
    });
  });

  router.get('/api/auth/me', (req, res, rc) => {
    const user = requireApiUser(rc);
    sendJson(res, 200, ok({ user: publicUser(user) }));
  });
}

export { ERROR_CODES };
