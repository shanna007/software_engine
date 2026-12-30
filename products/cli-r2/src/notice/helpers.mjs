/**
 * P2.T7 领域服务内部共用的小型解析/校验助手。
 */
import {
  AppError,
  ERROR_CODES,
  invalid,
  parseInteger,
  parseMessageInput,
} from '../shared/index.mjs';

export function iso(now) {
  return new Date(now).toISOString();
}

/** 解析分页 limit：缺省用 fallback，超出上限抛 400 VALIDATION_ERROR。 */
export function parseLimit(value, fallback, max) {
  if (value === undefined || value === null || value === '') return fallback;
  return parseInteger(value, 'limit', { min: 1, max });
}

/** 解析可选的整数 id/游标：空值返回 null，否则校验 >= min。 */
export function parseOptionalCursor(value, field, min) {
  if (value === undefined || value === null || value === '') return null;
  return parseInteger(value, field, { min });
}

/**
 * 校验消息请求体：空白消息使用专用 400 MESSAGE_EMPTY，其余交由共享
 * parseMessageInput（1..1000 字符、自动 trim）。
 */
export function parseMessageBody(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('input', '消息请求体必须为对象');
  }
  if (typeof input.body === 'string' && input.body.trim().length === 0) {
    throw new AppError(ERROR_CODES.MESSAGE_EMPTY, {
      message: '消息内容不能为空',
      details: { field: 'body' },
    });
  }
  return parseMessageInput(input);
}
