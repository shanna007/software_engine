/**
 * P2.T10 catalog repository: products, inventory and persistent carts. Stock
 * lives only in SQLite: reserveStock() is one conditional UPDATE (`stock >= ?`)
 * under SQLite's write lock, so concurrent checkouts never oversell (NFR-03).
 */
import {
  AppError, ERROR_CODES, LIMITS, PRODUCT_CATEGORIES, PRODUCT_CONDITIONS,
  invalid, optionalString, parseEnum, parseId, parseInteger, requireString,
} from '../../shared/index.mjs';
import { cents, positiveCents } from '../money.mjs';
import { writeTransaction } from '../transaction.mjs';

const MODERATION = Object.freeze({
  approve: Object.freeze({ from: Object.freeze(['draft', 'pending_review', 'rejected', 'off_shelf']), to: 'published' }),
  reject: Object.freeze({ from: Object.freeze(['pending_review', 'rejected']), to: 'rejected' }),
  off_shelf: Object.freeze({ from: Object.freeze(['published']), to: 'off_shelf' }),
});

const INITIAL_STATUSES = Object.freeze(['draft', 'pending_review', 'published']);

function iso(now) {
  return new Date(now).toISOString();
}

/** @returns {Record<string, any> | null} raw products row */
export function findProductById(db, productId) {
  return db.prepare('SELECT * FROM products WHERE id = ?').get(parseId(productId, 'productId')) ?? null;
}

function requireProduct(db, productId) {
  const id = parseId(productId, 'productId');
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!row) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: id } });
  return row;
}

/** Insert a listing with validated integer-cent price and integer stock; returns the raw products row. */
export function insertProduct(db, {
  sellerId, title, description, conditionGrade, priceCents, stock = 1, category = 'other',
  department = '', campus, status = 'pending_review', now = new Date(),
} = {}) {
  const seller = parseId(sellerId, 'sellerId');
  const cleanTitle = requireString(title, 'title', { min: 1, max: LIMITS.PRODUCT_TITLE_MAX });
  if (typeof description !== 'string') throw invalid('description', '必须为字符串');
  if (description.length > LIMITS.PRODUCT_DESCRIPTION_MAX) {
    throw invalid('description', `不能超过 ${LIMITS.PRODUCT_DESCRIPTION_MAX} 个字符`);
  }
  const grade = parseEnum(conditionGrade, 'conditionGrade', PRODUCT_CONDITIONS);
  const price = positiveCents(priceCents, 'priceCents');
  const quantity = parseInteger(stock, 'stock', { min: 0, max: LIMITS.PRODUCT_STOCK_MAX });
  const cat = parseEnum(category, 'category', PRODUCT_CATEGORIES);
  const dept = optionalString(department, 'department', { max: 60, defaultValue: '' });
  const pickCampus = requireString(campus, 'campus', { min: 1, max: 60 });
  const initialStatus = parseEnum(status, 'status', INITIAL_STATUSES);
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const result = db.prepare(`
      INSERT INTO products
        (seller_id, title, description, condition_grade, price_cents, stock, category,
         department, campus, status, published_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      seller, cleanTitle, description, grade, price, quantity, cat, dept, pickCampus, initialStatus,
      initialStatus === 'published' ? stamp : null, stamp, stamp,
    );
    return requireProduct(db, Number(result.lastInsertRowid));
  });
}

/** Admin moderation (approve / reject / off_shelf) with service-equivalent status rules; reason required for reject/off_shelf. */
export function moderateProduct(db, {
  productId,
  action,
  actorId = null,
  reason = null,
  now = new Date(),
} = {}) {
  const normalized = String(action ?? '').replace(/-/g, '_');
  const rule = MODERATION[normalized];
  if (!rule) throw invalid('action', '必须为 approve / reject / off_shelf');
  const cleanReason = optionalString(reason, 'reason', { max: 300 });
  if (normalized !== 'approve' && !cleanReason) throw invalid('reason', '驳回或下架必须填写原因');
  const reviewer = actorId === null || actorId === undefined ? null : parseId(actorId, 'actorId');
  const id = parseId(productId, 'productId');
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const row = requireProduct(db, id);
    if (!rule.from.includes(row.status)) {
      throw new AppError(ERROR_CODES.PRODUCT_INVALID_STATUS, {
        message: `商品状态 ${row.status} 不允许执行 ${normalized}`,
        details: { from: row.status, action: normalized },
      });
    }
    if (normalized === 'approve') {
      db.prepare(`
        UPDATE products
        SET status = 'published', published_at = ?, reject_reason = NULL, off_shelf_reason = NULL,
            reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(stamp, reviewer, stamp, stamp, id);
    } else if (normalized === 'reject') {
      db.prepare(`
        UPDATE products
        SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanReason, reviewer, stamp, stamp, id);
    } else {
      db.prepare(`
        UPDATE products
        SET status = 'off_shelf', off_shelf_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanReason, reviewer, stamp, stamp, id);
    }
    return requireProduct(db, id);
  });
}

