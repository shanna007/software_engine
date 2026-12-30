/**
 * Credit score rules (FR-09): a review always changes the reviewee's credit.
 * 5 stars +2, 4 stars +1, 3 stars 0, 2 stars -1, 1 star -2.
 */
import { CREDIT_POLICY } from './constants.mjs';
import { invalid } from './errors.mjs';

/** @param {unknown} rating @returns {number} */
export function assertRating(rating) {
  if (!Number.isSafeInteger(rating) || rating < 1 || rating > 5) {
    throw invalid('rating', '评分必须为 1-5 的整数');
  }
  return rating;
}

/** @param {number} rating @returns {number} */
export function creditDeltaForRating(rating) {
  assertRating(rating);
  return rating - 3;
}

/**
 * Apply a credit delta to the current score, clamped to the configured range.
 * The caller must persist the returned value inside the same SQLite transaction
 * that inserts the review (and keep reviews unique per order + reviewer).
 */
export function applyCreditDelta(currentScore, delta) {
  if (!Number.isSafeInteger(currentScore)) throw invalid('currentScore', '信用分必须为整数');
  if (!Number.isSafeInteger(delta)) throw invalid('delta', '信用分变化必须为整数');
  return Math.min(CREDIT_POLICY.MAX_SCORE, Math.max(CREDIT_POLICY.MIN_SCORE, currentScore + delta));
}
