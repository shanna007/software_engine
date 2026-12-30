/**
 * Role and resource authorization guards (FR-13, FR-08).
 * Guards only throw; the HTTP layer must catch 403 AppErrors and append an
 * audit_logs row (AUDIT_ACTIONS.PERMISSION_DENIED) before returning 403.
 */
import { AUDIT_ACTIONS, ROLES } from './constants.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';

export function assertAuthenticated(user) {
  if (!user || user.id === undefined || user.id === null) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  }
  return user;
}

/**
 * @param {{ id: number, role: string } | null | undefined} user
 * @param {string | string[]} allowedRoles
 */
export function assertRole(user, allowedRoles) {
  assertAuthenticated(user);
  const allowed = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  if (!allowed.includes(user.role)) {
    throw new AppError(ERROR_CODES.FORBIDDEN, {
      message: '当前角色无权访问该资源',
      details: {
        action: AUDIT_ACTIONS.PERMISSION_DENIED,
        requiredRoles: allowed,
        actualRole: user.role,
      },
    });
  }
  return user;
}

export function assertAdmin(user) {
  return assertRole(user, [ROLES.ADMIN]);
}

export function isAdmin(user) {
  return Boolean(user && user.role === ROLES.ADMIN);
}

function orderIds(order) {
  return {
    buyerId: order?.buyer_id ?? order?.buyerId,
    sellerId: order?.seller_id ?? order?.sellerId,
  };
}

export function isOrderBuyer(order, user) {
  return Boolean(order && user && user.id === orderIds(order).buyerId);
}

export function isOrderSeller(order, user) {
  return Boolean(order && user && user.id === orderIds(order).sellerId);
}

export function isOrderParticipant(order, user) {
  return isOrderBuyer(order, user) || isOrderSeller(order, user);
}

/**
 * Order detail/list access. Admin may inspect orders; pass `{ allowAdmin: false }`
 * for participant-only resources such as in-order messages.
 */
export function assertOrderAccess(order, user, { allowAdmin = true } = {}) {
  assertAuthenticated(user);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  if (isOrderParticipant(order, user)) return order;
  if (allowAdmin && isAdmin(user)) return order;
  throw new AppError(ERROR_CODES.ORDER_FORBIDDEN, {
    message: '无权访问该订单',
    details: { orderId: order.id ?? null, orderNo: order.order_no ?? order.orderNo ?? null },
  });
}

/** In-order messages are isolated per order and visible only to buyer and seller (FR-08). */
export function assertMessageAccess(order, user) {
  assertAuthenticated(user);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  if (!isOrderParticipant(order, user)) {
    throw new AppError(ERROR_CODES.MESSAGE_FORBIDDEN, {
      message: '只有该订单的买卖双方可以查看或发送订单消息',
      details: { orderId: order.id ?? null },
    });
  }
  return order;
}
