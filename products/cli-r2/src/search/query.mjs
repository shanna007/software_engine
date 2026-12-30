/**
 * Parameterized SQLite query builder for the product search engine (FR-03).
 *
 * Every user-supplied value is bound as a `?` parameter; no keyword, enum or
 * numeric bound is ever concatenated into SQL text. The generated predicates
 * line up with the indexes created in migration 001:
 *
 *   - keyword >= 3 chars : `p.id IN (SELECT rowid FROM product_fts WHERE product_fts MATCH ?)`
 *   - keyword 1-2 chars  : LIKE on title/description with escaped wildcards,
 *                          combined with composite (status, ...) indexes
 *   - category / campus / department / price : equality / range predicates
 *     served by idx_products_category_*, idx_products_campus_*, etc.
 *
 * `buildSearchWhere()` is reusable: facets call it with individual dimensions
 * omitted so counts reflect "all other active filters" (standard faceted UX).
 */
import { KEYWORD_MODES, normalizeSearchFilters } from './filters.mjs';

export const SEARCH_SORT_SQL = Object.freeze({
  newest: 'p.published_at DESC, p.id DESC',
  price_asc: 'p.price_cents ASC, p.published_at DESC, p.id DESC',
  price_desc: 'p.price_cents DESC, p.published_at DESC, p.id DESC',
});

export const FACET_DIMENSIONS = Object.freeze(['category', 'department', 'campus']);

/** Escape LIKE wildcards so user text matches literally (ESCAPE '\'). */
export function escapeLikePattern(text) {
  return String(text).replace(/[\\%_]/g, '\\$&');
}

/** Build the quoted FTS5 phrase for a keyword (internal quotes doubled). */
export function ftsPhrase(keyword) {
  return `"${String(keyword).replace(/"/g, '""')}"`;
}

/**
 * Compose WHERE conditions for the public, published-only product search.
 * @param {ReturnType<typeof normalizeSearchFilters>} filters
 * @param {{ omit?: string[] }} [options] dimensions to leave out (facets)
 * @returns {{ sql: string, params: unknown[], conditions: string[] }}
 */
export function buildSearchWhere(filters, { omit = [] } = {}) {
  const skipped = new Set(omit);
  const conditions = ["p.status = 'published'"];
  const params = [];

  if (!skipped.has('keyword') && filters.keyword) {
    if (filters.keywordMode === KEYWORD_MODES.FTS) {
      conditions.push('p.id IN (SELECT rowid FROM product_fts WHERE product_fts MATCH ?)');
      params.push(ftsPhrase(filters.keyword));
    } else {
      const pattern = `%${escapeLikePattern(filters.keyword)}%`;
      conditions.push("(p.title LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern);
    }
  }
  if (!skipped.has('category') && filters.category) {
    conditions.push('p.category = ?');
    params.push(filters.category);
  }
  if (!skipped.has('department') && filters.department) {
    conditions.push('p.department = ?');
    params.push(filters.department);
  }
  if (!skipped.has('campus') && filters.campus) {
    conditions.push('p.campus = ?');
    params.push(filters.campus);
  }
  if (!skipped.has('minPrice') && filters.minPriceCents !== null) {
    conditions.push('p.price_cents >= ?');
    params.push(filters.minPriceCents);
  }
  if (!skipped.has('maxPrice') && filters.maxPriceCents !== null) {
    conditions.push('p.price_cents <= ?');
    params.push(filters.maxPriceCents);
  }

  return { sql: conditions.join(' AND '), params, conditions };
}

/**
 * Build the complete, immutable search plan for one request.
 * @param {Record<string, unknown>} [input] raw query/body filters
 */
export function buildSearchPlan(input = {}) {
  const filters = normalizeSearchFilters(input);
  const where = buildSearchWhere(filters);
  const orderBy = SEARCH_SORT_SQL[filters.sort];
  if (!orderBy) throw new Error(`Unsupported sort order: ${filters.sort}`);

  return Object.freeze({
    filters,
    mode: filters.keywordMode,
    sort: filters.sort,
    orderBy,
    whereSql: where.sql,
    whereParams: Object.freeze([...where.params]),
    countSql: `SELECT COUNT(*) AS total FROM products p WHERE ${where.sql}`,
    countParams: Object.freeze([...where.params]),
    rowsSql: `SELECT p.* FROM products p WHERE ${where.sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    rowsParams: Object.freeze([...where.params, filters.pageSize, filters.offset]),
    limit: filters.pageSize,
    offset: filters.offset,
  });
}

/**
 * Run EXPLAIN QUERY PLAN for the rows query and classify the plan.
 * @returns {{ rows: object[], rowsSql: string, usesFts: boolean, indexNames: string[], fullScanProducts: boolean }}
 */
export function explainSearchPlan(db, input = {}) {
  const plan = buildSearchPlan(input);
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${plan.rowsSql}`).all(...plan.rowsParams);
  const details = rows.map((row) => String(row.detail ?? ''));
  const indexNames = [];
  for (const detail of details) {
    const match = detail.match(/USING (?:COVERING )?INDEX (\S+)/);
    if (match) indexNames.push(match[1]);
  }
  return {
    rows,
    rowsSql: plan.rowsSql,
    isFts: plan.mode === KEYWORD_MODES.FTS,
    usesFts: details.some((detail) => /product_fts/i.test(detail)),
    usesIndex: indexNames.length > 0,
    indexNames,
    fullScanProducts: details.some((detail) => /^SCAN p\b/.test(detail)),
  };
}
