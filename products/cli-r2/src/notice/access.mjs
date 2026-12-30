/**
 * P2.T7 访问控制（FR-08 / FR-13）：订单消息只对订单买卖双方可见，且严格按订单隔离。
 *
 * 越权（已登录但非订单参与方 / 非通知所有者）统一返回 403。
 *
 * 审计归属（避免同一次 403 重复写两条审计）：
 *  - 服务层直接调用（默认 auditDenied=true）：抛出前向只追加的 audit_logs 写入
 *    领域级 `permission.denied`（object_type='order_message' / 'notification'，
 *    含 requiredRoles、actualRole、order_no 等）。审计必须在写事务之外写入，
 *    否则随后抛出 403 回滚事务时会把审计一起撤销。
 *  - 经 HTTP 路由调用：路由传 auditDenied=false，由 server.mjs 的统一错误处理
 *    为每个 403 写恰好一条 endpoint 级 `permission.denied`（满足既有
 *    permission-403 契约），领域错误 details 仍带 requiredRoles 供其记录。
 *
 * 未登录由 assertAuthenticated 抛出 401 AUTH_REQUIRED，不写 403 审计。
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  appendAuditLog,
  assertAuthenticated,
} from '../shared/index.mjs';
import { NOTICE_ROLES } from './constants.mjs';

/** 按 id 或 orderNo 读取订单行（与既有订单服务语义一致）。 */
export function findOrderRow(db, idOrOrderNo) {
  const raw = String(idOrOrderNo ?? '').trim();
  if (!raw) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  if (/^\d+$/.test(raw)) {
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(raw));
    if (row) return row;
  }
  const row = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(raw);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderNo: raw } });
  return row;
}

/** 返回 'buyer' | 'seller' | null（管理员与非参与方均为 null）。 */
export function orderRoleFor(order, user) {
  if (!order || !user || user.id === undefined || user.id === null) return null;
  const userId = Number(user.id);
  if (userId === Number(order.buyer_id)) return 'buyer';
  if (userId === Number(order.seller_id)) return 'seller';
  return null;
}

/**
 * 断言当前用户是该订单的买方或卖方。越权时抛 403 MESSAGE_FORBIDDEN；
 * auditDenied=true（服务层直接调用的默认值）时同时写领域级审计。
 * @returns {{ order: object, role: 'buyer'|'seller', userId: number, counterpartId: number }}
 */
export function assertOrderParticipant(db, {
  order,
  user,
  requestId = null,
  ip = null,
  now = new Date(),
  auditDenied = true,
} = {}) {
  assertAuthenticated(user);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  const userId = Number(user.id);
  const role = orderRoleFor(order, user);
  if (role) {
    const counterpartId = role === 'buyer' ? Number(order.seller_id) : Number(order.buyer_id);
    return { order, role, userId, counterpartId };
  }
  const actorRole = user.role ?? 'student';
  if (auditDenied) {
    appendAuditLog(db, {
      actorId: userId,
      actorRole,
      action: AUDIT_ACTIONS.PERMISSION_DENIED,
      objectType: 'order_message',
      objectId: String(order.id),
      orderNo: order.order_no ?? null,
      after: {
        denied: true,
        requiredRoles: [...NOTICE_ROLES],
        actualRole: actorRole,
        orderId: Number(order.id),
        orderNo: order.order_no ?? null,
      },
      requestId,
      ip,
      now,
    });
  }
  throw new AppError(ERROR_CODES.MESSAGE_FORBIDDEN, {
    message: '只有该订单的买卖双方可以查看或发送订单消息',
    details: {
      requiredRoles: [...NOTICE_ROLES],
      actualRole: actorRole,
      orderId: Number(order.id),
      orderNo: order.order_no ?? null,
    },
  });
}

/** 构造访问他人通知的 403 FORBIDDEN（不泄露通知内容）。 */
export function notificationDeniedError(user, notificationId) {
  const actorRole = user?.role ?? 'student';
  return new AppError(ERROR_CODES.FORBIDDEN, {
    message: '无权访问他人的站内通知',
    details: {
      requiredRoles: ['owner'],
      actualRole: actorRole,
      notificationId: Number(notificationId),
      resource: 'notification',
    },
  });
}

/**
 * 服务层直接调用时：为访问他人通知写领域级审计，然后抛 403 FORBIDDEN。
 * @returns {never}
 */
export function auditNotificationDenied(db, {
  user,
  notificationId,
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  assertAuthenticated(user);
  const actorRole = user.role ?? 'student';
  appendAuditLog(db, {
    actorId: Number(user.id),
    actorRole,
    action: AUDIT_ACTIONS.PERMISSION_DENIED,
    objectType: 'notification',
    objectId: String(notificationId),
    after: {
      denied: true,
      requiredRoles: ['owner'],
      actualRole: actorRole,
      notificationId: Number(notificationId),
    },
    requestId,
    ip,
    now,
  });
  throw notificationDeniedError(user, notificationId);
}
