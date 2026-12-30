/**
 * FR-04 / FR-05 cart checkout + order state machine service.
 * Batch checkout reserves stock with conditional UPDATE statements and splits
 * orders per seller inside ONE SQLite write transaction (BEGIN IMMEDIATE).
 * Any insufficient stock rolls the whole batch back: no oversell without any
 * process-level lock.
 */
import { randomBytes } from 'node:crypto';
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  LOG_EVENTS,
  appendAuditLog,
  assertOrderAccess,
  assertOrderActionAllowed,
  invalid,
  logEvent,
  mulCents,
  parseOrderActionInput,
  parseOrderInput,
  publicOrder,
  sumCents,
  withWriteTransaction,
} from '../shared/index.mjs';
import { findOrderRow, loadPublicOrder, refundOrderCore } from './refund-service.mjs';

const PROVIDER = 'campus-sandbox-pay';

function compact(iso) {
  return iso.replace(/[-:TZ.]/g, '').slice(0, 14);
}

function makeNo(prefix, iso, bytes = 4) {
  return `${prefix}${compact(iso)}${randomBytes(bytes).toString('hex').toUpperCase()}`;
}

function loadPublicById(db, orderId) {
  return loadPublicOrder(db, orderId);
}

/**
 * Create one order per seller for the given items (or the caller's cart).
 * @returns {{ checkoutGroupNo: string, orders: object[] }}
 */
