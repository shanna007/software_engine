/**
 * SQLite data-access helpers for FR-09 reviews and the reviewee credit score.
 * Every statement is parameterized; writes are executed by the service layer
 * inside a single `withWriteTransaction` so review rows and credit updates
 * commit or roll back together.
 */
import { AppError, ERROR_CODES, parseId, parseInteger } from '../shared/index.mjs';

/** Resolve an order by numeric id or human-readable order number. */
export function findOrderRow(db, idOrOrderNo) {
  const raw = String(idOrOrderNo ?? '').trim();
  if (!raw) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  if (/^\d+$/.test(raw)) {
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(raw));
    if (row) return row;
  }
  const row = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(raw);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderNo: raw } });
  return row;
}

export function selectReviewById(db, id) {
  return db.prepare('SELECT * FROM reviews WHERE id = ?').get(parseId(id, 'reviewId')) ?? null;
}

/** Existing review written by `reviewerId` for `orderId` (one per side). */
export function selectReviewByReviewer(db, orderId, reviewerId) {
  return db.prepare('SELECT * FROM reviews WHERE order_id = ? AND reviewer_id = ?')
    .get(parseId(orderId, 'orderId'), parseId(reviewerId, 'reviewerId')) ?? null;
}

export function selectReviewsByOrder(db, orderId) {
  return db.prepare('SELECT * FROM reviews WHERE order_id = ? ORDER BY id')
    .all(parseId(orderId, 'orderId'));
}

export function selectReviewsByReviewee(db, userId, { limit = 50 } = {}) {
  const max = parseInteger(limit, 'limit', { min: 1, max: 200 });
  return db.prepare('SELECT * FROM reviews WHERE reviewee_id = ? ORDER BY id DESC LIMIT ?')
    .all(parseId(userId, 'userId'), max);
}

/**
 * Insert a review row. SQLite UNIQUE (order_id, reviewer_id) and
 * (order_id, reviewer_role) constraints remain the final arbiter under
 * concurrent writers; the service maps UNIQUE failures to 409.
 */
export function insertReviewRow(db, {
  orderId, reviewerId, revieweeId, reviewerRole, rating, comment, creditDelta, createdAt,
}) {
  const result = db.prepare(`
    INSERT INTO reviews
      (order_id, reviewer_id, reviewee_id, reviewer_role, rating, comment, credit_delta, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    parseId(orderId, 'orderId'),
    parseId(reviewerId, 'reviewerId'),
    parseId(revieweeId, 'revieweeId'),
    reviewerRole,
    rating,
    comment,
    creditDelta,
    createdAt,
  );
  return Number(result.lastInsertRowid);
}

export function selectUserCreditRow(db, userId) {
  const row = db.prepare('SELECT id, credit_score FROM users WHERE id = ?').get(parseId(userId, 'userId'));
  return row ?? null;
}

export function updateUserCreditScore(db, { userId, score, timestamp }) {
  return db.prepare('UPDATE users SET credit_score = ?, updated_at = ? WHERE id = ?')
    .run(score, timestamp, parseId(userId, 'userId')).changes;
}

/** Aggregate rating distribution + credit impact for a reviewee. */
export function selectReviewSummary(db, userId) {
  const id = parseId(userId, 'userId');
  const totals = db.prepare(`
    SELECT COUNT(*) AS review_count,
           AVG(rating) AS average_rating,
           COALESCE(SUM(credit_delta), 0) AS total_credit_delta
    FROM reviews WHERE reviewee_id = ?
  `).get(id);
  const distribution = db.prepare(`
    SELECT rating, COUNT(*) AS count FROM reviews WHERE reviewee_id = ? GROUP BY rating
  `).all(id);
  const ratingCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const row of distribution) ratingCounts[Number(row.rating)] = Number(row.count);
  const reviewCount = Number(totals.review_count);
  return {
    userId: id,
    reviewCount,
    averageRating: reviewCount === 0 ? 0 : Math.round(Number(totals.average_rating) * 100) / 100,
    totalCreditDelta: Number(totals.total_credit_delta),
    ratingCounts,
  };
}

/** Count of reviews written by `reviewerId` (used by eligibility surfaces). */
export function countReviewsByReviewer(db, reviewerId) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM reviews WHERE reviewer_id = ?')
    .get(parseId(reviewerId, 'reviewerId')).n);
}
