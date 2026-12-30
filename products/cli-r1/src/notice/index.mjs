/**
 * 站内消息与通知模块统一出口（FR-08）。
 *
 * 典型用法：
 *   import { sendOrderMessage, listOrderMessages, getNotificationFeed } from '../notice/index.mjs';
 *   const messages = listOrderMessages(db, { orderId, userId: sessionUser.id });
 *   const message = sendOrderMessage(db, { orderId, senderId: sessionUser.id, body: '周末东门自提可以吗' });
 *   const feed = getNotificationFeed(db, { userId: sessionUser.id, limit: 20 });
 *
 * 约定：
 *  - 消息只存储在 order_messages（SQLite），任何读取都先校验订单参与者（买家/卖家，admin 拒绝）再按 order_id 查询；
 *  - 发送消息的 INSERT 在 SQLite BEGIN IMMEDIATE 写事务中完成（src/data/messages.mjs），本模块不持有进程内业务状态；
 *  - 通知流（新消息提醒 / 订单待办）完全由 orders 与 order_messages 推导，重启后保持一致。
 */
export {
  NOTICE_TYPES,
  NOTICE_PERMISSION,
  NOTICE_LIMIT,
  NOTICE_PREVIEW_LENGTH,
  resolveUserId,
  requireUserId,
  participantRoleFor,
  orderAccessError,
  assertOrderAccess,
  validateMessageBody,
  previewMessageBody,
  parseNotificationLimit,
  buildOrderReminder,
  countUnreadFromMessages,
} from './policy.mjs';

export {
  findOrderOrThrow,
  listOrderMessages,
  sendOrderMessage,
  getOrderConversation,
  countUnreadMessages,
  listMessageNotifications,
  listOrderNotifications,
  getNotificationFeed,
  noticeService,
} from './service.mjs';

export { routes as noticeRoutes, routes } from './routes.mjs';

import noticeService from './service.mjs';
import { routes as noticeRoutes } from './routes.mjs';

/** 兼容别名：与 src/data/messages.mjs 的命名保持一致。 */
export const sendMessage = noticeService.sendOrderMessage;
export const listMessages = noticeService.listOrderMessages;
export const listNotifications = noticeService.getNotificationFeed;

/** 默认导出：聚合领域服务方法（不含路由）与路由表。 */
const notice = Object.freeze({
  ...noticeService,
  routes: noticeRoutes,
  sendMessage: noticeService.sendOrderMessage,
  listMessages: noticeService.listOrderMessages,
  listNotifications: noticeService.getNotificationFeed,
});

export default notice;
