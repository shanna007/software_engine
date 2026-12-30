/**
 * 输入校验与归一化（FR-01 / FR-02 / FR-04 / FR-09 / 图片 5MB 约束）。
 * 所有函数要么返回归一化后的值，要么抛出带 details.field 的 AppError。
 */
import { AppError, ERROR_CODES } from './errors.mjs';
import { parseYuanToCents, isCents } from './money.mjs';
import {
  FULFILLMENT, FULFILLMENT_VALUES, IMAGE_LIMITS, PRODUCT_CONDITION_LABELS, PRODUCT_CONDITION_VALUES,
  PRODUCT_DEFAULTS, REVIEW,
} from './constants.mjs';

const STUDENT_ID_PATTERN = /^[A-Za-z0-9_-]{3,32}$/;
const PHONE_PATTERN = /^1[3-9]\d{9}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(field, message, extra = {}) {
  return new AppError(ERROR_CODES.VALIDATION_ERROR, message, { details: { field, ...extra } });
}

/** 通用字符串校验：trim 后检查长度，拒绝控制字符。 */
export function requireString(value, field, { min = 1, max = 255 } = {}) {
  if (typeof value !== 'string') throw invalid(field, `字段 ${field} 必须为字符串`, { min, max });
  const text = value.trim();
  if (text.length < min || text.length > max) {
    throw invalid(field, `字段 ${field} 长度必须在 ${min}-${max} 之间`, { min, max, actual: text.length });
  }
  if (CONTROL_CHARS.test(text)) throw invalid(field, `字段 ${field} 包含非法控制字符`);
  return text;
}

/* ------------------------------ 账号（FR-01） ----------------------------- */

/** 学号：3-32 位字母、数字、下划线或连字符（校园统一身份认证返回的学号标识）。 */
export function validateStudentId(value) {
  if (typeof value !== 'string') throw invalid('studentId', '学号必须为字符串');
  const v = value.trim();
  if (!STUDENT_ID_PATTERN.test(v)) {
    throw invalid('studentId', '学号格式不合法（3-32 位字母、数字、下划线或连字符）');
  }
  return v;
}

/** 姓名：1-50 字符，不允许控制字符与尖括号。 */
export function validateName(value, field = 'name') {
  if (typeof value !== 'string') throw invalid(field, '姓名必须为字符串');
  const v = value.trim();
  if (v.length < 1 || v.length > 50) throw invalid(field, '姓名长度必须在 1-50 之间', { min: 1, max: 50 });
  if (/[\u0000-\u001f\u007f<>]/.test(v)) throw invalid(field, '姓名包含非法字符');
  return v;
}

/** 手机号（可选）：规范化去掉空格与连字符后必须为 11 位大陆手机号。 */
export function validatePhone(value, { required = false, field = 'phone' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(field, '手机号不能为空');
    return null;
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw invalid(field, '手机号格式不合法');
  const digits = String(value).replace(/[\s-]/g, '');
  if (!PHONE_PATTERN.test(digits)) throw invalid(field, '手机号格式不合法');
  return digits;
}

/* ------------------------------ 商品（FR-02） ----------------------------- */

const CONDITION_ALIASES = new Map([
  ['brand_new', 'brand_new'], ['全新', 'brand_new'], ['未拆封', 'brand_new'], ['new', 'brand_new'], ['sealed', 'brand_new'],
  ['like_new', 'like_new'], ['几乎全新', 'like_new'], ['九九新', 'like_new'], ['99新', 'like_new'], ['like-new', 'like_new'], ['likenew', 'like_new'], ['mint', 'like_new'],
  ['good', 'good'], ['轻微使用痕迹', 'good'], ['九成新', 'good'], ['九新', 'good'], ['90新', 'good'], ['95新', 'good'], ['lightly_used', 'good'],
  ['fair', 'fair'], ['明显使用痕迹', 'fair'], ['八成新', 'fair'], ['八新', 'fair'], ['80新', 'fair'], ['七成新', 'fair'], ['worn', 'fair'],
]);

/** 成色归一化：接受规范值、常见中文成色与英文别名，无法识别返回 null。 */
export function normalizeCondition(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  return CONDITION_ALIASES.get(raw.toLowerCase()) ?? CONDITION_ALIASES.get(raw) ?? null;
}

function parseProductPriceCents(input) {
  const hasCents = input.priceCents !== undefined && input.priceCents !== null && input.priceCents !== '';
  const hasYuan = input.price !== undefined && input.price !== null && input.price !== '';
  if (!hasCents && !hasYuan) throw invalid('price', '必须提供 price（元，如 "19.90"）或 priceCents（整数分）');
  let yuanCents = null;
  if (hasYuan) yuanCents = parseYuanToCents(input.price, 'price');
  let cents = yuanCents;
  if (hasCents) {
    if (!isCents(input.priceCents)) {
      throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, 'priceCents 必须为非负整数分', { details: { field: 'priceCents' } });
    }
    if (yuanCents !== null && yuanCents !== input.priceCents) throw invalid('price', 'price 与 priceCents 不一致');
    cents = input.priceCents;
  }
  if (cents < 1) throw invalid('price', '商品价格必须大于 0');
  return cents;
}

