/**
 * Public entry point of the search & filter engine (FR-03 / NFR-01).
 *
 * Usage:
 *   import { searchProducts, searchProductsWithFacets } from './src/search/index.mjs';
 *   const page = searchProducts(db, { keyword: '线性代数', category: 'textbooks',
 *     department: '数学学院', minPrice: '10', maxPrice: '50', sort: 'price_asc' });
 *
 * The engine only uses `node:sqlite` prepared statements against `products`
 * (composite indexes) and `product_fts` (FTS5 trigram); see README.md.
 */
export {
  FTS_MIN_KEYWORD_CHARS,
  KEYWORD_MODES,
  codePointLength,
  filtersToQuery,
  formatCentsForQuery,
  normalizeSearchFilters,
  resolveKeywordMode,
} from './filters.mjs';

export {
  FACET_DIMENSIONS,
  SEARCH_SORT_SQL,
  buildSearchPlan,
  buildSearchWhere,
  escapeLikePattern,
  explainSearchPlan,
  ftsPhrase,
} from './query.mjs';

export {
  computeSearchFacets,
  countProducts,
  explainSearch,
  inspectSearchIndexUsage,
  measureSearchLatency,
  searchProducts,
  searchProductsWithFacets,
} from './engine.mjs';
