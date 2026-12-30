/**
 * 商品媒体存储（FR-02）：图片校验、自动压缩、原子落盘与安全读取。
 *
 * 设计要点：
 *  - 数量（≤ 9 张）、MIME 白名单（JPEG/PNG/WebP）、单张 1B..5MB 由 `src/shared` 的 validateImageFiles 统一裁决；
 *  - 解码压缩后等比缩放到最长边 ≤ 1600（JPEG 质量 80），PNG 重编码更小者采用，无法解码的合法格式回退原字节；
 *  - 写入先落临时文件再 rename，任何一步失败都清理本次已写入的文件，绝不留下孤儿文件或半截文件；
 *  - DB 只保存相对文件名与元数据（可替换为共享卷/对象存储目录，实现水平扩展）；文件名由服务端生成，不信任客户端文件名；
 *  - 读取端只接受 `^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$` 且限制在 UPLOAD_DIR 内，杜绝路径穿越。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  AppError, ERROR_CODES, IMAGE_LIMITS, newId, validateImageFiles,
} from '../shared/index.mjs';
import { compressImage } from '../web/images/compress.mjs';

export const UPLOAD_URL_PREFIX = '/uploads/';
export const UPLOAD_FILE_PATTERN = /^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/i;

const EXT_BY_MIME = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });
const MIME_BY_EXT = Object.freeze({
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
});
const IMAGE_FIELD_NAME = /^(images?|files?|images(\[\d*\]|_\d+))$/i;

/**
 * 从 multipart 文件列表挑选图片字段：接受 images / image / images[] / images_0 / files 等命名；
 * 若所有文件都未带字段名则视为图片（由上游 multipart 解析器决定）。非数组按空列表处理。
 */
export function attachedImageFiles(files) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return [];
  const named = list.filter((file) => {
    const field = String(file?.field ?? '');
    return IMAGE_FIELD_NAME.test(field) || /^image/i.test(field);
  });
  return named.length > 0 ? named : list;
}

function unsupported(index, mimeType, detected) {
  return new AppError(ERROR_CODES.PRODUCT_UNSUPPORTED_IMAGE_TYPE, '仅支持 JPEG/PNG/WebP 图片', {
    details: { index, mimeType, detected, allowed: [...IMAGE_LIMITS.ALLOWED_MIME_TYPES] },
  });
}

/** 依据文件头魔数识别真实图片类型；无法识别返回 null（防止伪造 MIME 的任意文件入库）。 */
export function sniffImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer.subarray(1, 4).toString('latin1') === 'PNG'
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
    return 'image/png';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF'
    && buffer.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/** 生成对外访问的图片 URL（仅用于已落盘的安全文件名）。 */
export function uploadedFileUrl(fileName) {
  return `${UPLOAD_URL_PREFIX}${path.basename(String(fileName ?? ''))}`;
}

function requireUploadDir(config) {
  const dir = config?.uploadDir;
  if (typeof dir !== 'string' || dir.trim() === '') {
    throw new TypeError('媒体存储需要 config.uploadDir（由 UPLOAD_DIR 环境变量解析得到）');
  }
  return path.resolve(dir);
}

/**
 * 校验 → 压缩 → 原子落盘，返回可写入 product_images 的元数据。
 * 失败时抛出 AppError（PRODUCT_TOO_MANY_IMAGES / PRODUCT_IMAGE_TOO_LARGE / PRODUCT_UNSUPPORTED_IMAGE_TYPE / VALIDATION_ERROR），
 * 且不会留下任何本次写入的文件。
 *
 * @param {Array<{ field?: string, fileName?: string, mimeType: string, buffer: Buffer, sizeBytes?: number }>} files
 * @param {{ uploadDir: string, maxDimension?: number, quality?: number }} config
 * @returns {{ images: Array<{ fileName, mimeType, sizeBytes, width, height, sortOrder }>, cleanup: () => void }}
 */
