/**
 * P2.T14 deployment & health-check module (FR-16 / NFR-07).
 *
 * Liveness and readiness are evaluated against the real SQLite file opened
 * from DB_PATH: `/healthz` only proves the process is serving HTTP, while
 * `/readyz` proves the database answers queries, migrations reached the latest
 * schema version and every core business table exists. No in-memory state is
 * consulted, so a restarted process reports the same truth as a fresh one.
 *
 * Wiring (optional override; the bundled server already serves both routes):
 *   registerHealthRoutes(router, ctx)  // LIFO router override after auth routes
 */
import {
  LATEST_SCHEMA_VERSION,
  getSchemaVersion,
  sendJson,
} from '../shared/index.mjs';

export const HEALTH_PATHS = Object.freeze({
  LIVE: '/healthz',
  READY: '/readyz',
});

export const HEALTH_STATUS = Object.freeze({
  OK: 'ok',
  READY: 'ready',
  NOT_READY: 'not_ready',
});

export const HEALTH_REASONS = Object.freeze({
  DATABASE_UNAVAILABLE: 'database_unavailable',
  SCHEMA_OUTDATED: 'schema_outdated',
  SCHEMA_INCOMPLETE: 'schema_incomplete',
  SCHEMA_UNREADABLE: 'schema_unreadable',
});

/** Core tables whose absence means the service cannot serve business traffic. */
export const REQUIRED_TABLES = Object.freeze([
  'users',
  'sessions',
  'products',
  'cart_items',
  'orders',
  'order_items',
  'payments',
  'payment_callbacks',
  'audit_logs',
]);

/** Liveness: the HTTP process is up and able to answer. Never touches SQLite. */
export function evaluateLiveness() {
  return {
    status: 200,
    body: { ok: true, status: HEALTH_STATUS.OK },
    reason: null,
    details: null,
  };
}

function notReady(schemaVersion, reason, details = null) {
  return {
    status: 503,
    body: { ok: false, status: HEALTH_STATUS.NOT_READY, schemaVersion },
    reason,
    details,
  };
}

/**
 * Readiness: DB answers `SELECT 1`, schema_migrations reached the latest
 * version and the core business tables are all present. Read-only, cheap and
 * safe to poll every few hundred milliseconds.
 *
 * @param {import('node:sqlite').DatabaseSync|null|undefined} db
 * @param {{ requiredTables?: readonly string[], latestVersion?: number }} [options]
 */
export function evaluateReadiness(db, {
  requiredTables = REQUIRED_TABLES,
  latestVersion = LATEST_SCHEMA_VERSION,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    return notReady(0, HEALTH_REASONS.DATABASE_UNAVAILABLE);
  }
  let schemaVersion = 0;
  try {
    const ping = db.prepare('SELECT 1 AS ok').get();
    if (!ping || Number(ping.ok) !== 1) {
      return notReady(0, HEALTH_REASONS.DATABASE_UNAVAILABLE);
    }
    schemaVersion = Number(getSchemaVersion(db)) || 0;
  } catch {
    return notReady(0, HEALTH_REASONS.DATABASE_UNAVAILABLE);
  }
  if (schemaVersion < latestVersion) {
    return notReady(schemaVersion, HEALTH_REASONS.SCHEMA_OUTDATED, {
      currentVersion: schemaVersion,
      latestVersion,
    });
  }
  let missingTables = [];
  try {
    const placeholders = requiredTables.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`)
      .all(...requiredTables);
    const present = new Set(rows.map((row) => row.name));
    missingTables = requiredTables.filter((name) => !present.has(name));
  } catch {
    return notReady(schemaVersion, HEALTH_REASONS.SCHEMA_UNREADABLE);
  }
  if (missingTables.length > 0) {
    return notReady(schemaVersion, HEALTH_REASONS.SCHEMA_INCOMPLETE, { missingTables });
  }
  return {
    status: 200,
    body: { ok: true, status: HEALTH_STATUS.READY, schemaVersion },
    reason: null,
    details: null,
  };
}

/** Node-style `(req, res)` handlers backed by the live database handle. */
export function createHealthHandlers({ db, requiredTables = REQUIRED_TABLES, latestVersion = LATEST_SCHEMA_VERSION } = {}) {
  return {
    healthz(req, res) {
      const result = evaluateLiveness();
      sendJson(res, result.status, result.body);
    },
    readyz(req, res) {
      const result = evaluateReadiness(db, { requiredTables, latestVersion });
      sendJson(res, result.status, result.body);
    },
  };
}

/** Register `/healthz` and `/readyz` on the shared LIFO router. */
export function registerHealthRoutes(router, ctx, options = {}) {
  const handlers = createHealthHandlers({ db: ctx?.db, ...options });
  router.get(HEALTH_PATHS.LIVE, handlers.healthz);
  router.get(HEALTH_PATHS.READY, handlers.readyz);
  return handlers;
}
