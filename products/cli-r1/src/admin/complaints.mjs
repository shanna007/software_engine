/**
 * 运营投诉处理（FR-10 / FR-12）：管理员查看投诉队列并录入处理结果。
 * 列表前先惰性扫描并升级超时未处理工单；处理动作委托领域服务 resolveComplaint
 *（SQLite 写事务 + complaint.resolved 审计 + handling_duration_ms 记录）。
 */
import {
  AppError, ERROR_CODES,
} from '../shared/index.mjs';
import {
  escalateOverdueComplaints, listAll, resolveComplaint,
} from '../data/complaints.mjs';

function assertAdminActor(actor, permission) {
  if (!actor || !actor.id || (actor.role ?? 'admin') !== 'admin') {
    throw new AppError(ERROR_CODES.FORBIDDEN, '仅运营管理员可访问运营后台', {
      details: { permission },
    });
  }
  return { id: actor.id, role: actor.role ?? 'admin' };
}

function normalizeStatus(status) {
  if (status === undefined || status === null) return undefined;
  const text = String(status).trim();
  return text === '' ? undefined : text;
}

/** 管理员投诉列表：先升级超时工单，再按可选状态过滤（传入 actor 时二次校验管理员角色）。 */
export function listComplaintsForAdmin(db, { status, ip = null, now, actor } = {}) {
  if (actor !== undefined) assertAdminActor(actor, 'complaint:manage');
  const escalated = escalateOverdueComplaints(db, { ip, now });
  const complaints = listAll(db, { status: normalizeStatus(status) });
  return { complaints, escalated };
}

/**
 * 管理员处理投诉：必须填写处理结果（缺失由领域服务抛出
 * COMPLAINT_RESOLUTION_REQUIRED 400）。
 */
export function handleComplaint(db, input = {}) {
  const actor = assertAdminActor(input.actor, 'complaint:manage');
  const actorRole = actor.role;
  return resolveComplaint(db, {
    complaintId: input.complaintId,
    adminId: actor.id,
    actorRole,
    resolution: input.resolution,
    status: input.status,
    reason: input.reason,
    ip: input.ip ?? null,
    now: input.now,
  });
}

export const complaints = Object.freeze({
  listComplaintsForAdmin,
  handleComplaint,
});

export default complaints;
