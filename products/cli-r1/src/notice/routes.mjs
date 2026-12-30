/**
 * 站内消息与通知 HTTP 路由（FR-08）：与 src/web/router.mjs 的 { method, path, handler } 契约一致。
 *
 * - GET  /api/orders/:id/messages → 200 { messages }（仅订单买家/卖家；admin 也 403 且审计）
 * - POST /api/orders/:id/messages { body } → 201 { message }（先鉴权后解析请求体；消息体 1–1000 字）
 * - GET  /api/notifications?limit= → 200 { items, total, unreadMessages, messageThreads, limit }
 *
 * 未登录 401；订单不存在 404；越权 403（details.permission='order:participant'、details.audit=true，
 * 由 src/security/guard.mjs 的统一错误处理写唯一一条 authz.forbidden 审计并按 ctx.orderNo 关联订单号）。
 */
import { sendJson } from '../shared/http.mjs';
import { bodyOf, requireUser } from '../web/context.mjs';
import { NOTICE_PERMISSION, assertOrderAccess } from './policy.mjs';
import {
  findOrderOrThrow, getNotificationFeed, listOrderMessages, sendOrderMessage,
} from './service.mjs';

/** 登录 + 订单参与者校验：先设置 ctx.orderNo，保证 403 审计能关联订单号。 */
function authorizeParticipant(ctx) {
  const user = requireUser(ctx);
  const order = findOrderOrThrow(ctx.db, ctx.params?.id);
  ctx.orderNo = order.order_no;
  assertOrderAccess(order, user);
  return { user, order };
}

/** 发送成功后的结构化日志：日志失败不得把已提交的消息响应变成 500（不记录消息正文）。 */
function logMessageSent(ctx, order, message, user) {
  try {
    if (ctx.logger && typeof ctx.logger.info === 'function') {
      ctx.logger.info('order.message.sent', {
        requestId: ctx.requestId,
        orderId: order.id,
        orderNo: order.order_no,
        messageId: message.id,
        senderId: user.id,
        senderRole: message.senderRole,
        permission: NOTICE_PERMISSION,
      });
    }
  } catch { /* logging must not break response */ }
}

/** 解析通知条数上限参数；ctx.query 缺失时交给策略层回退默认值。 */
function limitParam(ctx) {
  const query = ctx.query;
  if (!query) return undefined;
  if (typeof query.get === 'function') return query.get('limit') ?? undefined;
  if (typeof query === 'object') return query.limit;
  return undefined;
}

export const routes = [
  {
    method: 'GET',
    path: '/api/orders/:id/messages',
    handler(ctx) {
      const { user, order } = authorizeParticipant(ctx);
      const messages = listOrderMessages(ctx.db, { orderId: order.id, userId: user.id });
      sendJson(ctx.res, 200, { messages });
    },
  },
  {
    method: 'POST',
    path: '/api/orders/:id/messages',
    handler(ctx) {
      // 先完成登录 + 订单参与者鉴权，再解析/校验请求体：
      // 越权者即使提交畸形 JSON 或空消息体也返回 403 并写入唯一审计行。
      const { user, order } = authorizeParticipant(ctx);
      const body = bodyOf(ctx);
      const message = sendOrderMessage(ctx.db, { orderId: order.id, senderId: user.id, body: body.body });
      logMessageSent(ctx, order, message, user);
      sendJson(ctx.res, 201, { message });
    },
  },
  {
    method: 'GET',
    path: '/api/notifications',
    handler(ctx) {
      const user = requireUser(ctx);
      const feed = getNotificationFeed(ctx.db, { userId: user.id, limit: limitParam(ctx) });
      sendJson(ctx.res, 200, feed);
    },
  },
];

export default { routes };
