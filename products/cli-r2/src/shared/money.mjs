/**
 * Money contract (NFR-02): every amount is a safe integer number of cents.
 * No function in this module ever performs floating point arithmetic on money.
 * Yuan strings / JSON numbers are converted with decimal-string + BigInt math.
 */
import { invalid } from './errors.mjs';

const MAX_CENTS = Number.MAX_SAFE_INTEGER;

/**
 * Validate an integer-cents amount.
 * @param {unknown} value
 * @param {string} [field]
 * @param {{ min?: number, max?: number, allowNegative?: boolean }} [options]
 * @returns {number}
 */
export function assertCents(value, field = 'amountCents', options = {}) {
  const { min = options.allowNegative ? -MAX_CENTS : 0, max = MAX_CENTS } = options;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw invalid(field, '必须为整数分（安全整数），禁止浮点数');
  }
  if (value < min || value > max) {
    throw invalid(field, `必须在 ${min} 到 ${max} 分之间`);
  }
  return value;
}

/**
 * Parse a yuan amount ("12", "12.5", "12.50", 12.5, 12) into integer cents.
 * Inputs with more than two decimal places, scientific notation, negatives,
 * NaN/Infinity or unsafe magnitudes are rejected.
 * @param {unknown} value
 * @param {string} [field]
 * @returns {number}
 */
export function parseYuanToCents(value, field = 'price') {
  let raw;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalid(field, '金额必须是有限数字');
    raw = String(value);
    if (/e/i.test(raw)) throw invalid(field, '金额不支持科学计数法');
  } else if (typeof value === 'bigint') {
    raw = value.toString();
  } else if (typeof value === 'string') {
    raw = value.trim();
  } else {
    throw invalid(field, '金额必须为元字符串或数字');
  }
  const match = /^\+?(?:(\d+)(?:\.(\d{1,2}))?|\.(\d{1,2}))$/.exec(raw);
  if (!match) throw invalid(field, '金额格式应为非负数且最多两位小数');
  const wholeDigits = match[1] ?? '0';
  const fractionDigits = match[2] ?? match[3] ?? '';
  const centsBig = BigInt(wholeDigits) * 100n + BigInt(fractionDigits.padEnd(2, '0'));
  if (centsBig > BigInt(MAX_CENTS)) throw invalid(field, '金额超出安全范围');
  return Number(centsBig);
}

/**
 * Format integer cents as a two-decimal yuan string (for UI / CSV only).
 * @param {number} cents
 * @returns {string}
 */
export function formatCents(cents) {
  assertCents(cents, 'cents', { allowNegative: true });
  const negative = cents < 0;
  const absolute = Math.abs(cents);
  const yuan = Math.trunc(absolute / 100);
  const fraction = absolute - yuan * 100;
  return `${negative ? '-' : ''}${yuan}.${String(fraction).padStart(2, '0')}`;
}

/** @returns {number} */
export function addCents(a, b, field = 'amountCents') {
  assertCents(a, 'a', { allowNegative: true });
  assertCents(b, 'b', { allowNegative: true });
  return assertCents(a + b, field, { allowNegative: true });
}

/** @returns {number} */
export function subCents(a, b, field = 'amountCents') {
  return addCents(a, -b, field);
}

/** Multiply unit price (cents) by a non-negative integer quantity. @returns {number} */
export function mulCents(unitCents, quantity, field = 'amountCents') {
  assertCents(unitCents, 'unitCents');
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw invalid('quantity', '数量必须为非负整数');
  }
  const result = unitCents * quantity;
  return assertCents(result, field);
}

/** @param {number[]} values @returns {number} */
export function sumCents(values, field = 'amountCents') {
  if (!Array.isArray(values)) throw invalid('values', '必须为金额数组');
  let total = 0;
  for (const value of values) total = addCents(total, assertCents(value), field);
  return total;
}

/** Parse either an integer-cents field or a yuan field, never both. */
export function readMoneyInput(input, {
  centsField = 'priceCents',
  yuanField = 'price',
  required = true,
  field = yuanField,
} = {}) {
  const hasCents = input[centsField] !== undefined && input[centsField] !== null && input[centsField] !== '';
  const hasYuan = input[yuanField] !== undefined && input[yuanField] !== null && input[yuanField] !== '';
  if (hasCents && hasYuan) throw invalid(field, `不能同时提供 ${centsField} 与 ${yuanField}`);
  if (hasCents) return assertCents(input[centsField], centsField, { min: 1 });
  if (hasYuan) {
    const cents = parseYuanToCents(input[yuanField], field);
    return assertCents(cents, field, { min: 1 });
  }
  if (required) throw invalid(field, `必须提供 ${centsField} 或 ${yuanField}`);
  return null;
}

export function isPositiveCents(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export { MAX_CENTS };