/**
 * Atomically reserve `quantity` units: true only when one row matched
 * `stock >= quantity` (and `status = 'published'` unless publishedOnly=false).
 * Wrap multi-item checkouts in one writeTransaction so failures roll back all.
 */
export function reserveStock(db, {
  productId,
  quantity,
  publishedOnly = true,
  now = new Date(),
} = {}) {
  const id = parseId(productId, 'productId');
  const qty = parseInteger(quantity, 'quantity', { min: 1, max: 999 });
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const sql = publishedOnly
      ? `UPDATE products SET stock = stock - ?, updated_at = ?
         WHERE id = ? AND status = 'published' AND stock >= ? AND typeof(stock) = 'integer'`
      : `UPDATE products SET stock = stock - ?, updated_at = ?
         WHERE id = ? AND stock >= ? AND typeof(stock) = 'integer'`;
    const result = db.prepare(sql).run(qty, stamp, id, qty);
    return Number(result.changes) === 1;
  });
}

/** Return reserved units to stock (capped at the schema maximum 9999). */
export function releaseStock(db, { productId, quantity, now = new Date() } = {}) {
  const id = parseId(productId, 'productId');
  const qty = parseInteger(quantity, 'quantity', { min: 1, max: 999 });
  const stamp = iso(now);
  const max = LIMITS.PRODUCT_STOCK_MAX;
  return writeTransaction(db, () => {
    const result = db.prepare(`
      UPDATE products
      SET stock = CASE WHEN stock + ? > ? THEN ? ELSE stock + ? END, updated_at = ?
      WHERE id = ?
    `).run(qty, max, max, qty, stamp, id);
    return Number(result.changes) === 1;
  });
}

/** Absolute stock adjustment (inventory correction). Returns updated row. */
export function setStock(db, { productId, stock, now = new Date() } = {}) {
  const id = parseId(productId, 'productId');
  const quantity = parseInteger(stock, 'stock', { min: 0, max: LIMITS.PRODUCT_STOCK_MAX });
  return writeTransaction(db, () => {
    const result = db.prepare('UPDATE products SET stock = ?, updated_at = ? WHERE id = ?')
      .run(quantity, iso(now), id);
    if (Number(result.changes) !== 1) {
      throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: id } });
    }
    return requireProduct(db, id);
  });
}

/** Newest published products (raw rows) for diagnostics and smoke checks. */
export function listPublishedProducts(db, { limit = 50, offset = 0 } = {}) {
  const take = parseInteger(limit, 'limit', { min: 1, max: 500 });
  const skip = parseInteger(offset, 'offset', { min: 0 });
  return db.prepare(`
    SELECT * FROM products WHERE status = 'published'
    ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?
  `).all(take, skip);
}

