/**
 * SQLite persistence helpers for the FR-05 order state machine (NFR-07).
 * Every read/write goes through node:sqlite prepared statements against the
 * real `orders`, `order_items`, `order_events` and `products` tables; there is
 * no in-process cache or Map holding order state. Callers are responsible for
 * opening a write transaction (`withWriteTransaction`) around mutations.
 */
import {
  AppError,
  ERROR_CODES,
  LIMITS,
  ORDER_STATUS,
  publicOrder,
} from '../shared/index.mjs';

/** Look up an order by numeric id first, then by order_no. Throws ORDER_NOT_FOUND. */
export function findOrderRow(db, idOrOrderNo) {
  const raw = String(idOrOrderNo ?? '').trim();
  if (!raw) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  if (/^\d+$/.test(raw)) {
    const byId = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(raw));
    if (byId) return byId;
  }
  const byNo = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(raw);
  if (!byNo) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderNo: raw } });
  return byNo;
}

export function loadOrderItems(db, orderId) {
  return db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
}

/** Serialized order as exposed by the HTTP layer, always read fresh from SQLite. */
export function loadPublicOrder(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId } });
  return publicOrder(row, loadOrderItems(db, orderId));
}

/** Buyer list (default), seller list (`role='seller'`) or admin all-list (`role='all'`). */
export function queryOrdersForUser(db, { user, role = null } = {}) {
  const safeRole = role === null || role === undefined || role === '' ? 'buyer' : String(role);
  let rows;
  if (safeRole === 'seller') {
    rows = db.prepare('SELECT * FROM orders WHERE seller_id = ? ORDER BY id DESC').all(user.id);
  } else if (safeRole === 'all' && user?.role === 'admin') {
    rows = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
  } else {
    rows = db.prepare('SELECT * FROM orders WHERE buyer_id = ? ORDER BY id DESC').all(user.id);
  }
  const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id');
  return rows.map((row) => publicOrder(row, itemsStmt.all(row.id)));
}

/** Append-only order event stream, oldest first. */
export function loadOrderEvents(db, orderId) {
  return db.prepare(`
    SELECT id, order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at
    FROM order_events WHERE order_id = ? ORDER BY id
  `).all(orderId);
}

export function insertOrderEvent(db, {
  orderId, fromStatus, toStatus, action, actorId, actorRole, reason = null, stamp,
}) {
  const result = db.prepare(`
    INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(orderId, fromStatus ?? null, toStatus, action, actorId ?? null, actorRole ?? 'system', reason ?? null, stamp);
  return Number(result.lastInsertRowid);
}

/**
 * Return reserved quantities to product stock for a cancelled order. The clamp
 * keeps stock within the schema's documented 0..LIMITS.PRODUCT_STOCK_MAX range.
 * @returns {{ productId: number, quantity: number }[]}
 */
export function releaseReservedStock(db, { orderId, stamp }) {
  const items = loadOrderItems(db, orderId);
  const max = LIMITS.PRODUCT_STOCK_MAX;
  const release = db.prepare(`
    UPDATE products
    SET stock = CASE WHEN stock + ? > ? THEN ? ELSE stock + ? END,
        updated_at = ?
    WHERE id = ?
  `);
  const released = [];
  for (const item of items) {
    const quantity = Number(item.quantity);
    const result = release.run(quantity, max, max, quantity, stamp, item.product_id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, {
        message: `释放库存失败：商品 ${item.product_id} 不存在`,
        details: { orderId, productId: Number(item.product_id) },
      });
    }
    released.push({ productId: Number(item.product_id), quantity });
  }
  return released;
}

/**
 * Conditional UPDATE that moves the order row from `order.status` to `nextStatus`.
 * The `status` and `version` predicates make the write safe against concurrent
 * transitions on other connections: the loser sees zero changed rows and gets
 * ORDER_INVALID_TRANSITION, which rolls its transaction back.
 */
export function applyTransitionRow(db, { order, nextStatus, action, reason = null, stamp }) {
  const sets = ['status = ?', 'updated_at = ?', 'version = version + 1'];
  const params = [nextStatus, stamp];
  if (action === 'pay') {
    sets.push('paid_at = COALESCE(paid_at, ?)');
    params.push(stamp);
  } else if (action === 'cancel') {
    if (order.status !== ORDER_STATUS.CANCELLED) {
      sets.push('cancelled_at = ?');
      params.push(stamp);
    }
    sets.push('cancel_reason = ?');
    params.push(reason ?? null);
  } else if (action === 'prepare') {
    sets.push('shipped = 1', 'shipped_at = ?');
    params.push(stamp);
  } else if (action === 'complete') {
    sets.push('completed_at = ?');
    params.push(stamp);
  }
  const result = db.prepare(`
    UPDATE orders SET ${sets.join(', ')} WHERE id = ? AND status = ? AND version = ?
  `).run(...params, order.id, order.status, order.version);
  if (Number(result.changes) !== 1) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, {
      message: '订单状态已被其他请求修改，请刷新后重试',
      details: { from: order.status, action, allowedActions: [] },
    });
  }
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
}
