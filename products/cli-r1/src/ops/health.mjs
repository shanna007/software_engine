/**
 * 健康检查模块（FR-16 / NFR-07）。
 *
 * 契约（docs/blocks/w2-contract.md §3）：
 *   - `GET /healthz` → 200 `{ status:'ok', uptimeSeconds }`（整数 ≥ 0，进程存活即 200，不查库）；
 *   - `GET /readyz`  → `SELECT 1` 通过且迁移版本符合预期（≥1 且 15 张业务表齐全）时
 *                      200 `{ status:'ready', db:'ok', migrations }`；
 *                      数据库不可用/未就绪 → 503 `{ status:'not_ready', db:'error' }`。
 * 实现不依赖任何进程内状态缓存：每次就绪探测都真实查询 SQLite。
 */
import { HEALTH_PATHS, TABLES } from '../shared/constants.mjs';
import { sendJson } from '../shared/http.mjs';

export const REQUIRED_TABLES = Object.freeze(Object.values(TABLES));

export const NOT_READY_BODY = Object.freeze({ status: 'not_ready', db: 'error' });

/** 构造存活响应体；uptimeSeconds 始终为整数 ≥ 0。 */
export function buildLivenessPayload(uptimeSeconds = process.uptime()) {
  const numeric = Number(uptimeSeconds);
  const whole = Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
  return { status: 'ok', uptimeSeconds: whole };
}

/** 读取已应用的最高迁移版本；迁移表不存在/不可读返回 0。 */
export function readSchemaVersion(db) {
  if (!db || typeof db.prepare !== 'function') return 0;
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
    if (!table) return 0;
    const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get();
    const version = Number(row?.version ?? 0);
    return Number.isSafeInteger(version) && version > 0 ? version : 0;
  } catch {
    return 0;
  }
}

/** 返回缺失的契约业务表名列表。 */
export function findMissingTables(db, requiredTables = REQUIRED_TABLES) {
  if (!Array.isArray(requiredTables) || requiredTables.length === 0) return [];
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all();
  const existing = new Set(rows.map((row) => row.name));
  return requiredTables.filter((name) => !existing.has(name));
}

/**
 * 计算就绪状态（纯探测，无副作用）。
 * @param {import('node:sqlite').DatabaseSync | null | undefined} db
 * @param {{ minVersion?: number, requiredTables?: readonly string[] | null }} [options]
 * @returns {{ ok: boolean, httpStatus: number, body: { status: string, db: string, migrations?: number } }}
 */
export function checkReadiness(db, options = {}) {
  const minVersion = Number.isSafeInteger(options.minVersion) && options.minVersion > 0 ? options.minVersion : 1;
  const requiredTables = options.requiredTables === null ? [] : (options.requiredTables ?? REQUIRED_TABLES);
  const notReady = { ok: false, httpStatus: 503, body: { ...NOT_READY_BODY } };
  if (!db || typeof db.prepare !== 'function' || db.isOpen === false) return notReady;
  try {
    db.prepare('SELECT 1 AS ok').get();
    const version = readSchemaVersion(db);
    if (version < 1 || version < minVersion) return notReady;
    if (findMissingTables(db, requiredTables).length > 0) return notReady;
    return { ok: true, httpStatus: 200, body: { status: 'ready', db: 'ok', migrations: version } };
  } catch {
    return notReady;
  }
}

/** 服务端路由 handler：`GET /healthz`（ctx.res 为 node:http ServerResponse）。 */
export function healthzHandler(ctx) {
  sendJson(ctx.res, 200, buildLivenessPayload());
}

/** 服务端路由 handler：`GET /readyz`（使用 ctx.db 真实探测）。 */
export function readyzHandler(ctx) {
  const result = checkReadiness(ctx?.db);
  sendJson(ctx.res, result.httpStatus, result.body);
}

/** 供路由自动发现复用的健康检查路由定义。 */
export const healthRoutes = Object.freeze([
  { method: 'GET', path: HEALTH_PATHS.LIVENESS, handler: healthzHandler },
  { method: 'GET', path: HEALTH_PATHS.READINESS, handler: readyzHandler },
]);

/** 工厂：允许注入 DB 获取函数或自定义期望版本。 */
export function createHealthRoutes({ getDb, minVersion = 1, requiredTables = REQUIRED_TABLES } = {}) {
  const resolveDb = (ctx) => (typeof getDb === 'function' ? getDb(ctx) : ctx?.db);
  return [
    { method: 'GET', path: HEALTH_PATHS.LIVENESS, handler: (ctx) => { sendJson(ctx.res, 200, buildLivenessPayload()); } },
    {
      method: 'GET',
      path: HEALTH_PATHS.READINESS,
      handler: (ctx) => {
        const result = checkReadiness(resolveDb(ctx), { minVersion, requiredTables });
        sendJson(ctx.res, result.httpStatus, result.body);
      },
    },
  ];
}
