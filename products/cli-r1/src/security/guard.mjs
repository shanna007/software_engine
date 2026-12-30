/**
 * HTTP 越权守卫与 403 审计（FR-13 / FR-14）。
 *
 * 保证：
 *  - 每个最终返回 403 的请求，在响应发送前向 audit_logs 追加恰好 1 条 action='authz.forbidden' 的记录；
 *  - 审计记录 object_type='endpoint'、object_id='<METHOD> <pathname>'、after_state 含 requiredPermission，
 *    涉及订单时填 order_no，并同步输出 authz.forbidden 结构化日志；
 *  - 通过 ctx.forbiddenAudited 幂等标记，业务层/守卫/统一错误处理重复进入时不会写出第二条审计；
 *  - 403 请求除该审计行外不产生任何业务写入（本模块不修改任何业务表）。
 */
import { AppError, ERROR_CATALOG, ERROR_CODES, isAppError } from '../shared/errors.mjs';
import { sendError } from '../shared/http.mjs';
import { AUDIT_ACTIONS } from '../shared/constants.mjs';
import { LOG_EVENTS } from '../shared/logging.mjs';
import { nowIso } from '../shared/time.mjs';
import { writeAudit } from './audit.mjs';
import { normalizePathname, requiredPermissionFor } from './permissions.mjs';

/** 写入一条 authz.forbidden 审计并输出对应结构化日志；返回审计记录。 */
export function recordForbidden(db, {
  user = null,
  method = 'GET',
  pathname = '/',
  permission = 'resource:access',
  role = null,
  orderNo = null,
  reason = null,
  ip = null,
  logger = null,
} = {}) {
  const verb = String(method || 'GET').toUpperCase();
  const path = normalizePathname(pathname);
  const endpoint = `${verb} ${path}`;
  const actorRole = role ?? user?.role ?? 'anonymous';
  const requiredPermission = permission ?? 'resource:access';
  const entry = writeAudit(db, {
    actorId: user?.id ?? null,
    actorRole,
    action: AUDIT_ACTIONS.AUTHZ_FORBIDDEN,
    objectType: 'endpoint',
    objectId: endpoint,
    orderNo: orderNo ?? null,
    beforeState: null,
    afterState: { requiredPermission },
    reason: reason ?? `forbidden: ${endpoint}`,
    ip,
    createdAt: nowIso(),
  });
  if (logger && typeof logger.warn === 'function') {
    logger.warn(LOG_EVENTS.AUTHZ_FORBIDDEN, {
      actorId: user?.id ?? null,
      role: actorRole,
      method: verb,
      path,
      requiredPermission,
      ...(orderNo ? { orderNo } : {}),
    });
  }
  return entry;
}

/**
 * 统一错误处理：若为 403，先补写唯一一条审计（若尚未写过）再发送错误响应。
 * @param {Record<string, any>} ctx 请求上下文（含 db/logger/user/method/pathname/orderNo/forbiddenAudited）
 */
export function handleRequestError(ctx, error) {
  let finalError = error;
  const isForbidden = isAppError(error)
    && (ERROR_CATALOG[error.code]?.status ?? error.status) === 403;
  if (isForbidden) {
    if (!(error instanceof AppError)) {
      finalError = new AppError(ERROR_CODES.FORBIDDEN, error.message ?? '无权执行该操作', { details: error.details });
    }
    const details = finalError.details && typeof finalError.details === 'object' ? finalError.details : {};
    const permission = details.permission
      ?? requiredPermissionFor(ctx.method, ctx.pathname)
      ?? 'resource:access';
    // 审计中的角色以服务端会话解析出的真实角色为准，错误 details 里的 role 仅作兜底。
    const role = ctx.user?.role ?? details.role ?? 'anonymous';
    if (ctx.orderNo === null || ctx.orderNo === undefined) {
      ctx.orderNo = details.orderNo ?? null;
    }
    if (!ctx.forbiddenAudited) {
      recordForbidden(ctx.db, {
        user: ctx.user ?? null,
        method: ctx.method,
        pathname: ctx.pathname,
        permission,
        role,
        orderNo: ctx.orderNo ?? null,
        reason: details.reason ?? finalError.message ?? null,
        ip: ctx.clientIp ?? ctx.ip ?? null,
        logger: ctx.logger ?? null,
      });
      ctx.forbiddenAudited = true;
    }
    finalError.details = { ...details, permission, role, audit: true };
  }
  if (ctx.res.headersSent) {
    try { ctx.res.end(); } catch { /* socket 已关闭 */ }
    return;
  }
  sendError(ctx.res, finalError);
}

/**
 * 显式拒绝：立即写审计（幂等）并抛出 FORBIDDEN，供守卫/中间件使用。
 * 之后即使进入 handleRequestError 也不会重复写审计。
 */
export function raiseForbidden(ctx, { permission, message, reason, orderNo } = {}) {
  const perm = permission ?? requiredPermissionFor(ctx.method, ctx.pathname) ?? 'resource:access';
  const role = ctx.user?.role ?? 'anonymous';
  if (orderNo && !ctx.orderNo) ctx.orderNo = orderNo;
  if (!ctx.forbiddenAudited) {
    recordForbidden(ctx.db, {
      user: ctx.user ?? null,
      method: ctx.method,
      pathname: ctx.pathname,
      permission: perm,
      role,
      orderNo: ctx.orderNo ?? null,
      reason: reason ?? message ?? null,
      ip: ctx.clientIp ?? ctx.ip ?? null,
      logger: ctx.logger ?? null,
    });
    ctx.forbiddenAudited = true;
  }
  throw new AppError(ERROR_CODES.FORBIDDEN, message ?? '无权执行该操作', {
    details: { permission: perm, role, audit: true },
  });
}
