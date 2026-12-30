/**
 * 运营商品治理服务（FR-11）：审核待发布商品、下架违规商品。
 * 所有状态变更统一委托领域服务 reviewProduct（SQLite BEGIN IMMEDIATE 写事务 +
 * product.approved/rejected/delisted 审计），本模块只做运营侧入参规整与动作白名单，
 * 不在应用层改写商品状态字段。
 */
import {
  AppError, ERROR_CODES, LOG_EVENTS,
} from '../shared/index.mjs';
import { reviewProduct } from '../data/products.mjs';

/** 运营可执行的动作 → 审计/日志事件名。 */
export const MODERATION_ACTIONS = Object.freeze({
  approve: LOG_EVENTS.PRODUCT_APPROVED,
  reject: LOG_EVENTS.PRODUCT_REJECTED,
  delist: LOG_EVENTS.PRODUCT_DELISTED,
});

/** 必须填写操作原因的动作（驳回/下架）。 */
export const REASON_REQUIRED_ACTIONS = Object.freeze(['reject', 'delist']);

export function isModerationAction(action) {
  return typeof action === 'string' && Object.prototype.hasOwnProperty.call(MODERATION_ACTIONS, action);
}

function normalizeReason(reason) {
  if (reason === null || reason === undefined) return null;
  const text = String(reason).trim();
  return text === '' ? null : text;
}

/**
 * 执行一次运营审核/下架。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ productId: string, action: string, adminId: string, role?: string,
 *           actor?: { role?: string }, reason?: string | null,
 *           ip?: string | null, now?: string }} input
 * @returns {{ product: object, from: string, to: string, action: string,
 *             auditAction: string, logEvent: string }}
 */
export function moderateProduct(db, input = {}) {
  const action = String(input.action ?? '');
  if (!isModerationAction(action)) {
    throw new AppError(ERROR_CODES.NOT_FOUND, '资源不存在', { details: { action } });
  }
  const role = input.role ?? input.actor?.role;
  if (!input.adminId || (role !== undefined && role !== null && role !== 'admin')) {
    throw new AppError(ERROR_CODES.FORBIDDEN, '仅运营管理员可执行审核操作', {
      details: { permission: action === 'delist' ? 'product:delist' : 'product:review' },
    });
  }
  const reason = normalizeReason(input.reason);
  if (REASON_REQUIRED_ACTIONS.includes(action) && reason === null) {
    throw new AppError(ERROR_CODES.ADMIN_REASON_REQUIRED, '必须填写操作原因', {
      details: { field: 'reason' },
    });
  }
  const result = reviewProduct(db, {
    productId: input.productId,
    action,
    adminId: input.adminId,
    reason,
    ip: input.ip ?? null,
    now: input.now,
  });
  return { ...result, logEvent: MODERATION_ACTIONS[action] };
}

/** 审核通过（可附带原因）。 */
export function approveProduct(db, input = {}) {
  return moderateProduct(db, { ...input, action: 'approve' });
}

/** 驳回待审核商品（原因必填）。 */
export function rejectProduct(db, input = {}) {
  return moderateProduct(db, { ...input, action: 'reject' });
}

/** 下架在售违规商品（原因必填）。 */
export function delistProduct(db, input = {}) {
  return moderateProduct(db, { ...input, action: 'delist' });
}

export const moderation = Object.freeze({
  MODERATION_ACTIONS,
  REASON_REQUIRED_ACTIONS,
  isModerationAction,
  moderateProduct,
  approveProduct,
  rejectProduct,
  delistProduct,
});

export default moderation;
