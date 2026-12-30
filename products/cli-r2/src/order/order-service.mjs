/**
 * FR-05 / NFR-07 order state machine service (P2.T5).
 *
 * Each action runs in ONE SQLite write transaction (BEGIN IMMEDIATE via
 * withWriteTransaction):
 *   1. load the order from SQLite (never from process memory),
 *   2. enforce participant access (ORDER_FORBIDDEN 403),
 *   3. resolve the state transition (ORDER_INVALID_TRANSITION 409),
 *   4. apply the row update with status+version guard, side effects
 *      (stock release on cancel) and append an order_events row,
 *   5. append an audit_logs row; everything rolls back together on any error.
 *
 * `refund` delegates to the shared refund core so refunds, the order close-out,
 * payment status and compensation queue stay inside this same transaction.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  LOG_EVENTS,
  appendAuditLog,
  assertOrderAccess,
  logEvent,
  parseOrderActionInput,
  withWriteTransaction,
} from '../shared/index.mjs';
import { refundOrderCore } from '../services/refund-service.mjs';
import {
  ORDER_ACTION_ACTORS,
  allowedActions,
  assertOrderActionAllowed,
  isTerminalOrderStatus,
  orderActorRoles,
  resolveActorRole,
} from './state-machine.mjs';
import {
  applyTransitionRow,
  findOrderRow,
  insertOrderEvent,
  loadPublicOrder,
  queryOrdersForUser,
  releaseReservedStock,
} from './order-repository.mjs';

/** List orders visible to the current user (buyer by default, seller via role). */
export function listOrdersForUser(db, { user, role = null } = {}) {
  if (!user) throw new AppError(ERROR_CODES.UNAUTHORIZED);
  return queryOrdersForUser(db, { user, role });
}

/** Fetch one order after participant/admin access check. */
export function getOrderForUser(db, { user, idOrOrderNo } = {}) {
  const order = findOrderRow(db, idOrOrderNo);
  assertOrderAccess(order, user);
  return loadPublicOrder(db, order.id);
}

/**
 * Snapshot of what the given user may do next on an order: the raw state-machine
 * actions plus the subset this user is allowed to trigger (role-filtered).
 */
export function describeOrderForActor(order, user) {
  const legal = allowedActions(order.status);
  const roles = orderActorRoles(order, user);
  const permitted = legal.filter((action) => {
    const actors = ORDER_ACTION_ACTORS[action] ?? [];
    return roles.some((role) => actors.includes(role));
  });
  return {
    status: order.status,
    allowedActions: legal,
    permittedActions: permitted,
    terminal: isTerminalOrderStatus(order.status),
    actorRoles: roles,
  };
}

/**
 * Apply a state-machine action such as cancel/prepare/complete/open_after_sale/
 * resolve_after_sale/refund. Returns the refreshed public order plus metadata.
 */
export function applyOrderAction(db, {
  user,
  idOrOrderNo,
  input,
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const parsed = parseOrderActionInput(input ?? {});
  const stamp = new Date(now).toISOString();

  const result = withWriteTransaction(db, () => {
    const order = findOrderRow(db, idOrOrderNo);
    assertOrderAccess(order, user);

    if (parsed.action === 'refund') {
      const refundResult = refundOrderCore(db, {
        user, order, input: input ?? {}, requestId, ip, now,
      });
      return { action: 'refund', refundResult, order: refundResult.order };
    }

    // State legality is checked before role permission: an illegal action on a
    // valid order always yields 409 ORDER_INVALID_TRANSITION, never 403.
    const nextStatus = assertOrderActionAllowed(order, user, parsed.action);
    const actorRole = resolveActorRole(order, user);
    const before = { status: order.status, version: order.version };

    let releasedStock = null;
    if (parsed.action === 'cancel') {
      releasedStock = releaseReservedStock(db, { orderId: order.id, stamp });
    }
    applyTransitionRow(db, {
      order, nextStatus, action: parsed.action, reason: parsed.reason ?? null, stamp,
    });
    insertOrderEvent(db, {
      orderId: order.id,
      fromStatus: order.status,
      toStatus: nextStatus,
      action: parsed.action,
      actorId: Number(user.id),
      actorRole,
      reason: parsed.reason ?? null,
      stamp,
    });
    appendAuditLog(db, {
      actorId: Number(user.id),
      actorRole: user.role,
      action: parsed.action === 'cancel' ? AUDIT_ACTIONS.ORDER_CANCEL : AUDIT_ACTIONS.ORDER_TRANSITION,
      objectType: 'order',
      objectId: order.id,
      orderNo: order.order_no,
      before,
      after: {
        status: nextStatus,
        action: parsed.action,
        ...(releasedStock ? { releasedStock } : {}),
      },
      reason: parsed.reason ?? null,
      requestId,
      ip,
      now,
    });
    const itemCount = db.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM order_items WHERE order_id = ?')
      .get(order.id).n;
    return {
      action: parsed.action,
      order: loadPublicOrder(db, order.id),
      log: {
        orderNo: order.order_no,
        checkoutGroupNo: order.checkout_group_no,
        buyerId: Number(order.buyer_id),
        sellerId: Number(order.seller_id),
        totalAmountCents: order.total_amount_cents,
        itemCount: Number(itemCount),
        fromStatus: order.status,
        toStatus: nextStatus,
        requestId,
        actorId: Number(user.id),
        actorRole,
      },
    };
  });

  if (result.action === 'cancel') logEvent(LOG_EVENTS.ORDER_CANCELLED, result.log);
  return result;
}
