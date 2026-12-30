/**
 * 站内消息与通知策略（FR-08）：参与者判定、消息体校验、通知文案与摘要。
 *
 * 只包含纯函数与常量，不持有任何业务状态（NFR-03）；持久化与事务由 ./service.mjs
 * 通过 src/data 的仓储完成。订单消息严格按订单隔离：admin 与无关用户一律不是参与者。
 */
import {
  AppError, ERROR_CODES, MESSAGE, ORDER_STATUS, orderParticipantRole,
} from '../shared/index.mjs';

/** 通知类型：订单内消息提醒 / 订单待办提醒。 */
export const NOTICE_TYPES = Object.freeze({ MESSAGE: 'message', ORDER: 'order' });

/** 订单消息资源级权限点（与 HTTP 403 审计 details.permission 保持一致）。 */
export const NOTICE_PERMISSION = 'order:participant';

/** 通知流条数限制。 */
export const NOTICE_LIMIT = Object.freeze({ DEFAULT: 20, MAX: 100 });

/** 通知消息摘要最大字符数。 */
export const NOTICE_PREVIEW_LENGTH = 80;

/** 从用户对象或用户 id 中取出用户 id；取不到返回 null。 */
export function resolveUserId(userOrId) {
  if (userOrId === undefined || userOrId === null) return null;
  if (typeof userOrId === 'string' || typeof userOrId === 'number') {
    const text = String(userOrId).trim();
    return text === '' ? null : text;
  }
  if (typeof userOrId === 'object') {
    const raw = userOrId.id ?? userOrId.userId ?? userOrId.user_id ?? null;
    if (raw === undefined || raw === null) return null;
    const text = String(raw).trim();
    return text === '' ? null : text;
  }
  return null;
}

/** 未登录（缺少用户 id）→ 401 AUTH_SESSION_REQUIRED（details.loginUrl）。 */
export function requireUserId(userOrId) {
  const uid = resolveUserId(userOrId);
  if (!uid) {
    throw new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', {
      details: { loginUrl: '/profile' },
    });
  }
  return uid;
}

/**
 * 返回用户在订单中的参与者角色：'buyer' | 'seller' | null。
 * admin 不会因为角色获得任何特权（FR-08：消息按订单隔离，不得跨订单可见）。
 */
export function participantRoleFor(order, userOrId) {
  const uid = resolveUserId(userOrId);
  if (!order || !uid) return null;
  return orderParticipantRole(order, { id: uid });
}

/** 构造资源级 403：details 固定带 permission/orderId/audit，供 HTTP 层写唯一审计行。 */
export function orderAccessError(order, message = '仅订单买家或卖家可访问订单消息') {
  return new AppError(ERROR_CODES.FORBIDDEN, message, {
    details: {
      permission: NOTICE_PERMISSION,
      orderId: order?.id ?? order?.orderNo ?? order?.order_no ?? null,
      audit: true,
    },
  });
}

/** 断言调用方是订单买家或卖家；返回 'buyer' | 'seller'，否则抛 403。 */
export function assertOrderAccess(order, userOrId) {
  const role = participantRoleFor(order, userOrId);
  if (!role) throw orderAccessError(order);
  return role;
}

/**
 * 校验消息体：非空字符串且长度 1–1000（与 order_messages.body CHECK 约束一致）。
 * 返回原始消息体（不裁剪内容，保留用户换行与空格排版）。
 */
export function validateMessageBody(body) {
  if (typeof body !== 'string' || body.trim().length === 0) {
    throw new AppError(ERROR_CODES.MESSAGE_EMPTY, '消息内容不能为空', { details: { field: 'body' } });
  }
  if (body.length > MESSAGE.MAX_LENGTH) {
    throw new AppError(ERROR_CODES.MESSAGE_TOO_LONG, `消息内容不能超过 ${MESSAGE.MAX_LENGTH} 字`, {
      details: { field: 'body', max: MESSAGE.MAX_LENGTH },
    });
  }
  return body;
}

/**
 * 把消息体折叠空白并截断为通知摘要，避免通知流输出过长文本。
 * 按 Unicode 码点截断（而不是 UTF-16 码元），不会把 emoji 等代理对切成半个字符。
 */
export function previewMessageBody(body, max = NOTICE_PREVIEW_LENGTH) {
  const text = String(body ?? '').replace(/\s+/g, ' ').trim();
  const limit = Number.isSafeInteger(max) && max > 0 ? max : NOTICE_PREVIEW_LENGTH;
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  if (limit === 1) return '…';
  return `${chars.slice(0, limit - 1).join('')}…`;
}

/** 解析通知条数上限：缺省 20，非法值回退默认值，超过 100 截断为 100。 */
export function parseNotificationLimit(limit) {
  if (limit === undefined || limit === null || String(limit).trim() === '') return NOTICE_LIMIT.DEFAULT;
  const text = String(limit).trim();
  if (!/^\d+$/.test(text)) return NOTICE_LIMIT.DEFAULT;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1) return NOTICE_LIMIT.DEFAULT;
  return Math.min(value, NOTICE_LIMIT.MAX);
}

/**
 * 根据订单状态与参与者角色生成待办提醒文案；无待办返回 null。
 * buyer: pending_payment 待支付 / pending_delivery 待自提确认 / after_sale 售后处理中
 * seller: paid 待备货 / pending_delivery 等待买家自提 / after_sale 买家发起售后
 */
export function buildOrderReminder(order, role) {
  const status = order?.status;
  if (!status) return null;
  const orderNo = order.orderNo ?? order.order_no ?? '';
  if (role === 'buyer') {
    if (status === ORDER_STATUS.PENDING_PAYMENT) {
      return { title: '订单待支付', body: `订单 ${orderNo} 尚未支付，请完成支付后与卖家约定校内自提。` };
    }
    if (status === ORDER_STATUS.PENDING_DELIVERY) {
      return { title: '订单待自提确认', body: `卖家已确认备货，请在约定校区自提后确认收货：${orderNo}。` };
    }
    if (status === ORDER_STATUS.AFTER_SALE) {
      return { title: '售后处理中', body: `订单 ${orderNo} 的售后申请已提交，等待卖家或管理员处理。` };
    }
    return null;
  }
  if (role === 'seller') {
    if (status === ORDER_STATUS.PAID) {
      return { title: '新订单待备货', body: `买家已完成支付，请尽快确认备货：${orderNo}。` };
    }
    if (status === ORDER_STATUS.PENDING_DELIVERY) {
      return { title: '等待买家自提', body: `订单 ${orderNo} 已确认备货，等待买家确认自提完成。` };
    }
    if (status === ORDER_STATUS.AFTER_SALE) {
      return { title: '买家发起售后', body: `订单 ${orderNo} 进入售后，请在订单内与买家协商处理。` };
    }
    return null;
  }
  return null;
}

/**
 * 计算某用户在某订单消息列表中的未读条数。
 * 口径（完全由持久化的 order_messages 推导，不依赖进程内已读状态）：
 * 最后一条「自己发送」的消息之后的对端消息数；从未发言则全部对端消息计为未读。
 */
export function countUnreadFromMessages(messages, userOrId) {
  const uid = resolveUserId(userOrId);
  if (!uid || !Array.isArray(messages) || messages.length === 0) return 0;
  let lastOwnIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (String(messages[i].senderId) === uid) { lastOwnIndex = i; break; }
  }
  return messages.length - 1 - lastOwnIndex;
}
