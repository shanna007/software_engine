/**
 * FR-05 six-state order state machine (P2.T5 domain layer).
 *
 *   pending_payment --pay--> paid --prepare--> awaiting_delivery --complete--> completed
 *          |                  |                        |                            |
 *        cancel        open_after_sale          open_after_sale               open_after_sale
 *          v                  v                        v                            v
 *       cancelled <--refund-- after_sale --resolve_after_sale--> completed
 *       (terminal)
 *
 * This module is pure: it decides legality and actor permissions only. Persistence,
 * stock release, event log and audit entries are written atomically by
 * `order-service.mjs` inside one SQLite write transaction.
 * Any unregistered (status, action) pair throws
 * AppError(ORDER_INVALID_TRANSITION, 409, { from, action, allowedActions }).
 */
import {
  AppError,
  ERROR_CODES,
  ORDER_ACTIONS,
  ORDER_ACTION_LABELS,
  ORDER_STATUS,
  ORDER_STATUS_LABELS,
} from '../shared/index.mjs';

/** The six FR-05 statuses in lifecycle order. */
export const ORDER_STATES = Object.freeze([
  ORDER_STATUS.PENDING_PAYMENT,
  ORDER_STATUS.PAID,
  ORDER_STATUS.AWAITING_DELIVERY,
  ORDER_STATUS.COMPLETED,
  ORDER_STATUS.AFTER_SALE,
  ORDER_STATUS.CANCELLED,
]);

/** Statuses with no outgoing transition. */
export const TERMINAL_ORDER_STATUSES = Object.freeze([ORDER_STATUS.CANCELLED]);

/** @type {Readonly<Record<string, Readonly<Record<string, string>>>>} */
export const ORDER_TRANSITIONS = Object.freeze({
  [ORDER_STATUS.PENDING_PAYMENT]: Object.freeze({
    [ORDER_ACTIONS.PAY]: ORDER_STATUS.PAID,
    [ORDER_ACTIONS.CANCEL]: ORDER_STATUS.CANCELLED,
  }),
  [ORDER_STATUS.PAID]: Object.freeze({
    [ORDER_ACTIONS.PREPARE]: ORDER_STATUS.AWAITING_DELIVERY,
    [ORDER_ACTIONS.OPEN_AFTER_SALE]: ORDER_STATUS.AFTER_SALE,
  }),
  [ORDER_STATUS.AWAITING_DELIVERY]: Object.freeze({
    [ORDER_ACTIONS.COMPLETE]: ORDER_STATUS.COMPLETED,
    [ORDER_ACTIONS.OPEN_AFTER_SALE]: ORDER_STATUS.AFTER_SALE,
  }),
  [ORDER_STATUS.COMPLETED]: Object.freeze({
    [ORDER_ACTIONS.OPEN_AFTER_SALE]: ORDER_STATUS.AFTER_SALE,
  }),
  [ORDER_STATUS.AFTER_SALE]: Object.freeze({
    [ORDER_ACTIONS.RESOLVE_AFTER_SALE]: ORDER_STATUS.COMPLETED,
    [ORDER_ACTIONS.REFUND]: ORDER_STATUS.CANCELLED,
  }),
  [ORDER_STATUS.CANCELLED]: Object.freeze({}),
});

/** Side effects that must commit in the same transaction as each transition. */
export const ORDER_ACTION_EFFECTS = Object.freeze({
  [ORDER_ACTIONS.PAY]: 'set_paid_at_and_payment_succeeded',
  [ORDER_ACTIONS.CANCEL]: 'release_reserved_stock',
  [ORDER_ACTIONS.PREPARE]: 'set_shipped_and_shipped_at',
  [ORDER_ACTIONS.COMPLETE]: 'set_completed_at_and_open_reviews',
  [ORDER_ACTIONS.OPEN_AFTER_SALE]: 'open_after_sale_case',
  [ORDER_ACTIONS.RESOLVE_AFTER_SALE]: 'close_after_sale_case',
  [ORDER_ACTIONS.REFUND]: 'apply_refund_and_close_order',
});

/** Participant roles allowed to trigger each action (`system` = callback/job path). */
export const ORDER_ACTION_ACTORS = Object.freeze({
  [ORDER_ACTIONS.PAY]: Object.freeze(['system']),
  [ORDER_ACTIONS.CANCEL]: Object.freeze(['buyer', 'admin']),
  [ORDER_ACTIONS.PREPARE]: Object.freeze(['seller']),
  [ORDER_ACTIONS.COMPLETE]: Object.freeze(['buyer']),
  [ORDER_ACTIONS.OPEN_AFTER_SALE]: Object.freeze(['buyer']),
  [ORDER_ACTIONS.RESOLVE_AFTER_SALE]: Object.freeze(['admin']),
  [ORDER_ACTIONS.REFUND]: Object.freeze(['admin', 'system']),
});

