/** 商品 API 路由（FR-02 / FR-03）：搜索、详情、发布（JSON 或 multipart 图片）、我的商品与上传文件访问。 */
import fs from 'node:fs';
import path from 'node:path';
import { AppError, ERROR_CODES, sendBuffer, sendJson } from '../../shared/index.mjs';
import { listBySeller, loadView } from '../../data/products.mjs';
import { searchProducts } from '../../search/index.mjs';
import { publishProduct } from '../products-service.mjs';
import { requireUser } from '../context.mjs';

const MIME_BY_EXT = Object.freeze({
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
});

/** 仅 on_sale 对公众可见；其他状态仅卖家本人与管理员可见（否则 404，不泄露存在性）。 */
export function visibleProduct(ctx, id) {
  const product = loadView(ctx.db, id);
  const user = ctx.user;
  const canSee = product && (product.status === 'on_sale' || (user && (user.id === product.sellerId || user.role === 'admin')));
  if (!canSee) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, '商品不存在', { details: { productId: id } });
  return product;
}

export const routes = [
  {
    method: 'GET',
    path: '/api/products',
    handler(ctx) {
      const query = Object.fromEntries(ctx.url.searchParams.entries());
      sendJson(ctx.res, 200, searchProducts(ctx.db, query));
    },
  },
  {
    method: 'GET',
    path: '/api/products/:id',
    handler(ctx) {
      sendJson(ctx.res, 200, { product: visibleProduct(ctx, ctx.params.id) });
    },
  },
  {
    method: 'GET',
    path: '/api/me/products',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, { products: listBySeller(ctx.db, user.id) });
    },
  },
  {
    method: 'POST',
    path: '/api/products',
    handler(ctx) {
      const product = publishProduct(ctx);
      sendJson(ctx.res, 201, { product });
    },
  },
  {
    method: 'GET',
    path: '/uploads/:fileName',
    handler(ctx) {
      const fileName = String(ctx.params.fileName ?? '');
      if (!/^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(fileName)) {
        throw new AppError(ERROR_CODES.NOT_FOUND, '文件不存在');
      }
      const target = path.join(ctx.config.uploadDir, fileName);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        throw new AppError(ERROR_CODES.NOT_FOUND, '文件不存在');
      }
      const mimeType = MIME_BY_EXT[path.extname(fileName).toLowerCase()] ?? 'application/octet-stream';
      sendBuffer(ctx.res, 200, fs.readFileSync(target), mimeType, { 'cache-control': 'public, max-age=3600' });
    },
  },
];

export default { routes };
