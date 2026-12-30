/**
 * P2.T1 · 角色与资源鉴权（FR-13 配套，按角色鉴权，越权 403 + 只追加审计）。
 *
 * - 匿名访问受保护资源：抛 401 AUTH_REQUIRED，不写拒绝审计。
 * - 已登录但角色/归属不符：先向 audit_logs 追加 permission.denied（触发器保证只追加），
 *   再抛 403 FORBIDDEN；审计写入失败时 fail-closed，不返回 403。
 * - 审计记录只包含操作人、角色、方法、路径、requestId、IP，不含令牌与学号原文。
 */
import {
  AppError,
  ERROR_CODES,
  ROLE_LABELS,
  ROLES,
  appendPermissionDeniedAudit,
  isAdmin,
} from '../shared/index.mjs';

/** 常用访问策略：空角色数组表示“任意已登录角色”。 */
export const ACCESS_POLICIES = Object.freeze({
  AUTHENTICATED: Object.freeze([]),
  ADMIN_ONLY: Object.freeze([ROLES.ADMIN]),
  STUDENT_ONLY: Object.freeze([ROLES.STUDENT]),
});

function assertUserPresent(user) {
  if (!user || user.id === undefined || user.id === null) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  }
  return user;
}

function recordDenied(db, user, requiredRoles, { path, method, requestId, ip, now, objectType }) {
  try {
    return appendPermissionDeniedAudit(db, {
      user,
      path,
      method,
      requiredRoles,
      requestId,
      ip,
      now,
    });
  } catch (cause) {
    // 无法写入只追加审计时拒绝继续，避免“越权成功/无痕 403”。
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, {
      message: '越权审计写入失败，已拒绝访问',
      cause,
    });
  }
}

/**
 * 角色门禁：要求当前用户具备 allowedRoles 之一（空数组=任意已登录角色）。
 * @returns {{ user: Record<string, any>, allowed: true }}
 */
export function authorizeRole(db, user, allowedRoles, {
  path = null,
  method = null,
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const actor = assertUserPresent(user);
  const requiredRoles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  if (requiredRoles.length === 0 || requiredRoles.includes(actor.role)) {
    return { user: actor, allowed: true };
  }
  const auditId = recordDenied(db, actor, requiredRoles, { path, method, requestId, ip, now });
  throw new AppError(ERROR_CODES.FORBIDDEN, {
    message: '当前角色无权访问该资源',
    details: {
      requiredRoles,
      actualRole: actor.role,
      auditId,
      audited: true,
      action: 'permission.denied',
    },
  });
}

/** 仅管理员可访问（学生访问返回 403 并写入 permission.denied 审计）。 */
export function authorizeAdmin(db, user, context = {}) {
  return authorizeRole(db, user, ACCESS_POLICIES.ADMIN_ONLY, context);
}

/**
 * 资源归属门禁：本人或管理员放行，其余已登录用户 403 + 审计。
 * @param {number|string} ownerId 资源所有者用户 id（如商品 seller_id、订单 buyer_id）
 */
export function authorizeOwnerOrAdmin(db, user, ownerId, {
  path = null,
  method = null,
  requestId = null,
  ip = null,
  now = new Date(),
  allowAdmin = true,
} = {}) {
  const actor = assertUserPresent(user);
  const isOwner = ownerId !== undefined && ownerId !== null && Number(ownerId) === Number(actor.id);
  if (isOwner || (allowAdmin && isAdmin(actor))) {
    return { user: actor, allowed: true, isOwner };
  }
  const requiredRoles = allowAdmin ? ['owner', ROLES.ADMIN] : ['owner'];
  const auditId = recordDenied(db, actor, requiredRoles, { path, method, requestId, ip, now });
  throw new AppError(ERROR_CODES.FORBIDDEN, {
    message: '只能操作本人拥有的资源',
    details: {
      requiredRoles,
      actualRole: actor.role,
      ownerId: ownerId === undefined ? null : ownerId,
      auditId,
      audited: true,
      action: 'permission.denied',
    },
  });
}

/** 角色中文标签（用于页面展示）。 */
export function roleLabelFor(user) {
  if (!user) return '访客';
  return ROLE_LABELS[user.role] ?? String(user.role ?? '');
}