export function storeProductImages(files, config = {}) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return { images: [], cleanup: () => {} };

  // 1) 写盘/压缩之前先完成数量、大小、MIME 白名单校验（0 字节、超 5MB、第 10 张立即拒绝）。
  //    字节数以实际 buffer 长度为准（缺失时才退回声明的 sizeBytes），避免伪造 sizeBytes 绕过 5MB 限制。
  validateImageFiles(list.map((file) => {
    const bytes = ArrayBuffer.isView(file?.buffer) ? file.buffer.byteLength : file?.sizeBytes ?? 0;
    return { mimeType: file?.mimeType, sizeBytes: bytes };
  }));

  const uploadDir = requireUploadDir(config);
  const maxDimension = config.maxDimension ?? IMAGE_LIMITS.COMPRESS_MAX_DIMENSION;
  const quality = config.quality ?? IMAGE_LIMITS.COMPRESS_JPEG_QUALITY;
  fs.mkdirSync(uploadDir, { recursive: true });

  const written = [];
  const cleanup = () => {
    for (const target of written.splice(0)) {
      try { fs.unlinkSync(target); } catch { /* 清理失败不影响主错误返回 */ }
    }
  };

  try {
    const images = list.map((file, index) => {
      const source = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file?.buffer ?? '');
      const declared = String(file.mimeType ?? '').trim().toLowerCase();
      const detected = sniffImageMime(source);
      if (!detected || detected !== declared) throw unsupported(index, declared, detected);

      const result = compressImage(source, declared, { maxDimension, quality });
      const ext = EXT_BY_MIME[result.mimeType];
      if (!ext) throw unsupported(index, result.mimeType, detected);
      if (result.buffer.length < IMAGE_LIMITS.MIN_BYTES_PER_FILE) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, '图片内容为空', { details: { index } });
      }
      if (result.buffer.length > IMAGE_LIMITS.MAX_BYTES_PER_FILE) {
        throw new AppError(ERROR_CODES.PRODUCT_IMAGE_TOO_LARGE, '单张图片不能超过 5 MB', {
          details: { index, sizeBytes: result.buffer.length, maxBytes: IMAGE_LIMITS.MAX_BYTES_PER_FILE },
        });
      }

      // 服务端生成不可预测文件名；先写临时文件再原子 rename，避免读到半截文件。
      const fileName = `${newId('pimg')}.${ext}`;
      const target = path.join(uploadDir, fileName);
      const temp = `${target}.tmp`;
      const data = result.buffer;
      fs.writeFileSync(temp, data, { flag: 'wx' });
      try {
        fs.renameSync(temp, target);
      } catch (error) {
        try { fs.unlinkSync(temp); } catch { /* ignore */ }
        throw error;
      }
      written.push(target);
      const stat = fs.statSync(target);
      if (stat.size !== data.length) {
        throw new AppError(ERROR_CODES.INTERNAL_ERROR, '图片写入校验失败', {
          details: { index, expected: data.length, actual: stat.size },
        });
      }
      return {
        fileName,
        mimeType: result.mimeType,
        sizeBytes: data.length,
        width: result.width ?? null,
        height: result.height ?? null,
        sortOrder: index,
      };
    });
    return { images, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * 删除商品关联的图片文件（仅接受安全文件名，忽略不存在/非法项）；返回实际删除数量。
 * @param {Array<string | { fileName?: string, file_name?: string }>} images 接受文件名、视图图片对象或 product_images 行
 * @param {{ uploadDir: string }} config
 */
export function removeStoredImages(images, config = {}) {
  const list = Array.isArray(images) ? images : [];
  if (list.length === 0) return 0;
  const uploadDir = requireUploadDir(config);
  let removed = 0;
  for (const item of list) {
    const fileName = typeof item === 'string' ? item : (item?.fileName ?? item?.file_name);
    if (typeof fileName !== 'string' || !UPLOAD_FILE_PATTERN.test(fileName)) continue;
    const target = path.join(uploadDir, fileName);
    try {
      fs.unlinkSync(target);
      removed += 1;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return removed;
}

/**
 * 安全解析上传文件：非法文件名、目录穿越、不存在或非常规文件一律返回 null（路由据此返回 404）。
 * @param {string} uploadDir
 * @param {string} fileName
 * @returns {{ path: string, fileName: string, mimeType: string, sizeBytes: number } | null}
 */
export function resolveUploadedFile(uploadDir, fileName) {
  const name = String(fileName ?? '');
  if (typeof uploadDir !== 'string' || !uploadDir.trim() || !UPLOAD_FILE_PATTERN.test(name)) return null;
  const root = path.resolve(uploadDir);
  const target = path.resolve(root, name);
  if (path.dirname(target) !== root) return null;
  let stat;
  let realRoot;
  let realTarget;
  try {
    // 拒绝符号链接逃逸：真实路径必须仍位于 UPLOAD_DIR 的真实目录内。
    stat = fs.lstatSync(target);
    realRoot = fs.realpathSync(root);
    realTarget = fs.realpathSync(target);
  } catch {
    return null;
  }
  if (!stat.isFile() || path.dirname(realTarget) !== realRoot) return null;
  const mimeType = MIME_BY_EXT[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
  return { path: realTarget, fileName: name, mimeType, sizeBytes: stat.size };
}

export default {
  storeProductImages, removeStoredImages, resolveUploadedFile, uploadedFileUrl, sniffImageMime, attachedImageFiles,
};
