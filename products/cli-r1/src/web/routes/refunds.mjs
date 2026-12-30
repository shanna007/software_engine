/** 退款与补偿 API 路由（FR-07）：买家申请退款（成功 200 / 沙箱失败 202 入补偿队列）与管理员重试补偿。 */
import { AppError, ERROR_CODES, LOG_EVENTS, sendJson } from '../../shared/index.mjs';
import { findByIdOrNo } from '../../data/orders.mjs';
import { createRefund, listCompensations, retryCompensation } from '../../data/refunds.mjs';
import { bodyOf, forbiddenError, requireAdmin, requireUser } from '../context.mjs';

function truthy(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

export const routes = [
  {
    method: 'POST',
    path: '/api/orders/:id/refunds',
    handler(ctx) {
      const user = requireUser(ctx);
      const body = bodyOf(ctx);
      const order = findByIdOrNo(ctx.db, ctx.params.id);
      if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: ctx.params.id } });
      ctx.orderNo = order.order_no;
      if (user.id !== order.buyer_id) {
        throw forbiddenError(ctx, 'order.buyer', '仅买家可申请退款', { orderId: order.id });
      }
      const result = createRefund(ctx.db, {
        orderId: order.id, requestedBy: user.id, reason: body.reason,
        simulateFailure: truthy(body.simulateFailure), ip: ctx.clientIp,
      });
      if (result.events?.requested) ctx.logger.info(LOG_EVENTS.REFUND_REQUESTED, result.events.requested);
      if (result.status === 'succeeded') {
        if (result.events?.succeeded) ctx.logger.info(LOG_EVENTS.REFUND_SUCCEEDED, result.events.succeeded);
        sendJson(ctx.res, 200, { refund: result.refund, order: result.order });
        return;
      }
      if (result.events?.failed) ctx.logger.error(LOG_EVENTS.REFUND_FAILED, result.events.failed);
      if (result.events?.failed) {
        ctx.logger.error(LOG_EVENTS.REFUND_COMPENSATION_ENQUEUED, {
          ...result.events.failed, compensationId: result.compensation?.id ?? result.events.failed.compensationId,
        });
      }
      sendJson(ctx.res, 202, { refund: result.refund, compensation: result.compensation, order: result.order });
    },
  },
  {
    method: 'GET',
    path: '/api/admin/compensations',
    handler(ctx) {
      requireAdmin(ctx);
      const status = ctx.query.get('status') ?? undefined;
      sendJson(ctx.res, 200, { compensations: listCompensations(ctx.db, { status }) });
    },
  },
  {
    method: 'POST',
    path: '/api/admin/compensations/:id/retry',
    handler(ctx) {
      const user = requireAdmin(ctx);
      const result = retryCompensation(ctx.db, {
        compensationId: ctx.params.id, adminId: user.id, ip: ctx.clientIp,
      });
      if (result.events) ctx.logger.info(LOG_EVENTS.REFUND_COMPENSATED, result.events);
      sendJson(ctx.res, 200, { compensation: result.compensation, refund: result.refund, order: result.order });
    },
  },
];

export default { routes };
