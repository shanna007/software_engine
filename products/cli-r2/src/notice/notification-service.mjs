/**
 * P2.T7 站内通知领域服务（FR-08）。
 *
 * - 每个用户只能读取/标记自己的通知；越权访问他人通知返回 403 并在抛出前写入
 *   append-only 审计（审计在写事务之外完成，不会随 403 回滚）。
 * - 带 messageId 的通知由数据库部分唯一索引保证 (message_id, user_id) 幂等。
 * - 状态全部落 SQLite（notice_notifications），无进程内缓存。
 */
import {
  AppError,
  ERROR_CODES,
  assertAuthenticated,
  invalid,
  optionalString,
  parseBoolean,
  parseEnum,
  parseId,
  requireString,
  withWriteTransaction,
} from '../shared/index.mjs';
import {
  NOTICE_LIMITS,
  NOTICE_TYPES,
  NOTICE_TYPE_VALUES,
} from './constants.mjs';
import { ensureNoticeSchema } from './schema.mjs';
import {
  assertOrderParticipant,
  auditNotificationDenied,
  findOrderRow,
  notificationDeniedError,
} from './access.mjs';
import {
  countUnreadConversationsForUser,
  countUnreadMessagesForUser,
} from './message-repository.mjs';
import {
  countNotificationsForUser,
  countUnreadNotificationsForUser,
  findNotificationRow,
  insertNotificationRow,
  listNotificationsForUser,
  markAllNotificationsReadRows,
  markNotificationReadRow,
} from './notification-repository.mjs';
import { publicNotification } from './serializers.mjs';
import { iso, parseLimit, parseOptionalCursor } from './helpers.mjs';

/** 当前用户自己的站内通知列表（仅本人可见），按 id 倒序。 */
export function listUserNotifications(db, {
  user,
  unreadOnly = false,
  limit,
  beforeId = null,
} = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const uid = Number(user.id);
  const onlyUnread = parseBoolean(unreadOnly, 'unreadOnly', false);
  const lim = parseLimit(
    limit,
    NOTICE_LIMITS.NOTIFICATION_PAGE_DEFAULT,
    NOTICE_LIMITS.NOTIFICATION_PAGE_MAX,
  );
  const before = parseOptionalCursor(beforeId, 'beforeId', 1);
  const rows = listNotificationsForUser(db, uid, {
    unreadOnly: onlyUnread, limit: lim, beforeId: before,
  });
  const total = countNotificationsForUser(db, uid, { unreadOnly: onlyUnread });
  return {
    items: rows.map(publicNotification),
    unreadCount: countUnreadNotificationsForUser(db, uid),
    total,
    hasMore: rows.length === lim && total > rows.length,
  };
}

/** 标记单条通知已读；他人通知 403 + 审计，不存在 404。 */
export function markNotificationRead(db, {
  user,
  id,
  requestId = null,
  ip = null,
  now = new Date(),
  auditDenied = true,
} = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const notificationId = parseId(id, 'id');
  const existing = findNotificationRow(db, notificationId);
  if (!existing) {
    throw new AppError(ERROR_CODES.NOT_FOUND, {
      message: '站内通知不存在', details: { notificationId },
    });
  }
  if (Number(existing.user_id) !== Number(user.id)) {
    // 服务层直接调用：审计在事务外写入，否则随后的 403 抛出会把审计回滚掉。
    // HTTP 路由传 auditDenied=false，由 server.mjs 统一写一条 endpoint 级审计。
    if (auditDenied) auditNotificationDenied(db, { user, notificationId, requestId, ip, now });
    throw notificationDeniedError(user, notificationId);
  }
  const timestamp = iso(now);
  return withWriteTransaction(db, () => {
    const updated = markNotificationReadRow(db, {
      id: notificationId, userId: Number(user.id), readAt: timestamp,
    });
    return {
      notification: publicNotification(updated),
      unreadCount: countUnreadNotificationsForUser(db, Number(user.id)),
    };
  });
}

