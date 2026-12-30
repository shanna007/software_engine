/**
 * 订单资源的权限边界（FR-13）：仅买家/卖家可读取与操作；管理员仅可读详情（allowAdmin）；
 * 支付/退款系统的内部动作（pay_success / refund_closed）经 HTTP 调用一律 403 并写审计。
 * 所有合法状态变更在 SQLite 写事务内完成并追加审计，不直接改写状态字段绕过事务。
 */
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { AUDIT_ACTIONS, ORDER_STATUS } from '../shared/constants.mjs';
import { LOG_EVENTS } from '../shared/logging.mjs';
import {
  ORDER_ACTIONS, ORDER_ACTION_VALUES, actorCanPerform, assertAction,
} from '../shared/order-state.mjs';
import { orderParticipantRole } from '../shared/permissions.mjs';
import { nowIso } from '../shared/time.mjs';
import { withWriteTransaction } from './db.mjs';
import { writeAudit } from './audit.mjs';
import { forbiddenError } from './permissions.mjs';

const SYSTEM_ONLY_ACTIONS = new Set([ORDER_ACTIONS.PAY_SUCCESS, ORDER_ACTIONS.REFUND_CLOSED]);

const TIMESTAMP_COLUMN = Object.freeze({
  [ORDER_STATUS.PAID]: 'paid_at',
  [ORDER_STATUS.PENDING_DELIVERY]: 'delivery_started_at',
  [ORDER_STATUS.COMPLETED]: 'completed_at',
  [ORDER_STATUS.AFTER_SALE]: 'after_sale_at',
  [ORDER_STATUS.CANCELLED]: 'cancelled_at',
});

export function findOrder(db, idOrOrderNo) {
  if (typeof idOrOrderNo !== 'string' || idOrOrderNo.trim() === '') return null;
  const key = idOrOrderNo.trim();
  return db.prepare('SELECT * FROM orders WHERE id = ? OR order_no = ?').get(key, key) ?? null;
}

/** 订单行 → 公开订单对象（不含任何用户敏感字段）。 */
export function orderView(row) {
  if (!row) return null;
  return {
    id: row.id,
    orderNo: row.order_no,
    buyerId: row.buyer_id,
    sellerId: row.seller_id,
    status: row.status,
    fulfillment: row.fulfillment,
    pickupCampus: row.pickup_campus,
    itemsTotalCents: row.items_total_cents,
    totalCents: row.total_cents,
    itemCount: row.item_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at ?? null,
    deliveryStartedAt: row.delivery_started_at ?? null,
    completedAt: row.completed_at ?? null,
    afterSaleAt: row.after_sale_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
  };
}

/** 订单详情访问校验：买家/卖家放行；allowAdmin=true 时管理员放行；其余 403（含参与者权限点）。 */
export function assertOrderReadAccess(order, user, { allowAdmin = false } = {}) {
  if (!user || !user.role) {
    throw new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', {
      details: { loginUrl: '/profile' },
    });
  }
  if (allowAdmin && user.role === 'admin') return 'admin';
  const participant = orderParticipantRole(order, user);
  if (participant) return participant;
  throw forbiddenError('无权访问该订单', {
    permission: 'order:participant',
    orderId: order.id,
    role: user.role,
  });
}

/**
 * 执行订单动作（真实 SQLite 写事务）。权限顺序：
 * 1) 系统专属动作 → 403；2) 非参与者 → 403；3) 状态迁移非法 → 409；4) 身份不允许该动作 → 403。
 * @returns {object} 更新后的订单视图
 */
export function applyOrderAction(db, { order, user, action, reason = null, ip = null, logger = null }) {
  const actionName = typeof action === 'string' ? action : null;
  const knownAction = actionName !== null && ORDER_ACTION_VALUES.includes(actionName);
  if (knownAction && SYSTEM_ONLY_ACTIONS.has(actionName)) {
    throw forbiddenError('该动作仅允许支付/退款系统内部触发', {
      permission: `order:action:${actionName}`,
      orderId: order.id,
      role: user.role,
    });
  }
  // 先做资源归属校验：非参与者对他人订单发起的任何动作（即使动作名非法）都先返回 403 并写审计。
  let actor = orderParticipantRole(order, user);
  if (!actor) {
    if (user.role === 'admin' && actionName === ORDER_ACTIONS.CLOSE_AFTER_SALE) {
      actor = 'admin';
    } else {
      throw forbiddenError('无权操作该订单', {
        permission: 'order:participant',
        orderId: order.id,
        role: user.role,
      });
    }
  }
  if (!knownAction) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, `未知的订单动作：${String(action)}`, {
      details: { action: String(action), allowed: [...ORDER_ACTION_VALUES] },
    });
  }
  const transition = assertAction(order.status, actionName);
  if (!actorCanPerform(actionName, actor)) {
    throw forbiddenError('当前订单身份无权执行该动作', {
      permission: `order:action:${actionName}`,
      orderId: order.id,
      role: user.role,
    });
  }

  const now = nowIso();
  const timestampColumn = TIMESTAMP_COLUMN[transition.to] ?? null;
  const updated = withWriteTransaction(db, (tx) => {
    const timestampSql = timestampColumn ? `, ${timestampColumn} = ?` : '';
    const params = timestampColumn
      ? [transition.to, now, now, order.id, order.status]
      : [transition.to, now, order.id, order.status];
    const result = tx.prepare(`
      UPDATE orders SET status = ?, updated_at = ?${timestampSql}
      WHERE id = ? AND status = ?
    `).run(...params);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, '订单状态已变化，请刷新后重试', {
        details: { orderId: order.id, from: order.status, action: actionName },
      });
    }
    writeAudit(tx, {
      actorId: user.id,
      actorRole: user.role,
      action: actionName === ORDER_ACTIONS.CANCEL ? AUDIT_ACTIONS.ORDER_CANCELLED : AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
      objectType: 'order',
      objectId: order.id,
      orderNo: order.order_no,
      beforeState: { status: order.status },
      afterState: { status: transition.to },
      reason: typeof reason === 'string' && reason.trim() ? reason.trim() : actionName,
      ip,
      createdAt: now,
    });
    return tx.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  });

  if (logger) {
    const fields = {
      orderId: order.id, orderNo: order.order_no, actorId: user.id,
      from: transition.from, to: transition.to,
    };
    if (actionName === ORDER_ACTIONS.CANCEL) logger.info(LOG_EVENTS.ORDER_CANCELLED, fields);
    else logger.info(LOG_EVENTS.ORDER_STATUS_CHANGED, { ...fields, action: actionName });
  }
  return orderView(updated);
}
