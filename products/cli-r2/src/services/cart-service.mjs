/**
 * FR-04 persistent shopping cart backed by the `cart_items` table.
 * Quantities are integers (1..99) validated through shared parsers; totals
 * are computed in integer cents via shared money helpers (NFR-02).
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

export function getCart(db, userId) {
  const rows = db.prepare(`
    SELECT c.product_id, c.quantity, c.added_at, c.updated_at,
           p.title, p.price_cents, p.stock, p.status, p.campus, p.seller_id,
           p.condition_grade, p.category
    FROM cart_items c
    JOIN products p ON p.id = c.product_id
    WHERE c.user_id = ?
    ORDER BY c.added_at DESC, c.product_id DESC
  `).all(userId);
  const items = rows.map((row) => {
    const subtotalCents = mulCents(row.price_cents, row.quantity);
    return {
      productId: Number(row.product_id),
      title: row.title,
      priceCents: row.price_cents,
      priceYuan: formatCents(row.price_cents),
      quantity: row.quantity,
      subtotalCents,
      subtotalYuan: formatCents(subtotalCents),
      stock: row.stock,
      status: row.status,
      campus: row.campus,
      sellerId: Number(row.seller_id),
      available: row.status === 'published' && row.stock >= row.quantity,
    };
  });
  const totalCents = sumCents(items.map((item) => item.subtotalCents));
  return { items, totalCents, totalYuan: formatCents(totalCents), count: items.length };
}

function loadPurchasable(db, productId) {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!product) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId } });
  if (product.status !== 'published') {
    throw new AppError(ERROR_CODES.CART_PRODUCT_UNAVAILABLE, { details: { productId, status: product.status } });
  }
  return product;
}

/** Add quantity to the current cart row (upsert, capped by stock and 99). */
export function addCartItem(db, { userId, input, now = new Date() } = {}) {
  const parsed = parseCartItemInput(input ?? {});
  const timestamp = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const product = loadPurchasable(db, parsed.productId);
    if (product.stock <= 0) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, { details: { productId: product.id, stock: 0 } });
    }
    const existing = db.prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND product_id = ?')
      .get(userId, parsed.productId);
    const nextQuantity = Number(existing?.quantity ?? 0) + parsed.quantity;
    if (nextQuantity > 99) throw invalid('quantity', '同一商品购物车数量不能超过 99');
    if (nextQuantity > product.stock) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: '库存不足，无法加入更多数量',
        details: { productId: product.id, stock: product.stock, requested: nextQuantity },
      });
    }
    db.prepare(`
      INSERT INTO cart_items (user_id, product_id, quantity, added_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, product_id)
      DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at
    `).run(userId, parsed.productId, nextQuantity, timestamp, timestamp);
    const cart = getCart(db, userId);
    return { item: cart.items.find((item) => item.productId === parsed.productId) ?? null, cart };
  });
}

/** Set an exact quantity for one cart row. */
export function updateCartItem(db, { userId, productId, quantity, now = new Date() } = {}) {
  const id = parseId(productId, 'productId');
  const qty = parseInteger(quantity, 'quantity', { min: 1, max: 99 });
  const timestamp = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const existing = db.prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND product_id = ?').get(userId, id);
    if (!existing) throw new AppError(ERROR_CODES.CART_ITEM_NOT_FOUND, { details: { productId: id } });
    const product = loadPurchasable(db, id);
    if (qty > product.stock) {
      throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT, {
        message: '库存不足',
        details: { productId: id, stock: product.stock, requested: qty },
      });
    }
    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND product_id = ?')
      .run(qty, timestamp, userId, id);
    const cart = getCart(db, userId);
    return { item: cart.items.find((item) => item.productId === id) ?? null, cart };
  });
}

/** Remove one cart row. */
export function removeCartItem(db, { userId, productId } = {}) {
  const id = parseId(productId, 'productId');
  return withWriteTransaction(db, () => {
    const result = db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(userId, id);
    if (Number(result.changes) === 0) {
      throw new AppError(ERROR_CODES.CART_ITEM_NOT_FOUND, { details: { productId: id } });
    }
    return { removed: true, productId: id, cart: getCart(db, userId) };
  });
}
