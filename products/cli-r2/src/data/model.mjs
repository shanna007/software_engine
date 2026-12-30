/**
 * P2.T10 declarative data model for the SQLite persistence layer (NFR-07).
 *
 * This is the single machine-readable description of what the database file
 * must contain: table domains, money columns stored as integer cents (NFR-02),
 * uniqueness rules that make idempotency/concurrency safe at the DB level, and
 * the indexes/triggers required by the query and audit contracts.
 *
 * The physical schema is still created exclusively by the locked migrations in
 * src/shared/schema/** (versions 1..3). database.mjs checks the real SQLite
 * file against this model on every boot, so a drifted or half-migrated file is
 * rejected instead of silently serving broken data.
 */

export const DATA_MODEL_VERSION = 3;

/** Table names grouped by business domain. Order is stable for docs/diffs. */
export const TABLE_DOMAINS = Object.freeze({
  meta: Object.freeze(['schema_migrations']),
  identity: Object.freeze(['users', 'sessions']),
  catalog: Object.freeze(['products', 'product_fts', 'product_images', 'cart_items']),
  commerce: Object.freeze([
    'orders',
    'order_items',
    'order_events',
    'payments',
    'payment_callbacks',
    'refunds',
    'refund_compensation_queue',
  ]),
  governance: Object.freeze([
    'messages',
    'reviews',
    'complaints',
    'complaint_events',
    'audit_logs',
    'alerts',
  ]),
});

/** Virtual tables (FTS5) that live in sqlite_master but are not regular tables. */
export const VIRTUAL_TABLES = Object.freeze(['product_fts']);

/** Every expected sqlite_master table entry (regular + virtual). */
export const ALL_TABLES = Object.freeze(Object.values(TABLE_DOMAINS).flat());

/** Business tables excluding schema_migrations (includes product_fts). */
export const BUSINESS_TABLES = Object.freeze(ALL_TABLES.filter((name) => name !== 'schema_migrations'));

/** Regular user tables: business tables without the FTS5 virtual table. */
export const USER_TABLES = Object.freeze(BUSINESS_TABLES.filter((name) => !VIRTUAL_TABLES.includes(name)));

/**
 * Every column that stores money (integer cents). Repositories validate rows
 * against this map with assertMoneyRow() before returning them.
 */
export const MONEY_COLUMNS = Object.freeze({
  products: Object.freeze(['price_cents']),
  orders: Object.freeze([
    'goods_amount_cents',
    'handling_fee_cents',
    'total_amount_cents',
    'refunded_amount_cents',
  ]),
  order_items: Object.freeze(['unit_price_cents', 'subtotal_cents']),
  payments: Object.freeze(['amount_cents']),
  payment_callbacks: Object.freeze(['amount_cents']),
  refunds: Object.freeze(['amount_cents']),
});

/**
 * Money columns whose CREATE TABLE DDL carries `CHECK (typeof(col) = 'integer')`.
 * database.mjs asserts these guards exist so a REAL value can never be stored.
 */
export const INTEGER_GUARDED_MONEY_COLUMNS = Object.freeze({
  products: Object.freeze(['price_cents']),
  orders: Object.freeze(['goods_amount_cents', 'handling_fee_cents', 'refunded_amount_cents']),
  order_items: Object.freeze(['unit_price_cents']),
  payments: Object.freeze(['amount_cents']),
  payment_callbacks: Object.freeze(['amount_cents']),
  refunds: Object.freeze(['amount_cents']),
});

/**
 * Unique keys / primary keys enforced by SQLite. The payment callback key is
 * what makes callbacks idempotent across restarts and concurrent processes.
 */
