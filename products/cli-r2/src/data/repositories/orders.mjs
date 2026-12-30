/**
 * P2.T10 order repository: orders, order_items and the order_events log.
 * Money is validated as integer cents and cross-checked against item subtotals
 * (NFR-02). Creation, cancellation (stock release), payment marking and state
 * transitions run in SQLite write transactions with conditional guards, so
 * concurrent workers cannot double-apply a transition or oversell (NFR-03).
 */
import { randomBytes } from 'node:crypto';
import {
  AppError, ERROR_CODES, LIMITS, ORDER_STATUS_VALUES, PRODUCT_CONDITIONS, allowedActions,
  invalid, nextOrderStatus, optionalString, parseEnum, parseId, parseInteger, requireString, sumCents,
} from '../../shared/index.mjs';
import { addCents, cents, mulCents, positiveCents } from '../money.mjs';
import { writeTransaction } from '../transaction.mjs';
import { releaseStock } from './catalog.mjs';

/** Transitions handled purely by status guards; pay/cancel/refund have dedicated ops. */
const SIMPLE_TRANSITIONS = Object.freeze(['prepare', 'complete', 'open_after_sale', 'resolve_after_sale']);

const iso = (now) => new Date(now).toISOString();
const compact = (stamp) => stamp.replace(/[-:TZ.]/g, '').slice(0, 14);

/** Unique, sortable order number: ORD + UTC timestamp + random hex. */
export function generateOrderNo(now = new Date(), prefix = 'ORD') {
  return `${prefix}${compact(iso(now))}${randomBytes(4).toString('hex').toUpperCase()}`;
}

/** Checkout group number shared by sibling orders split per seller. */
export function generateCheckoutGroupNo(now = new Date()) {
  return `CHK${compact(iso(now))}${randomBytes(3).toString('hex').toUpperCase()}`;
}

export function findOrderById(db, orderId) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(parseId(orderId, 'orderId')) ?? null;
}

export function findOrderByNo(db, orderNo) {
  if (typeof orderNo !== 'string' || !orderNo) return null;
  return db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo) ?? null;
}

/** Look up an order by numeric primary key or by orderNo (404 when missing). */
export function requireOrderRow(db, idOrOrderNo) {
  const raw = String(idOrOrderNo ?? '').trim();
  if (!raw) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  let row = /^\d+$/.test(raw) ? findOrderById(db, Number(raw)) : null;
  if (!row) row = findOrderByNo(db, raw);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderNo: raw } });
  return row;
}

export function listOrderItems(db, orderId) {
  return db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(parseId(orderId, 'orderId'));
}

export function listOrderEvents(db, orderId) {
  return db.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id').all(parseId(orderId, 'orderId'));
}

function listOrdersByColumn(db, column, userId, { limit = 100, offset = 0 } = {}) {
  const take = parseInteger(limit, 'limit', { min: 1, max: 500 });
  const skip = parseInteger(offset, 'offset', { min: 0 });
  // `column` is an internal constant, never user input.
  return db.prepare(`SELECT * FROM orders WHERE ${column} = ? ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(parseId(userId, 'userId'), take, skip);
}

/** Orders where the user is the buyer, newest first. */
export function listOrdersByBuyer(db, buyerId, options = {}) {
  return listOrdersByColumn(db, 'buyer_id', buyerId, options);
}

/** Orders where the user is the seller, newest first. */
export function listOrdersBySeller(db, sellerId, options = {}) {
  return listOrdersByColumn(db, 'seller_id', sellerId, options);
}

function validateLines(items, goodsAmountCents) {
  if (!Array.isArray(items) || items.length === 0) throw invalid('items', '订单至少需要一个商品条目');
  if (items.length > LIMITS.ORDER_MAX_ITEMS) throw invalid('items', `单笔订单最多 ${LIMITS.ORDER_MAX_ITEMS} 个条目`);
  const seen = new Set();
  const lines = items.map((item, index) => {
    const field = `items[${index}]`;
    const productId = parseId(item?.productId, `${field}.productId`);
    if (seen.has(productId)) throw invalid('items', '同一订单不能重复包含同一商品');
    seen.add(productId);
    const unitPriceCents = positiveCents(item?.unitPriceCents, `${field}.unitPriceCents`);
    const quantity = parseInteger(item?.quantity, `${field}.quantity`, { min: 1, max: 999 });
    return {
      productId,
      title: requireString(item?.title, `${field}.title`, { min: 1, max: LIMITS.PRODUCT_TITLE_MAX }),
      conditionGrade: parseEnum(item?.conditionGrade, `${field}.conditionGrade`, PRODUCT_CONDITIONS),
      unitPriceCents,
      quantity,
      subtotalCents: mulCents(unitPriceCents, quantity, `${field}.subtotalCents`),
    };
  });
  const computed = sumCents(lines.map((line) => line.subtotalCents), 'goodsAmountCents');
  if (computed !== goodsAmountCents) {
    throw new AppError(ERROR_CODES.ORDER_AMOUNT_MISMATCH, {
      message: '订单商品总额与明细小计不一致',
      details: { expectedCents: goodsAmountCents, computedCents: computed },
    });
  }
  return lines;
}

function insertOrderEventRow(db, {
  orderId, fromStatus = null, toStatus, action, actorId = null, actorRole = 'system', reason = null, now = new Date(),
}) {
  const result = db.prepare(`
    INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    parseId(orderId, 'orderId'),
    fromStatus === null || fromStatus === undefined ? null : parseEnum(fromStatus, 'fromStatus', ORDER_STATUS_VALUES),
    parseEnum(toStatus, 'toStatus', ORDER_STATUS_VALUES),
    requireString(action, 'action', { min: 1, max: 40 }),
    actorId === null || actorId === undefined ? null : parseId(actorId, 'actorId'),
    requireString(actorRole, 'actorRole', { min: 1, max: 20 }),
    optionalString(reason, 'reason', { max: 500 }),
    iso(now),
  );
  return Number(result.lastInsertRowid);
}

