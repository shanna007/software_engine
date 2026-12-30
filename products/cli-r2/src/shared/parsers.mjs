/**
 * Domain input parsers: convert HTTP JSON/form/query values into normalized,
 * validated shapes. They never touch the database; services call these first.
 */
import {
  COMPLAINT_TARGETS,
  LIMITS,
  ORDER_ACTION_VALUES,
  PRODUCT_CATEGORIES,
  PRODUCT_CONDITIONS,
  PRODUCT_SORTS,
  SHIPPING_METHODS,
} from './constants.mjs';
import { AppError, ERROR_CODES, invalid } from './errors.mjs';
import { assertCents, parseYuanToCents, readMoneyInput } from './money.mjs';
import {
  assertObject,
  firstValue,
  normalizeKeyword,
  optionalString,
  parseEnum,
  parseId,
  parseInteger,
  requireString,
} from './validation.mjs';

const CONDITION_ALIASES = Object.freeze({
  全新: 'new', brand_new: 'new', new: 'new',
  几乎全新: 'like_new', 九成新: 'like_new', '99新': 'like_new', like_new: 'like_new',
  成色良好: 'good', 八成新: 'good', 七成新: 'good', good: 'good',
  有使用痕迹: 'fair', 六成新: 'fair', 五成新: 'fair', used: 'fair', fair: 'fair',
});
const CATEGORY_ALIASES = Object.freeze({
  教材书籍: 'textbooks', 教材: 'textbooks', 书籍: 'textbooks', book: 'textbooks', books: 'textbooks',
  数码电子: 'electronics', 数码: 'electronics', 电子: 'electronics', digital: 'electronics',
  运动户外: 'sports', 运动: 'sports', 户外: 'sports', sport: 'sports',
  生活用品: 'daily', 日用: 'daily', 生活: 'daily', life: 'daily',
  服饰鞋包: 'clothing', 服饰: 'clothing', 服装: 'clothing', clothes: 'clothing',
  其他: 'other', other: 'other',
});
const SORT_ALIASES = Object.freeze({
  newest: 'newest', latest: 'newest', published_desc: 'newest', 最新: 'newest', 最新发布: 'newest',
  price_asc: 'price_asc', 'price-asc': 'price_asc', priceasc: 'price_asc', 价格升序: 'price_asc',
  price_desc: 'price_desc', 'price-desc': 'price_desc', pricedesc: 'price_desc', 价格降序: 'price_desc',
});

const hasValue = (value) => value !== undefined && value !== null && String(value).trim() !== '';

export function parseLoginInput(input) {
  assertObject(input);
  const studentId = requireString(input.studentId, 'studentId', { min: 2, max: 32 });
  if (!/^[A-Za-z0-9_.-]+$/.test(studentId)) {
    throw invalid('studentId', '仅支持字母、数字、下划线、点和连字符');
  }
  const name = requireString(input.name, 'name', { min: 1, max: 60 });
  const ssoTicket = optionalString(input.ssoTicket ?? input.ticket, 'ssoTicket', { max: 4096 });
  return { studentId, name, ssoTicket };
}

/** Validate image count/type/size before compression or storage. */
export function assertImageConstraints(images, { existingCount = 0 } = {}) {
  if (!Array.isArray(images)) throw invalid('images', '必须为图片数组');
  if (existingCount + images.length > LIMITS.IMAGE_MAX_COUNT) {
    throw new AppError(ERROR_CODES.IMAGE_COUNT_EXCEEDED, {
      details: { existingCount, incoming: images.length, max: LIMITS.IMAGE_MAX_COUNT },
    });
  }
  images.forEach((image, index) => {
    assertObject(image, `images[${index}]`);
    const mimeType = String(image.mimeType ?? image.type ?? image.mime ?? '').toLowerCase();
    if (!LIMITS.IMAGE_MIME_TYPES.includes(mimeType)) {
      throw new AppError(ERROR_CODES.IMAGE_TYPE_UNSUPPORTED, {
        details: { index, mimeType, allowed: LIMITS.IMAGE_MIME_TYPES },
      });
    }
    const sizeBytes = image.sizeBytes ?? image.size;
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw invalid(`images[${index}].sizeBytes`, '必须为非负整数');
    if (sizeBytes > LIMITS.IMAGE_MAX_BYTES) {
      throw new AppError(ERROR_CODES.IMAGE_TOO_LARGE, {
        details: { index, sizeBytes, maxBytes: LIMITS.IMAGE_MAX_BYTES },
      });
    }
  });
  return images.length;
}

