/**
 * P2.T7 站内通知的 SQLite 查询层（FR-08）。
 *
 * 幂等由数据库约束保证：部分唯一索引 uq_notice_notifications_message_user
 * (message_id, user_id) WHERE message_id IS NOT NULL。带 messageId 的插入使用
 * `ON CONFLICT ... DO NOTHING` 并回读既有行，因此重试/并发不会产生重复通知。
 */

function nullableId(value) {
  return value === null || value === undefined ? null : Number(value);
}

/**
 * 插入一条通知；当 (messageId, userId) 已存在时返回既有行（幂等）。
 * 无 messageId 的通知（系统通知/订单状态）不受该唯一索引约束，每次插入新行。
 */
export function insertNotificationRow(db, {
  userId,
  type,
  title,
  body = '',
  orderId = null,
  messageId = null,
  actorId = null,
  createdAt,
}) {
  const hasMessage = messageId !== null && messageId !== undefined;
  const sql = hasMessage
    ? `INSERT INTO notice_notifications
         (user_id, type, title, body, order_id, message_id, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(message_id, user_id) WHERE message_id IS NOT NULL DO NOTHING`
    : `INSERT INTO notice_notifications
         (user_id, type, title, body, order_id, message_id, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
  const result = db.prepare(sql).run(
    Number(userId),
    type,
    title,
    body,
    nullableId(orderId),
    nullableId(messageId),
    nullableId(actorId),
    createdAt,
  );
  if (hasMessage) {
    return db.prepare('SELECT * FROM notice_notifications WHERE message_id = ? AND user_id = ?')
      .get(Number(messageId), Number(userId)) ?? null;
  }
  return findNotificationRow(db, Number(result.lastInsertRowid));
}

export function findNotificationRow(db, notificationId) {
  return db.prepare('SELECT * FROM notice_notifications WHERE id = ?')
    .get(Number(notificationId)) ?? null;
}

export function listNotificationsForUser(db, userId, {
  unreadOnly = false,
  limit = 20,
  beforeId = null,
} = {}) {
  const where = ['user_id = ?'];
  const params = [Number(userId)];
  if (unreadOnly) where.push('read_at IS NULL');
  if (beforeId !== null && beforeId !== undefined) {
    where.push('id < ?');
    params.push(Number(beforeId));
  }
  params.push(Number(limit));
  return db.prepare(
    `SELECT * FROM notice_notifications WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`,
  ).all(...params);
}

export function countNotificationsForUser(db, userId, { unreadOnly = false } = {}) {
  const sql = unreadOnly
    ? 'SELECT COUNT(*) AS n FROM notice_notifications WHERE user_id = ? AND read_at IS NULL'
    : 'SELECT COUNT(*) AS n FROM notice_notifications WHERE user_id = ?';
  return Number(db.prepare(sql).get(Number(userId))?.n ?? 0);
}

export function countUnreadNotificationsForUser(db, userId) {
  return countNotificationsForUser(db, userId, { unreadOnly: true });
}

/** 标记单条通知已读（幂等：已读行保留首次 read_at），返回最新行。 */
export function markNotificationReadRow(db, { id, userId, readAt }) {
  db.prepare(
    'UPDATE notice_notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL',
  ).run(readAt, Number(id), Number(userId));
  return db.prepare('SELECT * FROM notice_notifications WHERE id = ? AND user_id = ?')
    .get(Number(id), Number(userId)) ?? null;
}

/** 标记当前用户全部（或某订单的）未读通知已读，返回本次更新行数。 */
export function markAllNotificationsReadRows(db, { userId, readAt, orderId = null }) {
  const hasOrder = orderId !== null && orderId !== undefined;
  const sql = hasOrder
    ? `UPDATE notice_notifications SET read_at = ?
       WHERE user_id = ? AND order_id = ? AND read_at IS NULL`
    : `UPDATE notice_notifications SET read_at = ?
       WHERE user_id = ? AND read_at IS NULL`;
  const params = hasOrder
    ? [readAt, Number(userId), Number(orderId)]
    : [readAt, Number(userId)];
  const result = db.prepare(sql).run(...params);
  return Number(result.changes ?? 0);
}
