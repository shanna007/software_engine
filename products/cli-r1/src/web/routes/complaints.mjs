/** 投诉工单 API 路由（FR-10 / FR-12）：买家创建/查看自己的投诉，管理员列表（先扫描超时升级）与处理。 */
import { LOG_EVENTS, sendJson } from '../../shared/index.mjs';
import {
  createComplaint, escalateOverdueComplaints, listAll, listByUser, resolveComplaint,
} from '../../data/complaints.mjs';
import { bodyOf, requireAdmin, requireUser } from '../context.mjs';

export const routes = [
  {
    method: 'POST',
    path: '/api/complaints',
    handler(ctx) {
      const user = requireUser(ctx);
      const body = bodyOf(ctx);
      const complaint = createComplaint(ctx.db, {
        complainantId: user.id,
        targetType: body.targetType,
        productId: body.productId,
        sellerId: body.sellerId,
        orderId: body.orderId,
        reason: body.reason,
        complaintSlaMs: ctx.config.complaintSlaMs,
        actorRole: user.role,
        ip: ctx.clientIp,
      });
      sendJson(ctx.res, 201, { complaint });
    },
  },
  {
    method: 'GET',
    path: '/api/complaints',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, { complaints: listByUser(ctx.db, user.id) });
    },
  },
  {
    method: 'GET',
    path: '/api/admin/complaints',
    handler(ctx) {
      requireAdmin(ctx);
      const escalated = escalateOverdueComplaints(ctx.db, { ip: ctx.clientIp });
      for (const item of escalated) {
        ctx.logger.warn(LOG_EVENTS.COMPLAINT_ESCALATED, {
          complaintId: item.complaint.id, slaDueAt: item.slaDueAt, escalatedAt: item.escalatedAt,
        });
      }
      const status = ctx.query.get('status') ?? undefined;
      sendJson(ctx.res, 200, { complaints: listAll(ctx.db, { status }) });
    },
  },
  {
    method: 'POST',
    path: '/api/admin/complaints/:id/resolve',
    handler(ctx) {
      const user = requireAdmin(ctx);
      const body = bodyOf(ctx);
      const result = resolveComplaint(ctx.db, {
        complaintId: ctx.params.id,
        adminId: user.id,
        resolution: body.resolution,
        status: body.status,
        reason: body.reason,
        ip: ctx.clientIp,
      });
      ctx.logger.info(LOG_EVENTS.COMPLAINT_RESOLVED, {
        complaintId: result.complaint.id, orderNo: result.orderNo, from: result.from, to: result.to,
      });
      sendJson(ctx.res, 200, {
        complaint: result.complaint, from: result.from, to: result.to, orderNo: result.orderNo,
      });
    },
  },
];

export default { routes };
