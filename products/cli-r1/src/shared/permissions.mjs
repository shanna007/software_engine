/**
 * 角色权限与资源归属校验（FR-13 / FR-08 / FR-14）。
 *
 * 规则：
 *  - 角色只有 student 与 admin；运营后台接口统一位于 /api/admin/*（以及 /admin 页面），仅 admin 可访问。
 *  - 学生访问运营路径必须抛出 FORBIDDEN（403，details.audit = true），HTTP 层必须写一条 authz.forbidden 审计日志。
 *  - 订单消息、评价等资源级操作还必须校验调用方是该订单的买家或卖家（assertOrderParticipant）。
 *  - 权限矩阵只描述「角色能做什么」，资源归属由各领域模块在拿到数据行后二次校验。
 */
import { ADMIN_PATH_PREFIXES, ROLES, ROLE_VALUES } from './constants.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';

export const PERMISSIONS = Object.freeze({
  CATALOG_READ: 'catalog:read',
  PRODUCT_CREATE: 'product:create',
  PRODUCT_REVIEW: 'product:review',
  PRODUCT_DELIST: 'product:delist',
  CART_MANAGE: 'cart:manage',
  ORDER_CREATE: 'order:create',
  ORDER_READ_OWN: 'order:read:own',
  ORDER_MANAGE_OWN: 'order:manage:own',
  ORDER_MESSAGE: 'order:message',
  REVIEW_CREATE: 'review:create',
  COMPLAINT_CREATE: 'complaint:create',
  COMPLAINT_HANDLE: 'complaint:handle',
  REFUND_REQUEST: 'refund:request',
  REFUND_HANDLE: 'refund:handle',
  COMPENSATION_MANAGE: 'compensation:manage',
  ADMIN_CONSOLE: 'admin:console',
  DASHBOARD_READ: 'dashboard:read',
  REPORT_EXPORT: 'report:export',
  AUDIT_READ: 'audit:read',
});

const STUDENT_PERMISSIONS = Object.freeze([
  PERMISSIONS.CATALOG_READ,
  PERMISSIONS.PRODUCT_CREATE,
  PERMISSIONS.CART_MANAGE,
  PERMISSIONS.ORDER_CREATE,
  PERMISSIONS.ORDER_READ_OWN,
  PERMISSIONS.ORDER_MANAGE_OWN,
  PERMISSIONS.ORDER_MESSAGE,
  PERMISSIONS.REVIEW_CREATE,
  PERMISSIONS.COMPLAINT_CREATE,
  PERMISSIONS.REFUND_REQUEST,
]);

const ADMIN_PERMISSIONS = Object.freeze([
  ...STUDENT_PERMISSIONS,
  PERMISSIONS.PRODUCT_REVIEW,
  PERMISSIONS.PRODUCT_DELIST,
  PERMISSIONS.COMPLAINT_HANDLE,
  PERMISSIONS.REFUND_HANDLE,
  PERMISSIONS.COMPENSATION_MANAGE,
  PERMISSIONS.ADMIN_CONSOLE,
  PERMISSIONS.DASHBOARD_READ,
  PERMISSIONS.REPORT_EXPORT,
  PERMISSIONS.AUDIT_READ,
]);

/** 角色 → 权限清单。未登录（null/undefined）没有任何权限。 */
export const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.STUDENT]: STUDENT_PERMISSIONS,
  [ROLES.ADMIN]: ADMIN_PERMISSIONS,
});

function roleOf(user) {
  if (typeof user === 'string') return user;
  return user && typeof user === 'object' ? user.role ?? null : null;
}

function userIdOf(user) {
  if (!user || typeof user !== 'object') return null;
  return user.id ?? user.userId ?? user.user_id ?? null;
}

export function isKnownRole(role) {
  return ROLE_VALUES.includes(role);
}

export function isAdmin(user) {
  return roleOf(user) === ROLES.ADMIN;
}

export function hasPermission(user, permission) {
  const role = roleOf(user);
  const granted = ROLE_PERMISSIONS[role];
  return Array.isArray(granted) && granted.includes(permission);
}

/** 未登录 → AUTH_SESSION_REQUIRED(401，details.loginUrl)；角色无权限 → FORBIDDEN(403，details.audit = true)。 */
export function assertPermission(user, permission) {
  const role = roleOf(user);
  if (!role) {
    throw new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', { details: { loginUrl: '/profile' } });
  }
  if (!hasPermission(role, permission)) {
    throw new AppError(ERROR_CODES.FORBIDDEN, '当前角色无权执行该操作', {
      details: { permission, role, audit: true },
    });
  }
  return user;
}

/** 运营接口守卫：非 admin 一律 403 且标记需要审计（FR-13）。 */
export function assertAdmin(user, permission = PERMISSIONS.ADMIN_CONSOLE) {
  return assertPermission(user, permission);
}

function normalizePathname(pathname) {
  let path = String(pathname ?? '/').split('?')[0].split('#')[0];
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return path;
}

/** 是否为运营后台路径（/api/admin、/api/admin/*、/admin、/admin/*）；用于在 403 时强制记录审计。 */
export function isAdminPath(pathname) {
  const path = normalizePathname(pathname);
  return ADMIN_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/** 订单参与者判断：兼容 camelCase 与 snake_case 数据行。 */
export function orderParticipantRole(order, user) {
  const uid = userIdOf(user);
  if (!uid || !order) return null;
  const buyerId = order.buyerId ?? order.buyer_id ?? null;
  const sellerId = order.sellerId ?? order.seller_id ?? null;
  if (buyerId !== null && String(buyerId) === String(uid)) return 'buyer';
  if (sellerId !== null && String(sellerId) === String(uid)) return 'seller';
  return null;
}

export function isOrderParticipant(order, user) {
  return orderParticipantRole(order, user) !== null;
}

/**
 * 资源级校验：只有订单买家/卖家可访问订单内资源（消息、评价、操作）。
 * 默认不向 admin 放行订单消息（FR-08 严格隔离）；查看订单详情等场景可显式传 allowAdmin: true。
 * @returns {'buyer' | 'seller' | 'admin'}
 */
export function assertOrderParticipant(order, user, { allowAdmin = false } = {}) {
  const role = roleOf(user);
  if (!role) {
    throw new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', { details: { loginUrl: '/profile' } });
  }
  if (allowAdmin && role === ROLES.ADMIN) return 'admin';
  const participant = orderParticipantRole(order, user);
  if (participant) return participant;
  throw new AppError(ERROR_CODES.FORBIDDEN, '无权访问该订单资源', {
    details: { orderId: order?.id ?? order?.orderNo ?? null, audit: true },
  });
}

/** 是否为资源所有者（商品、评价、投诉等通用 owner 校验）。 */
export function isOwner(resource, user, ownerKeys = ['ownerId', 'owner_id', 'sellerId', 'seller_id', 'userId', 'user_id']) {
  const uid = userIdOf(user);
  if (!uid || !resource) return false;
  return ownerKeys.some((key) => resource[key] !== undefined && resource[key] !== null && String(resource[key]) === String(uid));
}
