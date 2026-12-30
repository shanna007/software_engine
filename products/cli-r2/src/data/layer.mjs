/**
 * P2.T10 data layer facade: one call opens DB_PATH, applies migrations
 * idempotently, seeds an empty catalog, verifies the live schema and returns
 * the db handle together with the stateless repositories bound to it.
 *
 *   const layer = createDataLayer({ env: process.env });
 *   layer.repositories.catalog.reserveStock(layer.db, { productId, quantity: 1 });
 *   layer.close();
 */
import {
  bootstrapDataLayer,
  checkDataModel,
  checkDatabaseIntegrity,
  closeDataLayer,
} from './database.mjs';
import { checkMoneyInvariants } from './money.mjs';
import * as identity from './repositories/identity.mjs';
import * as catalog from './repositories/catalog.mjs';
import * as orders from './repositories/orders.mjs';
import * as payments from './repositories/payments.mjs';
import * as governance from './repositories/governance.mjs';

/** Stateless repository namespaces; every function takes the db handle first. */
export const repositories = Object.freeze({ identity, catalog, orders, payments, governance });

/**
 * Boot the persistence layer and return bound diagnostics.
 * @param {Parameters<typeof bootstrapDataLayer>[0]} [options]
 */
export function createDataLayer(options = {}) {
  const boot = bootstrapDataLayer(options);
  const { db } = boot;
  return {
    ...boot,
    repositories,
    /** Re-verify schema, SQLite integrity and integer-cent invariants. */
    verify() {
      const model = checkDataModel(db);
      const integrity = checkDatabaseIntegrity(db);
      const money = checkMoneyInvariants(db);
      return { ok: model.ok && integrity.ok && money.ok, model, integrity, money };
    },
    /** Close the SQLite handle; safe to call more than once. */
    close() {
      return closeDataLayer(db);
    },
  };
}
