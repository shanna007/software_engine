/**
 * P2.T7 站内消息与通知模块（FR-08）常量。
 *
 * - 消息复用迁移 003 的 `messages` 表（order_id 隔离，买卖双方可见）。
 * - 模块自有的通知/已读游标表由 `ensureNoticeSchema` 幂等创建，不改动共享迁移。
 */
import { LIMITS } from '../shared/index.mjs';

export const NOTICE_SCHEMA_VERSION = 1;

export const NOTICE_TYPES = Object.freeze({
  ORDER_MESSAGE: 'order.message',
  ORDER_STATUS: 'order.status',
  SYSTEM: 'system',
});

export const NOTICE_TYPE_VALUES = Object.freeze(Object.values(NOTICE_TYPES));

export const NOTICE_TYPE_LABELS = Object.freeze({
  'order.message': '订单消息',
  'order.status': '订单状态',
  system: '系统通知',
});

/** 订单内消息会商仅限订单买卖双方（管理员亦不可见）。 */
export const NOTICE_ROLES = Object.freeze(['buyer', 'seller']);

export const NOTICE_LIMITS = Object.freeze({
  MESSAGE_MAX: LIMITS.MESSAGE_MAX,
  MESSAGE_PAGE_DEFAULT: 100,
  MESSAGE_PAGE_MAX: 500,
  NOTIFICATION_PAGE_DEFAULT: 20,
  NOTIFICATION_PAGE_MAX: 100,
  NOTIFICATION_TITLE_MAX: 120,
  NOTIFICATION_BODY_MAX: 1000,
  CONVERSATION_PAGE_DEFAULT: 50,
  CONVERSATION_PAGE_MAX: 100,
});

/** 本模块在 SQLite 文件中拥有的表（与共享数据模型并存，不替代任何既有表）。 */
export const NOTICE_TABLES = Object.freeze(['notice_order_reads', 'notice_notifications']);

export const NOTICE_INDEXES = Object.freeze([
  'idx_notice_order_reads_user',
  'idx_notice_notifications_user',
  'idx_notice_notifications_order',
  'uq_notice_notifications_message_user',
]);
