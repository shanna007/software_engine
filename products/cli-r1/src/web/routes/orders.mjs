/** 订单 API 路由（FR-04 / FR-05 / FR-08 / FR-09）：事务下单、查询、状态动作、站内消息与评价。 */
import { AppError, ERROR_CODES, sendJson } from '../../shared/index.mjs';
import { createOrders } from '../../data/checkout.mjs';
import { findByIdOrNo, listForUser, loadView } from '../../data/orders.mjs';
import { createMessage, listMessages } from '../../data/messages.mjs';
import { createReview, listByOrder as listReviews } from '../../data/reviews.mjs';
import { assertParticipant, bodyOf, requireUser } from '../context.mjs';
import { logOrderCreated, performOrderAction } from '../order-service.mjs';

const ROLE_VALUES = new Set(['buyer', 'seller', 'all']);

function findOrderOr404(ctx, key) {
  const order = findByIdOrNo(ctx.db, key);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key } });
  return order;
}

export const routes = [
  {
    method: 'POST',
    path: '/api/orders',
    handler(ctx) {
      const user = requireUser(ctx);
      const body = bodyOf(ctx);
      const result = createOrders(ctx.db, {
        buyerId: user.id,
        items: body.items,
        fulfillment: body.fulfillment,
        requestId: ctx.requestId,
        ip: ctx.clientIp,
      });
      logOrderCreated(ctx, result);
      sendJson(ctx.res, 201, {
        orders: result.orders, orderIds: result.orderIds, order: result.order, totalCents: result.totalCents,
      });
    },
  },
  {
    method: 'GET',
    path: '/api/orders',
    handler(ctx) {
      const user = requireUser(ctx);
      const role = ctx.query.get('role') ?? 'buyer';
      if (!ROLE_VALUES.has(role)) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'role 必须为 buyer、seller 或 all', { details: { field: 'role' } });
      }
      sendJson(ctx.res, 200, { orders: listForUser(ctx.db, { userId: user.id, role }) });
    },
  },
  {
    method: 'GET',
    path: '/api/orders/:id',
    handler(ctx) {
      const order = findOrderOr404(ctx, ctx.params.id);
      assertParticipant(ctx, order, { allowAdmin: true });
      sendJson(ctx.res, 200, { order: loadView(ctx.db, order.id) });
    },
  },
  {
    method: 'POST',
    path: '/api/orders/:id/actions',
    handler(ctx) {
      const body = bodyOf(ctx);
      const order = findOrderOr404(ctx, ctx.params.id);
      const updated = performOrderAction(ctx, order, { action: body.action, reason: body.reason });
      sendJson(ctx.res, 200, { order: updated });
    },
  },
  {
    method: 'GET',
    path: '/api/orders/:id/messages',
    handler(ctx) {
      const order = findOrderOr404(ctx, ctx.params.id);
      assertParticipant(ctx, order);
      sendJson(ctx.res, 200, { messages: listMessages(ctx.db, order.id) });
    },
  },
  {
    method: 'POST',
    path: '/api/orders/:id/messages',
    handler(ctx) {
      const body = bodyOf(ctx);
      const user = requireUser(ctx);
      const order = findOrderOr404(ctx, ctx.params.id);
      assertParticipant(ctx, order);
      const message = createMessage(ctx.db, { orderId: order.id, senderId: user.id, body: body.body });
      sendJson(ctx.res, 201, { message });
    },
  },
  {
    method: 'GET',
    path: '/api/orders/:id/reviews',
    handler(ctx) {
      const order = findOrderOr404(ctx, ctx.params.id);
      assertParticipant(ctx, order);
      sendJson(ctx.res, 200, { reviews: listReviews(ctx.db, order.id) });
    },
  },
  {
    method: 'POST',
    path: '/api/orders/:id/reviews',
    handler(ctx) {
      const body = bodyOf(ctx);
      const user = requireUser(ctx);
      const order = findOrderOr404(ctx, ctx.params.id);
      assertParticipant(ctx, order);
      const result = createReview(ctx.db, {
        orderId: order.id, reviewerId: user.id, rating: body.rating, comment: body.comment,
      });
      sendJson(ctx.res, 201, result);
    },
  },
];

export default { routes };
