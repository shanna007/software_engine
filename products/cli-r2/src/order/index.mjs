/**
 * P2.T5 order state machine module (FR-05 / NFR-07).
 *
 * - `state-machine.mjs`: pure six-state machine (pending_payment, paid,
 *   awaiting_delivery, completed, after_sale, cancelled), transition table,
 *   actor-role guards and ORDER_INVALID_TRANSITION (409) error contract.
 * - `order-repository.mjs`: node:sqlite queries/updates for orders, order items,
 *   order events and stock release; no in-memory order state.
 * - `order-service.mjs`: transactional action application (row update, stock
 *   release, order event, audit log in ONE write transaction).
 *
 * Usage:
 *   import { applyOrderAction, transitionOrder, allowedActions } from '../order/index.mjs';
 */
export {
  ORDER_ACTIONS,
  ORDER_ACTION_LABELS,
  ORDER_STATUS,
  ORDER_STATUS_LABELS,
} from '../shared/index.mjs';

export {
  ORDER_ACTION_ACTORS,
  ORDER_ACTION_EFFECTS,
  ORDER_STATES,
  ORDER_TRANSITIONS,
  TERMINAL_ORDER_STATUSES,
  allowedActions,
  assertOrderActionAllowed,
  assertOrderStatus,
  assertOrderTransition,
  canTransition,
  canUserPerformOrderAction,
  describeOrderTransition,
  isOrderStatus,
  isTerminalOrderStatus,
  nextOrderStatus,
  orderActorRoles,
  resolveActorRole,
  transitionOrder,
} from './state-machine.mjs';

export {
  applyTransitionRow,
  findOrderRow,
  insertOrderEvent,
  loadOrderEvents,
  loadOrderItems,
  loadPublicOrder,
  queryOrdersForUser,
  releaseReservedStock,
} from './order-repository.mjs';

export {
  applyOrderAction,
  describeOrderForActor,
  getOrderForUser,
  listOrdersForUser,
} from './order-service.mjs';
