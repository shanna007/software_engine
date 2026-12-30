/**
 * 商品图片上传落盘（FR-02）：先按共享校验规则检查数量/MIME/单张 ≤ 5 MB，再自动压缩并写入 UPLOAD_DIR。
 * 任何一步失败都会清理本次已写入的文件，不留下孤儿文件；数据库只保存相对文件名与元数据。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  AppError, ERROR_CODES, IMAGE_LIMITS, newId, validateImageFiles,
} from '../shared/index.mjs';
import { compressImage } from './images/compress.mjs';

const EXT_BY_MIME = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });

/**
 * @param {Array<{ field?: string, fileName?: string, mimeType: string, buffer: Buffer, sizeBytes?: number }>} files
 * @param {{ uploadDir: string }} config
 * @returns {{ images: Array<{ fileName, mimeType, sizeBytes, width, height, sortOrder }>, cleanup: () => void }}
 */
export function storeProductImages(files, config) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return { images: [], cleanup: () => {} };

  // 1) 数量（≤9）、MIME 白名单、单张 1B..5MB 校验（在写盘/压缩之前直接拒绝）
  validateImageFiles(list.map((file) => ({
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes ?? file.buffer?.length ?? 0,
  })));

  const uploadDir = config.uploadDir;
  fs.mkdirSync(uploadDir, { recursive: true });
  const written = [];
  const cleanup = () => {
    for (const target of written) {
      try { fs.unlinkSync(target); } catch { /* 忽略清理失败 */ }
    }
  };

  try {
    const images = list.map((file, index) => {
      const source = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer ?? '');
      const result = compressImage(source, file.mimeType, {
        maxDimension: IMAGE_LIMITS.COMPRESS_MAX_DIMENSION,
        quality: IMAGE_LIMITS.COMPRESS_JPEG_QUALITY,
      });
      if (!EXT_BY_MIME[result.mimeType]) {
        throw new AppError(ERROR_CODES.PRODUCT_UNSUPPORTED_IMAGE_TYPE, '仅支持 JPEG/PNG/WebP 图片', {
          details: { index, mimeType: result.mimeType },
        });
      }
      if (result.buffer.length < 1) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, '图片内容为空', { details: { index } });
      }
      if (result.buffer.length > IMAGE_LIMITS.MAX_BYTES_PER_FILE) {
        throw new AppError(ERROR_CODES.PRODUCT_IMAGE_TOO_LARGE, '单张图片不能超过 5 MB', {
          details: { index, sizeBytes: result.buffer.length, maxBytes: IMAGE_LIMITS.MAX_BYTES_PER_FILE },
        });
      }
      const fileName = `${newId('pimg')}.${EXT_BY_MIME[result.mimeType]}`;
      const target = path.join(uploadDir, fileName);
      fs.writeFileSync(target, result.buffer);
      written.push(target);
      return {
        fileName,
        mimeType: result.mimeType,
        sizeBytes: result.buffer.length,
        width: result.width,
        height: result.height,
        sortOrder: index,
      };
    });
    return { images, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
