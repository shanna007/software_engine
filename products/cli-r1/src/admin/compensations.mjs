/**
 * 运营补偿队列（FR-07）：查看沙箱退款失败后入队的补偿任务，并由管理员在
 * SQLite 写事务中重试（数据层 retryCompensation 保证幂等与状态迁移）。
 */
import { AppError, ERROR_CODES } from '../shared/index.mjs';
import { listCompensations, retryCompensation } from '../data/refunds.mjs';

function assertAdminActor(actor, permission) {
  if (!actor || !actor.id || (actor.role ?? 'admin') !== 'admin') {
    throw new AppError(ERROR_CODES.FORBIDDEN, '仅运营管理员可管理补偿队列', {
      details: { permission },
    });
  }
  return { id: actor.id, role: actor.role ?? 'admin' };
}

/** 列出补偿任务（可按 status 过滤，如 queued / resolved；传入 actor 时二次校验管理员角色）。 */
export function listCompensationsForAdmin(db, { status, actor } = {}) {
  if (actor !== undefined) assertAdminActor(actor, 'compensation:manage');
  const text = status === undefined || status === null ? '' : String(status).trim();
  return listCompensations(db, { status: text === '' ? undefined : text });
}

/**
 * 管理员重试 queued 补偿；非 queued 由领域层返回
 * COMPENSATION_NOT_RETRYABLE 409。
 */
export function retryCompensationForAdmin(db, input = {}) {
  const actor = assertAdminActor(input.actor, 'compensation:manage');
  return retryCompensation(db, {
    compensationId: input.compensationId,
    adminId: actor.id,
    ip: input.ip ?? null,
    now: input.now,
  });
}

export const compensations = Object.freeze({
  listCompensationsForAdmin,
  retryCompensationForAdmin,
});

export default compensations;
