/** Ordered, immutable schema migrations. Never edit an applied migration; append a new one. */
import migration001 from './001-foundation.mjs';
import migration002 from './002-commerce.mjs';
import migration003 from './003-governance.mjs';

export const MIGRATIONS = Object.freeze([migration001, migration002, migration003]);
export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;