/** 标记本人全部未读通知已读；可按 orderId 限定到某个（本人参与的）订单。 */
export function markAllNotificationsRead(db, {
  user,
  orderId = null,
  requestId = null,
  ip = null,
  now = new Date(),
  auditDenied = true,
} = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const uid = Number(user.id);
  let scopeOrderId = null;
  if (orderId !== null && orderId !== undefined && orderId !== '') {
    const order = findOrderRow(db, orderId);
    assertOrderParticipant(db, {
      order, user, requestId, ip, now, auditDenied,
    });
    scopeOrderId = Number(order.id);
  }
  const timestamp = iso(now);
  return withWriteTransaction(db, () => ({
    orderId: scopeOrderId,
    updated: markAllNotificationsReadRows(db, { userId: uid, readAt: timestamp, orderId: scopeOrderId }),
    unreadCount: countUnreadNotificationsForUser(db, uid),
  }));
}

/**
 * 为指定用户创建站内通知（可供其它领域服务在自身写事务内调用；可嵌套 SAVEPOINT）。
 * 带 messageId 的通知对 (message_id, user_id) 幂等，重复调用返回既有通知。
 */
export function notifyUser(db, {
  userId,
  type = NOTICE_TYPES.SYSTEM,
  title,
  body = '',
  orderId = null,
  messageId = null,
  actorId = null,
  now = new Date(),
} = {}) {
  ensureNoticeSchema(db);
  const targetId = parseId(userId, 'userId');
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
  if (!target) {
    throw new AppError(ERROR_CODES.NOT_FOUND, {
      message: '通知接收用户不存在', details: { userId: targetId },
    });
  }
  const kind = parseEnum(type, 'type', NOTICE_TYPE_VALUES);
  const cleanTitle = requireString(title, 'title', { min: 1, max: NOTICE_LIMITS.NOTIFICATION_TITLE_MAX });
  const cleanBody = optionalString(body, 'body', {
    max: NOTICE_LIMITS.NOTIFICATION_BODY_MAX, defaultValue: '',
  });
  const orderRef = parseOptionalCursor(orderId, 'orderId', 1);
  const messageRef = parseOptionalCursor(messageId, 'messageId', 1);
  const actorRef = parseOptionalCursor(actorId, 'actorId', 1);
  if (kind === NOTICE_TYPES.ORDER_MESSAGE && (orderRef === null || messageRef === null)) {
    throw invalid('messageId', '订单消息通知必须同时提供 orderId 与 messageId');
  }
  if (orderRef !== null) {
    const order = db.prepare('SELECT id FROM orders WHERE id = ?').get(orderRef);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: orderRef } });
  }
  if (messageRef !== null) {
    const message = db.prepare('SELECT id, order_id FROM messages WHERE id = ?').get(messageRef);
    if (!message) {
      throw new AppError(ERROR_CODES.NOT_FOUND, {
        message: '关联消息不存在', details: { messageId: messageRef },
      });
    }
    if (orderRef !== null && Number(message.order_id) !== orderRef) {
      throw invalid('messageId', '关联消息不属于指定订单');
    }
  }
  const timestamp = iso(now);
  return withWriteTransaction(db, () => publicNotification(insertNotificationRow(db, {
    userId: targetId,
    type: kind,
    title: cleanTitle,
    body: cleanBody,
    orderId: orderRef,
    messageId: messageRef,
    actorId: actorRef,
    createdAt: timestamp,
  })));
}

/** 当前用户的未读汇总（通知 + 订单消息 + 含未读的会话数）。 */
export function getNoticeSummary(db, { user } = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const uid = Number(user.id);
  return {
    unreadNotifications: countUnreadNotificationsForUser(db, uid),
    unreadMessages: countUnreadMessagesForUser(db, uid),
    unreadConversations: countUnreadConversationsForUser(db, uid),
  };
}
