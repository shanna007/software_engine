/**
 * 搜索 SQL 计划构建（FR-03 / NFR-01）：把 parseProductSearchQuery 的结果编译成
 * 完全参数化、可命中 SQLite 复合索引 / FTS5 虚表的查询语句。
 *
 * 不变量：
 * - 只返回 `status = 'on_sale'` 的商品；
 * - 所有筛选值（关键词、分类、院系、价格上下界、LIMIT/OFFSET）一律走绑定参数；
 * - 排序只取白名单（sort.mjs）；明细/计数语句共用固定别名 PRODUCT_ALIAS。
 */
import { parseProductSearchQuery } from '../shared/query.mjs';
import { SEARCH_DEFAULTS, SEARCH_SORTS } from '../shared/constants.mjs';
import { classifyKeyword, ftsPhraseMatch, likeMatch } from './keyword.mjs';
import { orderByClause, resolveSort } from './sort.mjs';

export const PRODUCT_ALIAS = 'p';
export const SELLER_ALIAS = 'u';

/** 明细查询需要卖家展示字段（商品视图的 seller.name / seller.creditScore）。 */
export const SELECT_PRODUCT_WITH_SELLER = `SELECT p.*, ${SELLER_ALIAS}.name AS seller_name, `
  + `${SELLER_ALIAS}.credit_score AS seller_credit_score `
  + `FROM products p JOIN users ${SELLER_ALIAS} ON ${SELLER_ALIAS}.id = p.seller_id`;

/** 计数查询不需要 JOIN users：只扫 products 的索引即可完成统计。 */
export const SELECT_COUNT = 'SELECT COUNT(*) AS total FROM products p';

const LIKE_ESCAPE = "ESCAPE '\\'";

/**
 * 构建 WHERE 子句与绑定参数（不含 ORDER BY / LIMIT）。
 * @param {object} query 已由 parseProductSearchQuery 规范化的查询
 * @returns {{ sql: string, params: any[], keyword: { mode: string, keyword: string, chars: number } }}
 */
export function buildFilterClauses(query) {
  const p = PRODUCT_ALIAS;
  const keyword = classifyKeyword(query?.keyword);
  const clauses = [`${p}.status = 'on_sale'`];
  const params = [];

  if (keyword.mode === 'fts') {
    // FTS5 trigram 外部内容表：子查询只返回命中的 rowid，再经 products 主键回表并受 status 过滤。
    clauses.push(`${p}.rowid IN (SELECT rowid FROM products_fts WHERE products_fts MATCH ?)`);
    params.push(ftsPhraseMatch(keyword.keyword));
  } else if (keyword.mode === 'like') {
    clauses.push(`(${p}.title LIKE ? ${LIKE_ESCAPE} OR ${p}.description LIKE ? ${LIKE_ESCAPE})`);
    const pattern = likeMatch(keyword.keyword);
    params.push(pattern, pattern);
  }

  if (query?.category) {
    clauses.push(`${p}.category = ?`);
    params.push(query.category);
  }
  if (query?.department) {
    clauses.push(`${p}.department = ?`);
    params.push(query.department);
  }
  if (Number.isSafeInteger(query?.minPriceCents)) {
    clauses.push(`${p}.price_cents >= ?`);
    params.push(query.minPriceCents);
  }
  if (Number.isSafeInteger(query?.maxPriceCents)) {
    clauses.push(`${p}.price_cents <= ?`);
    params.push(query.maxPriceCents);
  }

  return { sql: clauses.join(' AND '), params, keyword };
}

/**
 * 由已解析的查询对象构建完整执行计划。
 * @param {ReturnType<typeof parseProductSearchQuery>} query
 */
export function buildSearchPlan(query) {
  const sort = resolveSort(query?.sort ?? SEARCH_SORTS.NEWEST);
  // 防御性边界：正常路径已由 parseProductSearchQuery 校验；直接调用本函数时仍保证
  // page ≥ 1、pageSize ∈ [1, MAX_PAGE_SIZE]，避免把外部输入变成超大 LIMIT/OFFSET。
  const page = Number.isSafeInteger(query?.page) && query.page >= 1 ? query.page : SEARCH_DEFAULTS.PAGE;
  const requestedSize = Number.isSafeInteger(query?.pageSize) && query.pageSize >= 1
    ? query.pageSize
    : SEARCH_DEFAULTS.PAGE_SIZE;
  const pageSize = Math.min(requestedSize, SEARCH_DEFAULTS.MAX_PAGE_SIZE);
  const limit = pageSize;
  const offset = (page - 1) * pageSize;
  const filter = buildFilterClauses(query);
  const orderBy = orderByClause(sort, PRODUCT_ALIAS);
  const whereSql = filter.sql;
  const whereParams = filter.params;

  const countSql = `${SELECT_COUNT} WHERE ${whereSql}`;
  const itemsSql = `${SELECT_PRODUCT_WITH_SELLER} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;

  return {
    sort,
    keyword: filter.keyword,
    page,
    pageSize,
    limit,
    offset,
    whereSql,
    whereParams,
    orderBy,
    statements: Object.freeze({
      count: Object.freeze({ sql: countSql, params: Object.freeze([...whereParams]) }),
      items: Object.freeze({ sql: itemsSql, params: Object.freeze([...whereParams, limit, offset]) }),
    }),
  };
}

/**
 * 把外部传入的原始查询归一化为普通对象：
 * 支持普通对象、URLSearchParams 实例，以及形如 `keyword=高数&sort=price_asc` 的查询串（可带前导 `?`）。
 * 重复键与路由层一致，取最后一次出现的值（Object.fromEntries 语义）。
 */
export function normalizeSearchInput(rawQuery) {
  if (rawQuery === undefined || rawQuery === null) return {};
  if (typeof URLSearchParams !== 'undefined' && rawQuery instanceof URLSearchParams) {
    return Object.fromEntries(rawQuery.entries());
  }
  if (typeof rawQuery === 'string') {
    const text = rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery;
    return Object.fromEntries(new URLSearchParams(text).entries());
  }
  return rawQuery;
}

/** 解析任意受支持的查询输入（对象 / URLSearchParams / 查询串）并完成校验归一化。 */
export function parseSearchInput(rawQuery) {
  return parseProductSearchQuery(normalizeSearchInput(rawQuery));
}

/** 从原始查询（普通对象 / URLSearchParams / 查询串）一步生成执行计划。 */
export function planFromRawQuery(rawQuery = {}) {
  return buildSearchPlan(parseSearchInput(rawQuery));
}
