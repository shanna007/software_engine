/**
 * 投诉工单状态机与 SLA 升级判定（FR-10 / FR-12）。
 *
 *   open ──▶ processing ──▶ resolved / rejected（终态）
 *     │           │
 *     └───────────┴──(超过处理时限，系统自动)──▶ escalated ──▶ processing / resolved / rejected
 *
 * 升级判定是纯函数：db/定时任务在事务内对 active 且超时且未升级的工单调用 shouldEscalateComplaint，
 * 命中后写入 status='escalated'、escalated_at=now，并追加 complaint.escalated 审计与结构化日志。
 */
import { COMPLAINT, COMPLAINT_STATUS, COMPLAINT_STATUS_VALUES } from './constants.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';
import { nowIso, toEpochMs } from './time.mjs';

export const COMPLAINT_TERMINAL_STATUSES = Object.freeze([
  COMPLAINT_STATUS.RESOLVED,
  COMPLAINT_STATUS.REJECTED,
]);

export const COMPLAINT_TRANSITIONS = Object.freeze({
  [COMPLAINT_STATUS.OPEN]: Object.freeze(['processing', 'escalated', 'resolved', 'rejected']),
  [COMPLAINT_STATUS.PROCESSING]: Object.freeze(['escalated', 'resolved', 'rejected']),
  [COMPLAINT_STATUS.ESCALATED]: Object.freeze(['processing', 'resolved', 'rejected']),
  [COMPLAINT_STATUS.RESOLVED]: Object.freeze([]),
  [COMPLAINT_STATUS.REJECTED]: Object.freeze([]),
});

export function isComplaintStatus(value) {
  return COMPLAINT_STATUS_VALUES.includes(value);
}

export function isComplaintTerminal(status) {
  return COMPLAINT_TERMINAL_STATUSES.includes(status);
}

export function canTransitionComplaint(from, to) {
  return (COMPLAINT_TRANSITIONS[from] ?? []).includes(to);
}

export function assertComplaintTransition(from, to) {
  if (!canTransitionComplaint(from, to)) {
    throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TRANSITION, `工单状态不能从 ${from} 变更为 ${to}`, {
      details: { from, to, allowed: [...(COMPLAINT_TRANSITIONS[from] ?? [])] },
    });
  }
  return to;
}

/** 计算 SLA 到期时间：createdAt + slaMs，返回 ISO-8601 UTC 字符串。 */
export function computeSlaDueAt(createdAt, slaMs) {
  const start = typeof createdAt === 'number' ? createdAt : toEpochMs(createdAt);
  if (!Number.isFinite(start)) throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'createdAt 不是合法时间');
  const ttl = Number.isFinite(slaMs) && slaMs > 0 ? slaMs : COMPLAINT.DEFAULT_SLA_HOURS * 3_600_000;
  return new Date(start + ttl).toISOString();
}

/** 工单是否已超过处理时限（只看 slaDueAt，不区分状态）。 */
export function isComplaintOverdue(row, now = Date.now()) {
  if (!row || typeof row !== 'object') return false;
  const dueMs = toEpochMs(row.slaDueAt ?? row.sla_due_at);
  if (!Number.isFinite(dueMs)) return false;
  const nowMs = typeof now === 'number' ? now : toEpochMs(now);
  return dueMs <= nowMs;
}

/** 是否需要自动升级：状态为 open/processing、尚未升级、且已超过 SLA。 */
export function shouldEscalateComplaint(row, now = Date.now()) {
  if (!row || typeof row !== 'object') return false;
  if (row.status !== COMPLAINT_STATUS.OPEN && row.status !== COMPLAINT_STATUS.PROCESSING) return false;
  if (row.escalatedAt ?? row.escalated_at) return false;
  return isComplaintOverdue(row, now);
}

/** 生成升级补丁（不修改入参）；不需要升级时返回 null。 */
export function buildEscalationPatch(row, now = Date.now()) {
  if (!shouldEscalateComplaint(row, now)) return null;
  return {
    status: COMPLAINT_STATUS.ESCALATED,
    escalatedAt: nowIso(now),
    assignedRole: 'admin',
  };
}
