/**
 * SQLite-backed search execution (FR-03 / NFR-01).
 *
 * All filtering, sorting and pagination run inside SQLite against the `products`
 * table and the `product_fts` FTS5 trigram index. Nothing is filtered in JS
 * arrays and no result is cached in process memory, so direct writes to the
 * SQLite file are reflected by the very next query.
 */
import { buildSearchPlan, buildSearchWhere, explainSearchPlan } from './query.mjs';

function emptyFacetRows(rows) {
  return Object.freeze(rows.map((row) => Object.freeze({ value: row.value, count: Number(row.count) })));
}

/**
 * Execute a published-product search.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Record<string, unknown>} [input]
 * @returns {{
 *   items: object[], total: number, page: number, pageSize: number,
 *   totalPages: number, sort: string, mode: string, filters: object
 * }}
 */
export function searchProducts(db, input = {}) {
  const plan = buildSearchPlan(input);
  const countRow = db.prepare(plan.countSql).get(...plan.countParams);
  const total = Number(countRow?.total ?? 0);
  const items = db.prepare(plan.rowsSql).all(...plan.rowsParams);
  const f = plan.filters;
  return {
    items,
    total,
    page: f.page,
    pageSize: plan.limit,
    totalPages: Math.max(1, Math.ceil(total / plan.limit)),
    sort: plan.sort,
    mode: plan.mode,
    filters: {
      keyword: f.keyword,
      category: f.category,
      department: f.department,
      campus: f.campus,
      minPriceCents: f.minPriceCents,
      maxPriceCents: f.maxPriceCents,
    },
  };
}

/** Count only (cheap EXISTS-style total for badges / pagination). */
export function countProducts(db, input = {}) {
  const plan = buildSearchPlan(input);
  return Number(db.prepare(plan.countSql).get(...plan.countParams)?.total ?? 0);
}

/**
 * Facet counts computed in SQLite. Each dimension is aggregated with all
 * *other* active filters applied (including keyword and price range), which
 * is the standard disjunctive faceting behaviour.
 */
export function computeSearchFacets(db, filters) {
  const groupFacet = (column, omit) => {
    const where = buildSearchWhere(filters, { omit: [omit] });
    const extra = column === 'department' ? " AND p.department <> ''" : '';
    const sql = `
      SELECT p.${column} AS value, COUNT(*) AS count
      FROM products p
      WHERE (${where.sql})${extra}
      GROUP BY p.${column}
      ORDER BY count DESC, p.${column} ASC
    `;
    return emptyFacetRows(db.prepare(sql).all(...where.params));
  };

  const priceWhere = buildSearchWhere(filters, { omit: ['minPrice', 'maxPrice'] });
  const priceRow = db.prepare(`
    SELECT MIN(p.price_cents) AS minPriceCents, MAX(p.price_cents) AS maxPriceCents, COUNT(*) AS count
    FROM products p WHERE ${priceWhere.sql}
  `).get(...priceWhere.params);

  return Object.freeze({
    categories: groupFacet('category', 'category'),
    departments: groupFacet('department', 'department'),
    campuses: groupFacet('campus', 'campus'),
    price: Object.freeze({
      minPriceCents: priceRow?.minPriceCents === null || priceRow?.minPriceCents === undefined ? null : Number(priceRow.minPriceCents),
      maxPriceCents: priceRow?.maxPriceCents === null || priceRow?.maxPriceCents === undefined ? null : Number(priceRow.maxPriceCents),
      count: Number(priceRow?.count ?? 0),
    }),
  });
}

/**
 * Search + facets in one call. Facet rows are returned as
 * `{ categories: [{ value, count }], departments: [...], campuses: [...], price }`.
 */
export function searchProductsWithFacets(db, input = {}) {
  const result = searchProducts(db, input);
  const plan = buildSearchPlan(input);
  return { ...result, facets: computeSearchFacets(db, plan.filters) };
}

/** EXPLAIN QUERY PLAN rows for the rows query (compat with shared/search). */
export function explainSearch(db, input = {}) {
  const plan = buildSearchPlan(input);
  return db.prepare(`EXPLAIN QUERY PLAN ${plan.rowsSql}`).all(...plan.rowsParams);
}

/** Index-usage diagnostics for NFR-01 audits. */
export function inspectSearchIndexUsage(db, input = {}) {
  return explainSearchPlan(db, input);
}

/**
 * Timing probe used by performance checks: executes the search `rounds` times
 * and reports min/median/p95 in milliseconds. Runs real SQLite queries.
 */
export function measureSearchLatency(db, input = {}, { rounds = 20 } = {}) {
  const samples = [];
  let last = null;
  for (let i = 0; i < Math.max(1, rounds); i += 1) {
    const started = performance.now();
    last = searchProducts(db, input);
    samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  const pick = (q) => samples[Math.min(samples.length - 1, Math.floor(q * (samples.length - 1)))];
  return {
    rounds: samples.length,
    minMs: samples[0],
    medianMs: pick(0.5),
    p95Ms: pick(0.95),
    maxMs: samples[samples.length - 1],
    total: last.total,
  };
}