export function parseProductInput(input) {
  assertObject(input);
  const stockRaw = input.stock ?? input.inventory ?? 1;
  return {
    title: requireString(input.title, 'title', { min: 1, max: LIMITS.PRODUCT_TITLE_MAX }),
    description: requireString(input.description, 'description', { min: 1, max: LIMITS.PRODUCT_DESCRIPTION_MAX }),
    conditionGrade: parseEnum(input.conditionGrade ?? input.condition, 'conditionGrade', PRODUCT_CONDITIONS, { aliases: CONDITION_ALIASES }),
    priceCents: readMoneyInput(input, { centsField: 'priceCents', yuanField: 'price', field: 'price' }),
    stock: parseInteger(stockRaw, 'stock', { min: 1, max: LIMITS.PRODUCT_STOCK_MAX }),
    category: parseEnum(input.category, 'category', PRODUCT_CATEGORIES, { aliases: CATEGORY_ALIASES, defaultValue: 'other' }),
    department: optionalString(input.department, 'department', { max: 60 }) ?? '',
    campus: requireString(input.campus, 'campus', { min: 1, max: 60 }),
  };
}

export function parseSearchFilters(input = {}) {
  assertObject(input);
  const rawCategory = firstValue(input.category);
  const category = !hasValue(rawCategory) || String(rawCategory).trim().toLowerCase() === 'all'
    ? null
    : parseEnum(rawCategory, 'category', PRODUCT_CATEGORIES, { aliases: CATEGORY_ALIASES });

  let minPriceCents = null;
  let maxPriceCents = null;
  if (hasValue(input.minPriceCents)) minPriceCents = assertCents(parseInteger(firstValue(input.minPriceCents), 'minPriceCents', { min: 0 }), 'minPriceCents');
  else if (hasValue(input.minPrice)) minPriceCents = parseYuanToCents(firstValue(input.minPrice), 'minPrice');
  if (hasValue(input.maxPriceCents)) maxPriceCents = assertCents(parseInteger(firstValue(input.maxPriceCents), 'maxPriceCents', { min: 0 }), 'maxPriceCents');
  else if (hasValue(input.maxPrice)) maxPriceCents = parseYuanToCents(firstValue(input.maxPrice), 'maxPrice');
  if (minPriceCents !== null && maxPriceCents !== null && minPriceCents > maxPriceCents) {
    throw invalid('minPrice', '最低价不能高于最高价');
  }

  const page = parseInteger(hasValue(input.page) ? firstValue(input.page) : 1, 'page', { min: 1, max: 1_000_000 });
  const pageSize = parseInteger(
    hasValue(input.pageSize) ? firstValue(input.pageSize) : LIMITS.PAGE_SIZE_DEFAULT,
    'pageSize',
    { min: 1, max: LIMITS.PAGE_SIZE_MAX },
  );
  const sort = parseEnum(firstValue(input.sort), 'sort', PRODUCT_SORTS, { aliases: SORT_ALIASES, defaultValue: 'newest' });
  return {
    keyword: normalizeKeyword(input.keyword, LIMITS.KEYWORD_MAX),
    category,
    department: optionalString(firstValue(input.department), 'department', { max: 60 }),
    campus: optionalString(firstValue(input.campus), 'campus', { max: 60 }),
    minPriceCents,
    maxPriceCents,
    sort,
    page,
    pageSize,
    offset: (page - 1) * pageSize,
  };
}

