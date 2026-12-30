/**
 * 权限策略（FR-13）：复用 src/shared/permissions.mjs 的角色矩阵，并补齐运营端点的权限映射。
 *
 * 规则：
 *  - 所有 /api/admin/* 与 /admin 路径先鉴权、再判定权限、最后才判 404；
 *  - 未登录 → AUTH_SESSION_REQUIRED(401，不写 403 审计)；已登录但角色/资源不符 → FORBIDDEN(403，details.audit=true)；
 *  - 403 的 details.permission 与审计 after_state.requiredPermission 必须一致。
 */
import { ADMIN_PATH_PREFIXES, ROLES } from '../shared/constants.mjs';
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { PERMISSIONS, assertPermission, hasPermission, isAdminPath } from '../shared/permissions.mjs';

export {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  hasPermission,
  isAdmin,
  isAdminPath,
  isOwner,
  orderParticipantRole,
  isOrderParticipant,
  assertPermission,
  assertAdmin,
  assertOrderParticipant,
} from '../shared/permissions.mjs';

/**
 * 规范化请求路径：去查询串/锚点、百分号解码、反斜杠转斜线、折叠重复斜线、解析 . / .. 段、
 * 保证前导斜线并去末尾斜线。这样 `//api/admin/x`、`/api/admin%2Fx`、`/api/admin/./x`
 * 等写法都会落到同一个受守卫的规范路径上，不能借路径变形绕过角色鉴权。
 */
export function normalizePathname(pathname) {
  let value = String(pathname ?? '/').split('?')[0].split('#')[0];
  try { value = decodeURIComponent(value); } catch { /* 保留原始非法编码，后续按字面匹配 */ }
  value = value.replace(/\\/g, '/');
  const segments = [];
  for (const segment of value.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') { segments.pop(); continue; }
    segments.push(segment);
  }
  const normalized = `/${segments.join('/')}`;
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function isAdminPrefixPath(pathname) {
  const path = normalizePathname(pathname);
  return ADMIN_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * 计算请求所需的权限点；非运营路径返回 null（资源级归属由领域服务二次校验）。
 * 对未知 /api/admin/* 返回 admin:console，保证先过守卫再判 404。
 */
export function requiredPermissionFor(method, pathname) {
  const path = normalizePathname(pathname);
  if (!isAdminPrefixPath(path)) return null;
  if (path === '/api/admin/audit-logs') return PERMISSIONS.AUDIT_READ;
  if (path === '/api/admin/dashboard') return PERMISSIONS.DASHBOARD_READ;
  if (path === '/api/admin/reports' || path.startsWith('/api/admin/reports/')) return PERMISSIONS.REPORT_EXPORT;
  if (path === '/api/admin/compensations' || path.startsWith('/api/admin/compensations/')) return PERMISSIONS.COMPENSATION_MANAGE;
  if (path === '/api/admin/complaints' || path.startsWith('/api/admin/complaints/')) return PERMISSIONS.COMPLAINT_HANDLE;
  if (/^\/api\/admin\/products\/[^/]+\/(approve|reject)$/.test(path)) return PERMISSIONS.PRODUCT_REVIEW;
  if (/^\/api\/admin\/products\/[^/]+\/delist$/.test(path)) return PERMISSIONS.PRODUCT_DELIST;
  return PERMISSIONS.ADMIN_CONSOLE;
}

/**
 * 运营路径守卫：未登录 401；已登录但缺少所需权限 403（details.audit=true，由 HTTP 层写唯一一条审计）。
 * @returns {{ permission: string, role: string }}
 */
export function authorizeAdminRequest(user, method, pathname) {
  if (!user || !user.role) {
    throw new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', {
      details: { loginUrl: '/profile' },
    });
  }
  const permission = requiredPermissionFor(method, pathname) ?? PERMISSIONS.ADMIN_CONSOLE;
  assertPermission(user, permission);
  return { permission, role: user.role };
}

/** 是否管理员角色（纯判断）。 */
export function isAdminRole(user) {
  return Boolean(user && user.role === ROLES.ADMIN);
}

/** 资源级 403 工厂：details 固定带 audit=true 与 permission，便于统一写审计。 */
export function forbiddenError(message, { permission, orderId = null, role = null } = {}) {
  return new AppError(ERROR_CODES.FORBIDDEN, message ?? '无权执行该操作', {
    details: {
      permission: permission ?? 'resource:access',
      ...(role ? { role } : {}),
      ...(orderId ? { orderId } : {}),
      audit: true,
    },
  });
}

/** 当前用户是否拥有指定权限（不抛错）。 */
export function userHasPermission(user, permission) {
  return Boolean(user && hasPermission(user, permission));
}
