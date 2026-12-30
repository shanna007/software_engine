/**
 * 排序白名单（FR-03）：排序字段绝不拼接外部输入，只从固定映射中取 SQL 片段。
 *
 * - newest：published_at DESC, id DESC（命中 idx_products_status_published）
 * - price_asc：price_cents ASC, published_at DESC, id DESC（命中 idx_products_status_price_asc）
 * - price_desc：price_cents DESC, published_at DESC, id DESC（命中 idx_products_status_price_desc）
 */
import { SEARCH_SORTS, SEARCH_SORT_VALUES } from '../shared/constants.mjs';

/** 排序 → 排序列（不含表别名，由 orderByClause 统一加前缀）。 */
export const SORT_COLUMNS = Object.freeze({
  [SEARCH_SORTS.NEWEST]: Object.freeze(['published_at DESC', 'id DESC']),
  [SEARCH_SORTS.PRICE_ASC]: Object.freeze(['price_cents ASC', 'published_at DESC', 'id DESC']),
  [SEARCH_SORTS.PRICE_DESC]: Object.freeze(['price_cents DESC', 'published_at DESC', 'id DESC']),
});

const ALIAS_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 校验表别名（仅允许简单标识符），防止 ORDER BY 片段被注入。 */
export function assertAlias(alias = 'p') {
  if (typeof alias !== 'string' || !ALIAS_PATTERN.test(alias)) {
    throw new TypeError(`非法的 SQL 表别名：${String(alias)}`);
  }
  return alias;
}

/** 排序值归一化：未知/空值回退 newest（严格校验由 shared/query.mjs 的 parseProductSearchQuery 负责）。 */
export function resolveSort(sort) {
  return SEARCH_SORT_VALUES.includes(sort) ? sort : SEARCH_SORTS.NEWEST;
}

/** 生成白名单 ORDER BY 子句，例如 `p.price_cents ASC, p.published_at DESC, p.id DESC`。 */
export function orderByClause(sort, alias = 'p') {
  const a = assertAlias(alias);
  const resolved = resolveSort(sort);
  return SORT_COLUMNS[resolved].map((column) => `${a}.${column}`).join(', ');
}