export function isOrderStatus(status) {
  return typeof status === 'string' && Object.prototype.hasOwnProperty.call(ORDER_TRANSITIONS, status);
}

export function assertOrderStatus(status, errorCode = ERROR_CODES.ORDER_INVALID_TRANSITION) {
  if (!isOrderStatus(status)) {
    throw new AppError(errorCode, {
      message: `未知订单状态：${String(status)}`,
      details: { status, validStatuses: [...ORDER_STATES] },
    });
  }
  return status;
}

export function isTerminalOrderStatus(status) {
  return isOrderStatus(status) && allowedActions(status).length === 0;
}

/** @returns {string[]} action names legal from the given status */
export function allowedActions(status) {
  if (!isOrderStatus(status)) return [];
  return Object.keys(ORDER_TRANSITIONS[status]);
}

/** @returns {string|null} next status, or null when the transition is illegal */
export function nextOrderStatus(fromStatus, action) {
  if (!isOrderStatus(fromStatus)) return null;
  return ORDER_TRANSITIONS[fromStatus][action] ?? null;
}

export function canTransition(fromStatus, action) {
  return nextOrderStatus(fromStatus, action) !== null;
}

/**
 * Resolve a transition or throw ORDER_INVALID_TRANSITION (HTTP 409).
 * @returns {string} next status
 */
export function transitionOrder(fromStatus, action) {
  assertOrderStatus(fromStatus);
  const toStatus = nextOrderStatus(fromStatus, action);
  if (!toStatus) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, {
      message: `订单状态 ${ORDER_STATUS_LABELS[fromStatus] ?? fromStatus} 不允许操作「${ORDER_ACTION_LABELS[action] ?? String(action)}」`,
      details: { from: fromStatus, action, allowedActions: allowedActions(fromStatus) },
    });
  }
  return toStatus;
}

/** Alias kept for symmetry with the shared contract. */
export const assertOrderTransition = transitionOrder;

/** Non-throwing description of a candidate transition (used by UI/tests). */
export function describeOrderTransition(fromStatus, action) {
  const to = nextOrderStatus(fromStatus, action);
  if (!to) return null;
  return {
    from: fromStatus,
    action,
    to,
    effect: ORDER_ACTION_EFFECTS[action] ?? null,
    actors: [...(ORDER_ACTION_ACTORS[action] ?? [])],
  };
}

/** Participant roles the given user holds on an order row. */
export function orderActorRoles(order, user) {
  const roles = [];
  if (!order || !user) return roles;
  const buyerId = Number(order.buyer_id ?? order.buyerId);
  const sellerId = Number(order.seller_id ?? order.sellerId);
  if (buyerId === Number(user.id)) roles.push('buyer');
  if (sellerId === Number(user.id)) roles.push('seller');
  if (user.role === 'admin') roles.push('admin');
  return roles;
}

/** Primary actor role recorded on order_events / audit rows. */
export function resolveActorRole(order, user) {
  const roles = orderActorRoles(order, user);
  if (roles.includes('buyer')) return 'buyer';
  if (roles.includes('seller')) return 'seller';
  if (roles.includes('admin')) return 'admin';
  return 'system';
}

export function canUserPerformOrderAction(order, user, action) {
  assertOrderStatus(order?.status, ERROR_CODES.ORDER_NOT_FOUND);
  if (!canTransition(order.status, action)) return false;
  const allowed = ORDER_ACTION_ACTORS[action] ?? [];
  const actors = orderActorRoles(order, user);
  return actors.some((actor) => allowed.includes(actor));
}

/**
 * Full guard for an authenticated user action: validates the state transition first
 * (409 when illegal), then checks buyer/seller/admin participation (403).
 * @returns {string} next status
 */
export function assertOrderActionAllowed(order, user, action) {
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  const toStatus = transitionOrder(order.status, action);
  const allowed = ORDER_ACTION_ACTORS[action] ?? [];
  const actors = orderActorRoles(order, user);
  if (!actors.some((actor) => allowed.includes(actor))) {
    throw new AppError(ERROR_CODES.ORDER_FORBIDDEN, {
      message: '当前用户无权对该订单执行此操作',
      details: { action, from: order.status, requiredActors: allowed, userActors: actors },
    });
  }
  return toStatus;
}
