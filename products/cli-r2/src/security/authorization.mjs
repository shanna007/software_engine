/**
 * Role-based authorization for the security slice (FR-13).
 *
 * Policy model:
 *  - Every `/api/admin/**` endpoint is operations-only and requires the `admin`
 *    role. Students are authenticated but never authorized (403 FORBIDDEN).
 *  - Account-scoped APIs (cart, orders, complaints, product publishing, me)
 *    require any authenticated user; anonymous callers get 401 AUTH_REQUIRED.
 *  - Catalog reads, campus login/refresh/logout and the signed payment callback
 *    are public.
 *  - Unknown routes fall through as public so the router can answer 404/405;
 *    the admin prefix rule is evaluated first so no operations endpoint can
 *    ever bypass the admin check.
 *
 * Guards only throw AppError. The caller (security guard / HTTP layer) appends
 * the mandatory `permission.denied` audit row for every 403 response.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  ROLES,
  assertMessageAccess,
  assertOrderAccess,
  isAdmin,
  isOrderParticipant,
} from '../shared/index.mjs';

export const ADMIN_ROUTE_PREFIX = '/api/admin';
export const ADMIN_ROLES = Object.freeze([ROLES.ADMIN]);
export const AUTHENTICATED_ROLES = Object.freeze([ROLES.STUDENT, ROLES.ADMIN]);

/** @type {ReadonlyArray<{id:string, methods:readonly string[]|null, pattern:RegExp, access:'public'|'authenticated'|'role', roles:readonly string[]}>} */
export const ROUTE_POLICIES = Object.freeze([
  // Operations endpoints (FR-11/12/13/14): evaluated first, admin only.
  { id: 'admin.operations', methods: null, pattern: /^\/api\/admin(?:\/|$)/, access: 'role', roles: ADMIN_ROLES },
  // Authenticated self-service endpoints.
  { id: 'auth.me', methods: ['GET'], pattern: /^\/api\/auth\/me$/, access: 'authenticated', roles: AUTHENTICATED_ROLES },
  { id: 'cart.manage', methods: null, pattern: /^\/api\/cart(?:\/|$)/, access: 'authenticated', roles: AUTHENTICATED_ROLES },
  { id: 'orders.manage', methods: null, pattern: /^\/api\/orders(?:\/|$)/, access: 'authenticated', roles: AUTHENTICATED_ROLES },
  { id: 'complaints.manage', methods: null, pattern: /^\/api\/complaints(?:\/|$)/, access: 'authenticated', roles: AUTHENTICATED_ROLES },
  { id: 'product.create', methods: ['POST'], pattern: /^\/api\/products$/, access: 'authenticated', roles: AUTHENTICATED_ROLES },
  { id: 'product.images', methods: ['POST'], pattern: /^\/api\/products\/[^/]+\/images$/, access: 'authenticated', roles: AUTHENTICATED_ROLES },
  // Public catalog, campus unified identity and signed sandbox payment callback.
  { id: 'catalog.list', methods: ['GET'], pattern: /^\/api\/products$/, access: 'public', roles: [] },
  { id: 'catalog.detail', methods: ['GET'], pattern: /^\/api\/products\/[^/]+$/, access: 'public', roles: [] },
  { id: 'auth.login', methods: ['POST'], pattern: /^\/api\/(?:auth\/)?login$/, access: 'public', roles: [] },
  { id: 'auth.refresh', methods: ['POST'], pattern: /^\/api\/auth\/refresh$/, access: 'public', roles: [] },
  { id: 'auth.logout', methods: ['POST'], pattern: /^\/api\/auth\/logout$/, access: 'public', roles: [] },
  { id: 'payment.callback', methods: ['POST'], pattern: /^\/api\/payments\/callback$/, access: 'public', roles: [] },
]);

