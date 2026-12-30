/**
 * P2.T7 站内消息与通知模块统一入口（FR-08）。
 *
 * 快速使用：
 *   import { bootstrapDatabase } from '../shared/index.mjs';
 *   import { ensureNoticeSchema, createNoticeService, registerNoticeRoutes } from './index.mjs';
 *
 *   const { db } = bootstrapDatabase({ env: process.env });
 *   ensureNoticeSchema(db);                       // 幂等 DDL（模块自有表）
 *   const notice = createNoticeService(db);       // 绑定 db 的领域服务
 *   registerNoticeRoutes(router, { db });         // 注册 HTTP API（可选）
 */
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
  notifyUser,
} from './notification-service.mjs';

export * from './constants.mjs';
export * from './helpers.mjs';
export { ensureNoticeSchema, describeNoticeSchema, noticeSchemaReady } from './schema.mjs';
export {
  assertOrderParticipant,
  auditNotificationDenied,
  findOrderRow,
  orderRoleFor,
} from './access.mjs';
export { publicConversation, publicNotification } from './serializers.mjs';
export * from './notice-service.mjs';
export * from './notification-service.mjs';
export { default, registerNoticeRoutes, requireUser } from './routes.mjs';

/**
 * 绑定一个已打开的 SQLite 连接，返回与独立导出函数等价的方法集合。
 * 默认参数（user/requestId/ip 等）可在 createNoticeService 或单次调用时覆盖。
 */
export function createNoticeService(db, defaults = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('createNoticeService 需要一个已打开的 SQLite 连接');
  }
  const call = (fn, params = {}) => fn(db, { ...defaults, ...params });
  return {
    ensureSchema: () => ensureNoticeSchema(db),
    listOrderMessages: (params) => call(listOrderMessages, params),
    postOrderMessage: (params) => call(postOrderMessage, params),
    markOrderMessagesRead: (params) => call(markOrderMessagesRead, params),
    listUserConversations: (params) => call(listUserConversations, params),
    listUserNotifications: (params) => call(listUserNotifications, params),
    markNotificationRead: (params) => call(markNotificationRead, params),
    markAllNotificationsRead: (params) => call(markAllNotificationsRead, params),
    notifyUser: (params) => call(notifyUser, params),
    getNoticeSummary: (params) => call(getNoticeSummary, params),
  };
}
