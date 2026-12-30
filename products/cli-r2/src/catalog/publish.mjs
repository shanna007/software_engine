/**
 * FR-02 product publishing: validate seller input, attach up to nine
 * auto-compressed images, and persist everything through node:sqlite in one
 * write transaction (products + product_images + audit_logs). No in-memory
 * catalog is ever used as a source of truth.
 */
import {
  AUDIT_ACTIONS, AppError, ERROR_CODES, appendAuditLog, assertImageConstraints, invalid,
  parseId, parseProductInput, publicImage, publicProduct, searchProducts, withWriteTransaction,
} from '../shared/index.mjs';
import {
  deriveStorageKey, prepareImages, readStoredImage, removeStoredObjects, writeContentObject,
} from './media.mjs';

const IMAGE_ADD_ACTION = 'product.images.add';

function toIso(value) {
  return new Date(value).toISOString();
}

function requireActor(user) {
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED);
  }
  return { ...user, id: Number(user.id) };
}

function insertImageRow(db, { productId, sortOrder, storageKey, image, createdAt }) {
  db.prepare(`
    INSERT INTO product_images
      (product_id, sort_order, storage_key, mime_type, size_bytes, width, height, sha256, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    productId, sortOrder, storageKey, image.mimeType, image.storedBytes,
    image.width ?? null, image.height ?? null, image.sha256, createdAt,
  );
}

/**
 * Write object files and insert product_images rows inside the active
 * transaction. `storage_key` is globally UNIQUE, so identical uploads (same
 * sha256) on another product/slot receive a deterministic alias key while the
 * bytes stay content-addressed on disk.
 */
function persistPreparedImages(db, { productId, startSortOrder, prepared, env, createdAt }) {
  const keyTaken = db.prepare('SELECT 1 AS used FROM product_images WHERE storage_key = ?');
  const records = [];
  let sortOrder = startSortOrder;
  for (const image of prepared) {
    let storageKey = image.sha256;
    let attempt = 0;
    while (keyTaken.get(storageKey)) {
      storageKey = deriveStorageKey(image.sha256, productId, sortOrder, attempt);
      attempt += 1;
    }
    writeContentObject(image.buffer, storageKey, { env });
    insertImageRow(db, { productId, sortOrder, storageKey, image, createdAt });
    records.push({
      storageKey, sortOrder, mimeType: image.mimeType, sizeBytes: image.storedBytes,
      originalBytes: image.originalBytes, compressed: image.compressed, sha256: image.sha256,
    });
    sortOrder += 1;
  }
  return records;
}

/** After a rollback, delete files that no remaining product_images row references. */
function cleanupUnreferencedObjects(db, storageKeys, env) {
  for (const key of storageKeys) {
    try {
      if (!db.prepare('SELECT 1 AS used FROM product_images WHERE storage_key = ?').get(key)) {
        removeStoredObjects([key], { env });
      }
    } catch {
      // Cleanup is best effort and must never mask the original error.
    }
  }
}

export function loadImagesByProduct(db, productIds) {
  const byProduct = new Map();
  if (!productIds.length) return byProduct;
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT * FROM product_images WHERE product_id IN (${placeholders}) ORDER BY product_id, sort_order
  `).all(...productIds);
  for (const row of rows) {
    const key = Number(row.product_id);
    if (!byProduct.has(key)) byProduct.set(key, []);
    byProduct.get(key).push(row);
  }
  return byProduct;
}

export function serializeProduct(db, row) {
  if (!row) return null;
  const images = db.prepare('SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_order').all(row.id);
  const seller = db.prepare(
    'SELECT id, name, role, student_id_masked, credit_score, status, created_at FROM users WHERE id = ?',
  ).get(row.seller_id);
  return publicProduct(row, { images, seller: seller ?? null });
}

/** Public, published-only product search; filtering and paging happen in SQLite. */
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
  const row = findProductRow(db, id);
  if (row.status !== 'published') {
    throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: row.id } });
  }
  return row;
}

export function getPublishedProduct(db, id) {
  return serializeProduct(db, findPublishedProductRow(db, id));
}

