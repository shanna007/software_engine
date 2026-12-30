/**
 * Web 请求分发器：鉴权解析 → 运营守卫 → 路由匹配 → 请求体解析 → 处理器 → 统一错误处理（含 403 审计）。
 * 仅使用 Node.js 内置模块与共享/领域模块；不承载任何业务状态。
 */
import {
  AppError, ERROR_CODES, DEFAULT_FORM_LIMIT_BYTES, DEFAULT_JSON_LIMIT_BYTES, DEFAULT_UPLOAD_LIMIT_BYTES,
  extractSessionToken, newRequestId, readBody, readRequestUrl,
} from '../shared/index.mjs';
import { toPublicSession, toPublicUserFromRow } from '../auth/repo.mjs';
import { resolveSessionRow } from '../auth/service.mjs';
import { handleRequestError } from '../security/guard.mjs';
import { authorizeAdminRequest, isAdminPath, normalizePathname } from '../security/permissions.mjs';
import { matchRoute } from './router.mjs';
import { parseMultipart } from './multipart.mjs';
import { sessionRequiredError } from './context.mjs';

class BodyParseError extends AppError {}

function clientIpOf(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof first === 'string' && first.trim()) return first.split(',')[0].trim();
  return req.socket?.remoteAddress ?? '';
}

function bodyLimitFor(contentType) {
  const ct = String(contentType ?? '').toLowerCase();
  if (ct.startsWith('multipart/form-data')) return DEFAULT_UPLOAD_LIMIT_BYTES;
  if (ct.includes('application/json')) return DEFAULT_JSON_LIMIT_BYTES;
  return DEFAULT_FORM_LIMIT_BYTES;
}

/** 读取并解析请求体：ctx.rawBody 始终为原始 Buffer；JSON/表单解析结果放 ctx.body；multipart 放 ctx.multipart/ctx.files。 */
async function prepareBody(ctx) {
  if (ctx.method === 'GET' || ctx.method === 'HEAD' || ctx.method === 'OPTIONS') {
    ctx.body = {};
    return;
  }
  const contentType = String(ctx.req.headers['content-type'] ?? '');
  const raw = await readBody(ctx.req, { limitBytes: bodyLimitFor(contentType) });
  ctx.rawBody = raw;
  const ct = contentType.toLowerCase();
  if (ct.startsWith('multipart/form-data')) {
    const parsed = parseMultipart(raw, contentType);
    ctx.multipart = parsed;
    ctx.fields = parsed.fields;
    ctx.files = parsed.files;
    ctx.body = { ...parsed.fields };
    return;
  }
  const text = raw.toString('utf8');
  if (!text.trim()) {
    ctx.body = {};
    return;
  }
  if (ct.includes('application/x-www-form-urlencoded')) {
    ctx.rawText = text;
    ctx.body = Object.fromEntries(new URLSearchParams(text));
    return;
  }
  if (ct.includes('application/json') || (!ct && /^[\[{]/.test(text.trim()))) {
    try {
      const parsed = JSON.parse(text);
      if (parsed === null || typeof parsed !== 'object') throw new Error('not an object');
      ctx.body = parsed;
    } catch {
      ctx.body = undefined;
      ctx.bodyError = new BodyParseError(ERROR_CODES.VALIDATION_ERROR, '请求体必须是合法 JSON');
    }
    return;
  }
  // 其他类型（如 text/plain）：保留 rawBody/rawText，body 留空
  ctx.rawText = text;
  ctx.body = {};
}

/**
 * 构造 Web 请求处理器。
 * @param {{ db: object, config: object, logger: object, routes: object[], startedAt?: number }} deps
 */
export function createRequestHandler({ db, config, logger, routes = [], startedAt = Date.now() }) {
  return (req, res) => {
    const method = String(req.method ?? 'GET').toUpperCase();
    const url = readRequestUrl(req, `http://${req.headers.host ?? 'localhost'}`);
    const pathname = normalizePathname(url.pathname);
    const ctx = {
      req, res, url, method, pathname, query: url.searchParams, params: {}, body: undefined, rawBody: null,
      multipart: null, files: [], fields: {}, bodyError: null, user: null, session: null, authError: null,
      token: null, db, config, logger, startedAt, clientIp: clientIpOf(req), requestId: newRequestId(),
      orderNo: null, requiredPermission: null, forbiddenAudited: false,
    };

    Promise.resolve().then(async () => {
      // 1) 会话解析：成功设置 ctx.user；无效/过期/撤销令牌记录 authError，由受保护路由决定是否抛出
      try {
        if (extractSessionToken(req.headers)) {
          const resolved = resolveSessionRow(db, req.headers);
          ctx.user = toPublicUserFromRow(resolved.userRow, config);
          ctx.session = toPublicSession(resolved.sessionRow);
          ctx.token = resolved.token;
        }
      } catch (error) {
        ctx.authError = error;
      }

      // 2) 运营路径统一守卫（先守卫、再判 404，保证学生访问任意 /api/admin/* 均 403 + 审计）
      if (isAdminPath(pathname)) {
        if (!ctx.user) {
          if (ctx.authError && ctx.authError.code !== ERROR_CODES.AUTH_SESSION_REQUIRED) throw ctx.authError;
          throw sessionRequiredError();
        }
        const { permission } = authorizeAdminRequest(ctx.user, method, pathname);
        ctx.requiredPermission = permission;
      }

      // 3) 路由匹配
      const match = matchRoute(routes, method, pathname);
      if (!match) throw new AppError(ERROR_CODES.NOT_FOUND, '资源不存在');
      if (match.methodNotAllowed) {
        throw new AppError(ERROR_CODES.METHOD_NOT_ALLOWED, '请求方法不被允许', {
          details: { allowed: match.allowed },
        });
      }
      ctx.params = match.params;
      ctx.route = match.route;

      // 4) 请求体
      await prepareBody(ctx);

      // 5) 业务处理器
      await match.route.handler(ctx);
      if (!res.headersSent && !res.writableEnded) {
        throw new AppError(ERROR_CODES.NOT_FOUND, '资源不存在');
      }
    }).catch((error) => {
      try {
        handleRequestError(ctx, error);
      } catch (nested) {
        if (!res.headersSent) {
          try {
            res.statusCode = 500;
            res.end();
          } catch { /* socket closed */ }
        } else {
          try { res.end(); } catch { /* socket closed */ }
        }
      }
      if (!error || error.name !== 'AppError') {
        try {
          logger.error('request.error', {
            requestId: ctx.requestId, method, path: pathname,
            error: error instanceof Error ? { name: error.name, message: error.message } : error,
          });
        } catch { /* logging must not break response */ }
      }
    });
  };
}
