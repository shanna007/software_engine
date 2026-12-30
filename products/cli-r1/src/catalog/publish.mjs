/**
 * 商品发布领域服务（FR-02）。
 *
 * 流程：已认证卖家 → 字段校验（validateProductInput，失败时不触碰磁盘）→ 图片校验/压缩/原子落盘 →
 * `createProduct` 在 SQLite `BEGIN IMMEDIATE` 写事务内插入 products + product_images + product.submitted 审计 →
 * 返回商品视图。写库失败时清理本次已落盘图片，保证磁盘与数据库一致。
 *
 * 身份来源：`sellerId` 必须取自校园统一身份认证建立的会话（`ctx.user.id` / `user.id`），
 * 本模块不持有也不创建任何密码体系。
 */
import {
  AppError, ERROR_CODES, LOG_EVENTS, isPlainObject, validateProductInput,
} from '../shared/index.mjs';
import { createProduct } from '../data/products.mjs';
import { storeProductImages, attachedImageFiles } from './media.mjs';

function sessionRequired() {
  return new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再发布商品', {
    details: { loginUrl: '/profile' },
  });
}

function assertDb(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('publishProduct(db, input) 需要 node:sqlite DatabaseSync 实例');
  }
}

/**
 * 发布商品（初始 pending_review），返回契约商品视图。
 *
 * @param {import('node:sqlite').DatabaseSync} db 已执行幂等迁移的 SQLite 连接
 * @param {object} input
 * @param {string} [input.sellerId] 已认证卖家用户 id（或传 input.user.id）
 * @param {{ id?: string }} [input.user] 已认证用户对象（来自会话）
 * @param {object} input.fields 商品字段：title / description / condition / price|priceCents / campus /
 *                              category? / department? / stock? / fulfillment?
 * @param {Array<{ field?: string, fileName?: string, mimeType: string, buffer: Buffer, sizeBytes?: number }>} [input.files]
 *        multipart 上传的图片文件列表（最多 9 张，单张 ≤ 5 MB，JPEG/PNG/WebP）
 * @param {{ uploadDir: string, maxDimension?: number, quality?: number }} [input.config] 来自 loadConfig(process.env)
 * @param {{ info?: Function }} [input.logger] 结构化日志器（可选）
 * @param {string} [input.now] 注入时间（测试/回放用，默认当前 UTC 时间）
 * @returns {object} 商品视图（含 images、seller、status='pending_review' 等）
 */
export function publishProduct(db, input = {}) {
  assertDb(db);
  if (!isPlainObject(input)) throw new TypeError('publishProduct 的第二个参数必须为对象');
  const sellerId = input.sellerId ?? input.user?.id;
  if (typeof sellerId !== 'string' || sellerId.trim() === '') throw sessionRequired();

  const fields = isPlainObject(input.fields) ? input.fields : {};
  // 先校验字段：任何非法输入都在写盘之前被拒绝，不产生孤儿图片或商品行。
  validateProductInput(fields);

  const imageFiles = attachedImageFiles(input.files);
  const { images, cleanup } = storeProductImages(imageFiles, input.config ?? {});

  let product;
  try {
    product = createProduct(db, fields, images, {
      sellerId,
      ...(input.now ? { now: input.now } : {}),
    });
  } catch (error) {
    cleanup();
    throw error;
  }

  input.logger?.info?.(LOG_EVENTS.PRODUCT_SUBMITTED, {
    productId: product.id,
    sellerId,
    imageCount: product.images.length,
    status: product.status,
  });
  return product;
}

/**
 * 从 Web 请求上下文适配发布（与 `src/web/products-service.mjs` 的 `publishProduct(ctx)` 等价，供路由直接替换使用）。
 * ctx 约定：{ db, user, authError?, multipart, fields, files, body, bodyError?, config, logger }。
 */
export function publishProductFromContext(ctx = {}) {
  if (!ctx.user) {
    if (ctx.authError) throw ctx.authError;
    throw sessionRequired();
  }
  if (ctx.multipart) {
    return publishProduct(ctx.db, {
      sellerId: ctx.user.id,
      fields: ctx.fields ?? {},
      files: ctx.files ?? [],
      config: ctx.config,
      logger: ctx.logger,
    });
  }
  if (ctx.bodyError) throw ctx.bodyError;
  return publishProduct(ctx.db, {
    sellerId: ctx.user.id,
    fields: ctx.body ?? {},
    files: [],
    config: ctx.config,
    logger: ctx.logger,
  });
}

export default { publishProduct, publishProductFromContext };
