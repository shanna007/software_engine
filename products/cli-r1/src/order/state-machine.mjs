/**
 * 订单六态状态机（FR-05）领域层封装。
 *
 * 迁移表与动作语义的单一事实来源是 src/shared/order-state.mjs；本模块在其上补充
 * “执行一个动作会产生哪些领域副作用”的冻结描述：目标状态、写入的时间戳列、审计动作、
 * 是否回补库存、是否系统专属，以及按操作方身份过滤后的可用动作清单。
 *
 * 六态：pending_payment（待付款）→ paid（已付款）→ pending_delivery（待交付）→ completed（已完成）
 *       completed / paid / pending_delivery → after_sale（售后中）→ completed（关闭售后）或 cancelled（退款完成）
 *       pending_payment → cancelled（取消）；cancelled 为终态。
 * 非法迁移一律抛 AppError(ORDER_INVALID_TRANSITION)，由接口层映射为 409，绝不改写状态字段。
 */
export * from '../shared/order-state.mjs';
export { ORDER_STATUS, ORDER_STATUS_LABELS, ORDER_STATUS_VALUES } from '../shared/constants.mjs';

import {
  AppError,
  ERROR_CODES,
  ORDER_ACTIONS,
  ORDER_ACTION_ACTORS,
  ORDER_ACTION_VALUES,
  ORDER_STATUS,
  actorCanPerform,
  allowedActions,
  assertAction,
  assertOrderStatus,
  assertTransition,
  isTerminalStatus,
  statusLabel,
  targetStatusFor,
} from '../shared/index.mjs';

/** 各目标状态首次写入的时间戳列（orders 表真实列名，与 schema CHECK 约束一致）。 */
export const ORDER_STATUS_TIMESTAMP_COLUMNS = Object.freeze({
  [ORDER_STATUS.PAID]: 'paid_at',
  [ORDER_STATUS.PENDING_DELIVERY]: 'delivery_started_at',
  [ORDER_STATUS.COMPLETED]: 'completed_at',
  [ORDER_STATUS.AFTER_SALE]: 'after_sale_at',
  [ORDER_STATUS.CANCELLED]: 'cancelled_at',
});

/** 动作 → 写入的时间戳列（同一目标状态在不同动作下语义不同，例如 completed 两种情况都写 completed_at）。 */
export const ORDER_ACTION_TIMESTAMP_COLUMNS = Object.freeze({
  [ORDER_ACTIONS.PAY_SUCCESS]: 'paid_at',
  [ORDER_ACTIONS.CANCEL]: 'cancelled_at',
  [ORDER_ACTIONS.START_DELIVERY]: 'delivery_started_at',
  [ORDER_ACTIONS.CONFIRM_RECEIPT]: 'completed_at',
  [ORDER_ACTIONS.OPEN_AFTER_SALE]: 'after_sale_at',
  [ORDER_ACTIONS.CLOSE_AFTER_SALE]: 'completed_at',
  [ORDER_ACTIONS.REFUND_CLOSED]: 'cancelled_at',
});

/** 动作 → 写入 audit_logs 的审计动作（未列出的动作统一记 order.status_changed）。 */
export const ORDER_ACTION_AUDIT_ACTIONS = Object.freeze({
  [ORDER_ACTIONS.PAY_SUCCESS]: 'payment.succeeded',
  [ORDER_ACTIONS.CANCEL]: 'order.cancelled',
  [ORDER_ACTIONS.REFUND_CLOSED]: 'refund.succeeded',
});

/** 仅允许支付/退款系统内部触发、禁止经用户 HTTP 动作接口执行的系统专属动作。 */
export const SYSTEM_ONLY_ORDER_ACTIONS = Object.freeze([
  ORDER_ACTIONS.PAY_SUCCESS,
  ORDER_ACTIONS.REFUND_CLOSED,
]);

/** 需要回补库存的动作（仅待付款取消；已付款订单必须走售后退款，防止绕过账务）。 */
export const ORDER_ACTION_RESTOCKS_INVENTORY = Object.freeze({
  [ORDER_ACTIONS.CANCEL]: true,
});

