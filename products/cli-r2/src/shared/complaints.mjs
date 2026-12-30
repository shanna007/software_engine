/**
 * Complaint SLA helpers (FR-10). New tickets get due_at = now + COMPLAINT_SLA_MS.
 * A ticket in open/processing whose due_at <= now must be escalated to
 * `escalated`, stamped with escalated_at, logged in complaint_events + audit_logs
 * and surfaced to operations admins. Services should call the escalation sweep
 * at startup, on a timer and before listing admin tickets.
 */
import { COMPLAINT_STATUS, TTL } from './constants.mjs';

export const OPEN_COMPLAINT_STATUSES = Object.freeze([COMPLAINT_STATUS.OPEN, COMPLAINT_STATUS.PROCESSING]);

export function complaintDueAt(now = Date.now(), slaMs = TTL.COMPLAINT_SLA_MS) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(ms) || !Number.isFinite(slaMs) || slaMs <= 0) throw new TypeError('invalid complaint SLA input');
  return new Date(ms + slaMs).toISOString();
}

/** @param {{ status?: string, statusLabel?: string, due_at?: string, dueAt?: string }} complaint */
export function isComplaintOverdue(complaint, now = Date.now()) {
  if (!complaint) return false;
  const status = complaint.status;
  if (!OPEN_COMPLAINT_STATUSES.includes(status)) return false;
  const dueAt = complaint.due_at ?? complaint.dueAt;
  const dueMs = Date.parse(dueAt ?? '');
  if (!Number.isFinite(dueMs)) return false;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  return dueMs <= nowMs;
}
