/**
 * JSON API routes for FR-09/FR-10 (reviews + complaints), mountable on the
 * shared web router via registerReviewApiRoutes(router, ctx). Mirrors the
 * interaction module contract: authenticated students may review completed
 * orders and open complaints; only operations admins may read/resolve the
 * escalated complaint queue.
 */
import { ok, readJsonBody, sendJson } from '../shared/index.mjs';
import { requireAdminUser, requireApiUser } from '../web/session-guard.mjs';
import {
  createReview,
  getOrderReviewOverview,
  getUserReviewSummary,
  listUserReviews,
} from './review-service.mjs';
import {
  createComplaint,
  getComplaintDetail,
  getComplaintStats,
  listComplaints,
  resolveComplaint,
  sweepOverdueComplaints,
} from './complaint-service.mjs';

export function registerReviewApiRoutes(router, ctx) {
  router.post('/api/orders/:idOrOrderNo/reviews', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    const review = createReview(ctx.db, {
      user, idOrOrderNo: rc.params.idOrOrderNo, input: body ?? {},
    });
    sendJson(res, 201, ok({ review }));
  });

  router.get('/api/orders/:idOrOrderNo/reviews', (req, res, rc) => {
    const user = requireApiUser(rc);
    const overview = getOrderReviewOverview(ctx.db, { user, idOrOrderNo: rc.params.idOrOrderNo });
    sendJson(res, 200, ok(overview));
  });

  router.get('/api/me/reviews', (req, res, rc) => {
    const user = requireApiUser(rc);
    const items = listUserReviews(ctx.db, { userId: user.id, limit: rc.query.limit ?? 50 });
    const summary = getUserReviewSummary(ctx.db, user.id);
    sendJson(res, 200, ok({ items, summary }));
  });

  router.post('/api/complaints', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    const complaint = createComplaint(ctx.db, {
      user, input: body ?? {}, requestId: rc.requestId, ip: rc.ip,
    });
    sendJson(res, 201, ok({ complaint }));
  });

  router.get('/api/complaints', (req, res, rc) => {
    const user = requireApiUser(rc);
    const items = listComplaints(ctx.db, {
      user, all: false, status: rc.query.status, limit: rc.query.limit ?? 200,
    });
    sendJson(res, 200, ok({ items }));
  });

  router.get('/api/complaints/:id', (req, res, rc) => {
    const user = requireApiUser(rc);
    const detail = getComplaintDetail(ctx.db, { user, id: rc.params.id });
    sendJson(res, 200, ok(detail));
  });

  router.get('/api/admin/complaints', (req, res, rc) => {
    const admin = requireAdminUser(rc);
    // SLA sweep before listing: overdue tickets are escalated visible to ops.
    sweepOverdueComplaints(ctx.db, { requestId: rc.requestId });
    const items = listComplaints(ctx.db, {
      user: admin, all: true, status: rc.query.status, limit: rc.query.limit ?? 200,
    });
    const stats = getComplaintStats(ctx.db);
    sendJson(res, 200, ok({ items, stats }));
  });

  router.post('/api/admin/complaints/:id/resolve', async (req, res, rc) => {
    const admin = requireAdminUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    const complaint = resolveComplaint(ctx.db, {
      admin, id: rc.params.id, input: body ?? {}, requestId: rc.requestId, ip: rc.ip,
    });
    sendJson(res, 200, ok({ complaint }));
  });
}
