/**
 * FR-02/FR-03 catalog pages and JSON API. `/products` renders a visible,
 * submittable GET search form whose `keyword`/filters are executed by SQLite.
 */
import {
  AppError,
  ERROR_CODES,
  invalid,
  ok,
  readJsonBody,
  sendHtml,
  sendJson,
} from '../shared/index.mjs';
import {
  addProductImages,
  createProduct,
  getPublishedProduct,
  listProducts,
} from '../services/catalog-service.mjs';
import { IMAGE_JSON_MAX_BYTES, readStoredImage } from '../services/image-store.mjs';
import { renderProductDetailPage, renderProductsPage } from './shop-pages.mjs';
import { requireApiUser } from './session-guard.mjs';

function parseProductId(raw) {
  const text = String(raw ?? '');
  if (!/^\d+$/.test(text)) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND);
  return Number(text);
}

export default function register(router, ctx) {
  router.get('/products', (req, res, rc) => {
    const result = listProducts(ctx.db, rc.query);
    sendHtml(res, 200, renderProductsPage({ user: rc.user, result, query: rc.query }));
  });

  router.get('/products/:id', (req, res, rc) => {
    const product = getPublishedProduct(ctx.db, parseProductId(rc.params.id));
    sendHtml(res, 200, renderProductDetailPage({
      user: rc.user, product, nextUrl: `/products/${product.id}`,
    }));
  });

  router.get('/api/products', (req, res, rc) => {
    const result = listProducts(ctx.db, rc.query);
    sendJson(res, 200, ok(result, {
      total: result.total, page: result.page, pageSize: result.pageSize, totalPages: result.totalPages,
    }));
  });

  router.get('/api/products/:id', (req, res, rc) => {
    const product = getPublishedProduct(ctx.db, parseProductId(rc.params.id));
    sendJson(res, 200, ok({ product }));
  });

  router.post('/api/products', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req, { maxBytes: IMAGE_JSON_MAX_BYTES });
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid('body', '必须为 JSON 对象');
    if (body.images !== undefined && !Array.isArray(body.images)) throw invalid('images', '必须为图片数组');
    const result = createProduct(ctx.db, {
      user,
      input: body,
      images: body.images,
      env: ctx.env,
      requestId: rc.requestId,
      ip: rc.ip,
    });
    sendJson(res, 201, ok({ product: result.product }));
  });

  router.post('/api/products/:id/images', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req, { maxBytes: IMAGE_JSON_MAX_BYTES });
    if (!body || typeof body !== 'object' || !Array.isArray(body.images)) throw invalid('images', '必须为图片数组');
    const result = addProductImages(ctx.db, {
      user,
      productId: parseProductId(rc.params.id),
      images: body.images,
      env: ctx.env,
    });
    sendJson(res, 200, ok({ images: result.images, product: result.product }));
  });

  router.get('/uploads/:key', (req, res, rc) => {
    const row = ctx.db.prepare('SELECT * FROM product_images WHERE storage_key = ?').get(String(rc.params.key ?? ''));
    if (!row) throw new AppError(ERROR_CODES.NOT_FOUND, { message: '图片不存在' });
    const buffer = readStoredImage(row.storage_key, { env: ctx.env });
    res.writeHead(200, {
      'content-type': row.mime_type,
      'content-length': buffer.length,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    res.end(buffer);
  });
}
