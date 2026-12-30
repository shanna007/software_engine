/**
 * 权限与审计模块真实 HTTP 服务入口（仅使用 Node.js 内置模块 + node:sqlite）。
 *
 * 环境变量：DB_PATH / PORT / HOST / PII_ENCRYPTION_KEY / SESSION_TTL_MS / ADMIN_STUDENT_IDS / ADMIN_NAME / LOG_LEVEL。
 * 启动顺序：loadConfig → 确保 DB 目录 → 打开 SQLite（WAL/外键/busy_timeout）→ 幂等迁移 → 监听 → 输出 server.started。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../shared/config.mjs';
import { createLogger, LOG_EVENTS } from '../shared/logging.mjs';
import { closeDatabase, openSecurityDatabase } from './db.mjs';
import { createRequestHandler } from './app.mjs';

const config = loadConfig(process.env);
const logger = createLogger({ level: config.logLevel, base: { service: 'web' } });

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = openSecurityDatabase(config);
const server = http.createServer(createRequestHandler({ db, config, logger }));
server.requestTimeout = 30_000;
server.headersTimeout = 31_000;

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  const finish = () => {
    closeDatabase(db);
    process.exit(exitCode);
  };
  server.close(finish);
  setTimeout(finish, 1500).unref();
}

server.on('error', (error) => {
  process.stderr.write(`${JSON.stringify({ level: 'error', event: 'server.error', message: error.message })}\n`);
  closeDatabase(db);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : config.port;
  logger.info(LOG_EVENTS.SERVER_STARTED, { host: config.host, port });
});

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGBREAK', () => shutdown(0));
process.stdout.on('error', () => shutdown(0));
if (process.stdin && typeof process.stdin.on === 'function') {
  process.stdin.on('end', () => shutdown(0));
  process.stdin.on('error', () => shutdown(0));
}
