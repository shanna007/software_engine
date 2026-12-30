/**
 * 金额工具（NFR-02）：所有金额都是「整数分」，运算全程不出现浮点数。
 * 元 → 分 使用字符串解析；分 → 元 使用字符串拼接；比例计算使用 BigInt 后再落回安全整数。
 */
import { AppError, ERROR_CODES } from './errors.mjs';

/** 单笔金额上限：¥999,999,999.99（99_999_999_999 分），远小于 Number.MAX_SAFE_INTEGER。 */
export const MAX_AMOUNT_CENTS = 99_999_999_999;

/** 退款规则（FR-07）：可退金额 = 订单金额 × 费率（按分向下取整） - 已退金额，且不超过订单剩余金额。 */
export const REFUND_POLICY = Object.freeze({
  UNSHIPPED_RATE_BPS: 10000, // 未发货：全额可退
  SHIPPED_RATE_BPS: 9000, // 已发货/已交付：扣除 10% 履约手续费后可退
});

const YUAN_PATTERN = /^(?:¥|￥)?(\d{1,9})(?:\.(\d{1,2}))?$/;

/** 是否为合法的非负整数分（含 0，不超过 MAX_AMOUNT_CENTS）。 */
export function isCents(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_AMOUNT_CENTS;
}

/** 校验并返回整数分；不合法时抛出 MONEY_INVALID_AMOUNT。 */
export function assertCents(value, field = 'amountCents') {
  if (!isCents(value)) {
    throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, `${field} 必须为 0 ~ ${MAX_AMOUNT_CENTS} 的整数分`, {
      details: { field, value },
    });
  }
  return value;
}

export function assertPositiveCents(value, field = 'amountCents') {
  assertCents(value, field);
  if (value < 1) {
    throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, `${field} 必须大于 0 分`, { details: { field, value } });
  }
  return value;
}

/**
 * 元 → 分。接受字符串（如 "19.90"、"¥19.9"）或整数/有限数字（按其十进制字面量解析）。
 * 拒绝负数、超过 2 位小数、科学计数法、千分位逗号与空值，绝不进行浮点乘法。
 */
export function parseYuanToCents(input, field = 'amount') {
  let text;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, `${field} 不是合法金额`, { details: { field } });
    }
    text = String(input);
  } else if (typeof input === 'string') {
    text = input.trim();
  } else {
    throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, `${field} 必须为元金额字符串或数字`, { details: { field } });
  }
  const match = YUAN_PATTERN.exec(text);
  if (!match) {
    throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, `${field} 必须为非负金额，最多两位小数（如 "19.90"）`, {
      details: { field },
    });
  }
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  if (cents > BigInt(MAX_AMOUNT_CENTS)) {
    throw new AppError(ERROR_CODES.MONEY_OVERFLOW, `${field} 超出允许的最大金额`, { details: { field } });
  }
  return Number(cents);
}

/** 分 → 元字符串（不带符号），如 1990 → "19.90"。 */
export function centsToYuan(cents) {
  assertCents(cents, 'cents');
  const yuan = Math.trunc(cents / 100);
  const fraction = String(cents % 100).padStart(2, '0');
  return `${yuan}.${fraction}`;
}

/** 分 → 展示用人民币字符串，如 1990 → "¥19.90"。 */
export function formatYuan(cents) {
  return `¥${centsToYuan(cents)}`;
}

/** 整数分加法；任意一步越界（负数/溢出/非整数）立即抛错。 */
export function addCents(...values) {
  let total = 0n;
  for (const value of values.flat()) {
    assertCents(value, 'amountCents');
    total += BigInt(value);
  }
  if (total > BigInt(MAX_AMOUNT_CENTS)) {
    throw new AppError(ERROR_CODES.MONEY_OVERFLOW, '金额累加超出允许范围', { details: { maxCents: MAX_AMOUNT_CENTS } });
  }
  return Number(total);
}

/** a - b，结果不得为负（否则抛 MONEY_INVALID_AMOUNT）。 */
export function subCents(minuend, subtrahend) {
  assertCents(minuend, 'minuend');
  assertCents(subtrahend, 'subtrahend');
  const diff = BigInt(minuend) - BigInt(subtrahend);
  if (diff < 0n) {
    throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, '金额相减结果不能为负', { details: { minuend, subtrahend } });
  }
  return Number(diff);
}

/** 单价（分）× 正整数数量。 */
export function mulCents(cents, quantity) {
  assertCents(cents, 'unitPriceCents');
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
    throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, '数量必须为非负整数', { details: { quantity } });
  }
  const product = BigInt(cents) * BigInt(quantity);
  if (product > BigInt(MAX_AMOUNT_CENTS)) {
    throw new AppError(ERROR_CODES.MONEY_OVERFLOW, '金额乘积超出允许范围', { details: { cents, quantity } });
  }
  return Number(product);
}

export function sumCents(values) {
  return addCents(...Array.from(values ?? []));
}

/** 按基点（1 bps = 0.01%）计算金额，向下取整到分，全程 BigInt。 */
export function applyRateBps(amountCents, rateBps) {
  assertCents(amountCents, 'amountCents');
  if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10000) {
    throw new AppError(ERROR_CODES.MONEY_INVALID_AMOUNT, 'rateBps 必须为 0-10000 的整数', { details: { rateBps } });
  }
  return Number((BigInt(amountCents) * BigInt(rateBps)) / 10000n);
}

/**
 * 退款试算（FR-07）：按订单金额与「是否已发货/已交付」计算可退金额。
 *  - shipped=false：可退 = 订单金额 - 已退金额；
 *  - shipped=true ：可退 = floor(订单金额 × 90%) - 已退金额（扣除 10% 履约手续费），下限 0，且不超过订单剩余金额。
 * @param {{ orderAmountCents: number, shipped?: boolean, alreadyRefundedCents?: number }} input
 * @returns {{ orderAmountCents: number, shipped: boolean, rateBps: number, feeCents: number, alreadyRefundedCents: number, refundableCents: number }}
 */
export function quoteRefund({ orderAmountCents, shipped = false, alreadyRefundedCents = 0 } = {}) {
  assertCents(orderAmountCents, 'orderAmountCents');
  assertCents(alreadyRefundedCents, 'alreadyRefundedCents');
  const rateBps = shipped ? REFUND_POLICY.SHIPPED_RATE_BPS : REFUND_POLICY.UNSHIPPED_RATE_BPS;
  const grossRefundableCents = applyRateBps(orderAmountCents, rateBps);
  const remainingOrderCents = orderAmountCents - alreadyRefundedCents;
  const refundableCents = Math.min(Math.max(grossRefundableCents - alreadyRefundedCents, 0), Math.max(remainingOrderCents, 0));
  const feeCents = shipped ? Math.max(orderAmountCents - grossRefundableCents, 0) : 0;
  return Object.freeze({
    orderAmountCents,
    shipped: Boolean(shipped),
    rateBps,
    feeCents,
    alreadyRefundedCents,
    refundableCents,
  });
}
