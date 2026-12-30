/**
 * P2.T7 消息与已读游标的 SQLite 查询层（FR-08）。
 *
 * 所有消息查询都以 `order_id = ?` 为第一过滤条件（命中 idx_messages_order），
 * 不存在跨订单查询路径。已读游标存于 `notice_order_reads`，只允许单调递增。
 * 本文件只做 SQL，不含业务鉴权；调用方须先经 access.mjs 校验订单参与方。
 */
import { NOTICE_LIMITS } from './constants.mjs';

export function listMessagesByOrder(db, orderId, {
  afterId = 0,
  limit = NOTICE_LIMITS.MESSAGE_PAGE_DEFAULT,
} = {}) {
  return db.prepare(
    'SELECT * FROM messages WHERE order_id = ? AND id > ? ORDER BY id ASC LIMIT ?',
  ).all(Number(orderId), Number(afterId), Number(limit));
}

export function getMessageRow(db, messageId) {
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(messageId)) ?? null;
}

export function insertMessageRow(db, { orderId, senderId, body, createdAt }) {
  const result = db.prepare(
    'INSERT INTO messages (order_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)',
  ).run(Number(orderId), Number(senderId), body, createdAt);
  return getMessageRow(db, Number(result.lastInsertRowid));
}

export function maxMessageIdForOrder(db, orderId) {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM messages WHERE order_id = ?')
    .get(Number(orderId));
  return Number(row?.max_id ?? 0);
}

export function countMessagesForOrder(db, orderId) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE order_id = ?').get(Number(orderId));
  return Number(row?.n ?? 0);
}

/** 当前用户在该订单的已读消息游标（尚未读过则为 0）。 */
export function getOrderReadCursor(db, { orderId, userId }) {
  const row = db.prepare(
    'SELECT last_read_message_id FROM notice_order_reads WHERE order_id = ? AND user_id = ?',
  ).get(Number(orderId), Number(userId));
  return row ? Number(row.last_read_message_id) : 0;
}

/** 推进已读游标；MAX(...) 保证并发/乱序请求不会让游标回退。 */
export function upsertOrderReadCursor(db, { orderId, userId, lastReadMessageId, readAt }) {
  db.prepare(`
    INSERT INTO notice_order_reads (order_id, user_id, last_read_message_id, read_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(order_id, user_id) DO UPDATE SET
      last_read_message_id = MAX(notice_order_reads.last_read_message_id, excluded.last_read_message_id),
      read_at = excluded.read_at
  `).run(Number(orderId), Number(userId), Number(lastReadMessageId), readAt);
}

/** 某订单内对当前用户未读的消息数（非本人发送且 id 大于已读游标）。 */
export function countUnreadMessagesForOrder(db, { orderId, userId, lastReadMessageId }) {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM messages
    WHERE order_id = ? AND sender_id <> ? AND id > ?
  `).get(Number(orderId), Number(userId), Number(lastReadMessageId));
  return Number(row?.n ?? 0);
}

/** 当前用户作为买方或卖方参与的所有订单中的未读消息总数。 */
export function countUnreadMessagesForUser(db, userId) {
  const uid = Number(userId);
  const row = db.prepare(`
    SELECT COUNT(*) AS n
    FROM messages m
    JOIN orders o ON o.id = m.order_id
    LEFT JOIN notice_order_reads r ON r.order_id = o.id AND r.user_id = ?
    WHERE (o.buyer_id = ? OR o.seller_id = ?)
      AND m.sender_id <> ?
      AND m.id > COALESCE(r.last_read_message_id, 0)
  `).get(uid, uid, uid, uid);
  return Number(row?.n ?? 0);
}

export function countUnreadConversationsForUser(db, userId) {
  const uid = Number(userId);
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT o.id AS order_id
      FROM orders o
      JOIN messages m ON m.order_id = o.id
      LEFT JOIN notice_order_reads r ON r.order_id = o.id AND r.user_id = ?
      WHERE (o.buyer_id = ? OR o.seller_id = ?)
      GROUP BY o.id, r.last_read_message_id
      HAVING SUM(CASE WHEN m.sender_id <> ? AND m.id > COALESCE(r.last_read_message_id, 0)
                      THEN 1 ELSE 0 END) > 0
    )
  `).get(uid, uid, uid, uid);
  return Number(row?.n ?? 0);
}

export function countConversationsForUser(db, userId) {
  const uid = Number(userId);
  const row = db.prepare(`
    SELECT COUNT(DISTINCT o.id) AS n
    FROM orders o JOIN messages m ON m.order_id = o.id
    WHERE (o.buyer_id = ? OR o.seller_id = ?)
  `).get(uid, uid);
  return Number(row?.n ?? 0);
}

/**
 * 当前用户参与的、已有消息的订单会话摘要，按最新消息 id 倒序。
 * 每条记录包含最后一条消息、消息总数、未读数与本人已读游标。
 */
export function listConversationsForUser(db, userId, limit) {
  const uid = Number(userId);
  return db.prepare(`
    SELECT
      o.id AS order_id,
      o.order_no,
      o.status,
      o.buyer_id,
      o.seller_id,
      m.id AS last_message_id,
      m.sender_id AS last_sender_id,
      m.body AS last_message_body,
      m.created_at AS last_message_at,
      COALESCE(r.last_read_message_id, 0) AS last_read_message_id,
      (SELECT COUNT(*) FROM messages cm WHERE cm.order_id = o.id) AS message_count,
      (SELECT COUNT(*) FROM messages um
        WHERE um.order_id = o.id AND um.sender_id <> ?
          AND um.id > COALESCE(r.last_read_message_id, 0)) AS unread_count
    FROM orders o
    JOIN messages m ON m.id = (SELECT MAX(mx.id) FROM messages mx WHERE mx.order_id = o.id)
    LEFT JOIN notice_order_reads r ON r.order_id = o.id AND r.user_id = ?
    WHERE (o.buyer_id = ? OR o.seller_id = ?)
    ORDER BY m.id DESC
    LIMIT ?
  `).all(uid, uid, uid, uid, Number(limit));
}