/** Append one order_events row inside its own (or the caller's nested) write transaction. */
export function appendOrderEvent(db, entry) {
  return writeTransaction(db, () => insertOrderEventRow(db, entry ?? {}));
}

/** Insert one pending_payment order with items + 'create' event. Stock reservation is the caller's job (reserveStock in the same writeTransaction). */
export function insertOrder(db, {
  orderNo, checkoutGroupNo, buyerId, sellerId, goodsAmountCents, handlingFeeCents = 0, totalAmountCents,
  pickupCampus = '主校区', pickupNote = null, contactName = null, items, now = new Date(),
} = {}) {
  const no = requireString(orderNo ?? generateOrderNo(now), 'orderNo', { min: 1, max: 64 });
  const groupNo = requireString(checkoutGroupNo ?? generateCheckoutGroupNo(now), 'checkoutGroupNo', { min: 1, max: 64 });
  const buyer = parseId(buyerId, 'buyerId');
  const seller = parseId(sellerId, 'sellerId');
  if (buyer === seller) throw invalid('sellerId', '买家与卖家不能是同一账号');
  const goods = positiveCents(goodsAmountCents, 'goodsAmountCents');
  const fee = cents(handlingFeeCents, 'handlingFeeCents');
  const total = addCents(goods, fee, 'totalAmountCents');
  if (totalAmountCents !== undefined && totalAmountCents !== total) {
    throw new AppError(ERROR_CODES.ORDER_AMOUNT_MISMATCH, {
      message: '订单总额与商品金额加手续费不一致',
      details: { expectedCents: total, receivedCents: totalAmountCents },
    });
  }
  const campus = requireString(pickupCampus, 'pickupCampus', { min: 1, max: 60 });
  const note = optionalString(pickupNote, 'pickupNote', { max: 500 });
  const contact = optionalString(contactName, 'contactName', { max: 60 });
  const lines = validateLines(items, goods);
  const stamp = iso(now);
  try {
    return writeTransaction(db, () => {
      for (const line of lines) {
        const product = db.prepare('SELECT id, seller_id FROM products WHERE id = ?').get(line.productId);
        if (!product) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: line.productId } });
        if (Number(product.seller_id) !== seller) throw invalid('sellerId', '订单卖家必须与商品卖家一致');
      }
      const inserted = db.prepare(`
        INSERT INTO orders
          (order_no, checkout_group_no, buyer_id, seller_id, status, goods_amount_cents,
           handling_fee_cents, total_amount_cents, pickup_campus, pickup_note, contact_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'pending_payment', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(no, groupNo, buyer, seller, goods, fee, total, campus, note, contact, stamp, stamp);
      const orderId = Number(inserted.lastInsertRowid);
      const insertItem = db.prepare(`
        INSERT INTO order_items
          (order_id, product_id, title_snapshot, condition_grade_snapshot, unit_price_cents, quantity, subtotal_cents)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const line of lines) {
        insertItem.run(orderId, line.productId, line.title, line.conditionGrade, line.unitPriceCents, line.quantity, line.subtotalCents);
      }
      insertOrderEventRow(db, {
        orderId, fromStatus: null, toStatus: 'pending_payment', action: 'create', actorId: buyer, actorRole: 'buyer', now,
      });
      return findOrderById(db, orderId);
    });
  } catch (error) {
    if (/UNIQUE constraint failed: orders\.order_no/i.test(String(error?.message ?? ''))) {
      throw new AppError(ERROR_CODES.CONFLICT, { message: '订单号冲突，请重试', details: { orderNo: no } });
    }
    throw error;
  }
}

