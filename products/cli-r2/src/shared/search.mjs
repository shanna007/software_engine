/**
 * SQLite product search contract (FR-03 / NFR-01).
 *
 *  - All filtering/sorting/pagination happens inside SQLite, never in JS arrays.
 *  - Keywords of >= 3 Unicode characters use the `product_fts` FTS5 trigram
 *    index (kept in sync by triggers in migration 001).
 *  - 1-2 character keywords (common for CJK) fall back to LIKE on title, still
 *    combined with indexed filters; the 10k-row dataset stays far below p95 300ms.
 *  - category / campus / department / price filters and all sort orders are
 *    backed by the composite indexes created in migration 001.
 */
import { parseSearchFilters } from './parsers.mjs';
import { escapeLike } from './validation.mjs';

export const PRODUCT_SORT_SQL = Object.freeze({
  newest: 'p.published_at DESC, p.id DESC',
  price_asc: 'p.price_cents ASC, p.published_at DESC, p.id DESC',
  price_desc: 'p.price_cents DESC, p.published_at DESC, p.id DESC',
});

function ftsPhrase(keyword) {
  return `"${keyword.replace(/"/g, '""')}"`;
}

/**
 * Build parameterized SQL for the public published-product search.
 * @param {Record<string, unknown>} [input] raw query/body filters
 * @returns {{
 *   filters: ReturnType<typeof parseSearchFilters>,
 *   countSql: string, countParams: unknown[],
 *   rowsSql: string, rowsParams: unknown[],
 *   limit: number, offset: number, sort: string
 * }}
 */
export function buildProductSearchQuery(input = {}) {
  const filters = parseSearchFilters(input);
  const where = ["p.status = 'published'"];
  const params = [];

  if (filters.keyword) {
    if ([...filters.keyword].length >= 3) {
      where.push('p.id IN (SELECT rowid FROM product_fts WHERE product_fts MATCH ?)');
      params.push(ftsPhrase(filters.keyword));
    } else {
      const pattern = `%${escapeLike(filters.keyword)}%`;
      where.push("(p.title LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern);
    }
  }
  if (filters.category) {
    where.push('p.category = ?');
    params.push(filters.category);
  }
  if (filters.department) {
    where.push('p.department = ?');
    params.push(filters.department);
  }
  if (filters.campus) {
    where.push('p.campus = ?');
    params.push(filters.campus);
  }
  if (filters.minPriceCents !== null) {
    where.push('p.price_cents >= ?');
    params.push(filters.minPriceCents);
  }
  if (filters.maxPriceCents !== null) {
    where.push('p.price_cents <= ?');
    params.push(filters.maxPriceCents);
  }

  const whereSql = where.join(' AND ');
  const limit = filters.pageSize;
  const offset = filters.offset;
  const orderBy = PRODUCT_SORT_SQL[filters.sort];

  return {
    filters,
    countSql: `SELECT COUNT(*) AS total FROM products p WHERE ${whereSql}`,
    countParams: [...params],
    rowsSql: `SELECT p.* FROM products p WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    rowsParams: [...params, limit, offset],
    limit,
    offset,
    sort: filters.sort,
  };
}

/**
 * Execute a search against a node:sqlite DatabaseSync connection.
 * Returns raw snake_case product rows; the web/API layer maps them with serializers.
 */
export function searchProducts(db, input = {}) {
  const query = buildProductSearchQuery(input);
  const countRow = db.prepare(query.countSql).get(...query.countParams);
  const total = Number(countRow?.total ?? 0);
  const items = db.prepare(query.rowsSql).all(...query.rowsParams);
  return {
    items,
    total,
    page: query.filters.page,
    pageSize: query.limit,
    totalPages: Math.max(1, Math.ceil(total / query.limit)),
    sort: query.sort,
    filters: {
      keyword: query.filters.keyword,
      category: query.filters.category,
      department: query.filters.department,
      campus: query.filters.campus,
      minPriceCents: query.filters.minPriceCents,
      maxPriceCents: query.filters.maxPriceCents,
    },
  };
}

/** Run EXPLAIN QUERY PLAN for diagnostics / NFR-01 tests. */
export function explainProductSearch(db, input = {}) {
  const query = buildProductSearchQuery(input);
  return db.prepare(`EXPLAIN QUERY PLAN ${query.rowsSql}`).all(...query.rowsParams);
}