const PARTICIPANT_ROLES = Object.freeze(['buyer', 'seller', 'admin', 'system']);

export function isSystemOnlyAction(action) {
  return SYSTEM_ONLY_ORDER_ACTIONS.includes(action);
}

export function isKnownOrderAction(action) {
  return typeof action === 'string' && ORDER_ACTION_VALUES.includes(action);
}

export function isOrderActorRole(role) {
  return typeof role === 'string' && PARTICIPANT_ROLES.includes(role);
}

/**
 * 校验并解析“某订单状态 + 某动作”的领域迁移描述（纯函数，不触碰数据库）。
 * @param {{ status: string, action: string, actorRole?: string | null }} input
 * @returns {Readonly<{ from: string, to: string, action: string, actorRole: string | null,
 *   timestampColumn: string, auditAction: string, restock: boolean, terminal: boolean }>}
 */
export function resolveOrderAction({ status, action, actorRole = null } = {}) {
  assertOrderStatus(status, 'status');
  if (!isKnownOrderAction(action)) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, `未知的订单动作：${String(action)}`, {
      details: { from: status, action: String(action), allowedActions: allowedActions(status) },
    });
  }
  const { from, to } = assertAction(status, action);
  if (actorRole !== null && actorRole !== undefined) {
    if (!isOrderActorRole(actorRole) || !actorCanPerform(action, actorRole)) {
      throw new AppError(ERROR_CODES.FORBIDDEN, `当前订单身份无权执行该动作：${String(actorRole)}`, {
        details: { permission: `order:action:${action}`, actorRole, audit: true },
      });
    }
  }
  return Object.freeze({
    from,
    to,
    action,
    actorRole: actorRole ?? null,
    timestampColumn: ORDER_ACTION_TIMESTAMP_COLUMNS[action] ?? ORDER_STATUS_TIMESTAMP_COLUMNS[to] ?? null,
    auditAction: ORDER_ACTION_AUDIT_ACTIONS[action] ?? 'order.status_changed',
    restock: ORDER_ACTION_RESTOCKS_INVENTORY[action] === true,
    terminal: isTerminalStatus(to),
  });
}

/** 某状态下指定身份可执行的动作清单（actorRole 缺省时返回全部合法动作）。 */
export function orderActionsFor(status, actorRole = null) {
  assertOrderStatus(status, 'status');
  const actions = allowedActions(status);
  if (actorRole === null || actorRole === undefined) return actions;
  return actions.filter((action) => actorCanPerform(action, actorRole));
}

/** 动作允许的操作方清单（只读副本）。 */
export function orderActionActors(action) {
  const actors = ORDER_ACTION_ACTORS[action];
  return Array.isArray(actors) ? [...actors] : [];
}

/** 将数据库行或视图映射为面向页面的状态描述（六态标签 + 合法迁移 + 按身份可用动作）。 */
export function describeOrderFor(order, actorRole = null) {
  const status = assertOrderStatus(order?.status, 'status');
  return Object.freeze({
    status,
    statusLabel: statusLabel(status),
    terminal: isTerminalStatus(status),
    actions: orderActionsFor(status, actorRole),
    nextStatuses: allowedActions(status)
      .map((action) => targetStatusFor(action))
      .filter((to, index, list) => Boolean(to) && list.indexOf(to) === index),
  });
}

/** 校验两状态之间是否允许迁移；非法抛 409 ORDER_INVALID_TRANSITION。 */
export function assertOrderTransition(from, to) {
  return assertTransition(from, to);
}

export const orderStateMachine = Object.freeze({
  ORDER_STATUS,
  ORDER_ACTIONS,
  ORDER_STATUS_TIMESTAMP_COLUMNS,
  ORDER_ACTION_TIMESTAMP_COLUMNS,
  ORDER_ACTION_AUDIT_ACTIONS,
  SYSTEM_ONLY_ORDER_ACTIONS,
  ORDER_ACTION_RESTOCKS_INVENTORY,
  isSystemOnlyAction,
  isKnownOrderAction,
  isOrderActorRole,
  resolveOrderAction,
  orderActionsFor,
  orderActionActors,
  describeOrderFor,
  assertOrderTransition,
});

export default orderStateMachine;
