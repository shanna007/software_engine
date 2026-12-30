/**
 * P2.T10 data model & persistence module (src/data/**).
 *
 * Public entry point for the SQLite persistence layer:
 *  - model.mjs        declarative data model (tables, money columns, unique keys, indexes)
 *  - database.mjs     DB_PATH bootstrap, idempotent migration, live schema verification
 *  - transaction.mjs  synchronous SQLite write transactions with bounded BUSY retry
 *  - money.mjs        integer-cent validation and cross-table money invariants
 *  - repositories/**  users, sessions, products, stock, cart, orders, payments,
 *                     idempotent callbacks, refunds, messages, reviews, complaints, audit
 *  - layer.mjs        createDataLayer({ env }) convenience facade
 */
export * from './model.mjs';
export * from './database.mjs';
export * from './transaction.mjs';
export * from './money.mjs';
export * from './layer.mjs';
export * from './repositories/identity.mjs';
export * from './repositories/catalog.mjs';
export * from './repositories/orders.mjs';
export * from './repositories/payments.mjs';
export * from './repositories/governance.mjs';
