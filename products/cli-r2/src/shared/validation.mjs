/**
 * Low-level input validation helpers shared by JSON APIs and HTML form posts.
 * All helpers throw AppError(VALIDATION_ERROR) with `details.field` so the web
 * layer can render consistent field errors.
 */
import { invalid } from './errors.mjs';

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function assertObject(input, field = 'input') {
  if (!isPlainObject(input)) throw invalid(field, '必须为对象');
  return input;
}

export function charLength(value) {
  return [...String(value)].length;
}

/** Trim and validate a required string. @returns {string} */
export function requireString(value, field, { min = 1, max = 255 } = {}) {
  if (typeof value !== 'string') throw invalid(field, '必须为字符串');
  const text = value.trim();
  const length = charLength(text);
  if (length < min) throw invalid(field, min === 1 ? '不能为空' : `至少 ${min} 个字符`);
  if (length > max) throw invalid(field, `不能超过 ${max} 个字符`);
  return text;
}

/** Optional string: missing/blank values become defaultValue (null unless given). */
export function optionalString(value, field, { max = 255, defaultValue = null } = {}) {
  if (value === undefined || value === null) return defaultValue;
  if (typeof value !== 'string') throw invalid(field, '必须为字符串');
  const text = value.trim();
  if (text.length === 0) return defaultValue;
  if (charLength(text) > max) throw invalid(field, `不能超过 ${max} 个字符`);
  return text;
}

/**
 * Parse an integer from JSON numbers or form/query numeric strings.
 * Rejects floats ("1.5"), booleans, empty strings and out-of-range values.
 */
export function parseInteger(value, field, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  let parsed;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else if (typeof value === 'bigint') {
    parsed = Number(value);
  } else {
    throw invalid(field, '必须为整数');
  }
  if (!Number.isSafeInteger(parsed)) throw invalid(field, '必须为安全范围内的整数');
  if (parsed < min || parsed > max) throw invalid(field, `必须在 ${min} 到 ${max} 之间`);
  return parsed;
}

/** Parse a positive integer database id. */
export function parseId(value, field = 'id') {
  return parseInteger(value, field, { min: 1, max: Number.MAX_SAFE_INTEGER });
}

/** Booleans from JSON booleans, 0/1 or common form strings. */
export function parseBoolean(value, field, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  const text = String(value).trim().toLowerCase();
  if (['true', '1', 'on', 'yes'].includes(text)) return true;
  if (['false', '0', 'off', 'no'].includes(text)) return false;
  throw invalid(field, '必须为布尔值');
}

/** Match a value against a fixed enum, optionally via an alias map. */
export function parseEnum(value, field, allowed, { aliases = {}, defaultValue } = {}) {
  if ((value === undefined || value === null || value === '') && defaultValue !== undefined) return defaultValue;
  if (typeof value !== 'string' && typeof value !== 'number') throw invalid(field, `必须为：${allowed.join(' / ')}`);
  const raw = String(value).trim();
  const lower = raw.toLowerCase();
  const mapped = aliases[raw] ?? aliases[lower] ?? lower;
  if (!allowed.includes(mapped)) throw invalid(field, `必须为：${allowed.join(' / ')}`);
  return mapped;
}

/** Query/body single-value helper (repeated query params become arrays). */
export function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

/** Trim and clip a search keyword, returning null when blank. */
export function normalizeKeyword(value, max = 100) {
  const text = optionalString(firstValue(value), 'keyword', { max: max + 50 });
  if (!text) return null;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (charLength(cleaned) > max) throw invalid('keyword', `不能超过 ${max} 个字符`);
  return cleaned;
}

/**
 * Escape a user-supplied search term for use inside a parameterized LIKE
 * pattern with `ESCAPE '\'`. Returns the inner escaped text (without % wrappers).
 */
export function escapeLike(text) {
  return String(text).replace(/[\\%_]/g, '\\$&');
}
