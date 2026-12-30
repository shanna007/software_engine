/**
 * 搜索与筛选引擎统一出口（P2.T3 / FR-03 / NFR-01）。
 */
export {
  FTS_MIN_CHARS,
  KEYWORD_MODES,
  keywordLength,
  classifyKeyword,
  ftsPhraseMatch,
  likeMatch,
} from './keyword.mjs';
export { SORT_COLUMNS, assertAlias, resolveSort, orderByClause } from './sort.mjs';
export {
  PRODUCT_ALIAS,
  SELLER_ALIAS,
  SELECT_PRODUCT_WITH_SELLER,
  SELECT_COUNT,
  buildFilterClauses,
  buildSearchPlan,
  normalizeSearchInput,
  parseSearchInput,
  planFromRawQuery,
} from './query-builder.mjs';
export {
  runInReadSnapshot,
  countMatchingProducts,
  fetchProductRows,
  searchProducts,
  countOnSaleProducts,
} from './engine.mjs';
export { explainStatement, summarizePlan, explainSearch } from './explain.mjs';

import { searchProducts, countOnSaleProducts } from './engine.mjs';
import { buildSearchPlan, planFromRawQuery } from './query-builder.mjs';
import { explainSearch } from './explain.mjs';

/** 与 `search` 对象形态兼容的聚合导出。 */
export const search = Object.freeze({
  searchProducts,
  countOnSaleProducts,
  buildSearchPlan,
  planFromRawQuery,
  explainSearch,
});

export default search;
