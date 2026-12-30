/**
 * FR-11 运营后台商品审核与违规下架领域服务。
 *
 * 约定：
 *  - 每次审核/下架都在同一个 SQLite 写事务中完成状态迁移与审计写入；
 *  - 审核（approve）无需原因，驳回（reject）与下架（off_shelf）必须填写原因；
 *  - 审计行记录操作人 id/role、操作原因、requestId 以及前后状态快照；
 *  - 任何状态变更都通过本服务执行，不直接改写 products.status。
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  PRODUCT_STATUS,
  PRODUCT_STATUS_VALUES,
  appendAuditLog,
  invalid,
  optionalString,
  parseEnum,
  parseId,
  parseInteger,
  publicProduct,
  withWriteTransaction,
} from '../shared/index.mjs';

/** 审核动作 -> 目标状态。 */
export const MODERATION_TARGET_STATUS = Object.freeze({
  approve: PRODUCT_STATUS.PUBLISHED,
  reject: PRODUCT_STATUS.REJECTED,
  off_shelf: PRODUCT_STATUS.OFF_SHELF,
});

/** 每个动作允许的起始状态（其余状态返回 PRODUCT_INVALID_STATUS）。 */
export const MODERATION_ALLOWED_FROM = Object.freeze({
  approve: Object.freeze([PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.PENDING_REVIEW, PRODUCT_STATUS.REJECTED, PRODUCT_STATUS.OFF_SHELF]),
  reject: Object.freeze([PRODUCT_STATUS.PENDING_REVIEW, PRODUCT_STATUS.REJECTED]),
  off_shelf: Object.freeze([PRODUCT_STATUS.PUBLISHED]),
});

/** 动作 -> 审计 action 常量。 */
export const MODERATION_AUDIT_ACTION = Object.freeze({
  approve: AUDIT_ACTIONS.PRODUCT_APPROVE,
  reject: AUDIT_ACTIONS.PRODUCT_REJECT,
  off_shelf: AUDIT_ACTIONS.PRODUCT_OFF_SHELF,
});

const DEFAULT_LIST_LIMIT = 300;
const MAX_LIST_LIMIT = 500;

/** 仅运营管理员可执行审核动作；失败抛出 FORBIDDEN（由 HTTP 层记录 403 审计）。 */
export function requireModerationAdmin(admin) {
  if (!admin || typeof admin !== 'object' || admin.role !== 'admin') {
    throw new AppError(ERROR_CODES.FORBIDDEN, {
      message: '仅运营管理员可审核或下架商品',
      details: { requiredRoles: ['admin'] },
    });
  }
  const id = Number(admin.id);
  if (!Number.isSafeInteger(id) || id < 1) throw invalid('admin.id', '管理员账号无效');
  return { id, role: 'admin' };
}

export function normalizeModerationAction(action) {
  const normalized = String(action ?? '').trim().toLowerCase().replace(/-/g, '_');
  if (!Object.hasOwn(MODERATION_ALLOWED_FROM, normalized)) {
    throw invalid('action', '必须为 approve / reject / off_shelf');
  }
  return normalized;
}

/** 读取商品与图片/卖家信息并序列化为对外安全结构。 */
export function serializeAdminProduct(db, row) {
  if (!row) return null;
  const images = db.prepare(
    'SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_order, id',
  ).all(row.id);
  const seller = db.prepare(
    'SELECT id, name, role, student_id_masked, phone_masked, department, campus, credit_score, status, created_at FROM users WHERE id = ?',
  ).get(row.seller_id);
  return publicProduct(row, { images, seller: seller ?? null });
}

/**
 * 运营后台商品列表，按状态筛选（SQLite 查询），默认返回最近 300 条。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ status?: string, limit?: number|string }} [filters]
 */
export function adminListProducts(db, { status, limit } = {}) {
  const max = parseInteger(limit ?? DEFAULT_LIST_LIMIT, 'limit', { min: 1, max: MAX_LIST_LIMIT });
  let rows;
  if (status === undefined || status === null || status === '') {
    rows = db.prepare(
      'SELECT * FROM products ORDER BY created_at DESC, id DESC LIMIT ?',
    ).all(max);
  } else {
    const wanted = parseEnum(status, 'status', PRODUCT_STATUS_VALUES);
    rows = db.prepare(
      'SELECT * FROM products WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    ).all(wanted, max);
  }
  return rows.map((row) => serializeAdminProduct(db, row));
}

/**
 * 审核 / 驳回 / 下架商品。状态迁移 + 审计写入在同一个写事务内提交。
 * @returns {ReturnType<typeof serializeAdminProduct>} 更新后的商品
 */
export function moderateProduct(db, {
  admin,
  productId,
  action,
  input = {},
  requestId = null,
  ip = null,
  now = new Date(),
} = {}) {
  const actor = requireModerationAdmin(admin);
  const normalized = normalizeModerationAction(action);
  const id = parseId(productId, 'id');
  const body = input && typeof input === 'object' ? input : {};
  const reason = optionalString(body.reason, 'reason', { max: 300 });
  if (normalized !== 'approve' && !reason) {
    throw invalid('reason', '驳回或下架必须填写原因');
  }
  const timestamp = new Date(now).toISOString();
  const targetStatus = MODERATION_TARGET_STATUS[normalized];

  return withWriteTransaction(db, () => {
    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!row) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: id } });
    if (!MODERATION_ALLOWED_FROM[normalized].includes(row.status)) {
      throw new AppError(ERROR_CODES.PRODUCT_INVALID_STATUS, {
        message: `商品状态 ${row.status} 不允许执行 ${normalized}`,
        details: { from: row.status, action: normalized },
      });
    }

    if (normalized === 'approve') {
      db.prepare(`
        UPDATE products
        SET status = 'published', published_at = ?, reject_reason = NULL, off_shelf_reason = NULL,
            reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(timestamp, actor.id, timestamp, timestamp, id);
    } else if (normalized === 'reject') {
      db.prepare(`
        UPDATE products
        SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(reason, actor.id, timestamp, timestamp, id);
    } else {
      db.prepare(`
        UPDATE products
        SET status = 'off_shelf', off_shelf_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?
      `).run(reason, actor.id, timestamp, timestamp, id);
    }

    appendAuditLog(db, {
      actorId: actor.id,
      actorRole: actor.role,
      action: MODERATION_AUDIT_ACTION[normalized],
      objectType: 'product',
      objectId: id,
      before: { status: row.status, title: row.title },
      after: { status: targetStatus, title: row.title },
      reason: reason ?? null,
      requestId,
      ip,
      now,
    });

    return serializeAdminProduct(db, db.prepare('SELECT * FROM products WHERE id = ?').get(id));
  });
}

/** 各审核状态的商品数量（运营后台概览，SQLite 聚合）。 */
export function getModerationSummary(db) {
  const rows = db.prepare(
    'SELECT status, COUNT(*) AS count FROM products GROUP BY status',
  ).all();
  const counts = Object.fromEntries(PRODUCT_STATUS_VALUES.map((status) => [status, 0]));
  for (const row of rows) counts[row.status] = Number(row.count);
  return {
    counts,
    pendingReview: counts[PRODUCT_STATUS.PENDING_REVIEW],
    published: counts[PRODUCT_STATUS.PUBLISHED],
    rejected: counts[PRODUCT_STATUS.REJECTED],
    offShelf: counts[PRODUCT_STATUS.OFF_SHELF],
  };
}
