/**
 * FR-04 batch checkout: turn explicit items or the caller's persistent cart
 * into one order per seller inside a single SQLite write transaction.
 *
 * Stock is reserved with conditional UPDATE statements
 * (`... WHERE status='published' AND stock >= ?`). If ANY line cannot be
 * reserved the whole transaction rolls back: no partial order, no partial
 * stock decrement and no cart clearing. No process-level lock is involved;
 * serialization comes from SQLite's BEGIN IMMEDIATE write lock, so multiple
 * connections/processes racing for the same stock can never oversell.
 */
import { randomBytes } from 'node:crypto';
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  LOG_EVENTS,
  PAYMENT_PROVIDER_SANDBOX,
  appendAuditLog,
  invalid,
  logEvent,
  mulCents,
  parseOrderInput,
  publicOrder,
  sumCents,
  withWriteTransaction,
} from '../shared/index.mjs';
import { clearCartItems } from './cart-repository.mjs';

function compact(iso) {
  return iso.replace(/[-:TZ.]/g, '').slice(0, 14);
}

function makeReference(prefix, iso, bytes) {
  return `${prefix}${compact(iso)}${randomBytes(bytes).toString('hex').toUpperCase()}`;
}

function loadPublicOrder(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
  return publicOrder(row, items);
}

/** Resolve requested lines from explicit input or the persisted cart table. */
function resolveRequestedLines(db, userId, parsed, useCart) {
  if (!useCart) return parsed.items;
  return db.prepare(`
    SELECT product_id AS productId, quantity
    FROM cart_items WHERE user_id = ?
    ORDER BY added_at, product_id
  `).all(userId).map((row) => ({ productId: Number(row.productId), quantity: Number(row.quantity) }));
}

/**
 * Reserve stock for every requested line and snapshot product data for the
 * order items. Throws STOCK_INSUFFICIENT (409) on the first line that cannot
 * be reserved, which rolls back earlier reservations in this transaction.
 */
function reserveLines(db, { user, requested, stamp }) {
  const selectProduct = db.prepare('SELECT * FROM products WHERE id = ?');
  const reserveStock = db.prepare(`
    UPDATE products SET stock = stock - ?, updated_at = ?
    WHERE id = ? AND status = 'published' AND stock >= ?
  `);
  const lines = [];
  for (const item of requested) {
    const product = selectProduct.get(item.productId);
    if (!product) {
      throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: item.productId } });
    }
    if (product.status !== 'published') {
      throw new AppError(ERROR_CODES.PRODUCT_NOT_PUBLISHED, {
        details: { productId: item.productId, status: product.status },
      });
    }
    if (Number(product.seller_id) === Number(user.id)) {
      throw invalid('items', '不能购买自己发布的商品');
    }
    const reserved = reserveStock.run(item.quantity, stamp, product.id, item.quantity);
    if (Number(reserved.changes) !== 1) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: `商品「${product.title}」库存不足，下单已拒绝`,
        details: { productId: Number(product.id), requested: item.quantity, stock: Number(product.stock) },
      });
    }
    lines.push({
      product,
      quantity: item.quantity,
      subtotalCents: mulCents(product.price_cents, item.quantity),
    });
  }
  return lines;
}

/** Group reserved lines by seller, preserving first-seen seller order. */
function groupBySeller(lines) {
  const groups = new Map();
  for (const line of lines) {
    const sellerId = Number(line.product.seller_id);
    if (!groups.has(sellerId)) groups.set(sellerId, []);
    groups.get(sellerId).push(line);
  }
  return groups;
}

function insertSellerOrder(db, {
  user, sellerId, sellerLines, checkoutGroupNo, parsed, stamp, requestId, ip, now,
}) {
  const goodsCents = sumCents(sellerLines.map((line) => line.subtotalCents));
  const orderNo = makeReference('ORD', stamp, 4);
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
  const insertItem = db.prepare(`
    INSERT INTO order_items
      (order_id, product_id, title_snapshot, condition_grade_snapshot, unit_price_cents, quantity, subtotal_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const line of sellerLines) {
    insertItem.run(
      orderId, line.product.id, line.product.title, line.product.condition_grade,
      line.product.price_cents, line.quantity, line.subtotalCents,
    );
  }
  db.prepare(`
    INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
    VALUES (?, NULL, 'pending_payment', 'create', ?, 'buyer', NULL, ?)
  `).run(orderId, Number(user.id), stamp);
  db.prepare(`
    INSERT INTO payments (order_id, provider, status, amount_cents, created_at, updated_at)
    VALUES (?, ?, 'pending', ?, ?, ?)
  `).run(orderId, PAYMENT_PROVIDER_SANDBOX, goodsCents, stamp, stamp);
  const itemCount = sellerLines.reduce((sum, line) => sum + line.quantity, 0);
  appendAuditLog(db, {
    actorId: Number(user.id),
    actorRole: user.role,
    action: AUDIT_ACTIONS.ORDER_CREATE,
    objectType: 'order',
    objectId: orderId,
    orderNo,
    after: {
      status: 'pending_payment', totalAmountCents: goodsCents, buyerId: Number(user.id),
      sellerId, checkoutGroupNo, itemCount,
    },
    requestId,
    ip,
    now,
  });
  return { orderId, orderNo, sellerId, totalAmountCents: goodsCents, itemCount };
}

/**
 * Create one order per seller for the given items (or the caller's cart).
 * @returns {{ checkoutGroupNo: string, orders: object[], order: object }}
 */
export function createOrders(db, {
  user,
  input = {},
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  if (!user || user.id === undefined || user.id === null) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  }
  const parsed = parseOrderInput(input ?? {});
  const useCart = input?.useCart === true || input?.useCart === 'true' || input?.useCart === 1
    || input?.useCart === '1' || !parsed.items;
  const stamp = new Date(now).toISOString();
  const checkoutGroupNo = makeReference('CHK', stamp, 3);

  const created = withWriteTransaction(db, () => {
    const requested = resolveRequestedLines(db, Number(user.id), parsed, useCart);
    if (!requested || requested.length === 0) throw new AppError(ERROR_CODES.CART_EMPTY);
    const lines = reserveLines(db, { user, requested, stamp });
    const groups = groupBySeller(lines);
    const entries = [];
    for (const [sellerId, sellerLines] of groups) {
      entries.push(insertSellerOrder(db, {
        user, sellerId, sellerLines, checkoutGroupNo, parsed, stamp, requestId, ip, now,
      }));
    }
    if (useCart) clearCartItems(db, Number(user.id), lines.map((line) => Number(line.product.id)));
    return entries;
  });

  const orders = created.map((entry) => {
    const order = loadPublicOrder(db, entry.orderId);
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
