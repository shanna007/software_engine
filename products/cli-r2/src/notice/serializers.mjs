/**
 * P2.T7 站内消息/通知/会话摘要的对外序列化（FR-08）。
 * 只输出业务字段，不包含学号、手机号、令牌哈希等敏感列。
 */
import { ORDER_STATUS_LABELS } from '../shared/index.mjs';
import { NOTICE_TYPE_LABELS } from './constants.mjs';

function nullableNumber(value) {
  return value === null || value === undefined ? null : Number(value);
}

export function publicNotification(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    type: row.type,
    typeLabel: NOTICE_TYPE_LABELS[row.type] ?? row.type,
    title: row.title,
    body: row.body ?? '',
    orderId: nullableNumber(row.order_id),
    messageId: nullableNumber(row.message_id),
    actorId: nullableNumber(row.actor_id),
    read: row.read_at !== null && row.read_at !== undefined,
    readAt: row.read_at ?? null,
    createdAt: row.created_at,
  };
}

export function publicConversation(row, { userId, counterpartName = null } = {}) {
  const uid = Number(userId);
  const role = Number(row.buyer_id) === uid ? 'buyer' : 'seller';
  const counterpartId = role === 'buyer' ? Number(row.seller_id) : Number(row.buyer_id);
  return {
    orderId: Number(row.order_id),
    orderNo: row.order_no,
    orderStatus: row.status,
    orderStatusLabel: ORDER_STATUS_LABELS[row.status] ?? row.status,
    role,
    counterpartId,
    counterpartName: counterpartName ?? null,
    messageCount: Number(row.message_count),
    unreadCount: Number(row.unread_count),
    lastReadMessageId: Number(row.last_read_message_id),
    lastMessage: {
      id: Number(row.last_message_id),
      senderId: Number(row.last_sender_id),
      body: row.last_message_body,
      createdAt: row.last_message_at,
    },
  };
}
