/**
 * 请求上下文辅助函数（API 与页面路由共用）：鉴权要求、站内跳转校验、订单参与者校验。
 */
import { AppError, ERROR_CODES } from '../shared/errors.mjs';

export function sessionRequiredError() {
  return new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', {
    details: { loginUrl: '/profile' },
  });
}

/** 要求已登录；携带无效/过期/已撤销令牌时抛出对应 401 错误，未携带令牌抛出 AUTH_SESSION_REQUIRED。 */
export function requireUser(ctx) {
  if (ctx.user) return ctx.user;
  if (ctx.authError) throw ctx.authError;
  throw sessionRequiredError();
}

/** 要求管理员（/api/admin/* 与 /admin 已由分发器统一守卫，这里做二次兜底）。 */
export function requireAdmin(ctx) {
  const user = requireUser(ctx);
  if (user.role !== 'admin') {
    throw new AppError(ERROR_CODES.FORBIDDEN, '当前角色无权执行该操作', {
      details: { permission: 'admin:console', role: user.role, audit: true },
    });
  }
  return user;
}

/** 仅允许站内相对路径（单个 `/` 开头，且不是 `//` 或 `/\`），否则回退到 fallback。 */
export function safeNext(value, fallback = '/profile') {
  if (typeof value !== 'string') return fallback;
  const next = value.trim();
  if (!next || next.length > 512) return fallback;
  if (!/^\/(?!\/)/.test(next) || next.startsWith('/\\')) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(next)) return fallback;
  return next;
}

/** 资源级 403：details 固定带 permission/role/audit，由统一错误处理写唯一一条 authz.forbidden 审计。 */
export function forbiddenError(ctx, permission, message = '无权执行该操作', extra = {}) {
  return new AppError(ERROR_CODES.FORBIDDEN, message, {
    details: { permission, role: ctx.user?.role ?? null, audit: true, ...extra },
  });
}

/** 订单参与者校验（买家/卖家；默认 admin 也拒绝，如订单消息）；失败抛 403（details.audit=true）。 */
export function assertParticipant(ctx, order, { allowAdmin = false } = {}) {
  const user = requireUser(ctx);
  ctx.orderNo = order.order_no;
  if (user.id === order.buyer_id) return 'buyer';
  if (user.id === order.seller_id) return 'seller';
  if (allowAdmin && user.role === 'admin') return 'admin';
  throw forbiddenError(ctx, 'order:participant', '无权访问该订单资源', { orderId: order.id });
}

/** 取请求体（JSON/表单对象）；解析失败抛出 400 VALIDATION_ERROR。 */
export function bodyOf(ctx) {
  if (ctx.bodyError) throw ctx.bodyError;
  if (ctx.body === undefined || ctx.body === null) return {};
  return ctx.body;
}

/** 统一错误响应：把 AppError/未知异常转成 { code, message, details } 结构（页面错误渲染用）。 */
export function describeError(error) {
  if (error && typeof error === 'object' && error.name === 'AppError' && typeof error.code === 'string') {
    return { status: Number.isInteger(error.status) ? error.status : 500, code: error.code, message: error.message };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: '服务器内部错误' };
}
