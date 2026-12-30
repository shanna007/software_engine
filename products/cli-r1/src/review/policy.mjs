/**
 * FR-09 / FR-10 领域规则（纯函数，无 I/O）。
 *
 * - 评价：仅 completed 订单可评；买家评卖家、卖家评买家（双向）；评分 1-5 整数映射信用分增量。
 * - 投诉：targetType 仅 product | seller；SLA = 创建时间 + complaintSlaMs（默认 24h）；
 *   超时（open/processing 且未升级且 sla_due_at <= now）自动升级；管理员只能结案为 resolved | rejected。
 * 规则与 src/data 的事务仓储解耦，HTTP 层、后台扫描器与页面层共用同一份判定。
 */
import {
  AppError, COMPLAINT, COMPLAINT_STATUS, CREDIT, ERROR_CODES, ORDER_STATUS,
  assertComplaintTransition, computeSlaDueAt, toEpochMs, validateComment, validateRating,
} from '../shared/index.mjs';

/** 评价方向：buyer → buyer_to_seller，seller → seller_to_buyer。 */
export const REVIEW_DIRECTIONS = Object.freeze({
  buyer: 'buyer_to_seller',
  seller: 'seller_to_buyer',
});

export function reviewDirection(reviewerRole) {
  return REVIEW_DIRECTIONS[reviewerRole] ?? null;
}

/** 返回用户在订单中的角色（'buyer' | 'seller'），非参与者返回 null。 */
export function participantRole(order, userId) {
  if (!order || !userId) return null;
  if (userId === order.buyer_id) return 'buyer';
  if (userId === order.seller_id) return 'seller';
  return null;
}

/**
 * 解析评价双方：非参与者抛 403（details.audit=true，由统一错误处理写唯一一条 authz.forbidden 审计）。
 * @returns {{ reviewerRole: 'buyer' | 'seller', revieweeId: string, direction: string }}
 */
export function resolveReviewParties(order, reviewerId) {
  if (!order) {
    throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在');
  }
  const reviewerRole = participantRole(order, reviewerId);
  if (!reviewerRole) {
    throw new AppError(ERROR_CODES.FORBIDDEN, '仅订单参与者可评价', {
      details: { audit: true, permission: 'order.participant', orderId: order.id },
    });
  }
  const revieweeId = reviewerRole === 'buyer' ? order.seller_id : order.buyer_id;
  return { reviewerRole, revieweeId, direction: reviewDirection(reviewerRole) };
}

/**
 * 校验订单当前是否可被 reviewerId 评价：先参与者（403），再订单状态（409 REVIEW_NOT_ALLOWED）。
 * 同一订单每人只能评价一次由数据库 UNIQUE(order_id, reviewer_id) 与写事务共同保证。
 */
export function assertReviewableOrder(order, reviewerId) {
  const parties = resolveReviewParties(order, reviewerId);
  if (!order || order.status !== ORDER_STATUS.COMPLETED) {
    throw new AppError(ERROR_CODES.REVIEW_NOT_ALLOWED, '订单尚未完成，暂不能评价', {
      details: { status: order?.status ?? null, required: ORDER_STATUS.COMPLETED },
    });
  }
  return parties;
}

/** 评分 → 信用分增量（1:-5, 2:-2, 3:0, 4:+2, 5:+5），未知评分返回 0。 */
export function creditDeltaFor(rating) {
  return CREDIT.RATING_DELTAS[rating] ?? 0;
}

/** 规范化评分与评价内容：非法评分 400 REVIEW_INVALID_RATING；空评价归一为 null。 */
export function normalizeReviewDraft({ rating, comment } = {}) {
  const normalizedRating = validateRating(rating);
  const normalizedComment = validateComment(comment);
  return {
    rating: normalizedRating,
    comment: normalizedComment,
    creditDelta: creditDeltaFor(normalizedRating),
  };
}

/* ------------------------------- 投诉工单 ------------------------------- */

/** 校验投诉对象类型并归一字段（兼容 targetProductId / targetSellerId 别名）。 */
export function normalizeComplaintTarget(input = {}) {
  const targetType = input.targetType ?? input.target_type;
  if (!COMPLAINT.TARGET_TYPES.includes(targetType)) {
    throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TARGET, '投诉对象类型必须为 product 或 seller', {
      details: { field: 'targetType', allowed: [...COMPLAINT.TARGET_TYPES] },
    });
  }
  return {
    targetType,
    productId: input.productId ?? input.targetProductId ?? input.target_product_id ?? null,
    sellerId: input.sellerId ?? input.targetSellerId ?? input.target_seller_id ?? null,
    orderId: input.orderId ?? input.order_id ?? null,
  };
}

/** SLA 毫秒数：优先 complaintSlaMs（环境变量 COMPLAINT_SLA_HOURS 派生），否则 24 小时。 */
export function resolveSlaMs({ complaintSlaMs, slaHours } = {}) {
  const fromEnv = Number(complaintSlaMs);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  const hours = Number(slaHours);
  if (Number.isFinite(hours) && hours > 0) return hours * 3_600_000;
  return COMPLAINT.DEFAULT_SLA_HOURS * 3_600_000;
}

/** 计算投诉工单处理时限（ISO-8601 UTC）。 */
export function computeComplaintSlaDue(createdAt, slaMs) {
  return computeSlaDueAt(createdAt, resolveSlaMs({ complaintSlaMs: slaMs }));
}

/** 工单是否处于待处理活动态（open / processing）。 */
export function isActiveComplaintStatus(status) {
  return status === COMPLAINT_STATUS.OPEN || status === COMPLAINT_STATUS.PROCESSING;
}

/** 是否需要自动升级：open/processing、未升级过、且已超过处理时限。 */
export function needsEscalation(row, now = Date.now()) {
  if (!row || typeof row !== 'object') return false;
  if (!isActiveComplaintStatus(row.status)) return false;
  if (row.escalatedAt ?? row.escalated_at) return false;
  const dueMs = toEpochMs(row.slaDueAt ?? row.sla_due_at);
  const nowMs = typeof now === 'number' ? now : toEpochMs(now);
  return Number.isFinite(dueMs) && Number.isFinite(nowMs) && dueMs <= nowMs;
}

/** 管理员结案目标状态：缺省 resolved，仅允许 resolved | rejected（否则 400 VALIDATION_ERROR）。 */
export function normalizeResolutionStatus(value) {
  const target = value ?? COMPLAINT_STATUS.RESOLVED;
  if (target !== COMPLAINT_STATUS.RESOLVED && target !== COMPLAINT_STATUS.REJECTED) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '处理结果状态只能为 resolved 或 rejected', {
      details: { field: 'status', allowed: [COMPLAINT_STATUS.RESOLVED, COMPLAINT_STATUS.REJECTED] },
    });
  }
  return target;
}

/** 结案前状态迁移校验：已 resolved/rejected 的工单再次处理抛 409 COMPLAINT_INVALID_TRANSITION。 */
export function assertComplaintResolvable(currentStatus, targetStatus) {
  return assertComplaintTransition(currentStatus, normalizeResolutionStatus(targetStatus));
}