export function createOrders(db, {
  user,
  input = {},
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const parsed = parseOrderInput(input ?? {});
  const useCart = input?.useCart === true || input?.useCart === 'true' || input?.useCart === 1
    || input?.useCart === '1' || !parsed.items;
  const stamp = new Date(now).toISOString();
  const checkoutGroupNo = makeNo('CHK', stamp, 3);

  const result = withWriteTransaction(db, () => {
    let requested = parsed.items;
    if (useCart) {
      requested = db.prepare('SELECT product_id AS productId, quantity FROM cart_items WHERE user_id = ? ORDER BY added_at, product_id')
        .all(user.id)
        .map((row) => ({ productId: Number(row.productId), quantity: Number(row.quantity) }));
    }
    if (!requested || requested.length === 0) throw new AppError(ERROR_CODES.CART_EMPTY);

    const lines = [];
    for (const item of requested) {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.productId);
      if (!product) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: item.productId } });
      if (product.status !== 'published') {
        throw new AppError(ERROR_CODES.PRODUCT_NOT_PUBLISHED, { details: { productId: item.productId, status: product.status } });
      }
      if (Number(product.seller_id) === Number(user.id)) throw invalid('items', '不能购买自己发布的商品');
      const reserved = db.prepare(`
        UPDATE products SET stock = stock - ?, updated_at = ?
        WHERE id = ? AND status = 'published' AND stock >= ?
      `).run(item.quantity, stamp, product.id, item.quantity);
      if (Number(reserved.changes) !== 1) {
        throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
          message: `商品「${product.title}」库存不足，下单已拒绝`,
          details: { productId: Number(product.id), requested: item.quantity, stock: Number(product.stock) },
        });
      }
      lines.push({ product, quantity: item.quantity, subtotalCents: mulCents(product.price_cents, item.quantity) });
    }

    const groups = new Map();
    for (const line of lines) {
      const sellerId = Number(line.product.seller_id);
      if (!groups.has(sellerId)) groups.set(sellerId, []);
      groups.get(sellerId).push(line);
    }

    const created = [];
    for (const [sellerId, sellerLines] of groups) {
      const goodsCents = sumCents(sellerLines.map((line) => line.subtotalCents));
      const orderNo = makeNo('ORD', stamp);
      const pickupCampus = parsed.pickupCampus ?? sellerLines[0].product.campus ?? '主校区';
      const inserted = db.prepare(`
        INSERT INTO orders
          (order_no, checkout_group_no, buyer_id, seller_id, status, goods_amount_cents,
           handling_fee_cents, total_amount_cents, pickup_campus, pickup_note, contact_name,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, 'pending_payment', ?, 0, ?, ?, ?, ?, ?, ?)
      `).run(
        orderNo, checkoutGroupNo, Number(user.id), sellerId, goodsCents, goodsCents,
        pickupCampus, parsed.pickupNote ?? null, parsed.contactName ?? null, stamp, stamp,
      );
      const orderId = Number(inserted.lastInsertRowid);
      for (const line of sellerLines) {
        db.prepare(`
          INSERT INTO order_items
            (order_id, product_id, title_snapshot, condition_grade_snapshot, unit_price_cents, quantity, subtotal_cents)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(orderId, line.product.id, line.product.title, line.product.condition_grade,
          line.product.price_cents, line.quantity, line.subtotalCents);
      }
      db.prepare(`
        INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
        VALUES (?, NULL, 'pending_payment', 'create', ?, 'buyer', NULL, ?)
      `).run(orderId, Number(user.id), stamp);
      db.prepare(`
        INSERT INTO payments (order_id, provider, status, amount_cents, created_at, updated_at)
        VALUES (?, ?, 'pending', ?, ?, ?)
      `).run(orderId, PROVIDER, goodsCents, stamp, stamp);
      appendAuditLog(db, {
        actorId: Number(user.id),
        actorRole: user.role,
        action: AUDIT_ACTIONS.ORDER_CREATE,
        objectType: 'order',
        objectId: orderId,
        orderNo,
        after: {
          status: 'pending_payment', totalAmountCents: goodsCents, buyerId: Number(user.id),
          sellerId, checkoutGroupNo, itemCount: sellerLines.reduce((sum, line) => sum + line.quantity, 0),
        },
        requestId,
        ip,
        now,
      });
      created.push({ orderId, orderNo, sellerId, totalAmountCents: goodsCents });
    }

    if (useCart) {
      for (const line of lines) {
        db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(user.id, line.product.id);
      }
    }
    return created;
  });

  const orders = result.map((entry) => {
    const order = loadPublicById(db, entry.orderId);
    logEvent(LOG_EVENTS.ORDER_CREATED, {
      orderNo: entry.orderNo,
      checkoutGroupNo,
      buyerId: Number(user.id),
      sellerId: entry.sellerId,
      totalAmountCents: entry.totalAmountCents,
      itemCount: entry.itemCount,
      requestId,
      actorId: Number(user.id),
      actorRole: user.role,
    });
    return order;
  });
  return { checkoutGroupNo, orders, order: orders[0] };
}

/** List orders for the current user (buyer by default, seller with role=seller, admin may view all). */
export function listOrdersForUser(db, { user, role = null } = {}) {
  const safeRole = role === null || role === undefined || role === '' ? 'buyer' : String(role);
  let rows;
  if (safeRole === 'seller') {
    rows = db.prepare('SELECT * FROM orders WHERE seller_id = ? ORDER BY id DESC').all(user.id);
  } else if (safeRole === 'all' && user.role === 'admin') {
    rows = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
  } else {
    rows = db.prepare('SELECT * FROM orders WHERE buyer_id = ? ORDER BY id DESC').all(user.id);
  }
  const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id');
  return rows.map((row) => publicOrder(row, itemsStmt.all(row.id)));
}

/** Fetch a single order after participant/admin access check. */
export function getOrderForUser(db, { user, idOrOrderNo } = {}) {
  const order = findOrderRow(db, idOrOrderNo);
  assertOrderAccess(order, user);
  return loadPublicOrder(db, order.id);
}

/** Apply a state-machine action (cancel/prepare/complete/open_after_sale/...). */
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
    const nextStatus = assertOrderActionAllowed(order, user, parsed.action);
    const actorRole = Number(order.buyer_id) === Number(user.id)
      ? 'buyer'
      : Number(order.seller_id) === Number(user.id) ? 'seller' : 'admin';
    const before = { status: order.status };
    if (parsed.action === 'cancel') {
      const items = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?').all(order.id);
      for (const item of items) {
        db.prepare(`
          UPDATE products
          SET stock = CASE WHEN stock + ? > 9999 THEN 9999 ELSE stock + ? END, updated_at = ?
          WHERE id = ?
        `).run(item.quantity, item.quantity, stamp, item.product_id);
      }
      db.prepare(`
        UPDATE orders SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ?, version = version + 1
        WHERE id = ?
      `).run(stamp, parsed.reason ?? null, stamp, order.id);
    } else if (parsed.action === 'prepare') {
      db.prepare(`
        UPDATE orders SET status = 'awaiting_delivery', shipped = 1, shipped_at = ?, updated_at = ?, version = version + 1
        WHERE id = ?
      `).run(stamp, stamp, order.id);
    } else if (parsed.action === 'complete') {
      db.prepare(`
        UPDATE orders SET status = 'completed', completed_at = ?, updated_at = ?, version = version + 1
        WHERE id = ?
      `).run(stamp, stamp, order.id);
    } else {
      db.prepare('UPDATE orders SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?')
        .run(nextStatus, stamp, order.id);
    }
    db.prepare(`
      INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(order.id, order.status, nextStatus, parsed.action, Number(user.id), actorRole, parsed.reason ?? null, stamp);
    appendAuditLog(db, {
      actorId: Number(user.id),
      actorRole: user.role,
      action: AUDIT_ACTIONS.ORDER_TRANSITION,
      objectType: 'order',
      objectId: order.id,
      orderNo: order.order_no,
      before,
      after: { status: nextStatus, action: parsed.action },
      reason: parsed.reason ?? null,
      requestId,
      ip,
      now,
    });
    return {
      action: parsed.action,
      order: loadPublicOrder(db, order.id),
      log: {
        orderNo: order.order_no, checkoutGroupNo: order.checkout_group_no, buyerId: Number(order.buyer_id),
        sellerId: Number(order.seller_id), totalAmountCents: order.total_amount_cents,
        itemCount: db.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM order_items WHERE order_id = ?').get(order.id).n,
        requestId, actorId: Number(user.id), actorRole: user.role,
      },
    };
  });
  if (result.action === 'cancel') logEvent(LOG_EVENTS.ORDER_CANCELLED, result.log);
  return result;
}
