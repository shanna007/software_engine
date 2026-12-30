/** 浏览器表单动作路由（POST）：调用与 JSON API 相同的领域服务，成功后 303 回对应页面。 */
import {
  AppError, ERROR_CODES, LOG_EVENTS, escapeHtml, redirect, sendHtml,
  clearSessionCookie, serializeSessionCookie,
} from '../../shared/index.mjs';
import { login, logoutSession } from '../../auth/service.mjs';
import { clear as clearCart, removeItem, updateItemQuantity, upsertItem } from '../../data/cart.mjs';
import { createOrders } from '../../data/checkout.mjs';
import { findByIdOrNo } from '../../data/orders.mjs';
import { createMessage } from '../../data/messages.mjs';
import { createReview } from '../../data/reviews.mjs';
import { createRefund } from '../../data/refunds.mjs';
import { createComplaint } from '../../data/complaints.mjs';
import { payOrderSandbox } from '../../data/payments.mjs';
import {
  assertParticipant, bodyOf, forbiddenError, requireUser, safeNext,
} from '../context.mjs';
import { logOrderCreated, performOrderAction } from '../order-service.mjs';
import { publishProduct } from '../products-service.mjs';
import { renderLoginPage } from '../pages/profile.mjs';
import { runAction, truthy } from '../form-action.mjs';

function orderOr404(ctx, key) {
  const order = findByIdOrNo(ctx.db, key);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key } });
  ctx.orderNo = order.order_no;
  return order;
}

