/**
 * FR-10 complaint ticket service.
 *
 * A buyer (any authenticated user) may open a ticket against a product or a
 * seller. New tickets are `open` with a 24h SLA deadline. A sweep escalates
 * overdue `open`/`processing` tickets to `escalated` for operations admins and
 * records a complaint_event plus an append-only audit row. Sweeps are
 * idempotent and run at startup, on a timer, and before the admin queue list.
 */
import { randomBytes } from 'node:crypto';
import {
  AUDIT_ACTIONS,
  AppError,
  COMPLAINT_STATUS,
  COMPLAINT_STATUS_VALUES,
  ERROR_CODES,
  ROLES,
  appendAuditLog,
  assertAuthenticated,
  invalid,
  optionalString,
  parseComplaintInput,
  parseEnum,
  parseId,
  parseInteger,
  publicComplaint,
  requireString,
  withWriteTransaction,
} from '../shared/index.mjs';
import {
  ACTIVE_COMPLAINT_STATUSES,
  COMPLAINT_RESOLUTION_TARGETS,
  OPEN_COMPLAINT_STATUSES,
  complaintSlaDueAt,
} from './policy.mjs';
import {
  insertComplaintEventRow,
  insertComplaintRow,
  markComplaintEscalated,
  selectComplaintById,
  selectComplaintEvents,
  selectComplaintRows,
  selectComplaintStatusCounts,
  selectOverdueComplaints,
  selectOverdueCount,
  selectProductSeller,
  updateComplaintResolution,
} from './complaint-repository.mjs';

function isoNow(now) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) throw new TypeError('invalid complaint timestamp');
  return date.toISOString();
}

/** CMP + UTC yyyymmddhhmmss + 8 random hex chars, e.g. CMP20260301080000A1B2C3D4. */
export function generateComplaintNo(now = new Date()) {
  const stamp = isoNow(now).replace(/[-:TZ.]/g, '').slice(0, 14);
  return `CMP${stamp}${randomBytes(4).toString('hex').toUpperCase()}`;
}

export function createComplaint(db, {
  user, input, requestId = null, ip = null, now = new Date(),
} = {}) {
  assertAuthenticated(user);
  const parsed = parseComplaintInput(input ?? {});
  const timestamp = isoNow(now);
  const complaintNo = generateComplaintNo(now);
  const dueAt = complaintSlaDueAt(now);
  return withWriteTransaction(db, () => {
    // Product complaints always derive the seller from the product row itself
    // so a stray sellerId in the same request cannot mislabel the ticket.
    let sellerId = parsed.targetType === 'seller' ? parsed.sellerId : null;
    if (parsed.targetType === 'product') {
      const product = selectProductSeller(db, parsed.productId);
      if (!product) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, { details: { productId: parsed.productId } });
      sellerId = Number(product.seller_id);
    }
    if (sellerId === null) throw invalid('sellerId', '投诉卖家时必须能确定卖家');
    const complaintId = insertComplaintRow(db, {
      complaintNo,
      complainantId: Number(user.id),
      targetType: parsed.targetType,
      productId: parsed.productId,
      sellerId,
      orderId: parsed.orderId,
      subject: parsed.subject,
      description: parsed.description,
      priority: 'normal',
      dueAt,
      createdAt: timestamp,
    });
    insertComplaintEventRow(db, {
      complaintId, actorId: Number(user.id), type: 'created', note: parsed.subject, createdAt: timestamp,
    });
    appendAuditLog(db, {
      actorId: Number(user.id),
      actorRole: user.role,
      action: AUDIT_ACTIONS.COMPLAINT_CREATE,
      objectType: 'complaint',
      objectId: complaintId,
      orderNo: null,
      after: { complaintNo, status: COMPLAINT_STATUS.OPEN, dueAt, targetType: parsed.targetType },
      requestId,
      ip,
      now,
    });
    return publicComplaint(selectComplaintById(db, complaintId));
  });
}

/** List the caller's tickets, or every ticket when `all` is passed by an admin. */
export function listComplaints(db, {
  user, all = false, status = undefined, limit = 200, sweep = false, now = new Date(),
} = {}) {
  assertAuthenticated(user);
  if (sweep) sweepOverdueComplaints(db, { now });
  const statusFilter = status === undefined || status === null || status === ''
    ? null
    : parseEnum(status, 'status', COMPLAINT_STATUS_VALUES);
  const includeAll = Boolean(all) && user.role === ROLES.ADMIN;
  const rows = selectComplaintRows(db, {
    complainantId: includeAll ? null : parseId(user.id, 'userId'),
    status: statusFilter,
    limit: parseInteger(limit, 'limit', { min: 1, max: 500 }),
  });
  return rows.map(publicComplaint);
}

function publicComplaintEvent(row) {
  return {
    id: Number(row.id),
    complaintId: Number(row.complaint_id),
    actorId: row.actor_id === null ? null : Number(row.actor_id),
    type: row.type,
    note: row.note,
    createdAt: row.created_at,
  };
}

/** Ticket + event trail; readable by its complainant and by operations admins. */
export function getComplaintDetail(db, { user, id } = {}) {
  assertAuthenticated(user);
  const complaintId = Number(id);
  if (!Number.isSafeInteger(complaintId) || complaintId < 1) {
    throw new AppError(ERROR_CODES.COMPLAINT_NOT_FOUND, { details: { complaintId: id ?? null } });
  }
  const row = selectComplaintById(db, complaintId);
  if (!row) throw new AppError(ERROR_CODES.COMPLAINT_NOT_FOUND, { details: { complaintId } });
  const isOwner = Number(row.complainant_id) === Number(user.id);
  if (!isOwner && user.role !== ROLES.ADMIN) {
    throw new AppError(ERROR_CODES.FORBIDDEN, {
      message: '只能查看自己发起的投诉工单',
      details: { requiredRoles: ['admin', 'complainant'], actualRole: user.role },
    });
  }
  return {
    complaint: publicComplaint(row),
    events: selectComplaintEvents(db, complaintId).map(publicComplaintEvent),
  };
}

