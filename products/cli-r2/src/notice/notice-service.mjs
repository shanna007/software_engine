/**
 * P2.T7 订单内消息与会话领域服务（FR-08）。
 *
 * 关键保证：
 *  - 消息按订单隔离：每个入口都先按 id/orderNo 定位订单，再断言当前用户是
 *    该订单买卖双方之一；非参与方（含管理员）403 + 追加审计，绝不返回他单消息。
 *  - 写入走 SQLite 写事务（withWriteTransaction → BEGIN IMMEDIATE）：
 *    消息、发送方已读游标、接收方站内通知在同一事务内提交，任何一步失败整批回滚。
 *  - 通知幂等由部分唯一索引 (message_id, user_id) 保证，重试/并发不重复入账。
 *  - 全部状态保存在 DB_PATH 指定的 SQLite 文件，无进程内 Map/数组缓存。
 */
import {
  AppError,
  ERROR_CODES,
  assertAuthenticated,
  publicMessage,
  withWriteTransaction,
} from '../shared/index.mjs';
import { NOTICE_LIMITS, NOTICE_TYPES } from './constants.mjs';
import { ensureNoticeSchema } from './schema.mjs';
import {
  assertOrderParticipant,
  findOrderRow,
  orderRoleFor,
} from './access.mjs';
import {
  countConversationsForUser,
  countMessagesForOrder,
  countUnreadConversationsForUser,
  countUnreadMessagesForOrder,
  getOrderReadCursor,
  insertMessageRow,
  listConversationsForUser,
  listMessagesByOrder,
  maxMessageIdForOrder,
  upsertOrderReadCursor,
} from './message-repository.mjs';
import { insertNotificationRow } from './notification-repository.mjs';
import { publicConversation } from './serializers.mjs';
import { iso, parseLimit, parseMessageBody, parseOptionalCursor } from './helpers.mjs';

/** 读取某订单内的消息列表（仅订单买卖双方）。读取本身不改变已读状态。 */
export function listOrderMessages(db, {
  user,
  idOrOrderNo,
  afterId = 0,
  limit,
  requestId = null,
  ip = null,
  now = new Date(),
  auditDenied = true,
} = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const order = findOrderRow(db, idOrOrderNo);
  const access = assertOrderParticipant(db, {
    order, user, requestId, ip, now, auditDenied,
  });
  const after = parseOptionalCursor(afterId, 'afterId', 0) ?? 0;
  const lim = parseLimit(limit, NOTICE_LIMITS.MESSAGE_PAGE_DEFAULT, NOTICE_LIMITS.MESSAGE_PAGE_MAX);
  const orderId = Number(order.id);
  const rows = listMessagesByOrder(db, orderId, { afterId: after, limit: lim });
  const lastMessageId = maxMessageIdForOrder(db, orderId);
  const cursor = getOrderReadCursor(db, { orderId, userId: access.userId });
  return {
    orderId,
    orderNo: order.order_no,
    orderStatus: order.status,
    role: access.role,
    counterpartId: access.counterpartId,
    items: rows.map(publicMessage),
    total: countMessagesForOrder(db, orderId),
    unreadCount: countUnreadMessagesForOrder(db, {
      orderId, userId: access.userId, lastReadMessageId: cursor,
    }),
    lastReadMessageId: cursor,
    lastMessageId,
    hasMore: rows.length === lim && (Number(rows[rows.length - 1]?.id ?? 0) < lastMessageId),
  };
}

/**
 * 发送订单内消息：消息 + 发送方已读游标 + 对方站内通知在同一写事务内提交。
 * 通知以 (message_id, user_id) 唯一约束幂等。
 */