function parseStock(value) {
  if (value === undefined || value === null || value === '') return PRODUCT_DEFAULTS.STOCK;
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!Number.isSafeInteger(n) || n < PRODUCT_DEFAULTS.MIN_STOCK || n > PRODUCT_DEFAULTS.MAX_STOCK) {
    throw invalid('stock', `库存必须为 ${PRODUCT_DEFAULTS.MIN_STOCK}-${PRODUCT_DEFAULTS.MAX_STOCK} 的整数`);
  }
  return n;
}

function optionalFacet(value, field, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return requireString(value, field, { min: 1, max: PRODUCT_DEFAULTS.FACET_MAX });
}

/**
 * 商品发布输入（FR-02）：必填 title / description / condition / price / campus；
 * 可选 category、department（默认「其他」，供 FR-03 筛选）、stock（默认 1）、fulfillment（固定 campus_pickup）。
 * 图片通过 validateImageFiles 单独校验（multipart 文件或已读取的 Buffer 元数据）。
 */
export function validateProductInput(input) {
  if (!isPlainObject(input)) throw invalid('body', '请求体必须为 JSON 对象');
  const condition = normalizeCondition(input.condition);
  if (!condition || !PRODUCT_CONDITION_VALUES.includes(condition)) {
    throw invalid('condition', '成色不合法', { allowed: [...PRODUCT_CONDITION_VALUES] });
  }
  const fulfillment = input.fulfillment === undefined || input.fulfillment === null || input.fulfillment === ''
    ? FULFILLMENT.CAMPUS_PICKUP
    : String(input.fulfillment).trim();
  if (!FULFILLMENT_VALUES.includes(fulfillment)) {
    throw new AppError(ERROR_CODES.ORDER_FULFILLMENT_UNSUPPORTED, '首版仅支持校内自提（campus_pickup）', {
      details: { field: 'fulfillment', allowed: [...FULFILLMENT_VALUES] },
    });
  }
  return {
    title: requireString(input.title, 'title', { min: PRODUCT_DEFAULTS.TITLE_MIN, max: PRODUCT_DEFAULTS.TITLE_MAX }),
    description: requireString(input.description, 'description', { min: 1, max: PRODUCT_DEFAULTS.DESCRIPTION_MAX }),
    condition,
    priceCents: parseProductPriceCents(input),
    campus: requireString(input.campus, 'campus', { min: 1, max: PRODUCT_DEFAULTS.CAMPUS_MAX }),
    category: optionalFacet(input.category, 'category', PRODUCT_DEFAULTS.CATEGORY),
    department: optionalFacet(input.department, 'department', PRODUCT_DEFAULTS.DEPARTMENT),
    stock: parseStock(input.stock),
    fulfillment,
  };
}

/* --------------------------- 图片上传（FR-02） ---------------------------- */

