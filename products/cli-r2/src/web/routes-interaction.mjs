/**
 * Interaction routes (FR-08/09/10): in-order messages, reviews and complaints
 * (including admin SLA sweep/resolution). All require a logged-in session.
 */
import { ok, readJsonBody, sendJson } from '../shared/index.mjs';
import {
  createComplaint,
  createReview,
  listComplaints,
  listOrderMessages,
  resolveComplaint,
  sendOrderMessage,
  sweepOverdueComplaints,
} from '../services/interaction-service.mjs';
import { requireAdminUser, requireApiUser } from './session-guard.mjs';

export default function register(router, ctx) {
  router.get('/api/orders/:idOrOrderNo/messages', (req, res, rc) => {
    const user = requireApiUser(rc);
    const items = listOrderMessages(ctx.db, { user, idOrOrderNo: rc.params.idOrOrderNo });
    sendJson(res, 200, ok({ items }));
  });

  router.post('/api/orders/:idOrOrderNo/messages', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req);
    const message = sendOrderMessage(ctx.db, {
      user, idOrOrderNo: rc.params.idOrOrderNo, input: body,
    });
    sendJson(res, 201, ok({ message }));
  });

  router.post('/api/orders/:idOrOrderNo/reviews', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req);
    const review = createReview(ctx.db, {
      user, idOrOrderNo: rc.params.idOrOrderNo, input: body,
    });
    sendJson(res, 201, ok({ review }));
  });

  router.post('/api/complaints', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req);
    const complaint = createComplaint(ctx.db, {
      user, input: body, requestId: rc.requestId, ip: rc.ip,
    });
    sendJson(res, 201, ok({ complaint }));
  });

  router.get('/api/complaints', (req, res, rc) => {
    const user = requireApiUser(rc);
    sendJson(res, 200, ok({ items: listComplaints(ctx.db, { user, all: false }) }));
  });

  router.get('/api/admin/complaints', (req, res, rc) => {
    const admin = requireAdminUser(rc);
    sweepOverdueComplaints(ctx.db, { requestId: rc.requestId });
    sendJson(res, 200, ok({ items: listComplaints(ctx.db, { user: admin, all: true }) }));
  });

  router.post('/api/admin/complaints/:id/resolve', async (req, res, rc) => {
    const admin = requireAdminUser(rc);
    const body = await readJsonBody(req);
    const complaint = resolveComplaint(ctx.db, {
      admin, id: rc.params.id, input: body, requestId: rc.requestId, ip: rc.ip,
    });
    sendJson(res, 200, ok({ complaint }));
  });
}
