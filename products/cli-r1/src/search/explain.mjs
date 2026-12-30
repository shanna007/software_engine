/**
 * 搜索查询计划诊断（NFR-01）：对引擎真实生成的计数/明细 SQL 执行
 * `EXPLAIN QUERY PLAN`，用于确认查询命中复合索引或 FTS5 虚表、而非全表扫描。
 */
import { all } from '../data/sql.mjs';
import { buildSearchPlan, parseSearchInput } from './query-builder.mjs';

/** 对单条语句执行 EXPLAIN QUERY PLAN，返回 [{ id, parent, detail }]。 */
export function explainStatement(db, sql, params = []) {
  return all(db, `EXPLAIN QUERY PLAN ${sql}`, ...params).map((row) => ({
    id: row.id,
    parent: row.parent,
    detail: row.detail,
  }));
}

const FULL_SCAN_PRODUCTS = /^SCAN p(?:\s|$)(?!.*USING (?:COVERING )?INDEX)/;

/** 汇总执行计划特征：是否走 products 索引、是否走 FTS5、是否对 products 全表扫描。 */
export function summarizePlan(rows) {
  const details = rows.map((row) => row.detail ?? '');
  return {
    usesProductsIndex: details.some((d) => /USING (?:COVERING )?INDEX idx_products_/.test(d)),
    usesFts: details.some((d) => d.includes('products_fts')),
    fullScanProducts: details.some((d) => FULL_SCAN_PRODUCTS.test(d)),
    details,
  };
}

/**
 * 解释一次搜索（与 searchProducts 使用同一 buildSearchPlan，保证诊断的是真实执行的 SQL）。
 * @returns {{ sort: string, keyword: object, items: object[], count: object[], summary: object }}
 */
export function explainSearch(db, rawQuery = {}) {
  const plan = buildSearchPlan(parseSearchInput(rawQuery));
  const items = explainStatement(db, plan.statements.items.sql, plan.statements.items.params);
  const count = explainStatement(db, plan.statements.count.sql, plan.statements.count.params);
  const itemsSummary = summarizePlan(items);
  const countSummary = summarizePlan(count);
  return {
    sort: plan.sort,
    keyword: plan.keyword,
    items,
    count,
    summary: {
      items: itemsSummary,
      count: countSummary,
      usesProductsIndex: itemsSummary.usesProductsIndex || countSummary.usesProductsIndex,
      usesFts: itemsSummary.usesFts || countSummary.usesFts,
      fullScanProducts: itemsSummary.fullScanProducts || countSummary.fullScanProducts,
    },
  };
}
