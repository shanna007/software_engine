/**
 * 商品发布与媒体存储模块统一出口（P2.T2 / FR-02）。
 *
 * 典型用法：
 *   import { publishProduct, storeProductImages, resolveUploadedFile } from '../catalog/index.mjs';
 *   const product = publishProduct(db, { sellerId, fields, files, config, logger });
 *   const file = resolveUploadedFile(config.uploadDir, fileName);
 *
 * 身份来自校园统一身份认证会话（sellerId 由调用方从会话用户取得），本模块不持有进程内业务状态；
 * 商品、图片元数据与 product.submitted 审计全部在 SQLite 写事务中落库。
 */
import publish from './publish.mjs';
import media from './media.mjs';

export { publishProduct, publishProductFromContext } from './publish.mjs';
export {
  UPLOAD_URL_PREFIX,
  UPLOAD_FILE_PATTERN,
  attachedImageFiles,
  sniffImageMime,
  uploadedFileUrl,
  storeProductImages,
  removeStoredImages,
  resolveUploadedFile,
} from './media.mjs';

const { publishProduct, publishProductFromContext } = publish;
const { storeProductImages, removeStoredImages, resolveUploadedFile, sniffImageMime } = media;

export const catalog = Object.freeze({
  publishProduct,
  publishProductFromContext,
  storeProductImages,
  removeStoredImages,
  resolveUploadedFile,
  sniffImageMime,
});

export default catalog;
