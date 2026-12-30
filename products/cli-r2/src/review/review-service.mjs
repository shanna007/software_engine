/**
 * FR-09 bilateral review service.
 *
 * Rules enforced here and by SQLite constraints in migration 003:
 *  - only the buyer and the seller of an order may review it;
 *  - reviews are only accepted once the order status is `completed`;
 *  - each side reviews the counterparty exactly once per order
 *    (UNIQUE(order_id, reviewer_id) + UNIQUE(order_id, reviewer_role));
 *  - the reviewee's credit score changes by the rating delta in the same
 *    write transaction that inserts the review row.
 */
import {
  AppError,
  ERROR_CODES,
  ORDER_STATUS,
  applyCreditDelta,
  assertOrderAccess,
  parseId,
  parseReviewInput,
  publicReview,
  withWriteTransaction,
} from '../shared/index.mjs';
import {
  REVIEW_INELIGIBLE_REASONS,
  REVIEW_ROLES,
  reviewCounterpartyId,
  reviewCreditDelta,
  reviewRoleFor,
} from './policy.mjs';
import {
  findOrderRow,
  insertReviewRow,
  selectReviewById,
  selectReviewByReviewer,
  selectReviewSummary,
  selectReviewsByOrder,
  selectReviewsByReviewee,
  selectUserCreditRow,
  updateUserCreditScore,
} from './review-repository.mjs';

function isUniqueReviewError(error) {
  return /UNIQUE constraint failed: reviews\./i.test(String(error?.message ?? ''));
}

function isoNow(now) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) throw new TypeError('invalid review timestamp');
  return date.toISOString();
}

function findOrder(db, idOrOrderNo, orderId) {
  return findOrderRow(db, idOrOrderNo ?? orderId);
}

/** Pure read: may `user` review this order right now, and why (not)? */
export function buildReviewEligibility(db, { user, order }) {
  const role = reviewRoleFor(order, user?.id);
  if (!role) {
    return {
      orderId: Number(order.id),
      orderStatus: order.status,
      reviewerRole: null,
      revieweeId: null,
      existingReview: null,
      canReview: false,
      reason: REVIEW_INELIGIBLE_REASONS.NOT_PARTICIPANT,
    };
  }
  const existing = selectReviewByReviewer(db, order.id, Number(user.id));
  const base = {
    orderId: Number(order.id),
    orderStatus: order.status,
    reviewerRole: role,
    revieweeId: reviewCounterpartyId(order, role),
    existingReview: existing ? publicReview(existing) : null,
  };
  if (order.status !== ORDER_STATUS.COMPLETED) {
    return { ...base, canReview: false, reason: REVIEW_INELIGIBLE_REASONS.ORDER_NOT_COMPLETED };
  }
  if (existing) {
    return { ...base, canReview: false, reason: REVIEW_INELIGIBLE_REASONS.ALREADY_REVIEWED };
  }
  return { ...base, canReview: true, reason: null };
}

export function getReviewEligibility(db, { user, idOrOrderNo, orderId } = {}) {
  const order = findOrder(db, idOrOrderNo, orderId);
  assertOrderAccess(order, user);
  return buildReviewEligibility(db, { user, order });
}

/** Submit one side's review; returns the persisted public review. */
export function createReview(db, { user, idOrOrderNo, orderId, input, now = new Date() } = {}) {
  const timestamp = isoNow(now);
  return withWriteTransaction(db, () => {
    const order = findOrder(db, idOrOrderNo, orderId);
    assertOrderAccess(order, user);
    const role = reviewRoleFor(order, user.id);
    if (!role) {
      throw new AppError(ERROR_CODES.ORDER_FORBIDDEN, {
        message: '只有订单买卖双方可以评价',
        details: { requiredRoles: [REVIEW_ROLES.BUYER, REVIEW_ROLES.SELLER], actualRole: user.role },
      });
    }
    if (order.status !== ORDER_STATUS.COMPLETED) {
      throw new AppError(ERROR_CODES.REVIEW_NOT_ALLOWED, {
        message: '订单完成后才能评价',
        details: { status: order.status },
      });
    }
    const parsed = parseReviewInput(input ?? {});
    const reviewerId = Number(user.id);
    const revieweeId = reviewCounterpartyId(order, role);
    if (selectReviewByReviewer(db, order.id, reviewerId)) {
      throw new AppError(ERROR_CODES.REVIEW_ALREADY_EXISTS, { details: { orderId: Number(order.id) } });
    }
    const creditDelta = reviewCreditDelta(parsed.rating);
    let reviewId;
    try {
      reviewId = insertReviewRow(db, {
        orderId: order.id,
        reviewerId,
        revieweeId,
        reviewerRole: role,
        rating: parsed.rating,
        comment: parsed.comment,
        creditDelta,
        createdAt: timestamp,
      });
    } catch (error) {
      if (isUniqueReviewError(error)) {
        throw new AppError(ERROR_CODES.REVIEW_ALREADY_EXISTS, { details: { orderId: Number(order.id) } });
      }
      throw error;
    }
    const reviewee = selectUserCreditRow(db, revieweeId);
    if (reviewee) {
      const nextScore = applyCreditDelta(Number(reviewee.credit_score), creditDelta);
      updateUserCreditScore(db, { userId: revieweeId, score: nextScore, timestamp });
    }
    return publicReview(selectReviewById(db, reviewId));
  });
}

/** Both sides' reviews for an order (participants and admins may read). */
export function listOrderReviews(db, { user, idOrOrderNo, orderId } = {}) {
  const order = findOrder(db, idOrOrderNo, orderId);
  assertOrderAccess(order, user);
  return selectReviewsByOrder(db, order.id).map(publicReview);
}

/** Order review page/API payload: stored reviews + the caller's eligibility. */
export function getOrderReviewOverview(db, { user, idOrOrderNo, orderId } = {}) {
  const order = findOrder(db, idOrOrderNo, orderId);
  assertOrderAccess(order, user);
  return {
    orderId: Number(order.id),
    orderNo: order.order_no,
    orderStatus: order.status,
    items: selectReviewsByOrder(db, order.id).map(publicReview),
    eligibility: buildReviewEligibility(db, { user, order }),
  };
}

/** Reviews received by a user, newest first. */
export function listUserReviews(db, { userId, limit = 50 } = {}) {
  return selectReviewsByReviewee(db, parseId(userId, 'userId'), { limit }).map(publicReview);
}

/** Aggregate rating + credit impact for a reviewee. */
export function getUserReviewSummary(db, userId) {
  return selectReviewSummary(db, parseId(userId, 'userId'));
}
