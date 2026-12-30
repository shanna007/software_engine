/**
 * P2.T10 money persistence guards (NFR-02).
 *
 * All amounts handled by the data layer are safe integers in cents. Nothing in
 * this module performs floating point arithmetic on money: yuan text is
 * converted to cents with BigInt by src/shared/money.mjs and cents are
 * formatted by integer division. The extra helpers here validate stored rows
 * and whole-database invariants against the real money columns.
 */
import {
  AppError,
  ERROR_CODES,
  addCents,
  assertCents,
  formatCents,
  invalid,
  isPositiveCents,
  mulCents,
  parseYuanToCents,
  readMoneyInput,
  subCents,
  sumCents,
} from '../shared/index.mjs';
import { MONEY_COLUMNS } from './model.mjs';

export { addCents, assertCents, formatCents, isPositiveCents, mulCents, parseYuanToCents, subCents, sumCents };

/** Strict integer-only cents assertion (rejects floats, strings, NaN, unsafe ints). */
export function cents(value, field = 'amountCents', options = {}) {
  return assertCents(value, field, options);
}

/** Strict positive integer cents (>= 1). */
export function positiveCents(value, field = 'amountCents') {
  return assertCents(value, field, { min: 1 });
}

/** Parse either an integer cents field or a yuan field (never both) into cents. */
export function moneyInput(input, {
  centsField = 'amountCents',
  yuanField = 'amount',
  required = true,
  field = yuanField,
} = {}) {
  if (!input || typeof input !== 'object') throw invalid('input', '必须为对象');
  return readMoneyInput(input, { centsField, yuanField, required, field });
}

/** Validate every present money column of a raw SQLite row for `table`. */
export function assertMoneyRow(table, row) {
  const columns = MONEY_COLUMNS[table];
  if (!columns) throw new TypeError(`table ${table} has no declared money columns`);
  if (!row || typeof row !== 'object') throw invalid('row', '数据行必须为对象');
  for (const column of columns) {
    if (row[column] === undefined) continue;
    assertCents(row[column], `${table}.${column}`);
  }
  return row;
}

/**
 * Return a copy of a snake_case SQLite row with `*_Yuan` display strings added
 * for each integer `_cents` column (e.g. price_cents -> priceYuan).
 */
export function withYuanView(row) {
  if (!row || typeof row !== 'object') return row;
  const view = { ...row };
  for (const [key, value] of Object.entries(row)) {
    if (!key.endsWith('_cents') || !Number.isSafeInteger(value)) continue;
    const camel = key
      .replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
      .replace(/Cents$/, 'Yuan');
    view[camel] = formatCents(value);
  }
  return view;
}

/** Count stored rows whose money columns are not SQLite integers. */
export function countNonIntegerMoneyRows(db, table) {
  const columns = MONEY_COLUMNS[table];
  if (!columns) throw new TypeError(`table ${table} has no declared money columns`);
  const guard = columns
    .map((column) => `(typeof("${column}") <> 'integer' OR "${column}" IS NULL)`)
    .join(' OR ');
  const row = db.prepare(`SELECT COUNT(*) AS bad FROM "${table}" WHERE ${guard}`).get();
  return Number(row?.bad ?? 0);
}

/**
 * Cross-table integer-cent invariants:
 *  1. orders.goods_amount_cents === SUM(order_items.subtotal_cents)
 *  2. payments.amount_cents === orders.total_amount_cents
 *  3. orders.refunded_amount_cents === SUM(succeeded refunds.amount_cents)
 *  4. every declared money column is stored as SQLite integer in every row
 * @returns {{ ok: boolean, violations: Array<{ rule: string, detail: object }> }}
 */
export function checkMoneyInvariants(db) {
  const violations = [];

  const itemMismatch = db.prepare(`
    SELECT o.id AS orderId, o.order_no AS orderNo, o.goods_amount_cents AS goodsCents,
           COALESCE(SUM(i.subtotal_cents), 0) AS itemsCents
    FROM orders o LEFT JOIN order_items i ON i.order_id = o.id
    GROUP BY o.id
    HAVING o.goods_amount_cents <> COALESCE(SUM(i.subtotal_cents), 0)
  `).all();
  for (const row of itemMismatch) violations.push({ rule: 'order_items_sum_equals_goods', detail: { ...row } });

  const paymentMismatch = db.prepare(`
    SELECT p.order_id AS orderId, o.order_no AS orderNo, p.amount_cents AS paymentCents,
           o.total_amount_cents AS totalCents
    FROM payments p JOIN orders o ON o.id = p.order_id
    WHERE p.amount_cents <> o.total_amount_cents
  `).all();
  for (const row of paymentMismatch) violations.push({ rule: 'payment_equals_order_total', detail: { ...row } });

  const refundMismatch = db.prepare(`
    SELECT o.id AS orderId, o.order_no AS orderNo, o.refunded_amount_cents AS refundedCents,
           COALESCE((SELECT SUM(r.amount_cents) FROM refunds r
                     WHERE r.order_id = o.id AND r.status = 'succeeded'), 0) AS succeededRefundsCents
    FROM orders o
    WHERE o.refunded_amount_cents <> COALESCE((SELECT SUM(r.amount_cents) FROM refunds r
                     WHERE r.order_id = o.id AND r.status = 'succeeded'), 0)
  `).all();
  for (const row of refundMismatch) violations.push({ rule: 'refunded_total_equals_succeeded_refunds', detail: { ...row } });

  for (const table of Object.keys(MONEY_COLUMNS)) {
    const bad = countNonIntegerMoneyRows(db, table);
    if (bad > 0) violations.push({ rule: 'money_columns_are_sqlite_integer', detail: { table, badRows: bad } });
  }

  return { ok: violations.length === 0, violations };
}

/** Throw REFUND_AMOUNT_INVALID / VALIDATION_ERROR style error on bad invariants. */
export function assertMoneyInvariants(db) {
  const report = checkMoneyInvariants(db);
  if (!report.ok) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, {
      message: '金额一致性校验失败',
      details: { violations: report.violations },
    });
  }
  return report;
}