export function normalizePathname(pathname) {
  let text = String(pathname ?? '/');
  const queryAt = text.indexOf('?');
  if (queryAt >= 0) text = text.slice(0, queryAt);
  const hashAt = text.indexOf('#');
  if (hashAt >= 0) text = text.slice(0, hashAt);
  if (!text.startsWith('/')) text = `/${text}`;
  return text || '/';
}

export function isAdminRoute(pathname) {
  const path = normalizePathname(pathname);
  return path === ADMIN_ROUTE_PREFIX || path.startsWith(`${ADMIN_ROUTE_PREFIX}/`);
}

/** Classify one request against the immutable route policy table. */
export function classifyRoute(method, pathname) {
  const upper = String(method ?? 'GET').toUpperCase();
  const path = normalizePathname(pathname);
  for (const rule of ROUTE_POLICIES) {
    if (!rule.pattern.test(path)) continue;
    if (rule.methods && !rule.methods.includes(upper)) continue;
    return {
      policyId: rule.id,
      access: rule.access,
      roles: [...rule.roles],
      method: upper,
      pathname: path,
    };
  }
  return { policyId: 'unmatched', access: 'public', roles: [], method: upper, pathname: path };
}

export function requiredRolesFor(method, pathname) {
  return classifyRoute(method, pathname).roles;
}

/** Role assertion with structured details that the audit trail records. */
export function requireRole(user, allowedRoles, { resource = null, policyId = null } = {}) {
  if (!user || user.id === undefined || user.id === null) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  }
  const allowed = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  if (!allowed.includes(user.role)) {
    throw new AppError(ERROR_CODES.FORBIDDEN, {
      message: '当前角色无权访问该资源',
      details: {
        action: AUDIT_ACTIONS.PERMISSION_DENIED,
        ...(policyId ? { policyId } : {}),
        ...(resource ? { resource } : {}),
        requiredRoles: [...allowed],
        actualRole: user.role,
      },
    });
  }
  return user;
}

export function requireAdmin(user, { resource = null, policyId = null } = {}) {
  return requireRole(user, ADMIN_ROLES, { resource, policyId });
}

/**
 * Enforce the route policy for one actor.
 * @returns {{ allowed: true, user: Record<string, any> | null, route: ReturnType<typeof classifyRoute> }}
 * @throws {AppError} 401 AUTH_REQUIRED for anonymous protected calls, 403 FORBIDDEN for wrong role
 */
export function authorizeRequest(user, { method = 'GET', pathname = '/' } = {}) {
  const route = classifyRoute(method, pathname);
  if (route.access === 'public') return { allowed: true, user: user ?? null, route };
  if (!user || user.id === undefined || user.id === null) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  }
  if (route.access === 'role') {
    requireRole(user, route.roles, { resource: route.pathname, policyId: route.policyId });
  }
  return { allowed: true, user, route };
}

/** Resource-level guards used by order/message handlers. They throw 403/404. */
export function requireOrderAccess(order, user, { allowAdmin = true } = {}) {
  return assertOrderAccess(order, user, { allowAdmin });
}

export function requireMessageAccess(order, user) {
  return assertMessageAccess(order, user);
}

export function canAccessOrder(order, user, { allowAdmin = true } = {}) {
  if (!order || !user) return false;
  return isOrderParticipant(order, user) || (allowAdmin && isAdmin(user));
}

/** Generic ownership check (e.g. product images) with admin override. */
export function requireOwnership(user, ownerId, {
  allowAdmin: adminOverride = true,
  resource = 'resource',
  resourceId = null,
} = {}) {
  if (!user || user.id === undefined || user.id === null) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  }
  const owner = ownerId === null || ownerId === undefined ? null : Number(ownerId);
  const actor = Number(user.id);
  if (owner !== null && owner === actor) return user;
  if (adminOverride && isAdmin(user)) return user;
  throw new AppError(ERROR_CODES.FORBIDDEN, {
    message: '无权操作该资源',
    details: {
      action: AUDIT_ACTIONS.PERMISSION_DENIED,
      resource,
      ...(resourceId !== null ? { resourceId } : {}),
      actualRole: user.role,
    },
  });
}