/** Publish a new listing as `pending_review` (FR-02). */
export function createProduct(db, {
  user, input, images, env = process.env, requestId = null, ip = null, now = new Date(),
} = {}) {
  const actor = requireActor(user);
  const parsed = parseProductInput(input ?? {});
  const incoming = images ?? [];
  if (!Array.isArray(incoming)) throw invalid('images', '必须为图片数组');
  const prepared = incoming.length ? prepareImages(incoming, { existingCount: 0 }) : [];
  const timestamp = toIso(now);
  const createdKeys = [];

  let productId;
  try {
    productId = withWriteTransaction(db, () => {
      const inserted = db.prepare(`
        INSERT INTO products
          (seller_id, title, description, condition_grade, price_cents, stock, category,
           department, campus, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?)
      `).run(
        actor.id, parsed.title, parsed.description, parsed.conditionGrade, parsed.priceCents,
        parsed.stock, parsed.category, parsed.department ?? '', parsed.campus, timestamp, timestamp,
      );
      const id = Number(inserted.lastInsertRowid);
      const records = persistPreparedImages(db, {
        productId: id, startSortOrder: 0, prepared, env, createdAt: timestamp,
      });
      createdKeys.push(...records.map((record) => record.storageKey));
      appendAuditLog(db, {
        actorId: actor.id,
        actorRole: actor.role,
        action: AUDIT_ACTIONS.PRODUCT_CREATE,
        objectType: 'product',
        objectId: id,
        after: {
          status: 'pending_review', title: parsed.title, priceCents: parsed.priceCents,
          stock: parsed.stock, imageCount: records.length,
        },
        requestId,
        ip,
        now,
      });
      return id;
    });
  } catch (error) {
    cleanupUnreferencedObjects(db, createdKeys, env);
    throw error;
  }

  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  return { product: serializeProduct(db, row) };
}

/**
 * Attach more validated images to an existing listing (owner or admin only).
 * Total images per product stays <= 9; stock/state columns are untouched.
 */
export function addProductImages(db, {
  user, productId, images, env = process.env, requestId = null, ip = null, now = new Date(),
} = {}) {
  const actor = requireActor(user);
  const row = findProductRow(db, productId);
  if (Number(row.seller_id) !== actor.id && actor.role !== 'admin') {
    throw new AppError(ERROR_CODES.FORBIDDEN, {
      message: '只能为自己的商品上传图片',
      details: { requiredRoles: ['owner', 'admin'], actualRole: actor.role },
    });
  }
  if (!Array.isArray(images) || images.length === 0) throw invalid('images', '必须为非空图片数组');
  const before = db.prepare('SELECT COUNT(*) AS count FROM product_images WHERE product_id = ?').get(row.id);
  const prepared = prepareImages(images, { existingCount: Number(before?.count ?? 0) });
  const timestamp = toIso(now);
  const createdKeys = [];

  try {
    withWriteTransaction(db, () => {
      const rowCount = db.prepare('SELECT COUNT(*) AS count FROM product_images WHERE product_id = ?').get(row.id);
      const count = Number(rowCount?.count ?? 0);
      // Re-check inside BEGIN IMMEDIATE so concurrent uploads cannot exceed nine.
      assertImageConstraints(
        prepared.map((image) => ({ mimeType: image.mimeType, sizeBytes: image.storedBytes })),
        { existingCount: count },
      );
      const nextRow = db.prepare(
        'SELECT COALESCE(MAX(sort_order) + 1, 0) AS next FROM product_images WHERE product_id = ?',
      ).get(row.id);
      const records = persistPreparedImages(db, {
        productId: row.id, startSortOrder: Number(nextRow?.next ?? 0), prepared, env, createdAt: timestamp,
      });
      createdKeys.push(...records.map((record) => record.storageKey));
      db.prepare('UPDATE products SET updated_at = ? WHERE id = ?').run(timestamp, row.id);
      appendAuditLog(db, {
        actorId: actor.id,
        actorRole: actor.role,
        action: IMAGE_ADD_ACTION,
        objectType: 'product',
        objectId: row.id,
        after: { addedImages: records.length, totalImages: count + records.length },
        requestId,
        ip,
        now,
      });
    });
  } catch (error) {
    cleanupUnreferencedObjects(db, createdKeys, env);
    throw error;
  }

  const imageRows = db.prepare('SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_order').all(row.id);
  const fresh = db.prepare('SELECT * FROM products WHERE id = ?').get(row.id);
  return { images: imageRows.map(publicImage), product: serializeProduct(db, fresh) };
}

/**
 * Resolve an uploaded object for HTTP serving: the metadata row must exist and
 * the bytes are read from the object store. Returns { row, buffer }.
 */
export function readProductImage(db, storageKey, { env = process.env } = {}) {
  const row = db.prepare('SELECT * FROM product_images WHERE storage_key = ?').get(String(storageKey ?? ''));
  if (!row) throw new AppError(ERROR_CODES.NOT_FOUND, { message: '图片不存在' });
  return { row, buffer: readStoredImage(row.storage_key, { env }) };
}

export { toIso as isoNow };
