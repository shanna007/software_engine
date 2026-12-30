/**
 * 站内消息与通知领域服务（FR-08）。
 *
 * - 发送消息：校验登录主体与消息体 → 订单参与者校验 → 调用 src/data/messages.mjs 的
 *   createMessage（在 BEGIN IMMEDIATE 写事务内再次校验订单与参与者并写入 order_messages）。
 * - 读取消息：先按订单 id/订单号查订单（404），再校验参与者（403 + audit 标记），
 *   最后只按 order_id 查询消息，保证消息按订单隔离、不跨订单可见。
 * - 通知流：完全从 SQLite 中的 orders 与 order_messages 推导（订单待办提醒 + 对端新消息提醒），
 *   不持有任何进程内状态，服务重启后结果一致。
 */
import { AppError, ERROR_CODES, ORDER_STATUS_LABELS } from '../shared/index.mjs';
import { findByIdOrNo, listForUser } from '../data/orders.mjs';
import { createMessage, listMessages } from '../data/messages.mjs';
import {
  NOTICE_TYPES, assertOrderAccess, buildOrderReminder, countUnreadFromMessages,
  parseNotificationLimit, previewMessageBody, requireUserId, validateMessageBody,
} from './policy.mjs';

/** 按订单 id 或订单号查询订单；不存在抛 404 ORDER_NOT_FOUND。 */
export function findOrderOrThrow(db, orderIdOrNo) {
  const key = orderIdOrNo === undefined || orderIdOrNo === null ? '' : String(orderIdOrNo).trim();
  if (!key) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: orderIdOrNo ?? null } });
  const order = findByIdOrNo(db, key);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key } });
  return order;
}

/** 列出订单消息（仅买家/卖家；admin 与无关用户 403，不返回任何消息体）。 */
export function listOrderMessages(db, { orderId, userId } = {}) {
  const uid = requireUserId(userId);
  const order = findOrderOrThrow(db, orderId);
  assertOrderAccess(order, uid);
  return listMessages(db, order.id);
}

/**
 * 发送订单消息（仅买家/卖家；消息体 1–1000 字）。
 * 鉴权顺序固定为：登录 → 订单存在 → 参与者身份 → 消息体校验，越权调用方无论请求体是否合法
 * 都先得到 403（由 HTTP 层写唯一审计），不会因 400 绕过审计。
 * 写库由 data 层 createMessage 在 SQLite 写事务内完成（订单存在性 + 参与者二次校验 + INSERT）。
 * @returns {{ id: string, orderId: string, senderId: string, senderRole: 'buyer'|'seller', body: string, createdAt: string }}
 */
export function sendOrderMessage(db, { orderId, senderId, body } = {}) {
  const uid = requireUserId(senderId);
  const order = findOrderOrThrow(db, orderId);
  assertOrderAccess(order, uid);
  validateMessageBody(body);
  return createMessage(db, { orderId: order.id, senderId: uid, body });
}

/** 订单会话视图：订单摘要 + 当前角色 + 全部消息 + 未读条数。 */
export function getOrderConversation(db, { orderId, userId } = {}) {
  const uid = requireUserId(userId);
  const order = findOrderOrThrow(db, orderId);
  const role = assertOrderAccess(order, uid);
  const messages = listMessages(db, order.id);
  return {
    order: {
      id: order.id,
      orderNo: order.order_no,
      status: order.status,
      statusLabel: ORDER_STATUS_LABELS[order.status] ?? order.status,
    },
    role,
    messages,
    unreadCount: countUnreadFromMessages(messages, uid),
  };
}

/** 未读消息总数（可限定单个订单）。 */
export function countUnreadMessages(db, { userId, orderId } = {}) {
  const uid = requireUserId(userId);
  if (orderId !== undefined && orderId !== null && String(orderId).trim() !== '') {
    const order = findOrderOrThrow(db, orderId);
    assertOrderAccess(order, uid);
    return countUnreadFromMessages(listMessages(db, order.id), uid);
  }
  return collectMessageItems(db, uid).reduce((sum, item) => sum + item.unreadCount, 0);
}

