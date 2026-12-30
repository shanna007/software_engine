/**
 * FR-09 / FR-10 应用服务：评价与投诉工单的业务入口。
 *
 * 职责边界：
 * - 本层做参数归一、业务前置校验、审计/日志与惰性升级编排；
 * - 所有写操作（评价落库 + 信用分调整、工单创建/升级/结案 + 审计）都在 src/data 的 SQLite 写事务内完成，
 *   UNIQUE(order_id, reviewer_id) 与条件 UPDATE 保证并发下每人每单只评一次、每张工单只升级一次。
 */
import { AppError, ERROR_CODES, LOG_EVENTS, nowIso } from '../shared/index.mjs';
import { findByIdOrNo } from '../data/orders.mjs';
import {
  createReview, listByOrder, listByReviewee, listByReviewer,
} from '../data/reviews.mjs';
import {
  createComplaint, escalateOverdueComplaints, listAll as listAllComplaintRows,
  listByUser as listComplaintRowsByUser, resolveComplaint as resolveComplaintRow,
} from '../data/complaints.mjs';
import {
  assertReviewableOrder, normalizeComplaintTarget, normalizeReviewDraft, resolveReviewParties,
  resolveSlaMs,
} from './policy.mjs';

/* --------------------------------- 评价 --------------------------------- */

/** 按订单 id 或订单号取订单行；不存在抛 404 ORDER_NOT_FOUND。 */
export function requireOrder(db, key) {
  const order = findByIdOrNo(db, key);
  if (!order) {
    throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key } });
  }
  return order;
}

/**
 * 提交评价：仅订单买家/卖家、仅 completed 订单，同一订单每人只能评价一次。
 * orderId 可为订单主键或订单号；顺序固定为 404（订单不存在）→ 403（非参与者）→ 409（未完成）→ 400（评分非法）。
 * @returns {{ review: object, creditDelta: number, revieweeCreditScore: number }}
 */
export function submitReview(db, { orderId, reviewerId, rating, comment, now } = {}) {
  const order = requireOrder(db, orderId);
  // 先参与者（403 + 审计标记）再状态（409 REVIEW_NOT_ALLOWED），最后才校验评分（400）。
  assertReviewableOrder(order, reviewerId);
  const draft = normalizeReviewDraft({ rating, comment });
  return createReview(db, {
    orderId: order.id,
    reviewerId,
    rating: draft.rating,
    comment: draft.comment,
    ...(now ? { now } : {}),
  });
}

/** 查询订单评价（按创建时间升序）：仅订单买家/卖家可见。 */
export function listOrderReviews(db, { orderId, viewerId } = {}) {
  const order = requireOrder(db, orderId);
  if (viewerId !== undefined) resolveReviewParties(order, viewerId);
  return listByOrder(db, order.id);
}

/** 某人收到的评价（信用分来源）。 */
export function listReceivedReviews(db, userId, options = {}) {
  return listByReviewee(db, userId, options);
}

/** 某人写出的评价。 */
export function listWrittenReviews(db, userId) {
  return listByReviewer(db, userId);
}

/* ------------------------------- 投诉工单 ------------------------------- */

/** 创建投诉工单：买家对商品或卖家发起；SLA 由 COMPLAINT_SLA_HOURS 派生，审计同事务写入。 */
export function fileComplaint(db, input = {}) {
  const target = normalizeComplaintTarget(input);
  const slaMs = resolveSlaMs({ complaintSlaMs: input.complaintSlaMs, slaHours: input.slaHours });
  return createComplaint(db, {
    complainantId: input.complainantId ?? input.complainant_id,
    ...target,
    reason: input.reason,
    slaMs,
    actorRole: input.actorRole,
    ip: input.ip ?? null,
    ...(input.now ? { now: input.now } : {}),
  });
}

/** 学生查看自己发起的投诉工单（按本人隔离）。 */
export function listMyComplaints(db, complainantId) {
  return listComplaintRowsByUser(db, complainantId);
}

/**
 * 扫描并升级所有超时工单（open/processing 且未升级且 sla_due_at <= now → escalated），
 * 每张工单在同一写事务内更新并写一条 complaint.escalated 审计（actor_role='system'，reason='SLA_TIMEOUT'）。
 * @returns {Array<{ complaint: object, previousStatus: string, slaDueAt: string, escalatedAt: string }>}
 */
export function sweepOverdueComplaints(db, { ip = null, logger = null, now } = {}) {
  const escalated = escalateOverdueComplaints(db, { now: now ?? nowIso(), ip });
  if (logger && typeof logger.warn === 'function') {
    for (const item of escalated) {
      logger.warn(LOG_EVENTS.COMPLAINT_ESCALATED, {
        complaintId: item.complaint.id,
        slaDueAt: item.slaDueAt,
        escalatedAt: item.escalatedAt,
      });
    }
  }
  return escalated;
}

/** 运营管理员列表：读取前先做一次惰性超时升级，保证返回的 escalated 状态最新。 */
export function listComplaintsForAdmin(db, { status, ip = null, logger = null, now } = {}) {
  sweepOverdueComplaints(db, { ip, logger, now });
  return listAllComplaintRows(db, { status });
}

/**
 * 运营管理员处理工单：先惰性升级超时工单，再在写事务内结案（resolved | rejected）并写审计。
 * 重复处理抛 409 COMPLAINT_INVALID_TRANSITION；工单不存在抛 404 COMPLAINT_NOT_FOUND。
 */
export function handleComplaint(db, {
  complaintId, adminId, resolution, status, reason, ip = null, logger = null, now,
} = {}) {
  sweepOverdueComplaints(db, { ip, logger, now });
  const result = resolveComplaintRow(db, {
    complaintId,
    adminId: adminId ?? null,
    resolution,
    ...(status === undefined ? {} : { status }),
    reason: reason ?? null,
    ip,
    ...(now ? { now } : {}),
  });
  if (logger && typeof logger.info === 'function') {
    logger.info(LOG_EVENTS.COMPLAINT_RESOLVED, {
      complaintId: result.complaint.id,
      orderNo: result.orderNo,
      from: result.from,
      to: result.to,
    });
  }
  return result;
}

export const reviewService = Object.freeze({
  submitReview,
  listOrderReviews,
  listReceivedReviews,
  listWrittenReviews,
});

export const complaintService = Object.freeze({
  fileComplaint,
  listMyComplaints,
  sweepOverdueComplaints,
  listComplaintsForAdmin,
  handleComplaint,
});

export default { reviewService, complaintService };
