/**
 * P2.T7 站内消息与通知 HTTP 路由注册器（FR-08）。
 *
 * 用法（与其它 routes-*.mjs 相同签名，挂在现有 createApp 路由表末尾即可）：
 *   import registerNoticeRoutes from './routes.mjs';
 *   registerNoticeRoutes(router, ctx); // ctx = { db, ... }
 *
 * 端点（全部需要已登录会话，未登录 401 AUTH_REQUIRED）：
 *   GET  /api/notice/summary                       未读汇总
 *   GET  /api/notice/conversations                 我的订单会话列表
 *   GET  /api/notifications?unread=1&limit=&beforeId=
 *   POST /api/notifications/:id/read               标记单条已读
 *   POST /api/notifications/read-all               全部/按订单标记已读
 *   GET  /api/orders/:idOrOrderNo/messages?afterId=&limit=
 *   POST /api/orders/:idOrOrderNo/messages         { body }
 *   POST /api/orders/:idOrOrderNo/messages/read    { lastReadMessageId? }
 *
 * 与既有 routes-interaction.mjs 的 GET/POST /api/orders/:idOrOrderNo/messages
 * 路径/形状兼容（响应仍含 data.items / data.message），后注册者按 LIFO 生效。
 * 越权 403 带 details.requiredRoles 抛出，由 server.mjs 统一错误处理写入恰好一条
 * endpoint 级 `permission.denied` 审计（因此这里传 auditDenied=false 避免重复）。
 */
import {
  AppError,
  ERROR_CODES,
  ok,
  readJsonBody,
  sendJson,
} from '../shared/index.mjs';
import { ensureNoticeSchema } from './schema.mjs';
import {
  listOrderMessages,
  listUserConversations,
  markOrderMessagesRead,
  postOrderMessage,
} from './notice-service.mjs';
import {
  getNoticeSummary,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from './notification-service.mjs';

export function requireUser(rc) {
  if (!rc?.user) throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  return rc.user;
}

function auditContext(rc) {
  return { requestId: rc.requestId ?? null, ip: rc.ip ?? null, auditDenied: false };
}

export function registerNoticeRoutes(router, ctx) {
  if (!router || typeof router.get !== 'function' || typeof router.post !== 'function') {
    throw new TypeError('registerNoticeRoutes 需要 router');
  }
  if (!ctx || !ctx.db) throw new TypeError('registerNoticeRoutes 需要 ctx.db');
  ensureNoticeSchema(ctx.db);

  router.get('/api/notice/summary', (req, res, rc) => {
    const user = requireUser(rc);
    sendJson(res, 200, ok(getNoticeSummary(ctx.db, { user })));
  });

  router.get('/api/notice/conversations', (req, res, rc) => {
    const user = requireUser(rc);
    sendJson(res, 200, ok(listUserConversations(ctx.db, { user, limit: rc.query.limit })));
  });

  router.get('/api/notifications', (req, res, rc) => {
    const user = requireUser(rc);
    const data = listUserNotifications(ctx.db, {
      user,
      unreadOnly: rc.query.unread ?? rc.query.unreadOnly,
      limit: rc.query.limit,
      beforeId: rc.query.beforeId ?? null,
    });
    sendJson(res, 200, ok(data));
  });

  router.post('/api/notifications/read-all', async (req, res, rc) => {
    const user = requireUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new AppError(ERROR_CODES.INVALID_JSON, { message: '请求体必须为 JSON 对象' });
    }
    const data = markAllNotificationsRead(ctx.db, {
      user, orderId: body.orderId ?? null, ...auditContext(rc),
    });
    sendJson(res, 200, ok(data));
  });

  router.post('/api/notifications/:id/read', (req, res, rc) => {
    const user = requireUser(rc);
    const data = markNotificationRead(ctx.db, {
      user, id: rc.params.id, ...auditContext(rc),
    });
    sendJson(res, 200, ok(data));
  });

  router.get('/api/orders/:idOrOrderNo/messages', (req, res, rc) => {
    const user = requireUser(rc);
    const data = listOrderMessages(ctx.db, {
      user,
      idOrOrderNo: rc.params.idOrOrderNo,
      afterId: rc.query.afterId ?? 0,
      limit: rc.query.limit,
      ...auditContext(rc),
    });
    sendJson(res, 200, ok(data));
  });

  router.post('/api/orders/:idOrOrderNo/messages', async (req, res, rc) => {
    const user = requireUser(rc);
    const body = await readJsonBody(req);
    const data = postOrderMessage(ctx.db, {
      user, idOrOrderNo: rc.params.idOrOrderNo, input: body, ...auditContext(rc),
    });
    sendJson(res, 201, ok(data));
  });

  router.post('/api/orders/:idOrOrderNo/messages/read', async (req, res, rc) => {
    const user = requireUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new AppError(ERROR_CODES.INVALID_JSON, { message: '请求体必须为 JSON 对象' });
    }
    const data = markOrderMessagesRead(ctx.db, {
      user,
      idOrOrderNo: rc.params.idOrOrderNo,
      lastReadMessageId: body.lastReadMessageId ?? null,
      ...auditContext(rc),
    });
    sendJson(res, 200, ok(data));
  });
}

export default registerNoticeRoutes;
