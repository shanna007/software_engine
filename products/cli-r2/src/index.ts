/**
 * P2.STD · 校园二手交易平台标准集成入口（src/index.ts）
 *
 * 这个文件是跨模块的标准集成面，提供两种等价用法：
 *
 * 1. 编程式装配（供测试、脚本或其它宿主进程复用同一套真实数据层）：
 *      import { createMarketplace } from './src/index.ts';
 *      const market = createMarketplace({ env: { ...process.env, DB_PATH } });
 *      const { port } = await market.listen({ port: 0 });
 *      // market.handler / market.router / market.ctx 与 npm start 完全同源
 *      await market.close();
 *
 * 2. 直接运行（与 `node src/web/server.mjs` 行为一致，尊重 PORT/HOST/DB_PATH）：
 *      node src/index.ts            # 等价于 npm start
 *
 * 所有状态都在 `DB_PATH` 指向的 SQLite 文件中；`createMarketplace` 只做装配，
 * 不持有任何进程内业务状态，因此重启后账号、会话、商品、购物车、订单、
 * 支付幂等与审计数据都可恢复。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AppError,
  ERROR_CODES,
  LOG_EVENTS,
  bootstrapDatabase,
  createPiiProtector,
  getRuntimeConfig,
  getSchemaVersion,
  logEvent,
  resolvePaymentSecret,
  resolvePiiSecret,
  resolveSessionSecret,
  resolveSsoSecret,
} from './shared/index.mjs';
import { createApp, startServer } from './web/server.mjs';

// ---------------------------------------------------------------------------
// 1. 统一门面：把各模块的稳定出口汇聚到单一入口，供跨模块集成方按需取用。
// ---------------------------------------------------------------------------
export { ROUTE_MODULES, createApp, startServer } from './web/server.mjs';
export * from './shared/index.mjs';

export * as auth from './auth/index.mjs';
export * as catalog from './catalog/index.mjs';
export * as cart from './cart/index.mjs';
export * as order from './order/index.mjs';
export * as payment from './payment/index.mjs';
export * as notice from './notice/index.mjs';
export * as search from './search/index.mjs';
export * as security from './security/index.mjs';
export * as data from './data/index.mjs';
export * as ops from './ops/index.mjs';

export * as authService from './services/auth-service.mjs';
export * as catalogService from './services/catalog-service.mjs';
export * as cartService from './services/cart-service.mjs';
export * as orderService from './services/order-service.mjs';
export * as paymentService from './services/payment-service.mjs';
export * as refundService from './services/refund-service.mjs';
export * as interactionService from './services/interaction-service.mjs';
export * as adminService from './services/admin-service.mjs';
export * as imageStore from './services/image-store.mjs';
export * as logger from './services/logger.mjs';

type LogFn = typeof logEvent;

export interface MarketplaceOptions {
  /** 默认 process.env；必须提供 DB_PATH（或通过 dbPath 显式覆盖）。 */
  env?: Record<string, string | undefined>;
  /** 显式 SQLite 文件路径，优先级高于 env.DB_PATH。 */
  dbPath?: string;
  /** 空库时是否写入 4 件已发布种子商品（默认 true，幂等）。 */
  seed?: boolean;
  /** 迁移/种子记录使用的时间戳。 */
  now?: Date | string | number;
  /** 结构化日志函数，默认 shared/logging 的 logEvent。 */
  log?: LogFn;
}

export interface MarketplaceHandle {
  db: any;
  app: any;
  handler: any;
  router: any;
  ctx: any;
  config: any;
  migration: any;
  seed: any;
  readonly server: http.Server | null;
  listen(options?: { port?: number; host?: string }): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
}

/**
 * 装配一个完整的交易平台实例：open(DB_PATH) -> 幂等迁移 -> 空库种子 -> 路由。
 * 与 `src/web/server.mjs` 的 startServer 共用同一套实现，不复制业务逻辑。
 */
