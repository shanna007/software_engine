/**
 * Browser-operable HTML routes for FR-09/FR-10:
 *   GET  /complaints                     my complaints + create form
 *   POST /complaints                     submit a complaint (form fields)
 *   GET  /complaints/admin               operations queue (admins only)
 *   POST /complaints/admin/:id/resolve   resolve/reject/close a ticket
 *   GET  /orders/:idOrOrderNo/reviews    order reviews + review form
 *   POST /orders/:idOrOrderNo/reviews    submit this side's review
 * Guests are redirected to the campus login entry; errors re-render the page.
 */
import { AppError, readFormBody, redirect, sendHtml } from '../shared/index.mjs';
import { renderErrorPage } from '../web/pages.mjs';
import { loginRedirect, requirePageUser } from '../web/session-guard.mjs';
import { createReview, getOrderReviewOverview } from './review-service.mjs';
import {
  createComplaint,
  getComplaintStats,
  listComplaints,
  resolveComplaint,
  sweepOverdueComplaints,
} from './complaint-service.mjs';
import {
  renderAdminComplaintsPage,
  renderComplaintsPage,
  renderOrderReviewsPage,
} from './pages.mjs';

function blank(value) {
  return value === undefined || value === null || value === '' ? undefined : value;
}

function httpStatusOf(error) {
  return error instanceof AppError ? error.status : null;
}

function sendForbiddenPage(res, user, message) {
  sendHtml(res, 403, renderErrorPage({ title: '403 无权访问', message, user }));
}

function orderReviewsPath(idOrOrderNo) {
  return `/orders/${encodeURIComponent(String(idOrOrderNo))}/reviews`;
}

export function registerReviewPageRoutes(router, ctx) {
  router.get('/complaints', (req, res, rc) => {
    if (!requirePageUser(rc, res, '/complaints')) return;
    const complaints = listComplaints(ctx.db, { user: rc.user });
    sendHtml(res, 200, renderComplaintsPage({ user: rc.user, complaints, notice: rc.query.notice }));
  });

  router.post('/complaints', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, '/complaints');
      return;
    }
    try {
      createComplaint(ctx.db, {
        user: rc.user,
        input: {
          targetType: blank(form.targetType),
          productId: blank(form.productId),
          sellerId: blank(form.sellerId),
          subject: form.subject,
          description: form.description,
        },
        requestId: rc.requestId,
        ip: rc.ip,
      });
      redirect(res, '/complaints?notice=created', 303);
    } catch (error) {
      const status = httpStatusOf(error);
      if (status === null) throw error;
      const complaints = listComplaints(ctx.db, { user: rc.user });
      sendHtml(res, status, renderComplaintsPage({
        user: rc.user, complaints, error: error.message, form,
      }));
    }
  });

  router.get('/complaints/admin', (req, res, rc) => {
    if (!requirePageUser(rc, res, '/complaints/admin')) return;
    if (rc.user.role !== 'admin') {
      sendForbiddenPage(res, rc.user, '仅运营管理员可查看投诉工单队列');
      return;
    }
    sweepOverdueComplaints(ctx.db, { requestId: rc.requestId });
    const complaints = listComplaints(ctx.db, { user: rc.user, all: true });
    sendHtml(res, 200, renderAdminComplaintsPage({
      user: rc.user, complaints, stats: getComplaintStats(ctx.db), notice: rc.query.notice,
    }));
  });

  router.post('/complaints/admin/:id/resolve', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, '/complaints/admin');
      return;
    }
    if (rc.user.role !== 'admin') {
      sendForbiddenPage(res, rc.user, '仅运营管理员可处理投诉工单');
      return;
    }
    try {
      resolveComplaint(ctx.db, {
        admin: rc.user,
        id: rc.params.id,
        input: { action: form.action, resolution: blank(form.resolution) },
        requestId: rc.requestId,
        ip: rc.ip,
      });
      redirect(res, '/complaints/admin?notice=resolved', 303);
    } catch (error) {
      const status = httpStatusOf(error);
      if (status === null) throw error;
      const complaints = listComplaints(ctx.db, { user: rc.user, all: true });
      sendHtml(res, status, renderAdminComplaintsPage({
        user: rc.user, complaints, stats: getComplaintStats(ctx.db), error: error.message,
      }));
    }
  });

  router.get('/orders/:idOrOrderNo/reviews', (req, res, rc) => {
    if (!requirePageUser(rc, res, orderReviewsPath(rc.params.idOrOrderNo))) return;
    const overview = getOrderReviewOverview(ctx.db, {
      user: rc.user, idOrOrderNo: rc.params.idOrOrderNo,
    });
    sendHtml(res, 200, renderOrderReviewsPage({ user: rc.user, overview, notice: rc.query.notice }));
  });

  router.post('/orders/:idOrOrderNo/reviews', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, orderReviewsPath(rc.params.idOrOrderNo));
      return;
    }
    try {
      const review = createReview(ctx.db, {
        user: rc.user,
        idOrOrderNo: rc.params.idOrOrderNo,
        input: { rating: blank(form.rating), comment: blank(form.comment) },
      });
      redirect(res, `${orderReviewsPath(review.orderId)}?notice=review_created`, 303);
    } catch (error) {
      const status = httpStatusOf(error);
      if (status === null) throw error;
      let overview = null;
      try {
        overview = getOrderReviewOverview(ctx.db, {
          user: rc.user, idOrOrderNo: rc.params.idOrOrderNo,
        });
      } catch {
        overview = null;
      }
      if (!overview) throw error;
      sendHtml(res, status, renderOrderReviewsPage({
        user: rc.user, overview, error: error.message, form,
      }));
    }
  });
}
