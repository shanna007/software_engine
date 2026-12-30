/**
 * P2.T10 SQLite persistence lifecycle (NFR-07).
 *
 * - The database file path always comes from DB_PATH (or an explicit dbPath).
 * - Booting opens the connection, applies migrations 1..3 idempotently and
 *   seeds published products only when the products table is empty; every step
 *   is delegated to the canonical src/shared implementation.
 * - After booting, the REAL SQLite file is verified against the declarative
 *   data model (tables, money-column integer guards, unique keys, indexes,
 *   triggers) and `PRAGMA integrity_check` / `foreign_key_check`.
 * - No state is ever kept in process memory between calls.
 */
import {
  AppError,
  ERROR_CODES,
  LATEST_SCHEMA_VERSION,
  bootstrapDatabase,
  getSchemaVersion,
  migrate as runMigrations,
  openDatabase,
} from '../shared/index.mjs';
import {
  ALL_TABLES,
  DATA_MODEL_VERSION,
  INTEGER_GUARDED_MONEY_COLUMNS,
  MONEY_COLUMNS,
  REQUIRED_INDEXES,
  REQUIRED_TRIGGERS,
  UNIQUE_KEYS,
  USER_TABLES,
  VIRTUAL_TABLES,
} from './model.mjs';

export const SCHEMA_VERSION = LATEST_SCHEMA_VERSION;
export const DB_PATH_ENV = 'DB_PATH';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FTS_SHADOW_SUFFIXES = Object.freeze(['_data', '_idx', '_content', '_docsize', '_config']);

/** FTS5 creates internal shadow tables (product_fts_data, _idx, ...); hide them from the model view. */
function isFtsShadowTable(name) {
  return VIRTUAL_TABLES.some((virtual) => name.startsWith(`${virtual}_`)
    && FTS_SHADOW_SUFFIXES.some((suffix) => name.endsWith(suffix)));
}

function quoteIdentifier(name) {
  const text = String(name);
  if (!IDENTIFIER.test(text)) throw new TypeError(`illegal SQL identifier: ${text}`);
  return `"${text}"`;
}

function sameColumns(actual, expected) {
  return actual.length === expected.length && actual.every((col, i) => col === expected[i]);
}

/**
 * Read the real schema from sqlite_master. Auto-indexes (sqlite_autoindex_*)
 * are intentionally excluded from `indexes`; unique keys are checked through
 * PRAGMA index_list/index_info instead.
 */
export function inspectSchema(db) {
  const rows = db.prepare(`
    SELECT type, name, tbl_name, sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%'
    ORDER BY type, name
  `).all();
  const namesOf = (type) => rows
    .filter((row) => row.type === type && !(type === 'table' && isFtsShadowTable(row.name)))
    .map((row) => row.name);
  const ddl = {};
  for (const row of rows) {
    if (row.type === 'table' && !isFtsShadowTable(row.name)) ddl[row.name] = row.sql ?? '';
  }
  return {
    tables: namesOf('table'),
    indexes: namesOf('index'),
    triggers: namesOf('trigger'),
    ddl,
    schemaVersion: getSchemaVersion(db),
  };
}

function uniqueIndexGroups(db, table) {
  const groups = [];
  const list = db.prepare(`PRAGMA index_list(${quoteIdentifier(table)})`).all();
  for (const index of list) {
    if (Number(index.unique) !== 1) continue;
    const columns = db.prepare(`PRAGMA index_info(${quoteIdentifier(index.name)})`).all()
      .sort((a, b) => Number(a.seqno) - Number(b.seqno))
      .map((col) => col.name);
    groups.push(columns);
  }
  return groups;
}

function findMissingUniqueKeys(db, presentTables) {
  const missing = [];
  for (const key of UNIQUE_KEYS) {
    const label = `${key.table}(${key.columns.join(',')})`;
    if (!presentTables.has(key.table)) {
      missing.push(label);
      continue;
    }
    const groups = uniqueIndexGroups(db, key.table);
    if (!groups.some((columns) => sameColumns(columns, key.columns))) missing.push(label);
  }
  return missing;
}

/**
 * Compare the live SQLite schema with the data model. Pure read-only check.
 * @returns {{ ok: boolean, modelVersion: number, schemaVersion: number, latestVersion: number,
 *   userTableCount: number, ftsPresent: boolean, missingTables: string[], missingIndexes: string[],
 *   missingTriggers: string[], missingColumns: string[], unguardedMoneyColumns: string[],
 *   missingUniqueKeys: string[] }}
 */