export function postOrderMessage(db, {
  user,
  idOrOrderNo,
  input,
  requestId = null,
  ip = null,
  now = new Date(),
  auditDenied = true,
} = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const order = findOrderRow(db, idOrOrderNo);
  assertOrderParticipant(db, {
    order, user, requestId, ip, now, auditDenied,
  });
  const parsed = parseMessageBody(input);
  const timestamp = iso(now);
  const orderId = Number(order.id);
  const senderId = Number(user.id);

  return withWriteTransaction(db, () => {
    const fresh = db.prepare(
      'SELECT id, order_no, buyer_id, seller_id, status FROM orders WHERE id = ?',
    ).get(orderId);
    if (!fresh) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId } });
    const role = orderRoleFor(fresh, user);
    if (!role) throw new AppError(ERROR_CODES.MESSAGE_FORBIDDEN, { details: { orderId } });
    const counterpartId = role === 'buyer' ? Number(fresh.seller_id) : Number(fresh.buyer_id);

    const message = insertMessageRow(db, { orderId, senderId, body: parsed.body, createdAt: timestamp });
    upsertOrderReadCursor(db, {
      orderId, userId: senderId, lastReadMessageId: Number(message.id), readAt: timestamp,
    });
    const notification = insertNotificationRow(db, {
      userId: counterpartId,
      type: NOTICE_TYPES.ORDER_MESSAGE,
      title: `订单 ${fresh.order_no} 有新消息`,
      body: parsed.body,
      orderId,
      messageId: Number(message.id),
      actorId: senderId,
      createdAt: timestamp,
    });
    return {
      orderId,
      orderNo: fresh.order_no,
      role,
      counterpartId,
      message: publicMessage(message),
      notificationId: notification ? Number(notification.id) : null,
      notifiedUserId: counterpartId,
    };
  });
}

/** 推进当前用户在该订单的已读游标（仅增不减；超过最新消息时钳制到最新消息）。 */
export function markOrderMessagesRead(db, {
  user,
  idOrOrderNo,
  lastReadMessageId = null,
  requestId = null,
  ip = null,
  now = new Date(),
  auditDenied = true,
} = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const order = findOrderRow(db, idOrOrderNo);
  const access = assertOrderParticipant(db, {
    order, user, requestId, ip, now, auditDenied,
  });
  const requested = parseOptionalCursor(lastReadMessageId, 'lastReadMessageId', 0);
  const timestamp = iso(now);
  const orderId = Number(order.id);
  return withWriteTransaction(db, () => {
    const maxId = maxMessageIdForOrder(db, orderId);
    const target = requested === null ? maxId : Math.min(requested, maxId);
    upsertOrderReadCursor(db, {
      orderId, userId: access.userId, lastReadMessageId: target, readAt: timestamp,
    });
    const cursor = getOrderReadCursor(db, { orderId, userId: access.userId });
    return {
      orderId,
      orderNo: order.order_no,
      lastReadMessageId: cursor,
      unreadCount: countUnreadMessagesForOrder(db, {
        orderId, userId: access.userId, lastReadMessageId: cursor,
      }),
    };
  });
}

/** 当前用户参与的订单会话摘要（仅含有消息的订单），按最新消息倒序。 */
export function listUserConversations(db, { user, limit } = {}) {
  assertAuthenticated(user);
  ensureNoticeSchema(db);
  const uid = Number(user.id);
  const lim = parseLimit(
    limit,
    NOTICE_LIMITS.CONVERSATION_PAGE_DEFAULT,
    NOTICE_LIMITS.CONVERSATION_PAGE_MAX,
  );
  const rows = listConversationsForUser(db, uid, lim);
  const counterpartIdOf = (row) => (
    Number(row.buyer_id) === uid ? Number(row.seller_id) : Number(row.buyer_id)
  );
  const counterpartIds = [...new Set(rows.map(counterpartIdOf))];
  const names = new Map();
  if (counterpartIds.length > 0) {
    const marks = counterpartIds.map(() => '?').join(', ');
    const users = db.prepare(`SELECT id, name FROM users WHERE id IN (${marks})`).all(...counterpartIds);
    for (const row of users) names.set(Number(row.id), row.name);
  }
  const items = rows.map((row) => {
    const counterpartId = counterpartIdOf(row);
    return publicConversation(row, { userId: uid, counterpartName: names.get(counterpartId) ?? null });
  });
  return {
    items,
    total: countConversationsForUser(db, uid),
    unreadConversations: countUnreadConversationsForUser(db, uid),
  };
}