export function parsePagination(input = {}, { defaultPageSize = LIMITS.PAGE_SIZE_DEFAULT } = {}) {
  assertObject(input);
  const page = parseInteger(hasValue(input.page) ? firstValue(input.page) : 1, 'page', { min: 1, max: 1_000_000 });
  const pageSize = parseInteger(hasValue(input.pageSize) ? firstValue(input.pageSize) : defaultPageSize, 'pageSize', { min: 1, max: LIMITS.PAGE_SIZE_MAX });
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function parseCartItemInput(input) {
  assertObject(input);
  return {
    productId: parseId(input.productId ?? input.id, 'productId'),
    quantity: parseInteger(input.quantity ?? 1, 'quantity', { min: 1, max: LIMITS.CART_MAX_QTY }),
  };
}

export function parseOrderInput(input = {}) {
  assertObject(input);
  const shippingMethod = parseEnum(input.shippingMethod, 'shippingMethod', Object.values(SHIPPING_METHODS), {
    defaultValue: SHIPPING_METHODS.CAMPUS_PICKUP,
  });
  let items = null;
  if (input.items !== undefined && input.items !== null) {
    if (!Array.isArray(input.items) || input.items.length === 0) throw invalid('items', '必须为非空数组');
    if (input.items.length > LIMITS.ORDER_MAX_ITEMS) throw invalid('items', `一次最多 ${LIMITS.ORDER_MAX_ITEMS} 项`);
    const merged = new Map();
    input.items.forEach((raw, index) => {
      assertObject(raw, `items[${index}]`);
      const productId = parseId(raw.productId ?? raw.id, `items[${index}].productId`);
      const quantity = parseInteger(raw.quantity ?? 1, `items[${index}].quantity`, { min: 1, max: LIMITS.CART_MAX_QTY });
      const next = (merged.get(productId) ?? 0) + quantity;
      if (next > LIMITS.CART_MAX_QTY) throw invalid(`items[${index}].quantity`, `同一商品数量不能超过 ${LIMITS.CART_MAX_QTY}`);
      merged.set(productId, next);
    });
    items = [...merged].map(([productId, quantity]) => ({ productId, quantity }));
  }
  return {
    shippingMethod,
    items,
    pickupCampus: optionalString(input.pickupCampus ?? input.campus, 'pickupCampus', { max: 60 }),
    pickupNote: optionalString(input.pickupNote, 'pickupNote', { max: 200 }),
    contactName: optionalString(input.contactName, 'contactName', { max: 60 }),
    contactPhone: optionalString(input.contactPhone ?? input.phone, 'contactPhone', { max: 20 }),
  };
}

export function parseOrderActionInput(input) {
  assertObject(input);
  const action = requireString(input.action, 'action', { min: 1, max: 40 });
  if (!ORDER_ACTION_VALUES.includes(action)) throw invalid('action', `必须为：${ORDER_ACTION_VALUES.join(' / ')}`);
  return { action, reason: optionalString(input.reason, 'reason', { max: 300 }) };
}

export function parseMessageInput(input) {
  assertObject(input);
  return { body: requireString(input.body, 'body', { min: 1, max: LIMITS.MESSAGE_MAX }) };
}

export function parseReviewInput(input) {
  assertObject(input);
  return {
    rating: parseInteger(input.rating, 'rating', { min: 1, max: 5 }),
    comment: optionalString(input.comment, 'comment', { max: LIMITS.REVIEW_COMMENT_MAX }) ?? '',
  };
}

export function parseComplaintInput(input) {
  assertObject(input);
  const productId = hasValue(input.productId) ? parseId(input.productId, 'productId') : null;
  const sellerId = hasValue(input.sellerId) ? parseId(input.sellerId, 'sellerId') : null;
  const targetType = parseEnum(input.targetType, 'targetType', COMPLAINT_TARGETS, {
    defaultValue: productId ? 'product' : sellerId ? 'seller' : undefined,
  });
  if (targetType === 'product' && !productId) throw invalid('productId', '投诉商品时必须提供 productId');
  if (targetType === 'seller' && !sellerId) throw invalid('sellerId', '投诉卖家时必须提供 sellerId');
  return {
    targetType,
    productId,
    sellerId,
    orderId: hasValue(input.orderId) ? parseId(input.orderId, 'orderId') : null,
    subject: requireString(input.subject, 'subject', { min: 1, max: LIMITS.COMPLAINT_SUBJECT_MAX }),
    description: requireString(input.description, 'description', { min: 1, max: LIMITS.COMPLAINT_DESCRIPTION_MAX }),
  };
}

export function parseRefundRequestInput(input = {}) {
  assertObject(input);
  let amountCents = null;
  const rawCents = input.amountCents ?? input.refundAmountCents;
  const rawYuan = input.amount ?? input.refundAmount;
  if (hasValue(rawCents)) amountCents = assertCents(parseInteger(rawCents, 'amountCents', { min: 0 }), 'amountCents');
  else if (hasValue(rawYuan)) amountCents = parseYuanToCents(rawYuan, 'amount');
  return { amountCents, reason: optionalString(input.reason, 'reason', { max: 300 }) };
}