export const routes = [
  {
    method: 'POST',
    path: '/auth/login',
    handler(ctx) {
      const next = safeNext(ctx.body?.next, '/profile');
      const body = bodyOf(ctx);
      try {
        const result = login(ctx.db, ctx.config, body, {
          ip: ctx.clientIp, userAgent: ctx.req.headers['user-agent'] ?? null, logger: ctx.logger,
        });
        const cookie = serializeSessionCookie(result.token, { maxAgeSeconds: Math.floor(ctx.config.sessionTtlMs / 1000) });
        redirect(ctx.res, next, 303, { 'set-cookie': cookie });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        const html = renderLoginPage({
          next, error: error.message,
          values: { studentId: typeof body.studentId === 'string' ? body.studentId : '', name: typeof body.name === 'string' ? body.name : '' },
        });
        sendHtml(ctx.res, error.status, html);
      }
    },
  },
  {
    method: 'POST',
    path: '/auth/logout',
    handler(ctx) {
      if (ctx.user) {
        try { logoutSession(ctx.db, ctx.req.headers, { ip: ctx.clientIp, logger: ctx.logger }); } catch { /* 会话已失效 */ }
      }
      redirect(ctx.res, '/profile', 303, { 'set-cookie': clearSessionCookie() });
    },
  },
  {
    method: 'POST',
    path: '/cart/items',
    handler(ctx) {
      runAction(ctx, {
        back: '/cart', loginNext: '/cart', success: '/cart',
        fn: () => {
          const user = requireUser(ctx);
          const body = bodyOf(ctx);
          return upsertItem(ctx.db, { userId: user.id, productId: body.productId, quantity: body.quantity });
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/cart/items/:productId/update',
    handler(ctx) {
      runAction(ctx, {
        back: '/cart', loginNext: '/cart', success: '/cart',
        fn: () => {
          const user = requireUser(ctx);
          return updateItemQuantity(ctx.db, { userId: user.id, productId: ctx.params.productId, quantity: bodyOf(ctx).quantity });
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/cart/items/:productId/remove',
    handler(ctx) {
      runAction(ctx, {
        back: '/cart', loginNext: '/cart', success: '/cart',
        fn: () => {
          const user = requireUser(ctx);
          removeItem(ctx.db, user.id, ctx.params.productId);
          return { ok: true };
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/cart/clear',
    handler(ctx) {
      runAction(ctx, {
        back: '/cart', loginNext: '/cart', success: '/cart',
        fn: () => {
          const user = requireUser(ctx);
          clearCart(ctx.db, user.id);
          return { ok: true };
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/orders',
    handler(ctx) {
      runAction(ctx, {
        back: '/cart', loginNext: '/orders', success: '/orders',
        fn: () => {
          const user = requireUser(ctx);
          const body = bodyOf(ctx);
          const items = body.productId ? [{ productId: body.productId, quantity: body.quantity ?? 1 }] : undefined;
          const result = createOrders(ctx.db, {
            buyerId: user.id, items, fulfillment: body.fulfillment, requestId: ctx.requestId, ip: ctx.clientIp,
            clearCart: body.productId ? false : true,
          });
          logOrderCreated(ctx, result);
          return result;
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/orders/:id/pay',
    handler(ctx) {
      runAction(ctx, {
        back: '/orders', loginNext: '/orders', success: '/orders',
        fn: () => {
          const user = requireUser(ctx);
          const order = orderOr404(ctx, ctx.params.id);
          if (user.id !== order.buyer_id) throw forbiddenError(ctx, 'order.buyer', '仅买家可支付该订单', { orderId: order.id });
          const outcome = payOrderSandbox(ctx.db, {
            orderId: order.id, buyerId: user.id, secret: ctx.config.paymentWebhookSecret, ip: ctx.clientIp,
          });
          ctx.logger.info(LOG_EVENTS.PAYMENT_CALLBACK_APPLIED, {
            orderNo: outcome.orderNo, providerTransactionId: outcome.providerTransactionId,
            amountCents: outcome.amountCents, from: 'pending_payment', to: 'paid',
          });
          return outcome;
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/orders/:id/actions',
    handler(ctx) {
      runAction(ctx, {
        back: '/orders', loginNext: '/orders', success: '/orders',
        fn: () => {
          const body = bodyOf(ctx);
          const order = orderOr404(ctx, ctx.params.id);
          return performOrderAction(ctx, order, { action: body.action, reason: body.reason });
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/orders/:id/refunds',
    handler(ctx) {
      runAction(ctx, {
        back: '/orders', loginNext: '/orders', success: '/orders',
        fn: () => {
          const user = requireUser(ctx);
          const body = bodyOf(ctx);
          const order = orderOr404(ctx, ctx.params.id);
          if (user.id !== order.buyer_id) throw forbiddenError(ctx, 'order.buyer', '仅买家可申请退款', { orderId: order.id });
          const result = createRefund(ctx.db, {
            orderId: order.id, requestedBy: user.id, reason: body.reason,
            simulateFailure: truthy(body.simulateFailure), ip: ctx.clientIp,
          });
          if (result.events?.requested) ctx.logger.info(LOG_EVENTS.REFUND_REQUESTED, result.events.requested);
          if (result.events?.succeeded) ctx.logger.info(LOG_EVENTS.REFUND_SUCCEEDED, result.events.succeeded);
          if (result.events?.failed) ctx.logger.error(LOG_EVENTS.REFUND_FAILED, result.events.failed);
          return result;
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/orders/:id/messages',
    handler(ctx) {
      runAction(ctx, {
        back: '/orders', loginNext: '/orders', success: '/orders',
        fn: () => {
          const user = requireUser(ctx);
          const body = bodyOf(ctx);
          const order = orderOr404(ctx, ctx.params.id);
          assertParticipant(ctx, order);
          return createMessage(ctx.db, { orderId: order.id, senderId: user.id, body: body.body });
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/orders/:id/reviews',
    handler(ctx) {
      runAction(ctx, {
        back: '/orders', loginNext: '/orders', success: '/orders',
        fn: () => {
          const user = requireUser(ctx);
          const body = bodyOf(ctx);
          const order = orderOr404(ctx, ctx.params.id);
          assertParticipant(ctx, order);
          return createReview(ctx.db, { orderId: order.id, reviewerId: user.id, rating: body.rating, comment: body.comment });
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/complaints',
    handler(ctx) {
      runAction(ctx, {
        back: '/profile', loginNext: '/profile', success: '/profile',
        fn: () => {
          const user = requireUser(ctx);
          const body = bodyOf(ctx);
          return createComplaint(ctx.db, {
            complainantId: user.id, targetType: body.targetType, productId: body.productId, sellerId: body.sellerId,
            orderId: body.orderId, reason: body.reason, complaintSlaMs: ctx.config.complaintSlaMs,
            actorRole: user.role, ip: ctx.clientIp,
          });
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/products',
    handler(ctx) {
      runAction(ctx, {
        back: '/profile', loginNext: '/profile', success: '/profile',
        fn: () => publishProduct(ctx),
      });
    },
  },
];

export default { routes };
