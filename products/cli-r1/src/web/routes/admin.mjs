/** 运营后台 API（FR-11 / FR-12 / FR-14）：商品审核/下架、审计检索、日维度看板与 CSV 报表导出。 */
import {
  AppError, ERROR_CODES, LOG_EVENTS, sendJson, sendText,
} from '../../shared/index.mjs';
import { listAuditLogs, writeAudit } from '../../data/audit.mjs';
import { reviewProduct } from '../../data/products.mjs';
import { requireAdmin, bodyOf } from '../context.mjs';
import { buildDashboard, renderDailyCsv } from '../admin/dashboard.mjs';

const REVIEW_ACTIONS = Object.freeze({
  approve: LOG_EVENTS.PRODUCT_APPROVED,
  reject: LOG_EVENTS.PRODUCT_REJECTED,
  delist: LOG_EVENTS.PRODUCT_DELISTED,
});

export const routes = [
  {
    method: 'POST',
    path: '/api/admin/products/:id/:action',
    handler(ctx) {
      const user = requireAdmin(ctx);
      const action = String(ctx.params.action ?? '');
      if (!REVIEW_ACTIONS[action]) throw new AppError(ERROR_CODES.NOT_FOUND, '资源不存在');
      const body = bodyOf(ctx);
      const result = reviewProduct(ctx.db, {
        productId: ctx.params.id, action, adminId: user.id, reason: body.reason, ip: ctx.clientIp,
      });
      ctx.logger.info(REVIEW_ACTIONS[action], {
        productId: result.product.id, adminId: user.id, from: result.from, to: result.to, reason: body.reason ?? null,
      });
      sendJson(ctx.res, 200, { product: result.product });
    },
  },
  {
    method: 'GET',
    path: '/api/admin/audit-logs',
    handler(ctx) {
      requireAdmin(ctx);
      const logs = listAuditLogs(ctx.db, {
        orderNo: ctx.query.get('orderNo') ?? undefined,
        action: ctx.query.get('action') ?? undefined,
        limit: ctx.query.get('limit') ?? undefined,
      });
      sendJson(ctx.res, 200, { logs });
    },
  },
  {
    method: 'GET',
    path: '/api/admin/dashboard',
    handler(ctx) {
      requireAdmin(ctx);
      const dashboard = buildDashboard(ctx.db, {
        from: ctx.query.get('from') ?? undefined,
        to: ctx.query.get('to') ?? undefined,
      });
      sendJson(ctx.res, 200, dashboard);
    },
  },
  {
    method: 'GET',
    path: '/api/admin/reports/daily.csv',
    handler(ctx) {
      const user = requireAdmin(ctx);
      const dashboard = buildDashboard(ctx.db, {
        from: ctx.query.get('from') ?? undefined,
        to: ctx.query.get('to') ?? undefined,
      });
      const csv = renderDailyCsv(dashboard);
      writeAudit(ctx.db, {
        actorId: user.id,
        actorRole: user.role,
        action: 'report.exported',
        objectType: 'report',
        objectId: 'daily.csv',
        beforeState: null,
        afterState: { from: dashboard.range.from, to: dashboard.range.to, rows: dashboard.days.length, format: 'csv' },
        reason: 'admin_export',
        ip: ctx.clientIp,
      });
      ctx.logger.info('report.exported', {
        adminId: user.id, from: dashboard.range.from, to: dashboard.range.to, rows: dashboard.days.length,
      });
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'content-disposition': `attachment; filename="daily-report-${dashboard.range.from}_${dashboard.range.to}.csv"`,
      });
    },
  },
];

export default { routes };
