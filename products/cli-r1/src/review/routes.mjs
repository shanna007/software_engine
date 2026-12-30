/**
 * FR-09 / FR-10 HTTP 路由（与 src/web/router.mjs 的 { method, path, handler } 契约一致）。
 *
 *   评价（仅订单买家/卖家，未登录 401、订单不存在 404、越权 403 + authz.forbidden 审计）：
 *     GET  /api/orders/:id/reviews             → 200 { reviews }
 *     POST /api/orders/:id/reviews {rating,comment} → 201 { review, creditDelta, revieweeCreditScore }
 *   投诉（登录用户；工单按本人隔离）：
 *     POST /api/complaints {targetType,productId|sellerId,orderId?,reason} → 201 { complaint }
 *     GET  /api/complaints                     → 200 { complaints }
 *   运营管理员（非管理员 403 + 审计；列表/处理前先惰性升级超时工单）：
 *     GET  /api/admin/complaints?status=       → 200 { complaints }
 *     POST /api/admin/complaints/:id/resolve {resolution,status?} → 200 { complaint, from, to, orderNo }
 */
import { sendJson } from '../shared/http.mjs';
import { bodyOf, requireAdmin, requireUser, assertParticipant } from '../web/context.mjs';
import {
  fileComplaint, handleComplaint, listComplaintsForAdmin, listMyComplaints, listOrderReviews, requireOrder,
  submitReview,
} from './service.mjs';

export const reviewRoutes = [
  {
    method: 'GET',
    path: '/api/orders/:id/reviews',
    handler(ctx) {
      const order = requireOrder(ctx.db, ctx.params.id);
      assertParticipant(ctx, order);
      sendJson(ctx.res, 200, { reviews: listOrderReviews(ctx.db, { orderId: order.id, viewerId: ctx.user.id }) });
    },
  },
  {
    method: 'POST',
    path: '/api/orders/:id/reviews',
    handler(ctx) {
      const user = requireUser(ctx);
      const body = bodyOf(ctx);
      const order = requireOrder(ctx.db, ctx.params.id);
      assertParticipant(ctx, order);
      const result = submitReview(ctx.db, {
        orderId: order.id,
        reviewerId: user.id,
        rating: body.rating,
        comment: body.comment,
      });
      sendJson(ctx.res, 201, result);
    },
  },
];

export const complaintRoutes = [
  {
    method: 'POST',
    path: '/api/complaints',
    handler(ctx) {
      const user = requireUser(ctx);
      const body = bodyOf(ctx);
      const complaint = fileComplaint(ctx.db, {
        complainantId: user.id,
        targetType: body.targetType,
        productId: body.productId ?? body.targetProductId,
        sellerId: body.sellerId ?? body.targetSellerId,
        orderId: body.orderId,
        reason: body.reason,
        complaintSlaMs: ctx.config?.complaintSlaMs,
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
      sendJson(ctx.res, 200, { complaints: listMyComplaints(ctx.db, user.id) });
    },
  },
  {
    method: 'GET',
    path: '/api/admin/complaints',
    handler(ctx) {
      requireAdmin(ctx);
      const status = ctx.query?.get?.('status') ?? undefined;
      const complaints = listComplaintsForAdmin(ctx.db, {
        status: status || undefined,
        ip: ctx.clientIp,
        logger: ctx.logger,
      });
      sendJson(ctx.res, 200, { complaints });
    },
  },
  {
    method: 'POST',
    path: '/api/admin/complaints/:id/resolve',
    handler(ctx) {
      const admin = requireAdmin(ctx);
      const body = bodyOf(ctx);
      const result = handleComplaint(ctx.db, {
        complaintId: ctx.params.id,
        adminId: admin.id,
        resolution: body.resolution,
        status: body.status,
        reason: body.reason,
        ip: ctx.clientIp,
        logger: ctx.logger,
      });
      sendJson(ctx.res, 200, {
        complaint: result.complaint,
        from: result.from,
        to: result.to,
        orderNo: result.orderNo,
      });
    },
  },
];

export const routes = [...reviewRoutes, ...complaintRoutes];

export default { routes, reviewRoutes, complaintRoutes };