/** Mark a pending_payment order paid; otherwise PAYMENT_ORDER_NOT_PAYABLE (409). */
export function markOrderPaid(db, {
  orderId, actorId = null, actorRole = 'system', reason = '支付回调确认', paidAt = null, now = new Date(),
} = {}) {
  const id = parseId(orderId, 'orderId');
  const stamp = iso(now);
  const paidStamp = paidAt === null || paidAt === undefined ? stamp : iso(paidAt);
  return writeTransaction(db, () => {
    const order = findOrderById(db, id);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: id } });
    if (order.status !== 'pending_payment') {
      throw new AppError(ERROR_CODES.PAYMENT_ORDER_NOT_PAYABLE, {
        message: `订单状态 ${order.status} 不接受支付`,
        details: { status: order.status, orderId: id },
      });
    }
    const result = db.prepare(`
      UPDATE orders SET status = 'paid', paid_at = ?, updated_at = ?, version = version + 1
      WHERE id = ? AND status = 'pending_payment'
    `).run(paidStamp, stamp, id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.PAYMENT_ORDER_NOT_PAYABLE, { details: { orderId: id } });
    }
    insertOrderEventRow(db, {
      orderId: id, fromStatus: 'pending_payment', toStatus: 'paid', action: 'pay', actorId, actorRole, reason, now,
    });
    return findOrderById(db, id);
  });
}

/** Cancel a pending_payment order: release item stock and persist status + event atomically. */
export function cancelOrder(db, {
  orderId, actorId = null, actorRole = 'buyer', reason = null, now = new Date(),
} = {}) {
  const id = parseId(orderId, 'orderId');
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const order = findOrderById(db, id);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: id } });
    if (order.status !== 'pending_payment') {
      throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, {
        message: `订单状态 ${order.status} 不允许取消`,
        details: { from: order.status, action: 'cancel', allowedActions: allowedActions(order.status) },
      });
    }
    for (const item of listOrderItems(db, id)) {
      const released = releaseStock(db, { productId: item.product_id, quantity: item.quantity, now });
      if (!released) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: Number(item.product_id) } });
    }
    const result = db.prepare(`
      UPDATE orders
      SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ?, version = version + 1
      WHERE id = ? AND status = 'pending_payment'
    `).run(stamp, optionalString(reason, 'reason', { max: 500 }), stamp, id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, { details: { from: order.status, action: 'cancel' } });
    }
    insertOrderEventRow(db, {
      orderId: id, fromStatus: 'pending_payment', toStatus: 'cancelled', action: 'cancel', actorId, actorRole, reason, now,
    });
    return findOrderById(db, id);
  });
}

/** Apply prepare / complete / open_after_sale / resolve_after_sale via ORDER_TRANSITIONS + a status-guarded UPDATE. */
export function transitionOrder(db, {
  orderId, action, actorId = null, actorRole = 'system', reason = null, now = new Date(),
} = {}) {
  const id = parseId(orderId, 'orderId');
  const name = String(action ?? '');
  if (!SIMPLE_TRANSITIONS.includes(name)) {
    throw invalid('action', `transitionOrder 仅支持 ${SIMPLE_TRANSITIONS.join(' / ')}；pay/cancel 请用专用方法`);
  }
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const order = findOrderById(db, id);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderId: id } });
    const invalidTransition = () => new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, {
      message: `订单状态 ${order.status} 不允许操作 ${name}`,
      details: { from: order.status, action: name, allowedActions: allowedActions(order.status) },
    });
    const toStatus = nextOrderStatus(order.status, name);
    if (!toStatus) throw invalidTransition();
    const guard = name === 'prepare' ? ', shipped = 1, shipped_at = ?' : name === 'complete' ? ', completed_at = ?' : '';
    const guardParams = guard ? [stamp] : [];
    const result = db.prepare(`
      UPDATE orders SET status = ?, updated_at = ?, version = version + 1${guard}
      WHERE id = ? AND status = ?
    `).run(toStatus, stamp, ...guardParams, id, order.status);
    if (Number(result.changes) !== 1) throw invalidTransition();
    insertOrderEventRow(db, {
      orderId: id, fromStatus: order.status, toStatus, action: name, actorId, actorRole, reason, now,
    });
    return findOrderById(db, id);
  });
}
