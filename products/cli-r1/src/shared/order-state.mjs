/**
 * 订单六态状态机（FR-05）。
 *
 *   pending_payment ──pay_success──▶ paid ──start_delivery──▶ pending_delivery ──confirm_receipt──▶ completed
 *          │                         │                              │                                │
 *          │ cancel                  │ open_after_sale              │ open_after_sale                │ open_after_sale
 *          ▼                         ▼                              ▼                                ▼
 *      cancelled ◀──refund_closed── after_sale ◀─────────────────────────────────────────────────────┘
 *                                    │
 *                                    └──close_after_sale──▶ completed
 *
 * 设计要点：
 *  - cancelled 为终态；completed 仍可发起售后（after_sale），售后关闭回到 completed，售后退款完成进入 cancelled。
 *  - 已付款订单不允许直接取消（必须走售后/退款），避免绕过退款账务。
 *  - 任何非法迁移必须抛出 AppError(ORDER_INVALID_TRANSITION)，由 HTTP 层映射为 409。
 */
import { ORDER_STATUS, ORDER_STATUS_LABELS, ORDER_STATUS_VALUES } from './constants.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';

/** from → 允许的 to 列表（冻结，禁止运行时修改）。 */
export const ORDER_TRANSITIONS = Object.freeze({
  [ORDER_STATUS.PENDING_PAYMENT]: Object.freeze([ORDER_STATUS.PAID, ORDER_STATUS.CANCELLED]),
  [ORDER_STATUS.PAID]: Object.freeze([ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.AFTER_SALE]),
  [ORDER_STATUS.PENDING_DELIVERY]: Object.freeze([ORDER_STATUS.COMPLETED, ORDER_STATUS.AFTER_SALE]),
  [ORDER_STATUS.COMPLETED]: Object.freeze([ORDER_STATUS.AFTER_SALE]),
  [ORDER_STATUS.AFTER_SALE]: Object.freeze([ORDER_STATUS.COMPLETED, ORDER_STATUS.CANCELLED]),
  [ORDER_STATUS.CANCELLED]: Object.freeze([]),
});

/** 业务动作 → 目标状态（API `POST /api/orders/:id/actions` 的 action 取值）。 */
export const ORDER_ACTIONS = Object.freeze({
  PAY_SUCCESS: 'pay_success',
  CANCEL: 'cancel',
  START_DELIVERY: 'start_delivery',
  CONFIRM_RECEIPT: 'confirm_receipt',
  OPEN_AFTER_SALE: 'open_after_sale',
  CLOSE_AFTER_SALE: 'close_after_sale',
  REFUND_CLOSED: 'refund_closed',
});
export const ORDER_ACTION_VALUES = Object.freeze(Object.values(ORDER_ACTIONS));
export const ORDER_ACTION_TARGETS = Object.freeze({
  [ORDER_ACTIONS.PAY_SUCCESS]: ORDER_STATUS.PAID,
  [ORDER_ACTIONS.CANCEL]: ORDER_STATUS.CANCELLED,
  [ORDER_ACTIONS.START_DELIVERY]: ORDER_STATUS.PENDING_DELIVERY,
  [ORDER_ACTIONS.CONFIRM_RECEIPT]: ORDER_STATUS.COMPLETED,
  [ORDER_ACTIONS.OPEN_AFTER_SALE]: ORDER_STATUS.AFTER_SALE,
  [ORDER_ACTIONS.CLOSE_AFTER_SALE]: ORDER_STATUS.COMPLETED,
  [ORDER_ACTIONS.REFUND_CLOSED]: ORDER_STATUS.CANCELLED,
});
export const ORDER_ACTION_LABELS = Object.freeze({
  pay_success: '支付成功（仅支付回调可触发）',
  cancel: '取消订单',
  start_delivery: '确认备货（待交付/待自提）',
  confirm_receipt: '确认自提完成',
  open_after_sale: '发起售后',
  close_after_sale: '关闭售后',
  refund_closed: '退款完成并取消订单',
});

/**
 * 状态 → 允许的动作清单（动作是迁移的语义化名称；同一对 from/to 在不同状态下含义不同，
 * 例如 pending_delivery → completed 是 confirm_receipt，而 after_sale → completed 是 close_after_sale）。
 */