/** Cart rows joined with product snapshot fields, newest first. */
export function listCartRows(db, userId) {
  return db.prepare(`
    SELECT c.user_id, c.product_id, c.quantity, c.added_at, c.updated_at,
           p.title, p.price_cents, p.stock, p.status, p.seller_id, p.campus
    FROM cart_items c JOIN products p ON p.id = c.product_id
    WHERE c.user_id = ?
    ORDER BY c.added_at DESC, c.product_id DESC
  `).all(parseId(userId, 'userId'));
}

export function getCartItem(db, userId, productId) {
  return db.prepare('SELECT * FROM cart_items WHERE user_id = ? AND product_id = ?')
    .get(parseId(userId, 'userId'), parseId(productId, 'productId')) ?? null;
}

function loadPurchasable(db, productId) {
  const product = requireProduct(db, productId);
  if (product.status !== 'published') {
    throw new AppError(ERROR_CODES.CART_PRODUCT_UNAVAILABLE, {
      details: { productId: Number(product.id), status: product.status },
    });
  }
  return product;
}

/** Add quantity to a cart row (upsert), capped by stock and 99. */
export function addCartItem(db, { userId, productId, quantity = 1, now = new Date() } = {}) {
  const user = parseId(userId, 'userId');
  const productKey = parseId(productId, 'productId');
  const qty = parseInteger(quantity, 'quantity', { min: 1, max: LIMITS.CART_MAX_QTY });
  const stamp = iso(now);
  return writeTransaction(db, () => {
    const product = loadPurchasable(db, productKey);
    if (Number(product.stock) <= 0) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, { details: { productId: productKey, stock: 0 } });
    }
    const existing = getCartItem(db, user, productKey);
    const nextQuantity = Number(existing?.quantity ?? 0) + qty;
    if (nextQuantity > LIMITS.CART_MAX_QTY) throw invalid('quantity', '同一商品购物车数量不能超过 99');
    if (nextQuantity > Number(product.stock)) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: '库存不足，无法加入更多数量',
        details: { productId: productKey, stock: Number(product.stock), requested: nextQuantity },
      });
    }
    db.prepare(`
      INSERT INTO cart_items (user_id, product_id, quantity, added_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, product_id)
      DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at
    `).run(user, productKey, nextQuantity, stamp, stamp);
    return getCartItem(db, user, productKey);
  });
}

/** Set an exact quantity (1..99) for an existing cart row. */
export function setCartItemQuantity(db, { userId, productId, quantity, now = new Date() } = {}) {
  const user = parseId(userId, 'userId');
  const productKey = parseId(productId, 'productId');
  const qty = parseInteger(quantity, 'quantity', { min: 1, max: LIMITS.CART_MAX_QTY });
  return writeTransaction(db, () => {
    const existing = getCartItem(db, user, productKey);
    if (!existing) throw new AppError(ERROR_CODES.CART_ITEM_NOT_FOUND, { details: { productId: productKey } });
    const product = loadPurchasable(db, productKey);
    if (qty > Number(product.stock)) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: '库存不足',
        details: { productId: productKey, stock: Number(product.stock), requested: qty },
      });
    }
    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND product_id = ?')
      .run(qty, iso(now), user, productKey);
    return getCartItem(db, user, productKey);
  });
}

/** Remove one cart row; missing rows raise CART_ITEM_NOT_FOUND (404). */
export function removeCartItem(db, { userId, productId } = {}) {
  const user = parseId(userId, 'userId');
  const productKey = parseId(productId, 'productId');
  return writeTransaction(db, () => {
    const result = db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(user, productKey);
    if (Number(result.changes) === 0) {
      throw new AppError(ERROR_CODES.CART_ITEM_NOT_FOUND, { details: { productId: productKey } });
    }
    return true;
  });
}

/** Delete every cart row of a user (after a successful checkout). */
export function clearCart(db, userId) {
  const user = parseId(userId, 'userId');
  return writeTransaction(db, () => {
    const result = db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user);
    return Number(result.changes);
  });
}

/** Validate a stored products row's money column (integer cents). */
export function assertProductMoney(row) {
  if (row) cents(row.price_cents, 'products.price_cents', { min: 1 });
  return row ?? null;
}
