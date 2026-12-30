/**
 * Search filter normalization (FR-03).
 *
 * Raw HTTP query / JSON body values are validated and normalized through the
 * shared domain parser so HTTP, API and SQLite agree on enums, integer-cent
 * price bounds and pagination. On top of the parsed filters this module
 * derives the keyword matching mode:
 *
 *   - `none` : no keyword, only indexed column filters / sorting apply
 *   - `fts`  : keyword has >= 3 Unicode code points -> FTS5 trigram MATCH
 *   - `like` : keyword has 1-2 code points (common CJK short words) -> LIKE
 *
 * Length is measured in Unicode code points (not UTF-16 units) so surrogate
 * pairs and CJK characters are counted consistently.
 */
import { parseSearchFilters } from '../shared/parsers.mjs';

export const FTS_MIN_KEYWORD_CHARS = 3;

export const KEYWORD_MODES = Object.freeze({
  NONE: 'none',
  FTS: 'fts',
  LIKE: 'like',
});

/** Count Unicode code points of a string without allocating an array. */
export function codePointLength(text) {
  let count = 0;
  for (const _char of String(text ?? '')) count += 1;
  return count;
}

/** Select the SQLite matching strategy for a normalized keyword. */
export function resolveKeywordMode(keyword) {
  const length = codePointLength(keyword);
  if (length === 0) return { mode: KEYWORD_MODES.NONE, keywordLength: 0 };
  if (length >= FTS_MIN_KEYWORD_CHARS) return { mode: KEYWORD_MODES.FTS, keywordLength: length };
  return { mode: KEYWORD_MODES.LIKE, keywordLength: length };
}

/**
 * Parse + enrich raw filter input. Throws AppError(VALIDATION_ERROR) on
 * invalid enums, malformed prices, reversed price ranges or bad pagination.
 */
export function normalizeSearchFilters(input = {}) {
  const parsed = parseSearchFilters(input ?? {});
  const { mode, keywordLength } = resolveKeywordMode(parsed.keyword);
  return Object.freeze({
    ...parsed,
    keywordMode: mode,
    keywordLength,
    hasPriceRange: parsed.minPriceCents !== null || parsed.maxPriceCents !== null,
  });
}

/**
 * Format integer cents as a decimal yuan string using integer arithmetic only
 * (no floating-point money maths): 1050 -> "10.50", 2800 -> "28".
 */
export function formatCentsForQuery(cents) {
  const value = Math.trunc(Number(cents));
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const frac = abs % 100;
  const whole = (abs - frac) / 100;
  return frac === 0 ? `${sign}${whole}` : `${sign}${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Convert normalized filters back into the flat HTTP query object understood
 * by the API/UI (used for pagination links that must preserve active filters).
 */
export function filtersToQuery(filters, overrides = {}) {
  const merged = { ...filters, ...overrides };
  const query = {};
  if (merged.keyword) query.keyword = merged.keyword;
  if (merged.category) query.category = merged.category;
  if (merged.department) query.department = merged.department;
  if (merged.campus) query.campus = merged.campus;
  if (merged.minPriceCents !== null && merged.minPriceCents !== undefined) {
    query.minPrice = formatCentsForQuery(merged.minPriceCents);
  }
  if (merged.maxPriceCents !== null && merged.maxPriceCents !== undefined) {
    query.maxPrice = formatCentsForQuery(merged.maxPriceCents);
  }
  if (merged.sort && merged.sort !== 'newest') query.sort = merged.sort;
  if (merged.page && Number(merged.page) > 1) query.page = String(merged.page);
  if (merged.pageSize) query.pageSize = String(merged.pageSize);
  return query;
}