/**
 * 按 createdAt 倒序；时间相同的条目保持收集顺序（Array#sort 稳定），
 * 不用随机 id 作为次级排序键，避免同一毫秒内产生的提醒顺序不确定。
 */
function compareByCreatedAtDesc(a, b) {
  const left = typeof a.createdAt === 'string' ? a.createdAt : '';
  const right = typeof b.createdAt === 'string' ? b.createdAt : '';
  if (left === right) return 0;
  return left < right ? 1 : -1;
}

function collectMessageItems(db, uid, orders = null) {
  const rows = orders ?? listForUser(db, { userId: uid, role: 'all' });
  const items = [];
  for (const order of rows) {
    const messages = listMessages(db, order.id);
    if (messages.length === 0) continue;
    const last = messages[messages.length - 1];
    // 最新一条是自己发出的 → 没有等待自己查看的对端消息，不产生提醒
    if (String(last.senderId) === uid) continue;
    const role = order.buyerId === uid ? 'buyer' : 'seller';
    const unreadCount = countUnreadFromMessages(messages, uid);
    items.push({
      id: `notice:message:${order.id}`,
      type: NOTICE_TYPES.MESSAGE,
      orderId: order.id,
      orderNo: order.orderNo,
      orderStatus: order.status,
      role,
      title: `订单 ${order.orderNo} 有新消息`,
      body: previewMessageBody(last.body),
      unreadCount,
      messageCount: messages.length,
      latestMessageId: last.id,
      createdAt: last.createdAt,
      link: `/orders?role=${role}#order-${order.id}`,
    });
  }
  return items;
}

function collectOrderItems(orders, uid) {
  const items = [];
  for (const order of orders) {
    const role = order.buyerId === uid ? 'buyer' : 'seller';
    const reminder = buildOrderReminder(order, role);
    if (!reminder) continue;
    items.push({
      id: `notice:order:${order.id}:${order.status}`,
      type: NOTICE_TYPES.ORDER,
      orderId: order.id,
      orderNo: order.orderNo,
      orderStatus: order.status,
      role,
      title: reminder.title,
      body: reminder.body,
      unreadCount: 0,
      createdAt: order.updatedAt ?? order.createdAt,
      link: `/orders?role=${role}#order-${order.id}`,
    });
  }
  return items;
}

/** 仅有对端新消息的会话提醒（按最新消息时间倒序）。 */
export function listMessageNotifications(db, { userId } = {}) {
  const uid = requireUserId(userId);
  return collectMessageItems(db, uid).sort(compareByCreatedAtDesc);
}

/** 仅订单待办提醒（按订单更新时间倒序）。 */
export function listOrderNotifications(db, { userId } = {}) {
  const uid = requireUserId(userId);
  return collectOrderItems(listForUser(db, { userId: uid, role: 'all' }), uid).sort(compareByCreatedAtDesc);
}

/**
 * 站内通知流：对端新消息提醒 + 订单待办提醒（只包含调用方作为买家或卖家的订单）。
 * @returns {{ items: object[], total: number, unreadMessages: number, messageThreads: number, limit: number }}
 */
export function getNotificationFeed(db, { userId, limit } = {}) {
  const uid = requireUserId(userId);
  const max = parseNotificationLimit(limit);
  const orders = listForUser(db, { userId: uid, role: 'all' });
  const messageItems = collectMessageItems(db, uid, orders);
  const orderItems = collectOrderItems(orders, uid);
  const all = [...messageItems, ...orderItems].sort(compareByCreatedAtDesc);
  return {
    items: all.slice(0, max),
    total: all.length,
    unreadMessages: messageItems.reduce((sum, item) => sum + item.unreadCount, 0),
    messageThreads: messageItems.length,
    limit: max,
  };
}

export const noticeService = Object.freeze({
  findOrderOrThrow,
  listOrderMessages,
  sendOrderMessage,
  getOrderConversation,
  countUnreadMessages,
  listMessageNotifications,
  listOrderNotifications,
  getNotificationFeed,
});

export default noticeService;
