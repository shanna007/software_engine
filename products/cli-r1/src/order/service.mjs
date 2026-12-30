/**
 * 订单状态机领域服务（FR-05 / FR-13 / NFR-07）。
 *
 * 业务接口层：登录态要求、订单参与者/角色鉴权、越权 403 + 只追加审计、状态机预校验；
 * 真正的状态变更由 src/data/orders.mjs 的 applyOrderAction 在单个 SQLite 写事务
 * （BEGIN IMMEDIATE）内完成：事务内重新读取订单、条件 UPDATE（WHERE status = 旧状态）、
 * 待付款取消同事务回补库存、追加 order.status_changed / order.cancelled 审计。
 * 本模块不持有任何进程内业务状态、缓存或应用层锁。
 */
import {
  AppError, AUDIT_ACTIONS, ERROR_CODES, LOG_EVENTS, ORDER_ACTION_LABELS,
  ORDER_ACTIONS, ORDER_STATUS, assertOrderStatus, actorCanPerform, nowIso,
} from '../shared/index.mjs';
import {
  applyOrderAction as applyPersistedOrderAction, findByIdOrNo, listForUser, loadView,
} from '../data/orders.mjs';
import { writeAudit } from '../data/audit.mjs';
import {
  describeOrderFor, isKnownOrderAction, isSystemOnlyAction, orderActionsFor, resolveOrderAction,
} from './state-machine.mjs';

const LIST_ROLES = new Set(['buyer', 'seller', 'all']);

function requireDb(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('订单状态机服务需要 node:sqlite DatabaseSync 实例');
  }
  return db;
}

/** 要求已登录操作者；未登录统一 401 并引导至 /profile，不信任调用方传入的角色。 */
function requireActor(actor) {
  const id = typeof actor === 'string' ? actor : actor?.id;
  if (typeof id !== 'string' || id.trim() === '') {
    throw new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', {
      details: { loginUrl: '/profile' },
    });
  }
  const role = actor && typeof actor === 'object' && typeof actor.role === 'string' ? actor.role : 'student';
  return { id, role };
}

function requireObject(input) {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '请求体必须为对象', { details: { field: 'body' } });
  }
  return input;
}

function findOrderOr404(db, key) {
  const order = typeof key === 'string' && key.trim() !== '' ? findByIdOrNo(db, key.trim()) : null;
  if (!order) {
    throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key ?? null } });
  }
  return order;
}

/** 根据订单参与者关系解析操作身份：买家 / 卖家；管理员仅可关闭售后；其余返回 null。 */
function resolveActorRole(order, user, action) {
  if (user.id === order.buyer_id) return 'buyer';
  if (user.id === order.seller_id) return 'seller';
  if (user.role === 'admin' && action === ORDER_ACTIONS.CLOSE_AFTER_SALE) return 'admin';
  return null;
}

/** 越权：先向 audit_logs 追加恰好一条 authz.forbidden 审计，再返回可抛出的 403 AppError。 */
function forbiddenError(db, { user, permission, order, method = 'POST', pathname = null, reason = null, ip = null, logger = null }) {
  const path = pathname ?? `/api/orders/${order.id}/actions`;
  const endpoint = `${method} ${path}`;
  writeAudit(db, {
    actorId: user.id,
    actorRole: user.role ?? 'student',
    action: AUDIT_ACTIONS.AUTHZ_FORBIDDEN,
    objectType: 'endpoint',
    objectId: endpoint,
    orderNo: order.order_no,
    beforeState: null,
    afterState: { requiredPermission: permission },
    reason: reason ?? `forbidden: ${endpoint}`,
    ip: ip ?? null,
    createdAt: nowIso(),
  });
  if (logger && typeof logger.warn === 'function') {
    logger.warn(LOG_EVENTS.AUTHZ_FORBIDDEN, {
      actorId: user.id, role: user.role ?? 'student', method, path, requiredPermission: permission, orderNo: order.order_no,
    });
  }
  return new AppError(ERROR_CODES.FORBIDDEN, '无权执行该操作', {
    details: { permission, role: user.role ?? 'student', audit: true, orderId: order.id },
  });
}

/**
 * 执行订单状态动作（真实 SQLite 写事务 + 越权审计）。
 * 判定顺序与 HTTP 契约一致：未知动作 → 409；系统专属动作 → 403；
 * 非参与者 → 403；非法状态迁移 → 409；身份不允许该动作 → 403。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ id: string, role?: string }} actor 已登录用户
 * @param {string} orderKey 订单 id 或 orderNo
 * @param {{ action?: string, reason?: string | null, ip?: string | null }} [input]
 * @param {{ logger?: object | null }} [options]
 */
