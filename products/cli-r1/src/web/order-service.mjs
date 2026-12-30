/**
 * 订单领域服务衔接层（API 与页面表单共用）：状态动作权限顺序（系统专属 403 → 参与者 403 → 非法迁移 409 →
 * 身份不允许 403）与结构化日志输出；真正的状态变更/事务/审计由 src/data/orders.mjs 完成。
 */
import {
  LOG_EVENTS, ORDER_ACTIONS, ORDER_ACTION_VALUES, actorCanPerform, assertAction,
} from '../shared/index.mjs';
import { applyOrderAction } from '../data/orders.mjs';
import { forbiddenError, requireUser } from './context.mjs';

const SYSTEM_ONLY_ACTIONS = new Set([ORDER_ACTIONS.PAY_SUCCESS, ORDER_ACTIONS.REFUND_CLOSED]);

/** 下单成功后逐单输出 order.created 结构化日志（回放字段：requestId/orderId/orderNo/buyerId/sellerId/totalCents/itemCount/items）。 */
export function logOrderCreated(ctx, result) {
  for (const order of result?.orders ?? []) {
    ctx.logger.info(LOG_EVENTS.ORDER_CREATED, {
      requestId: ctx.requestId,
      orderId: order.id,
      orderNo: order.orderNo,
      buyerId: order.buyerId,
      sellerId: order.sellerId,
      totalCents: order.totalCents,
      itemCount: order.itemCount,
      items: order.items.map((item) => ({
        productId: item.productId, quantity: item.quantity,
        unitPriceCents: item.unitPriceCents, subtotalCents: item.subtotalCents,
      })),
    });
  }
}

/** 执行订单动作并返回更新后的订单视图；失败抛带权限点的 403 或 409 ORDER_INVALID_TRANSITION。 */
export function performOrderAction(ctx, order, { action, reason = null } = {}) {
  const user = requireUser(ctx);
  ctx.orderNo = order.order_no;
  if (typeof action !== 'string' || !ORDER_ACTION_VALUES.includes(action)) {
    assertAction(order.status, action); // 未知动作 → 409 ORDER_INVALID_TRANSITION
  }
  if (SYSTEM_ONLY_ACTIONS.has(action)) {
    throw forbiddenError(ctx, `order:action:${action}`, '该动作仅允许支付/退款系统内部触发', { orderId: order.id });
  }
  let actorRole = null;
  if (user.id === order.buyer_id) actorRole = 'buyer';
  else if (user.id === order.seller_id) actorRole = 'seller';
  else if (user.role === 'admin' && action === ORDER_ACTIONS.CLOSE_AFTER_SALE) actorRole = 'admin';
  if (!actorRole) {
    throw forbiddenError(ctx, 'order:participant', '无权操作该订单', { orderId: order.id });
  }
  const transition = assertAction(order.status, action);
  if (!actorCanPerform(action, actorRole)) {
    throw forbiddenError(ctx, `order:action:${action}`, '当前订单身份无权执行该动作', { orderId: order.id });
  }
  const result = applyOrderAction(ctx.db, {
    orderId: order.id,
    action,
    actorId: user.id,
    actorRole,
    reason: typeof reason === 'string' && reason.trim() ? reason.trim() : null,
    ip: ctx.clientIp,
  });
  const fields = { orderId: order.id, orderNo: order.order_no, actorId: user.id, from: transition.from, to: transition.to };
  if (action === ORDER_ACTIONS.CANCEL) ctx.logger.info(LOG_EVENTS.ORDER_CANCELLED, fields);
  else ctx.logger.info(LOG_EVENTS.ORDER_STATUS_CHANGED, { ...fields, action });
  return result.order;
}