/**
 * Escalate overdue open/processing tickets. The conditional UPDATE plus
 * status filter makes repeated/concurrent sweeps idempotent: an already
 * escalated ticket never produces a second escalation event or audit row.
 */
export function sweepOverdueComplaints(db, { now = new Date(), requestId = null } = {}) {
  const timestamp = isoNow(now);
  return withWriteTransaction(db, () => {
    const rows = selectOverdueComplaints(db, OPEN_COMPLAINT_STATUSES, timestamp);
    let escalated = 0;
    for (const row of rows) {
      const changed = markComplaintEscalated(db, { id: row.id, escalatedAt: timestamp });
      if (changed !== 1) continue;
      insertComplaintEventRow(db, {
        complaintId: row.id, actorId: null, type: 'escalated', note: '超过 24 小时处理时限自动升级', createdAt: timestamp,
      });
      appendAuditLog(db, {
        actorId: null,
        actorRole: 'system',
        action: AUDIT_ACTIONS.COMPLAINT_ESCALATE,
        objectType: 'complaint',
        objectId: row.id,
        before: { status: row.status },
        after: { status: COMPLAINT_STATUS.ESCALATED, escalatedAt: timestamp },
        requestId,
        now,
      });
      escalated += 1;
    }
    return escalated;
  });
}

/** Operations admin resolves / rejects / closes an active ticket. */
export function resolveComplaint(db, {
  admin, id, input, requestId = null, ip = null, now = new Date(),
} = {}) {
  assertAuthenticated(admin);
  if (admin.role !== ROLES.ADMIN) {
    throw new AppError(ERROR_CODES.FORBIDDEN, { message: '仅运营管理员可处理投诉工单', details: { requiredRoles: [ROLES.ADMIN], actualRole: admin.role } });
  }
  const complaintId = Number(id);
  if (!Number.isSafeInteger(complaintId) || complaintId < 1) {
    throw new AppError(ERROR_CODES.COMPLAINT_NOT_FOUND, { details: { complaintId: id ?? null } });
  }
  const action = requireString(input?.action, 'action', { min: 1, max: 20 });
  const nextStatus = COMPLAINT_RESOLUTION_TARGETS[action];
  if (!nextStatus) throw invalid('action', '必须为 resolve / reject / close');
  const resolution = optionalString(input?.resolution ?? input?.note, 'resolution', { max: 500 });
  const timestamp = isoNow(now);
  return withWriteTransaction(db, () => {
    const row = selectComplaintById(db, complaintId);
    if (!row) throw new AppError(ERROR_CODES.COMPLAINT_NOT_FOUND, { details: { complaintId } });
    if (!ACTIVE_COMPLAINT_STATUSES.includes(row.status)) {
      throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TRANSITION, {
        message: `投诉工单状态 ${row.status} 不允许该操作`,
        details: { from: row.status, action },
      });
    }
    updateComplaintResolution(db, {
      id: row.id, status: nextStatus, resolution, resolvedAt: timestamp,
    });
    insertComplaintEventRow(db, {
      complaintId: row.id, actorId: Number(admin.id), type: nextStatus, note: resolution, createdAt: timestamp,
    });
    appendAuditLog(db, {
      actorId: Number(admin.id),
      actorRole: admin.role,
      action: AUDIT_ACTIONS.COMPLAINT_RESOLVE,
      objectType: 'complaint',
      objectId: row.id,
      before: { status: row.status },
      after: { status: nextStatus, resolution },
      reason: resolution,
      requestId,
      ip,
      now,
    });
    return publicComplaint(selectComplaintById(db, row.id));
  });
}

/** Queue summary for the operations complaint desk. */
export function getComplaintStats(db, { now = new Date() } = {}) {
  const counts = selectComplaintStatusCounts(db);
  const byStatus = Object.fromEntries(COMPLAINT_STATUS_VALUES.map((status) => [status, counts[status] ?? 0]));
  const total = Object.values(byStatus).reduce((sum, value) => sum + value, 0);
  return {
    total,
    byStatus,
    open: byStatus.open,
    processing: byStatus.processing,
    escalated: byStatus.escalated,
    resolved: byStatus.resolved,
    rejected: byStatus.rejected,
    closed: byStatus.closed,
    overdueOpen: selectOverdueCount(db, OPEN_COMPLAINT_STATUSES, isoNow(now)),
  };
}

/**
 * Background SLA watcher. Runs one sweep immediately (startup recovery) and
 * then every `intervalMs`. The timer is unref'd so it never keeps a CLI alive.
 * @returns {{ initialEscalated: number, intervalMs: number, sweepNow: () => number, stop: () => void }}
 */
export function startComplaintSlaWatcher(db, {
  intervalMs = 60_000, now = () => new Date(), onEscalated = null, onError = null,
} = {}) {
  if (!Number.isFinite(intervalMs) || intervalMs < 1000) throw new TypeError('intervalMs must be >= 1000');
  let stopped = false;
  const sweepNow = () => {
    if (stopped) return 0;
    try {
      const count = sweepOverdueComplaints(db, { now: now() });
      if (count > 0 && typeof onEscalated === 'function') onEscalated(count);
      return count;
    } catch (error) {
      if (typeof onError === 'function') onError(error);
      return 0;
    }
  };
  const initialEscalated = sweepNow();
  const timer = setInterval(sweepNow, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    initialEscalated,
    intervalMs,
    sweepNow,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
