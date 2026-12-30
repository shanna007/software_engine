/** 健康检查路由：GET /healthz（存活，不查库）与 GET /readyz（真实探测 SQLite 就绪与迁移版本）。 */
import { sendJson } from '../../shared/http.mjs';
import { checkReady } from '../../data/connection.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/healthz',
    handler(ctx) {
      const uptimeSeconds = Math.max(0, Math.floor((Date.now() - ctx.startedAt) / 1000));
      sendJson(ctx.res, 200, { status: 'ok', uptimeSeconds });
    },
  },
  {
    method: 'GET',
    path: '/readyz',
    handler(ctx) {
      const ready = checkReady(ctx.db);
      if (ready.ok) sendJson(ctx.res, 200, { status: 'ready', db: 'ok', migrations: ready.migrations });
      else sendJson(ctx.res, 503, { status: 'not_ready', db: 'error' });
    },
  },
];

export default { routes };
