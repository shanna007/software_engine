/**
 * One-call database bootstrap for src/web/server.mjs and tests:
 *   const { db } = bootstrapDatabase({ env: process.env });
 * Runs openDatabase(DB_PATH) -> migrate() -> ensureSeedData() and closes the
 * handle if any step throws. Never substitutes in-memory state.
 */
import { ensureSeedData } from './seed.mjs';
import { migrate, openDatabase } from './migrate.mjs';

/**
 * @param {{
 *   env?: Record<string, string|undefined>,
 *   dbPath?: string,
 *   now?: Date|string|number,
 *   pii?: ReturnType<typeof import('./crypto.mjs').createPiiProtector>,
 *   seed?: boolean
 * }} [options]
 */
export function bootstrapDatabase({
  env = process.env,
  dbPath = env?.DB_PATH,
  now = new Date(),
  pii,
  seed = true,
} = {}) {
  const db = openDatabase(dbPath);
  try {
    const migration = migrate(db, { now });
    const seedResult = seed
      ? ensureSeedData(db, { env, now, pii })
      : { seeded: false, skipped: true, count: null };
    return { db, dbPath, migration, seed: seedResult };
  } catch (error) {
    try {
      db.close();
    } catch {
      // preserve the bootstrap error
    }
    throw error;
  }
}