export const UNIQUE_KEYS = Object.freeze([
  Object.freeze({ table: 'users', columns: Object.freeze(['student_id_hash']), kind: 'unique' }),
  Object.freeze({ table: 'sessions', columns: Object.freeze(['access_token_hash']), kind: 'unique' }),
  Object.freeze({ table: 'sessions', columns: Object.freeze(['refresh_token_hash']), kind: 'unique' }),
  Object.freeze({ table: 'product_images', columns: Object.freeze(['storage_key']), kind: 'unique' }),
  Object.freeze({ table: 'product_images', columns: Object.freeze(['product_id', 'sort_order']), kind: 'unique' }),
  Object.freeze({ table: 'cart_items', columns: Object.freeze(['user_id', 'product_id']), kind: 'primary_key' }),
  Object.freeze({ table: 'orders', columns: Object.freeze(['order_no']), kind: 'unique' }),
  Object.freeze({ table: 'order_items', columns: Object.freeze(['order_id', 'product_id']), kind: 'unique' }),
  Object.freeze({ table: 'payments', columns: Object.freeze(['order_id']), kind: 'unique' }),
  Object.freeze({ table: 'payment_callbacks', columns: Object.freeze(['provider', 'callback_token']), kind: 'unique' }),
  Object.freeze({ table: 'refunds', columns: Object.freeze(['refund_no']), kind: 'unique' }),
  Object.freeze({ table: 'refund_compensation_queue', columns: Object.freeze(['refund_id']), kind: 'unique' }),
  Object.freeze({ table: 'reviews', columns: Object.freeze(['order_id', 'reviewer_id']), kind: 'unique' }),
  Object.freeze({ table: 'reviews', columns: Object.freeze(['order_id', 'reviewer_role']), kind: 'unique' }),
  Object.freeze({ table: 'complaints', columns: Object.freeze(['complaint_no']), kind: 'unique' }),
]);

/** Named indexes created by migrations 001..003 (search, queues, reports). */
export const REQUIRED_INDEXES = Object.freeze([
  'idx_users_role',
  'idx_sessions_user',
  'idx_sessions_refresh_expiry',
  'idx_products_published_time',
  'idx_products_status_price',
  'idx_products_category_price',
  'idx_products_campus_price',
  'idx_products_department_price',
  'idx_products_category_time',
  'idx_products_campus_time',
  'idx_products_department_time',
  'idx_products_seller_created',
  'idx_products_moderation',
  'idx_product_images_product',
  'idx_cart_items_product',
  'idx_orders_buyer_created',
  'idx_orders_seller_created',
  'idx_orders_status_created',
  'idx_orders_checkout_group',
  'idx_orders_paid_at',
  'idx_orders_completed_at',
  'idx_order_items_product',
  'idx_order_events_order',
  'idx_payments_status',
  'idx_payments_provider_txn',
  'idx_payment_callbacks_order',
  'idx_refunds_order',
  'idx_refunds_status',
  'idx_compensation_due',
  'idx_messages_order',
  'idx_reviews_reviewee',
  'idx_complaints_sla',
  'idx_complaints_complainant',
  'idx_complaints_seller',
  'idx_complaints_created',
  'idx_complaint_events_complaint',
  'idx_audit_logs_order',
  'idx_audit_logs_created',
  'idx_audit_logs_actor',
  'idx_audit_logs_action',
  'idx_alerts_status',
]);

/** Triggers: FTS synchronisation and append-only audit protection. */
export const REQUIRED_TRIGGERS = Object.freeze([
  'trg_products_fts_ai',
  'trg_products_fts_au',
  'trg_products_fts_ad',
  'trg_audit_logs_no_update',
  'trg_audit_logs_no_delete',
]);

/** Tables whose rows can only be inserted, never updated or deleted. */
export const APPEND_ONLY_TABLES = Object.freeze(['audit_logs']);

/** @returns {string|null} domain name for a table, or null when unknown. */
export function tableDomain(table) {
  for (const [domain, names] of Object.entries(TABLE_DOMAINS)) {
    if (names.includes(table)) return domain;
  }
  return null;
}

/** @returns {readonly string[]} money columns for a table (empty when none). */
export function moneyColumnsFor(table) {
  return MONEY_COLUMNS[table] ?? Object.freeze([]);
}

/** Plain-object snapshot of the model, safe to embed in health/status output. */
export function describeDataModel() {
  return {
    version: DATA_MODEL_VERSION,
    domains: Object.fromEntries(
      Object.entries(TABLE_DOMAINS).map(([domain, names]) => [domain, [...names]]),
    ),
    tables: [...ALL_TABLES],
    businessTables: [...BUSINESS_TABLES],
    userTables: [...USER_TABLES],
    virtualTables: [...VIRTUAL_TABLES],
    moneyColumns: Object.fromEntries(
      Object.entries(MONEY_COLUMNS).map(([table, cols]) => [table, [...cols]]),
    ),
    integerGuardedMoneyColumns: Object.fromEntries(
      Object.entries(INTEGER_GUARDED_MONEY_COLUMNS).map(([table, cols]) => [table, [...cols]]),
    ),
    uniqueKeys: UNIQUE_KEYS.map((key) => ({ table: key.table, columns: [...key.columns], kind: key.kind })),
    requiredIndexes: [...REQUIRED_INDEXES],
    requiredTriggers: [...REQUIRED_TRIGGERS],
    appendOnlyTables: [...APPEND_ONLY_TABLES],
  };
}