export function performAction(db, actor, orderKey, input = {}, { logger = null } = {}) {
  const handle = requireDb(db);
  const user = requireActor(actor);
  const body = requireObject(input);
  const order = findOrderOr404(handle, orderKey);
  const action = body.action;
  const ip = body.ip ?? null;

  if (!isKnownOrderAction(action)) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, `未知的订单动作：${String(action)}`, {
      details: { from: order.status, action: String(action) },
    });
  }
  if (isSystemOnlyAction(action)) {
    throw forbiddenError(handle, {
      user, permission: `order:action:${action}`, order, ip, logger,
      reason: '该动作仅允许支付/退款系统内部触发',
    });
  }
  const actorRole = resolveActorRole(order, user, action);
  if (!actorRole) {
    throw forbiddenError(handle, {
      user, permission: 'order:participant', order, ip, logger, reason: '无权操作该订单',
    });
  }
  // 先校验状态迁移（非法 → 409 ORDER_INVALID_TRANSITION，不写越权审计），再校验身份是否允许该动作。
  const transition = resolveOrderAction({ status: order.status, action });
  if (!actorCanPerform(action, actorRole)) {
    throw forbiddenError(handle, {
      user, permission: `order:action:${action}`, order, ip, logger, reason: '当前订单身份无权执行该动作',
    });
  }

  const result = applyPersistedOrderAction(handle, {
    orderId: order.id,
    action,
    actorId: user.id,
    actorRole,
    reason: typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : null,
    ip,
    now: nowIso(),
  });
  if (logger && typeof logger.info === 'function') {
    const fields = {
      orderId: result.orderId, orderNo: result.orderNo, actorId: user.id,
      from: transition.from, to: transition.to,
    };
    if (action === ORDER_ACTIONS.CANCEL) logger.info(LOG_EVENTS.ORDER_CANCELLED, fields);
    else logger.info(LOG_EVENTS.ORDER_STATUS_CHANGED, { ...fields, action });
  }
  return { ...result, transition };
}

/**
 * 读取订单详情（买家/卖家可读；allowAdmin 默认 true 与 HTTP 详情接口一致）。
 * 非参与者 403 并追加 authz.forbidden 审计；订单不存在 404。
 */
export function getOrder(db, actor, orderKey, { allowAdmin = true, logger = null, ip = null } = {}) {
  const handle = requireDb(db);
  const user = requireActor(actor);
  const order = findOrderOr404(handle, orderKey);
  const participant = user.id === order.buyer_id ? 'buyer'
    : user.id === order.seller_id ? 'seller'
      : (allowAdmin && user.role === 'admin' ? 'admin' : null);
  if (!participant) {
    throw forbiddenError(handle, {
      user, permission: 'order:participant', order, method: 'GET',
      pathname: `/api/orders/${order.id}`, ip, logger, reason: '无权访问该订单',
    });
  }
  return { order: loadView(handle, order.id), participant };
}

/** 列出当前用户作为买家/卖家/两者的订单（只返回本人订单，不存在越权读取）。 */
export function listOrders(db, actor, { role = 'buyer', status = null, limit = null } = {}) {
  const handle = requireDb(db);
  const user = requireActor(actor);
  if (!LIST_ROLES.has(role)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'role 必须为 buyer、seller 或 all', { details: { field: 'role' } });
  }
  if (status !== null && status !== undefined) assertOrderStatus(status, 'status');
  return listForUser(handle, { userId: user.id, role, status: status ?? null, limit });
}

/** 查询当前用户在指定订单状态下可执行的动作（含中文标签与目标状态），用于页面按钮渲染。 */
export function availableActions(db, actor, orderKey) {
  const handle = requireDb(db);
  const user = requireActor(actor);
  const order = findOrderOr404(handle, orderKey);
  const actorRole = user.id === order.buyer_id ? 'buyer'
    : user.id === order.seller_id ? 'seller'
      : (user.role === 'admin' ? 'admin' : null);
  if (!actorRole) {
    throw forbiddenError(handle, {
      user, permission: 'order:participant', order, method: 'GET',
      pathname: `/api/orders/${order.id}/actions`,
    });
  }
  const state = describeOrderFor(order, actorRole);
  return {
    orderId: order.id,
    orderNo: order.order_no,
    actorRole,
    status: state.status,
    statusLabel: state.statusLabel,
    terminal: state.terminal,
    actions: orderActionsFor(order.status, actorRole).map((action) => ({
      action,
      label: ORDER_ACTION_LABELS[action] ?? action,
      to: resolveOrderAction({ status: order.status, action }).to,
    })),
  };
}

/** 订单状态机元数据（六态标签与合法迁移表），供接口/页面只读展示。 */
export function stateMachineDescription() {
  return Object.freeze({
    statuses: Object.values(ORDER_STATUS).map((status) => describeOrderFor({ status })),
    actions: ORDER_ACTION_LABELS,
  });
}

export const orderService = Object.freeze({
  performAction,
  getOrder,
  listOrders,
  availableActions,
  stateMachineDescription,
});

export default orderService;