export const ORDER_STATE_ACTIONS = Object.freeze({
  [ORDER_STATUS.PENDING_PAYMENT]: Object.freeze([ORDER_ACTIONS.PAY_SUCCESS, ORDER_ACTIONS.CANCEL]),
  [ORDER_STATUS.PAID]: Object.freeze([ORDER_ACTIONS.START_DELIVERY, ORDER_ACTIONS.OPEN_AFTER_SALE]),
  [ORDER_STATUS.PENDING_DELIVERY]: Object.freeze([ORDER_ACTIONS.CONFIRM_RECEIPT, ORDER_ACTIONS.OPEN_AFTER_SALE]),
  [ORDER_STATUS.COMPLETED]: Object.freeze([ORDER_ACTIONS.OPEN_AFTER_SALE]),
  [ORDER_STATUS.AFTER_SALE]: Object.freeze([ORDER_ACTIONS.CLOSE_AFTER_SALE, ORDER_ACTIONS.REFUND_CLOSED]),
  [ORDER_STATUS.CANCELLED]: Object.freeze([]),
});

/** 各动作允许的操作方：buyer 买家 / seller 卖家 / system 支付或退款回调。 */
export const ORDER_ACTION_ACTORS = Object.freeze({
  pay_success: Object.freeze(['system']),
  cancel: Object.freeze(['buyer', 'system']),
  start_delivery: Object.freeze(['seller']),
  confirm_receipt: Object.freeze(['buyer']),
  open_after_sale: Object.freeze(['buyer']),
  close_after_sale: Object.freeze(['seller', 'admin']),
  refund_closed: Object.freeze(['system']),
});

export function isOrderStatus(value) {
  return typeof value === 'string' && ORDER_STATUS_VALUES.includes(value);
}

export function assertOrderStatus(value, field = 'status') {
  if (!isOrderStatus(value)) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_STATUS, `非法的订单状态：${String(value)}`, {
      details: { field, value, allowed: ORDER_STATUS_VALUES },
    });
  }
  return value;
}

/** 纯判断：非法状态或非法迁移都返回 false，不抛错。 */
export function canTransition(from, to) {
  const allowed = ORDER_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

/** 校验迁移；非法时抛 ORDER_INVALID_TRANSITION（409），details 含 from/to/allowed。 */
export function assertTransition(from, to) {
  assertOrderStatus(from, 'from');
  assertOrderStatus(to, 'to');
  if (!canTransition(from, to)) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, `非法的订单状态迁移：${from} → ${to}`, {
      details: { from, to, allowed: [...ORDER_TRANSITIONS[from]] },
    });
  }
  return to;
}

export function nextStatuses(from) {
  const allowed = ORDER_TRANSITIONS[from];
  return Array.isArray(allowed) ? [...allowed] : [];
}

export function isTerminalStatus(status) {
  return isOrderStatus(status) && ORDER_TRANSITIONS[status].length === 0;
}

export function statusLabel(status) {
  return ORDER_STATUS_LABELS[status] ?? String(status);
}

export function targetStatusFor(action) {
  return ORDER_ACTION_TARGETS[action] ?? null;
}

/** 当前状态下允许执行的动作列表（与 ORDER_STATE_ACTIONS 一致，非法状态返回 []）。 */
export function allowedActions(from) {
  const actions = ORDER_STATE_ACTIONS[from];
  return Array.isArray(actions) ? [...actions] : [];
}

export function actorCanPerform(action, actor) {
  return Array.isArray(ORDER_ACTION_ACTORS[action]) && ORDER_ACTION_ACTORS[action].includes(actor);
}

/** 校验「状态下执行某动作」是否合法，返回 { from, action, to }。 */
export function assertAction(from, action) {
  assertOrderStatus(from, 'from');
  const to = targetStatusFor(action);
  if (!to) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, `未知的订单动作：${String(action)}`, {
      details: { from, action, allowedActions: allowedActions(from) },
    });
  }
  if (!canTransition(from, to) || !allowedActions(from).includes(action)) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, `订单状态 ${from} 不允许执行动作 ${action}`, {
      details: { from, action, to, allowedActions: allowedActions(from) },
    });
  }
  return { from, action, to };
}

/** 供页面/接口输出状态机描述。 */
export function describeOrderState(status) {
  assertOrderStatus(status);
  return {
    status,
    label: statusLabel(status),
    terminal: isTerminalStatus(status),
    next: nextStatuses(status).map((to) => ({ status: to, label: statusLabel(to) })),
    actions: allowedActions(status).map((action) => ({ action, label: ORDER_ACTION_LABELS[action] ?? action })),
  };
}