/** 去掉路径与控制字符，生成安全的文件名（仅用于存储，不参与业务主键）。 */
export function sanitizeFileName(name, fallback = 'image') {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(-80);
  return cleaned || fallback;
}

/** 单张图片：MIME 白名单校验 + 大小校验（≤ 5 MB，> 0 字节）。 */
export function validateImageFile(file, index = 0) {
  if (!isPlainObject(file)) throw invalid(`images[${index}]`, '图片数据不合法');
  const mimeType = String(file.mimeType ?? file.contentType ?? file.type ?? '').trim().toLowerCase();
  if (!IMAGE_LIMITS.ALLOWED_MIME_TYPES.includes(mimeType)) {
    throw new AppError(ERROR_CODES.PRODUCT_UNSUPPORTED_IMAGE_TYPE, '仅支持 JPEG/PNG/WebP 图片', {
      details: { index, mimeType, allowed: [...IMAGE_LIMITS.ALLOWED_MIME_TYPES] },
    });
  }
  const sizeBytes = file.sizeBytes ?? file.size ?? file.buffer?.length ?? file.data?.length ?? 0;
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < IMAGE_LIMITS.MIN_BYTES_PER_FILE) {
    throw invalid(`images[${index}]`, '图片内容为空');
  }
  if (sizeBytes > IMAGE_LIMITS.MAX_BYTES_PER_FILE) {
    throw new AppError(ERROR_CODES.PRODUCT_IMAGE_TOO_LARGE, '单张图片不能超过 5 MB', {
      details: { index, sizeBytes, maxBytes: IMAGE_LIMITS.MAX_BYTES_PER_FILE },
    });
  }
  return { index, mimeType, sizeBytes };
}

/** 图片列表：最多 9 张，逐张做 MIME 与 5 MB 校验；0 张合法。 */
export function validateImageFiles(files = []) {
  if (!Array.isArray(files)) throw invalid('images', 'images 必须为数组');
  if (files.length > IMAGE_LIMITS.MAX_FILES) {
    throw new AppError(ERROR_CODES.PRODUCT_TOO_MANY_IMAGES, '最多上传 9 张图片', {
      details: { received: files.length, max: IMAGE_LIMITS.MAX_FILES },
    });
  }
  return files.map((file, index) => validateImageFile(file, index));
}

/* ----------------------- 数量 / 评分 / 文本（FR-04/09） ------------------- */

export function validateQuantity(value, { field = 'quantity', defaultValue, max = 999 } = {}) {
  if ((value === undefined || value === null || value === '') && defaultValue !== undefined) return defaultValue;
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new AppError(ERROR_CODES.CART_INVALID_QUANTITY, `购买数量必须为 1-${max} 的整数`, {
      details: { field, min: 1, max },
    });
  }
  return n;
}

export function validateRating(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!Number.isSafeInteger(n) || n < REVIEW.MIN_RATING || n > REVIEW.MAX_RATING) {
    throw new AppError(ERROR_CODES.REVIEW_INVALID_RATING, '评分必须为 1-5 的整数', {
      details: { field: 'rating', min: REVIEW.MIN_RATING, max: REVIEW.MAX_RATING },
    });
  }
  return n;
}

/** 评价评论（可选）：空串归一化为 null。 */
export function validateComment(value, field = 'comment') {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid(field, '评论必须为字符串');
  const text = value.trim();
  if (!text) return null;
  if (text.length > REVIEW.MAX_COMMENT_LENGTH) {
    throw invalid(field, `评论不能超过 ${REVIEW.MAX_COMMENT_LENGTH} 字`, { max: REVIEW.MAX_COMMENT_LENGTH });
  }
  if (CONTROL_CHARS.test(text)) throw invalid(field, '评论包含非法控制字符');
  return text;
}

/** 商品成色展示文案（页面与接口共用）：规范值 → 中文标签，未知值原样返回。 */
export function conditionLabel(condition) {
  return PRODUCT_CONDITION_LABELS[condition] ?? String(condition ?? '');
}
