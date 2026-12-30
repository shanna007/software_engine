/**
 * Web 服务唯一入口（npm start）：loadConfig → 打开 SQLite 并幂等迁移 → 自动发现 src/web/routes/*.mjs →
 * 启动 HTTP 服务（尊重 PORT/HOST）→ 输出 server.started；收到 SIGTERM/SIGINT/SIGBREAK 时关闭 HTTP 与 DB 并退出。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig, createLogger, LOG_EVENTS } from '../shared/index.mjs';
import { closeDatabase, openDatabase } from '../data/connection.mjs';
import { escalateOverdueComplaints } from '../data/complaints.mjs';
import { compileRoutes } from './router.mjs';
import { createRequestHandler } from './app.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROUTES_DIR = path.join(HERE, 'routes');

/** 自动发现路由模块：每个文件导出 routes = [{ method, path, handler }]。 */
export async function loadRoutes(dir = DEFAULT_ROUTES_DIR) {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.mjs')).sort();
  const definitions = [];
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(dir, file)).href);
    if (Array.isArray(mod.routes)) definitions.push(...mod.routes);
  }
  return compileRoutes(definitions);
}

/** 启动服务（可编程调用）；返回 { server, db, config, logger, port, close }。 */
export async function startServer({ env = process.env, routeDir = DEFAULT_ROUTES_DIR, exitOnSignal = false } = {}) {
  const config = loadConfig(env);
  const logger = createLogger({ level: config.logLevel, base: { service: 'web' } });
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  const db = openDatabase(config);
  const routes = await loadRoutes(routeDir);
  const server = http.createServer(createRequestHandler({ db, config, logger, routes }));
  server.requestTimeout = 120_000;
  server.headersTimeout = 121_000;
  server.keepAliveTimeout = 65_000;

  // 投诉超时扫描：定期调用领域服务（写事务内升级并审计），失败不影响服务
  const sweeper = setInterval(() => {
    try {
      const escalated = escalateOverdueComplaints(db, {});
      for (const item of escalated) {
        logger.warn(LOG_EVENTS.COMPLAINT_ESCALATED, {
          complaintId: item.complaint.id, slaDueAt: item.slaDueAt, escalatedAt: item.escalatedAt,
        });
      }
    } catch { /* 数据库繁忙等瞬态错误忽略，下次继续 */ }
  }, config.complaintSweepIntervalMs);
  sweeper.unref?.();

  let shuttingDown = false;
  let resolveClose = null;
  const close = () => new Promise((resolve) => {
    if (shuttingDown) { resolve(); return; }
    shuttingDown = true;
    resolveClose = resolve;
    clearInterval(sweeper);
    const finish = () => {
      if (!resolveClose) return;
      const done = resolveClose;
      resolveClose = null;
      try { closeDatabase(db); } catch { /* ignore */ }
      done();
      if (exitOnSignal) process.exit(0);
    };
    server.close(finish);
    server.closeIdleConnections?.();
    const timer = setTimeout(() => {
      try { server.closeAllConnections?.(); } catch { /* ignore */ }
      finish();
    }, 800);
    timer.unref?.();
  });

  try {
    await new Promise((resolve, reject) => {
      server.once('error', (error) => {
        clearInterval(sweeper);
        try { closeDatabase(db); } catch { /* ignore */ }
        reject(error);
      });
      server.listen(config.port, config.host, resolve);
    });
  } catch (error) {
    throw error;
  }

  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : config.port;
  logger.info(LOG_EVENTS.SERVER_STARTED, { host: config.host, port });

  if (exitOnSignal) {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGBREAK']) process.on(signal, () => { close(); });
    process.stdout.on('error', () => { close(); });
  }
  return { server, db, config, logger, port, close };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  startServer({ exitOnSignal: true }).catch((error) => {
    process.stderr.write(`${JSON.stringify({ level: 'error', event: 'server.error', message: String(error?.message ?? error) })}\n`);
    process.exit(1);
  });
}