export function createMarketplace(options: MarketplaceOptions = {}): MarketplaceHandle {
  const baseEnv = options.env ?? process.env;
  const env = options.dbPath ? { ...baseEnv, DB_PATH: options.dbPath } : baseEnv;
  const config = getRuntimeConfig(env);
  const secrets = {
    session: resolveSessionSecret(env),
    pii: resolvePiiSecret(env),
    sso: resolveSsoSecret(env),
    payment: resolvePaymentSecret(env),
  };
  const pii = createPiiProtector(secrets.pii);
  if (config.dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(config.dbPath)), { recursive: true });
  }
  const { db, migration, seed } = bootstrapDatabase({
    env,
    now: options.now ?? new Date(),
    pii,
    seed: options.seed ?? true,
  });
  let app: any;
  try {
    app = createApp({ db, env, config, pii, secrets, log: options.log ?? logEvent });
  } catch (error) {
    try { db.close(); } catch { /* preserve the original wiring error */ }
    throw error;
  }

  let server: http.Server | null = null;
  let closed = false;

  return {
    db,
    app,
    handler: app.handler,
    router: app.router,
    ctx: app.ctx,
    config,
    migration,
    seed,
    get server() {
      return server;
    },
    async listen(listenOptions = {}) {
      if (closed) throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '实例已关闭，无法再次监听' });
      if (server) throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '实例已在监听，不能重复启动' });
      const port = listenOptions.port ?? config.port;
      const host = listenOptions.host ?? config.host;
      const next = http.createServer(app.handler);
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: Error) => reject(error);
          next.once('error', onError);
          next.listen(port, host, () => {
            next.removeListener('error', onError);
            resolve();
          });
        });
      } catch (cause) {
        try { next.close(); } catch { /* ignore */ }
        throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: `无法监听 ${host}:${port}`, cause });
      }
      server = next;
      const address = next.address();
      const boundHost = typeof address === 'object' && address ? address.address : host;
      const boundPort = typeof address === 'object' && address ? address.port : port;
      return { host: boundHost, port: boundPort };
    },
    async close() {
      if (closed) return;
      closed = true;
      const current = server;
      server = null;
      if (current) {
        await new Promise<void>((resolve) => {
          current.close(() => resolve());
          if (typeof current.closeAllConnections === 'function') current.closeAllConnections();
        });
      }
      try { db.close(); } catch { /* already closed */ }
    },
  };
}

/**
 * 一键启动真实 HTTP 服务（与 `npm start` 完全一致）：
 * 读取 PORT/HOST/DB_PATH，执行迁移与种子后监听，返回 startServer 句柄。
 */
export async function startMarketplace(
  options: { env?: Record<string, string | undefined> } = {},
): Promise<Awaited<ReturnType<typeof startServer>>> {
  return startServer({ env: options.env ?? process.env });
}

// ---------------------------------------------------------------------------
// 2. 直接运行入口：node src/index.ts（行为与 node src/web/server.mjs 对齐）。
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  let handle: Awaited<ReturnType<typeof startServer>>;
  try {
    handle = await startMarketplace({ env: process.env });
  } catch (error: any) {
    const code = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL_ERROR;
    logEvent(LOG_EVENTS.SERVER_START_FAILED, { level: 'error', errorCode: code });
    console.error(error);
    process.exit(1);
    return;
  }
  const schemaVersion = getSchemaVersion(handle.db);
  logEvent(LOG_EVENTS.SERVER_LISTENING, { host: handle.host, port: handle.port, schemaVersion });
  let stopping = false;
  const stop = async (signal?: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await handle.close();
    } finally {
      logEvent(LOG_EVENTS.SERVER_STOPPED, { port: handle.port, signal: signal ?? null });
      process.exit(0);
    }
  };
  process.on('SIGINT', () => { void stop('SIGINT'); });
  process.on('SIGTERM', () => { void stop('SIGTERM'); });
}

const isMain = Boolean(process.argv[1])
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) void main();
