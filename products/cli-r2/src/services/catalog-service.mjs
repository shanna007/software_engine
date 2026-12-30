/**
 * FR-02 / FR-03 catalog service: SQLite persistence, parameterized search,
 * image metadata and admin-visible moderation state. Every product is a real
 * row in `products`; nothing is served from in-memory sample arrays.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  appendAuditLog,
  assertImageConstraints,
  invalid,
  parseId,
  parseProductInput,
  publicImage,
  publicProduct,
  searchProducts,
  withWriteTransaction,
} from '../shared/index.mjs';
import { storeImages } from './image-store.mjs';

function ts(now) {
  return new Date(now).toISOString();
}

export function loadImagesByProduct(db, productIds) {
  const map = new Map();
  if (!productIds.length) return map;
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT * FROM product_images WHERE product_id IN (${placeholders}) ORDER BY product_id, sort_order
  `).all(...productIds);
  for (const row of rows) {
    const key = Number(row.product_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

export function serializeProduct(db, row) {
  if (!row) return null;
  const images = db.prepare(`
    SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_order
  `).all(row.id);
  const seller = db.prepare(
    'SELECT id, name, role, student_id_masked, credit_score, status, created_at FROM users WHERE id = ?',
  ).get(row.seller_id);
  return publicProduct(row, { images, seller: seller ?? null });
}

/** Public published-product search; filtering/sorting/pagination happen in SQLite. */
export function listProducts(db, input = {}) {
  const result = searchProducts(db, input);
  const images = loadImagesByProduct(db, result.items.map((row) => Number(row.id)));
  return {
    ...result,
    items: result.items.map((row) => publicProduct(row, { images: images.get(Number(row.id)) ?? [] })),
  };
}

export function findProductRow(db, id) {
  const productId = parseId(id, 'id');
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!row) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId } });
  return row;
}

export function findPublishedProductRow(db, id) {
  const productId = parseId(id, 'id');
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!row || row.status !== 'published') {
    throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId } });
  }
  return row;
}

export function getPublishedProduct(db, id) {
  return serializeProduct(db, findPublishedProductRow(db, id));
}

/** Create a product listing (defaults to pending_review per FR-02). */
export function createProduct(db, {
  user,
  input,
  images,
  env = process.env,
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const parsed = parseProductInput(input ?? {});
  const timestamp = ts(now);
  const stored = Array.isArray(images) && images.length
    ? storeImages(images, { env })
    : [];
  const result = withWriteTransaction(db, () => {
    const inserted = db.prepare(`
      INSERT INTO products
        (seller_id, title, description, condition_grade, price_cents, stock, category,
         department, campus, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?)
    `).run(
      Number(user.id),
      parsed.title,
      parsed.description,
      parsed.conditionGrade,
      parsed.priceCents,
      parsed.stock,
      parsed.category,
      parsed.department ?? '',
      parsed.campus,
      timestamp,
      timestamp,
    );
    const productId = Number(inserted.lastInsertRowid);
    stored.forEach((image, index) => {
      db.prepare(`
        INSERT INTO product_images
          (product_id, sort_order, storage_key, mime_type, size_bytes, sha256, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(productId, index, image.storageKey, image.mimeType, image.sizeBytes, image.sha256, timestamp);
    });
    appendAuditLog(db, {
      actorId: Number(user.id),
      actorRole: user.role,
      action: AUDIT_ACTIONS.PRODUCT_CREATE,
      objectType: 'product',
      objectId: productId,
      after: { status: 'pending_review', title: parsed.title, priceCents: parsed.priceCents, stock: parsed.stock },
      requestId,
      ip,
      now,
    });
    return productId;
  });
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(result);
  return { product: serializeProduct(db, row) };
}

/** Attach validated images (<= 9 total, <= 5 MB each) to an existing product. */
export function addProductImages(db, {
  user,
  productId,
  images,
  env = process.env,
  now = new Date(),
} = {}) {
  const row = findProductRow(db, productId);
  if (Number(row.seller_id) !== Number(user.id) && user.role !== 'admin') {
    throw new AppError(ERROR_CODES.FORBIDDEN, {
      message: '只能为自己的商品上传图片',
      details: { requiredRoles: ['owner', 'admin'], actualRole: user.role },
    });
  }
  if (!Array.isArray(images) || images.length === 0) throw invalid('images', '必须为非空图片数组');
  const existing = db.prepare('SELECT COUNT(*) AS count FROM product_images WHERE product_id = ?').get(row.id);
  const existingCount = Number(existing?.count ?? 0);
  // Pre-validate declared shape/count before decoding any bytes.
  assertImageConstraints(
    images.map((image) => ({
      mimeType: image?.mimeType ?? image?.type,
      sizeBytes: Number.isSafeInteger(image?.sizeBytes) ? image.sizeBytes : 0,
    })),
    { existingCount },
  );
  const stored = storeImages(images, { env });
  assertImageConstraints(
    stored.map((image) => ({ mimeType: image.mimeType, sizeBytes: image.sizeBytes })),
    { existingCount },
  );
  const timestamp = ts(now);
  withWriteTransaction(db, () => {
    const maxRow = db.prepare('SELECT COALESCE(MAX(sort_order) + 1, 0) AS next FROM product_images WHERE product_id = ?').get(row.id);
    let sortOrder = Number(maxRow?.next ?? 0);
    for (const image of stored) {
      db.prepare(`
        INSERT INTO product_images
          (product_id, sort_order, storage_key, mime_type, size_bytes, sha256, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(row.id, sortOrder, image.storageKey, image.mimeType, image.sizeBytes, image.sha256, timestamp);
      sortOrder += 1;
    }
    db.prepare('UPDATE products SET updated_at = ? WHERE id = ?').run(timestamp, row.id);
  });
  const rows = db.prepare('SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_order').all(row.id);
  return { images: rows.map(publicImage), product: serializeProduct(db, db.prepare('SELECT * FROM products WHERE id = ?').get(row.id)) };
}

export { ts as isoNow };
