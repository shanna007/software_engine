/**
 * Security module (FR-13, FR-14, NFR-04): role-based authorization, append-only
 * audit trail and PII protection. Built on the locked shared contract
 * (src/shared/**) and real SQLite persistence via node:sqlite.
 *
 * Primary entry point: createSecurityLayer({ db, env }) from ./guard.mjs.
 */
export * from './authorization.mjs';
export * from './audit.mjs';
export * from './pii.mjs';
export * from './guard.mjs';
