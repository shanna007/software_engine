/**
 * 浏览器表单动作统一包装：成功 303 跳转；401 引导重新登录；403 交统一错误处理（写 authz.forbidden 审计）；
 * 其余错误按 AppError.status 重渲染错误页（不吞掉真实失败）。
 */
import { AppError, ERROR_CODES, escapeHtml, redirect, sendHtml } from '../shared/index.mjs';
import { layout } from './pages/layout.mjs';

export const LOGIN_COOKIE = 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';

export function truthy(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

export function runAction(ctx, { success, back = '/products', loginNext, fn }) {
  try {
    const location = fn();
    redirect(ctx.res, typeof success === 'function' ? success(location) : success, 303);
  } catch (error) {
    if (error instanceof AppError && error.status === 401) {
      redirect(ctx.res, `/profile?next=${encodeURIComponent(loginNext ?? back)}`, 303, { 'set-cookie': LOGIN_COOKIE });
      return;
    }
    if (error instanceof AppError && error.status === 403) throw error;
    const status = error instanceof AppError ? error.status : 500;
    const code = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL_ERROR;
    const message = error instanceof AppError ? error.message : '服务器内部错误';
    if (!(error instanceof AppError)) {
      ctx.logger.error('page.action.error', { requestId: ctx.requestId, path: ctx.pathname, error: String(error?.message ?? error) });
    }
    const html = layout({
      title: '操作失败', user: ctx.user, error: message,
      body: `<div class="card"><p>错误码：${escapeHtml(code)}</p><p><a href="${escapeHtml(back)}">返回重试</a></p></div>`,
    });
    sendHtml(ctx.res, status, html);
  }
}
