/**
 * 查询参数解析（FR-03 / NFR-01）：商品搜索、筛选、排序与分页的统一入口。
 * 关键词与筛选值最终必须由 db 层拼进 SQLite 参数化查询并使用索引（见 contracts.md）。
 */
import { AppError, ERROR_CODES } from './errors.mjs';
import { isCents, parseYuanToCents } from './money.mjs';
import { SEARCH_DEFAULTS, SEARCH_SORTS, SEARCH_SORT_VALUES } from './constants.mjs';

const SORT_ALIASES = new Map([
  ['newest', SEARCH_SORTS.NEWEST], ['new', SEARCH_SORTS.NEWEST], ['latest', SEARCH_SORTS.NEWEST],
  ['published_desc', SEARCH_SORTS.NEWEST], ['publish_desc', SEARCH_SORTS.NEWEST], ['time_desc', SEARCH_SORTS.NEWEST],
  ['created_desc', SEARCH_SORTS.NEWEST], ['desc', SEARCH_SORTS.NEWEST], ['default', SEARCH_SORTS.NEWEST],
  ['price_asc', SEARCH_SORTS.PRICE_ASC], ['price-asc', SEARCH_SORTS.PRICE_ASC], ['priceasc', SEARCH_SORTS.PRICE_ASC],
  ['price_ascending', SEARCH_SORTS.PRICE_ASC], ['asc', SEARCH_SORTS.PRICE_ASC], ['cheapest', SEARCH_SORTS.PRICE_ASC],
  ['price_desc', SEARCH_SORTS.PRICE_DESC], ['price-desc', SEARCH_SORTS.PRICE_DESC], ['pricedesc', SEARCH_SORTS.PRICE_DESC],
  ['price_descending', SEARCH_SORTS.PRICE_DESC], ['expensive', SEARCH_SORTS.PRICE_DESC],
]);

function invalid(field, message, extra = {}) {
  return new AppError(ERROR_CODES.VALIDATION_ERROR, message, { details: { field, ...extra } });
}

function firstDefined(query, keys) {
  for (const key of keys) {
    const value = query[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function toPositiveInt(value, fallback) {
  if (value === undefined) return fallback;
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return Number.isSafeInteger(n) ? n : NaN;
}

/** 分页：page ≥ 1，pageSize 取 1-100（超出上限自动截断为 100）。返回 SQL 可直接使用的 limit/offset。 */
export function parsePagination(query = {}) {
  const pageRaw = firstDefined(query, ['page']);
  const page = toPositiveInt(pageRaw, SEARCH_DEFAULTS.PAGE);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
    throw invalid('page', '页码必须为不小于 1 的整数');
  }
  const sizeRaw = firstDefined(query, ['pageSize', 'page_size', 'limit', 'perPage', 'per_page']);
  const size = toPositiveInt(sizeRaw, SEARCH_DEFAULTS.PAGE_SIZE);
  if (!Number.isSafeInteger(size) || size < 1) throw invalid('pageSize', '每页数量必须为不小于 1 的整数');
  const pageSize = Math.min(size, SEARCH_DEFAULTS.MAX_PAGE_SIZE);
  return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

/** 排序归一化：newest（发布时间倒序，默认）/ price_asc / price_desc。 */
export function normalizeSort(value) {
  if (value === undefined || value === null || String(value).trim() === '') return SEARCH_SORTS.NEWEST;
  const key = String(value).trim().toLowerCase();
  const sort = SORT_ALIASES.get(key);
  if (!sort) throw invalid('sort', '不支持的排序方式', { allowed: [...SEARCH_SORT_VALUES] });
  return sort;
}

/** 关键词归一化：trim + 折叠空白，最长 100 字符；空关键词返回空串（不加关键词条件）。 */
export function normalizeKeyword(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw invalid('keyword', '关键词必须为字符串');
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (text.length > SEARCH_DEFAULTS.MAX_KEYWORD_LENGTH) {
    throw invalid('keyword', `关键词不能超过 ${SEARCH_DEFAULTS.MAX_KEYWORD_LENGTH} 个字符`, {
      max: SEARCH_DEFAULTS.MAX_KEYWORD_LENGTH,
    });
  }
  return text;
}

/** 筛选项（category / department）归一化：空白视为未筛选，最长 40 字符。 */
export function normalizeFacet(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw invalid(field, `${field} 必须为字符串`);
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > 40) throw invalid(field, `${field} 不能超过 40 个字符`, { max: 40 });
  return text;
}

function parseOptionalBound(query, yuanKeys, centsKeys, field) {
  const centsRaw = firstDefined(query, centsKeys);
  if (centsRaw !== undefined) {
    const n = typeof centsRaw === 'string' && /^\d+$/.test(centsRaw.trim()) ? Number(centsRaw.trim()) : centsRaw;
    if (!isCents(n)) throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, `${field} 必须为非负整数分`, { details: { field } });
    return n;
  }
  const yuanRaw = firstDefined(query, yuanKeys);
  if (yuanRaw !== undefined) return parseYuanToCents(typeof yuanRaw === 'string' ? yuanRaw : String(yuanRaw), field);
  return null;
}

/**
 * 商品搜索查询（GET /api/products 与 /products 页面共用）：
 *   keyword / q、category、department、minPrice / maxPrice（元）或 minPriceCents / maxPriceCents（分）、
 *   sort、page、pageSize。
 * @returns {{ keyword: string, category: string|null, department: string|null, minPriceCents: number|null,
 *   maxPriceCents: number|null, sort: string, page: number, pageSize: number, limit: number, offset: number }}
 */
export function parseProductSearchQuery(query = {}) {
  const source = query && typeof query === 'object' ? query : {};
  const keyword = normalizeKeyword(firstDefined(source, ['keyword', 'q']));
  const category = normalizeFacet(firstDefined(source, ['category']), 'category');
  const department = normalizeFacet(firstDefined(source, ['department', 'college', 'faculty']), 'department');
  const minPriceCents = parseOptionalBound(source, ['minPrice', 'min', 'priceMin'], ['minPriceCents', 'minCents'], 'minPrice');
  const maxPriceCents = parseOptionalBound(source, ['maxPrice', 'max', 'priceMax'], ['maxPriceCents', 'maxCents'], 'maxPrice');
  if (minPriceCents !== null && maxPriceCents !== null && minPriceCents > maxPriceCents) {
    throw invalid('priceRange', '最低价不能高于最高价', { minPriceCents, maxPriceCents });
  }
  const sort = normalizeSort(firstDefined(source, ['sort', 'sortBy', 'order']));
  const pagination = parsePagination(source);
  return { keyword, category, department, minPriceCents, maxPriceCents, sort, ...pagination };
}

/** 转义 LIKE 通配符（配合 SQL 中的 ESCAPE '\' 使用），防止 % / _ 被当作通配符。 */
export function escapeLike(value) {
  return String(value ?? '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** 生成包含匹配模式：%keyword%，与 escapeLike 配套。 */
export function likeContains(keyword) {
  return `%${escapeLike(keyword)}%`;
}

/** 解析日期参数 YYYY-MM-DD（看板/报表用），非法返回回退值或抛错。 */
export function parseDateOnly(value, field = 'date') {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw invalid(field, '日期格式必须为 YYYY-MM-DD');
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw invalid(field, '日期不存在');
  }
  return text;
}
