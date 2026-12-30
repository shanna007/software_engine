/**
 * 商品图片自动压缩（FR-02）：等比缩放到最长边 ≤ 1600 像素，PNG 以 zlib 最高级别重编码，
 * JPEG 以质量 80 重编码；重编码后若体积未变小且尺寸未超限则保留原图。
 * 不支持的格式（WebP、渐进式 JPEG、隔行 PNG 等）回退保存原始字节（调用方已校验 ≤ 5 MB 与 MIME 白名单）。
 */
import { IMAGE_LIMITS } from '../../shared/constants.mjs';
import { decodePng, encodePng, resizeRgba } from './png.mjs';
import { decodeJpeg } from './jpeg-decode.mjs';
import { encodeJpeg } from './jpeg-encode.mjs';

function passthrough(buffer, mimeType) {
  return { buffer, mimeType, width: null, height: null, compressed: false, originalBytes: buffer.length };
}

/**
 * @param {Buffer} buffer 原始图片字节
 * @param {string} mimeType image/jpeg | image/png | image/webp
 * @returns {{ buffer: Buffer, mimeType: string, width: number|null, height: number|null, compressed: boolean, originalBytes: number }}
 */
export function compressImage(buffer, mimeType, {
  maxDimension = IMAGE_LIMITS.COMPRESS_MAX_DIMENSION,
  quality = IMAGE_LIMITS.COMPRESS_JPEG_QUALITY,
} = {}) {
  try {
    if (mimeType === 'image/png') {
      const image = decodePng(buffer);
      const resized = resizeRgba(image, maxDimension);
      const out = encodePng(resized);
      const downscaled = resized.width !== image.width || resized.height !== image.height;
      if (out.length < buffer.length || downscaled) {
        return {
          buffer: out, mimeType: 'image/png', width: resized.width, height: resized.height,
          compressed: out.length < buffer.length, originalBytes: buffer.length,
        };
      }
      return {
        buffer, mimeType: 'image/png', width: image.width, height: image.height,
        compressed: false, originalBytes: buffer.length,
      };
    }
    if (mimeType === 'image/jpeg') {
      const image = decodeJpeg(buffer);
      const resized = resizeRgba(image, maxDimension);
      const out = encodeJpeg(resized, quality);
      if (out.length < buffer.length) {
        return {
          buffer: out, mimeType: 'image/jpeg', width: resized.width, height: resized.height,
          compressed: true, originalBytes: buffer.length,
        };
      }
      return {
        buffer, mimeType: 'image/jpeg', width: image.width, height: image.height,
        compressed: false, originalBytes: buffer.length,
      };
    }
  } catch {
    /* 解码/编码失败：回退保存原图 */
  }
  return passthrough(buffer, mimeType);
}
