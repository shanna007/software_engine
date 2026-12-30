/**
 * Operations routes (FR-11/12/13/14). Every /api/admin/* handler calls
 * requireAdminUser; a student token raises FORBIDDEN (403) which the HTTP
 * layer records as a `permission.denied` audit row before responding.
 */
import {
  AUDIT_ACTIONS,
  appendAuditLog,
  ok,
  readJsonBody,
  sendJson,
  sendText,
} from '../shared/index.mjs';
import {
  adminListProducts,
  exportDashboardCsv,
  getAdminDashboard,
  listAdminAuditLogs,
  moderateProduct,
} from '../services/admin-service.mjs';
import { requireAdminUser } from './session-guard.mjs';

export default function register(router, ctx) {
  router.get('/api/admin/products', (req, res, rc) => {
    requireAdminUser(rc);
    sendJson(res, 200, ok({ items: adminListProducts(ctx.db, { status: rc.query.status }) }));
  });

  const moderate = (action) => async (req, res, rc) => {
    const admin = requireAdminUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    const product = moderateProduct(ctx.db, {
      admin,
      productId: rc.params.id,
      action,
      input: body ?? {},
      requestId: rc.requestId,
      ip: rc.ip,
    });
    sendJson(res, 200, ok({ product }));
  };
  router.post('/api/admin/products/:id/approve', moderate('approve'));
  router.post('/api/admin/products/:id/reject', moderate('reject'));
  router.post('/api/admin/products/:id/off-shelf', moderate('off-shelf'));

  router.get('/api/admin/dashboard', (req, res, rc) => {
    const admin = requireAdminUser(rc);
    const input = { from: rc.query.from, to: rc.query.to };
    const data = getAdminDashboard(ctx.db, input);
    appendAuditLog(ctx.db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: AUDIT_ACTIONS.ADMIN_DASHBOARD_VIEW,
      objectType: 'dashboard',
      after: { from: data.from, to: data.to },
      requestId: rc.requestId,
      ip: rc.ip,
    });
    sendJson(res, 200, ok({ from: data.from, to: data.to, days: data.days, totals: data.totals }));
  });

  router.get('/api/admin/reports/export', (req, res, rc) => {
    const admin = requireAdminUser(rc);
    const format = String(rc.query.format ?? 'csv').toLowerCase();
    if (format !== 'csv') {
      sendJson(res, 400, {
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: '仅支持 format=csv', requestId: rc.requestId },
      });
      return;
    }
    const data = exportDashboardCsv(ctx.db, { from: rc.query.from, to: rc.query.to });
    appendAuditLog(ctx.db, {
      actorId: admin.id,
      actorRole: admin.role,
      action: AUDIT_ACTIONS.ADMIN_REPORT_EXPORT,
      objectType: 'report',
      after: { from: data.from, to: data.to, format: 'csv' },
      requestId: rc.requestId,
      ip: rc.ip,
    });
    sendText(res, 200, `\uFEFF${data.csv}`, 'text/csv; charset=utf-8', {
      'content-disposition': 'attachment; filename="dashboard.csv"',
    });
  });

  router.get('/api/admin/audit-logs', (req, res, rc) => {
    requireAdminUser(rc);
    const items = listAdminAuditLogs(ctx.db, {
      orderNo: rc.query.orderNo,
      action: rc.query.action,
      objectType: rc.query.objectType,
      actorId: rc.query.actorId,
      limit: rc.query.limit,
      offset: rc.query.offset,
    });
    sendJson(res, 200, ok({ items }));
  });
}