export function checkDataModel(db) {
  const schema = inspectSchema(db);
  const present = new Set(schema.tables);
  const missingTables = ALL_TABLES.filter((table) => !present.has(table));
  const missingIndexes = REQUIRED_INDEXES.filter((name) => !schema.indexes.includes(name));
  const missingTriggers = REQUIRED_TRIGGERS.filter((name) => !schema.triggers.includes(name));
  const missingColumns = [];
  const unguardedMoneyColumns = [];

  for (const [table, columns] of Object.entries(MONEY_COLUMNS)) {
    if (!present.has(table)) continue;
    const actual = new Set(
      db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map((col) => col.name),
    );
    for (const column of columns) {
      if (!actual.has(column)) missingColumns.push(`${table}.${column}`);
    }
  }
  for (const [table, columns] of Object.entries(INTEGER_GUARDED_MONEY_COLUMNS)) {
    if (!present.has(table)) continue;
    // SQLite stores the original CREATE TABLE text; normalise whitespace and
    // require the explicit integer-type CHECK for every guarded money column.
    const ddl = String(schema.ddl[table] ?? '').replace(/\s+/g, ' ');
    for (const column of columns) {
      if (!ddl.includes(`typeof(${column}) = 'integer'`)) unguardedMoneyColumns.push(`${table}.${column}`);
    }
  }

  const missingUniqueKeys = findMissingUniqueKeys(db, present);
  const userTableCount = schema.tables.filter((table) => USER_TABLES.includes(table)).length;
  const ftsPresent = VIRTUAL_TABLES.every((table) => present.has(table));
  const ok = missingTables.length === 0
    && missingIndexes.length === 0
    && missingTriggers.length === 0
    && missingColumns.length === 0
    && unguardedMoneyColumns.length === 0
    && missingUniqueKeys.length === 0
    && ftsPresent
    && schema.schemaVersion >= LATEST_SCHEMA_VERSION;

  return {
    ok,
    modelVersion: DATA_MODEL_VERSION,
    schemaVersion: schema.schemaVersion,
    latestVersion: LATEST_SCHEMA_VERSION,
    userTableCount,
    ftsPresent,
    missingTables,
    missingIndexes,
    missingTriggers,
    missingColumns,
    unguardedMoneyColumns,
    missingUniqueKeys,
  };
}

/** Throw DB_MIGRATION_FAILED when the live database does not match the model. */
export function assertDataModel(db) {
  const model = checkDataModel(db);
  if (!model.ok) {
    throw new AppError(ERROR_CODES.DB_MIGRATION_FAILED, {
      message: '数据库结构与数据模型不一致，已拒绝启动',
      details: {
        schemaVersion: model.schemaVersion,
        missingTables: model.missingTables,
        missingIndexes: model.missingIndexes,
        missingTriggers: model.missingTriggers,
        missingColumns: model.missingColumns,
        unguardedMoneyColumns: model.unguardedMoneyColumns,
        missingUniqueKeys: model.missingUniqueKeys,
      },
    });
  }
  return model;
}

/** PRAGMA integrity_check + foreign_key_check on the real database file. */
export function checkDatabaseIntegrity(db) {
  try {
    const rows = db.prepare('PRAGMA integrity_check').all();
    const result = rows.map((row) => row.integrity_check ?? Object.values(row)[0]);
    const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all().length;
    return {
      ok: result.length === 1 && result[0] === 'ok' && foreignKeyViolations === 0,
      result,
      foreignKeyViolations,
    };
  } catch (error) {
    return { ok: false, result: [String(error?.message ?? error)], foreignKeyViolations: -1 };
  }
}

/**
 * Open DB_PATH -> idempotent migrate -> empty-db seed -> verify data model.
 * The handle is closed again if any step throws.
 * @param {{
 *   env?: Record<string, string|undefined>, dbPath?: string, now?: Date|string|number,
 *   pii?: object, seed?: boolean
 * }} [options]
 */
export function bootstrapDataLayer({
  env = process.env,
  dbPath = env?.[DB_PATH_ENV],
  now = new Date(),
  pii,
  seed = true,
} = {}) {
  const boot = bootstrapDatabase({ env, dbPath, now, pii, seed });
  try {
    const model = assertDataModel(boot.db);
    return { ...boot, model };
  } catch (error) {
    try {
      boot.db.close();
    } catch {
      // preserve the verification error
    }
    throw error;
  }
}

/** Idempotent migration entry point that also re-verifies the data model. */
export function migrateDatabase(db, { now = new Date() } = {}) {
  const migration = runMigrations(db, { now });
  const model = assertDataModel(db);
  return { migration, model };
}

/** Readiness snapshot for /readyz style checks. Never throws. */
export function getDataLayerStatus(db) {
  try {
    const model = checkDataModel(db);
    const integrity = checkDatabaseIntegrity(db);
    return {
      ready: model.ok && integrity.ok,
      schemaVersion: model.schemaVersion,
      latestVersion: LATEST_SCHEMA_VERSION,
      model,
      integrity,
    };
  } catch (error) {
    return {
      ready: false,
      schemaVersion: 0,
      latestVersion: LATEST_SCHEMA_VERSION,
      error: String(error?.message ?? error),
    };
  }
}

/** Close a handle; safe to call on an already-closed/failed handle. */
export function closeDataLayer(db) {
  if (!db) return false;
  try {
    db.close();
    return true;
  } catch {
    return false;
  }
}

export { openDatabase, getSchemaVersion };
