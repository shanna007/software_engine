/**
 * FR-04 persistent shopping cart repository backed by the `cart_items` table.
 *
 * Every mutation runs inside a SQLite write transaction (BEGIN IMMEDIATE via
 * `withWriteTransaction`) so stock checks and quantity updates are atomic
 * against concurrent writers. Totals are integer cents computed with shared
 * money helpers; no floating point ever touches an amount.
 */
import {
  AppError,
  ERROR_CODES,
  formatCents,
  invalid,
  mulCents,
  parseCartItemInput,
  parseId,
  parseInteger,
  sumCents,
  withWriteTransaction,
} from '../shared/index.mjs';

const CART_SELECT = `
  SELECT c.product_id, c.quantity, c.added_at, c.updated_at,
         p.title, p.price_cents, p.stock, p.status, p.campus, p.seller_id,
         p.condition_grade, p.category
  FROM cart_items c
  JOIN products p ON p.id = c.product_id
  WHERE c.user_id = ?
  ORDER BY c.added_at DESC, c.product_id DESC
`;

/**
 * Read the caller's cart with live product price/stock/status from SQLite.
 * Never cached in process memory: an independent connection sees the same rows.
 */
export function getCart(db, userId) {
  const ownerId = parseId(userId, 'userId');
  const rows = db.prepare(CART_SELECT).all(ownerId);
  const items = rows.map((row) => {
    const priceCents = Number(row.price_cents);
    const quantity = Number(row.quantity);
    const subtotalCents = mulCents(priceCents, quantity);
    const stock = Number(row.stock);
    return {
      productId: Number(row.product_id),
      title: row.title,
      priceCents,
      priceYuan: formatCents(priceCents),
      quantity,
      subtotalCents,
      subtotalYuan: formatCents(subtotalCents),
      stock,
      status: row.status,
      campus: row.campus,
      sellerId: Number(row.seller_id),
      available: row.status === 'published' && stock >= quantity,
    };
  });
  const totalCents = sumCents(items.map((item) => item.subtotalCents));
  return { items, totalCents, totalYuan: formatCents(totalCents), count: items.length };
}

/** Load a product that may currently be added to a cart (must be published). */
function loadPurchasable(db, productId) {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!product) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId } });
  if (product.status !== 'published') {
    throw new AppError(ERROR_CODES.CART_PRODUCT_UNAVAILABLE, {
      details: { productId: Number(product.id), status: product.status },
    });
  }
  return product;
}

function findItem(db, userId, productId) {
  const cart = getCart(db, userId);
  return cart.items.find((item) => item.productId === productId) ?? null;
}

/**
 * Add quantity to the current cart row (upsert). The resulting quantity is
 * capped by 99 and by the product's live stock inside the same write
 * transaction; exceeding stock throws STOCK_INSUFFICIENT (409) and leaves the
 * previous quantity untouched because the whole transaction rolls back.
 */
export function addCartItem(db, { userId, input, now = new Date() } = {}) {
  const ownerId = parseId(userId, 'userId');
  const parsed = parseCartItemInput(input ?? {});
  const timestamp = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const product = loadPurchasable(db, parsed.productId);
    const stock = Number(product.stock);
    if (stock <= 0) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: '库存不足，无法加入购物车',
        details: { productId: Number(product.id), stock: 0, requested: parsed.quantity },
      });
    }
    const existing = db.prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND product_id = ?')
      .get(ownerId, parsed.productId);
    const nextQuantity = Number(existing?.quantity ?? 0) + parsed.quantity;
    if (nextQuantity > 99) throw invalid('quantity', '同一商品购物车数量不能超过 99');
    if (nextQuantity > stock) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: '库存不足，无法加入更多数量',
        details: { productId: Number(product.id), stock, requested: nextQuantity },
      });
    }
    db.prepare(`
      INSERT INTO cart_items (user_id, product_id, quantity, added_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, product_id)
      DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at
    `).run(ownerId, parsed.productId, nextQuantity, timestamp, timestamp);
    return { item: findItem(db, ownerId, parsed.productId), cart: getCart(db, ownerId) };
  });
}

/** Set an exact quantity for one existing cart row (validated against stock). */
export function updateCartItem(db, { userId, productId, quantity, now = new Date() } = {}) {
  const ownerId = parseId(userId, 'userId');
  const id = parseId(productId, 'productId');
  const qty = parseInteger(quantity, 'quantity', { min: 1, max: 99 });
  const timestamp = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const existing = db.prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND product_id = ?')
      .get(ownerId, id);
    if (!existing) {
      throw new AppError(ERROR_CODES.CART_ITEM_NOT_FOUND, { details: { productId: id } });
    }
    const product = loadPurchasable(db, id);
    const stock = Number(product.stock);
    if (qty > stock) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: '库存不足',
        details: { productId: id, stock, requested: qty },
      });
    }
    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND product_id = ?')
      .run(qty, timestamp, ownerId, id);
    return { item: findItem(db, ownerId, id), cart: getCart(db, ownerId) };
  });
}

/** Remove one cart row; a missing row is CART_ITEM_NOT_FOUND (404). */
export function removeCartItem(db, { userId, productId } = {}) {
  const ownerId = parseId(userId, 'userId');
  const id = parseId(productId, 'productId');
  return withWriteTransaction(db, () => {
    const result = db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(ownerId, id);
    if (Number(result.changes) === 0) {
      throw new AppError(ERROR_CODES.CART_ITEM_NOT_FOUND, { details: { productId: id } });
    }
    return { removed: true, productId: id, cart: getCart(db, ownerId) };
  });
}

/**
 * Delete the cart rows that were converted into orders. Must be called inside
 * the checkout write transaction so cart clearing commits (or rolls back)
 * together with stock reservation and order inserts.
 */
export function clearCartItems(db, userId, productIds) {
  const ownerId = parseId(userId, 'userId');
  const remove = db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?');
  let cleared = 0;
  for (const productId of productIds) {
    cleared += Number(remove.run(ownerId, productId).changes);
  }
  return cleared;
}
