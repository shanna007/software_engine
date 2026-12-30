/**
 * FR-09 / FR-10 domain policy: bilateral review roles, credit-impact rules and
 * the 24h complaint SLA window. Pure helpers only — all persistence happens in
 * the repository/service modules in this directory.
 */
import {
  COMPLAINT_STATUS,
  COMPLAINT_STATUS_LABELS,
  COMPLAINT_TARGETS,
  CREDIT_POLICY,
  TTL,
  complaintDueAt,
  creditDeltaForRating,
  isComplaintOverdue,
} from '../shared/index.mjs';

/** Who is reviewing whom on an order. */
export const REVIEW_ROLES = Object.freeze({ BUYER: 'buyer', SELLER: 'seller' });
export const REVIEW_ROLE_VALUES = Object.freeze(Object.values(REVIEW_ROLES));
export const REVIEW_RATING_VALUES = Object.freeze([1, 2, 3, 4, 5]);

/** Human-readable eligibility reasons returned by getReviewEligibility(). */
export const REVIEW_INELIGIBLE_REASONS = Object.freeze({
  NOT_PARTICIPANT: 'not_participant',
  ORDER_NOT_COMPLETED: 'order_not_completed',
  ALREADY_REVIEWED: 'already_reviewed',
});

export const REVIEW_REASON_LABELS = Object.freeze({
  not_participant: '只有订单买卖双方可以评价',
  order_not_completed: '订单完成后才能评价',
  already_reviewed: '你已评价过该订单，同一订单每人只能评价一次',
});

/** Complaint lifecycle: open / processing auto-escalate after SLA; escalated is handled by ops. */
export const COMPLAINT_SLA_MS = TTL.COMPLAINT_SLA_MS;
export const OPEN_COMPLAINT_STATUSES = Object.freeze([
  COMPLAINT_STATUS.OPEN,
  COMPLAINT_STATUS.PROCESSING,
]);
export const ACTIVE_COMPLAINT_STATUSES = Object.freeze([
  COMPLAINT_STATUS.OPEN,
  COMPLAINT_STATUS.PROCESSING,
  COMPLAINT_STATUS.ESCALATED,
]);

/** Admin resolution action -> resulting terminal/non-terminal status. */
export const COMPLAINT_RESOLUTION_TARGETS = Object.freeze({
  resolve: COMPLAINT_STATUS.RESOLVED,
  reject: COMPLAINT_STATUS.REJECTED,
  close: COMPLAINT_STATUS.CLOSED,
});

export { COMPLAINT_STATUS, COMPLAINT_STATUS_LABELS, COMPLAINT_TARGETS, CREDIT_POLICY };

/** Rating -> reviewee credit delta (5:+2, 4:+1, 3:0, 2:-1, 1:-2). */
export function reviewCreditDelta(rating) {
  return creditDeltaForRating(rating);
}

/** Which side of the order the given user is on, or null when not a participant. */
export function reviewRoleFor(order, userId) {
  if (!order || userId === undefined || userId === null) return null;
  const id = Number(userId);
  if (Number(order.buyer_id) === id) return REVIEW_ROLES.BUYER;
  if (Number(order.seller_id) === id) return REVIEW_ROLES.SELLER;
  return null;
}

/** The user id that gets reviewed when `role` submits a review on `order`. */
export function reviewCounterpartyId(order, role) {
  if (role === REVIEW_ROLES.BUYER) return Number(order.seller_id);
  if (role === REVIEW_ROLES.SELLER) return Number(order.buyer_id);
  return null;
}

/** ISO deadline for a complaint created at `now` (default 24h). */
export function complaintSlaDueAt(now = new Date(), slaMs = COMPLAINT_SLA_MS) {
  return complaintDueAt(now, slaMs);
}

/** True when an open/processing complaint passed its SLA deadline. */
export function complaintIsOverdue(complaint, now = Date.now()) {
  return isComplaintOverdue(complaint, now);
}
