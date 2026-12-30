/**
 * 搜索与筛选引擎（FR-03 / NFR-01）：在 SQLite 中完成关键词 + 分类 + 院系 + 价格区间
 * 组合筛选、发布时间/价格排序与分页，返回与 GET /api/products 一致的结果结构。
 *
 * 全部匹配、排序、分页都在数据库执行（FTS5 trigram / 参数化 LIKE / 复合索引），
 * 本模块只负责编译查询并取回当前页，不做任何进程内数组过滤或硬编码样例。
 */
import { all, get } from '../data/sql.mjs';
import { loadViews } from '../data/products.mjs';
import { buildSearchPlan, parseSearchInput } from './query-builder.mjs';

function assertDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('searchProducts 需要 node:sqlite 的 DatabaseSync 连接');
  }
}

/**
 * 在同一个 SQLite 读事务快照中执行「计数 + 取当前页 + 视图映射」，
 * 保证并发写入时 total 与 items 来自同一数据版本（不会出现 total=21 但 items 已是新一页）。
 * 已处于调用方事务中（db.isTransaction === true）时直接复用，不嵌套事务。
 */
export function runInReadSnapshot(db, fn) {
  const canBegin = typeof db.exec === 'function' && db.isTransaction !== true;
  if (!canBegin) return fn();
  try {
    db.exec('BEGIN DEFERRED');
  } catch (error) {
    if (/within a transaction/i.test(String(error?.message ?? ''))) return fn();
    throw error;
  }
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { if (db.isTransaction === true) db.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
    throw error;
  }
}

/**
 * 统计满足筛选条件的在售商品总数（与明细查询共用同一 WHERE 子句与参数）。
 * @param {object} db node:sqlite DatabaseSync
 * @param {ReturnType<typeof buildSearchPlan>} plan
 */
export function countMatchingProducts(db, plan) {
  const row = get(db, plan.statements.count.sql, ...plan.statements.count.params);
  const total = Number(row?.total ?? 0);
  return Number.isSafeInteger(total) && total >= 0 ? total : 0;
}

/**
 * 执行当前页明细查询，返回原始行（含 seller_name / seller_credit_score）。
 * @param {object} db node:sqlite DatabaseSync
 * @param {ReturnType<typeof buildSearchPlan>} plan
 */
export function fetchProductRows(db, plan) {
  return all(db, plan.statements.items.sql, ...plan.statements.items.params);
}

/**
 * 搜索商品（接受原始 URL 查询对象，字段与 GET /api/products 相同）。
 *
 * @param {object} db node:sqlite DatabaseSync 连接
 * @param {object|URLSearchParams|string} [rawQuery] 普通对象 / URLSearchParams / 查询串：
 *   keyword/q、category、department、minPrice/maxPrice（元）、
 *   minPriceCents/maxPriceCents（分）、sort、page、pageSize
 * @param {{ mapRows?: (db: object, rows: object[]) => object[] }} [options]
 *   mapRows 默认使用商品视图映射（附带卖家公开信息与图片列表）
 * @returns {{ items: object[], page: number, pageSize: number, total: number, totalPages: number, sort: string }}
 */
export function searchProducts(db, rawQuery = {}, options = {}) {
  assertDb(db);
  const parsed = parseSearchInput(rawQuery);
  const plan = buildSearchPlan(parsed);
  const mapRows = options?.mapRows ?? loadViews;
  return runInReadSnapshot(db, () => {
    const total = countMatchingProducts(db, plan);
    const rows = fetchProductRows(db, plan);
    const items = typeof mapRows === 'function' ? mapRows(db, rows) : rows;
    return {
      items,
      page: plan.page,
      pageSize: plan.pageSize,
      total,
      totalPages: Math.ceil(total / plan.pageSize),
      sort: plan.sort,
    };
  });
}

/**
 * 统计在售商品数（可选按分类/院系过滤），用于看板与测试辅助。
 * @param {object} db
 * @param {{ category?: string, department?: string }} [filters]
 */
export function countOnSaleProducts(db, { category, department } = {}) {
  assertDb(db);
  const where = ["status = 'on_sale'"];
  const params = [];
  if (typeof category === 'string' && category.trim()) {
    where.push('category = ?');
    params.push(category.trim());
  }
  if (typeof department === 'string' && department.trim()) {
    where.push('department = ?');
    params.push(department.trim());
  }
  const row = get(db, `SELECT COUNT(*) AS total FROM products WHERE ${where.join(' AND ')}`, ...params);
  return Number(row?.total ?? 0);
}
