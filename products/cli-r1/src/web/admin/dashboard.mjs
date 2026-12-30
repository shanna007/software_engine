/**
 * 运营看板与日报表（FR-12）：全部指标来自 SQLite 聚合查询，不使用任何硬编码样例或进程内缓存。
 *  - orderCount / gmvCents：按 paid_at 分日，订单状态 ∈ paid/pending_delivery/completed/after_sale；
 *  - activeUsers：当日创建的订单中出现的去重买家/卖家数；
 *  - resolvedComplaints / avgComplaintHandlingMs：按 resolved_at 分日，统计处理时长（毫秒）。
 */
import { AppError, ERROR_CODES, centsToYuan, parseDateOnly } from '../../shared/index.mjs';

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 30;
const PAID_STATUSES = "('paid', 'pending_delivery', 'completed', 'after_sale')";

function dayOf(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(day, offset) {
  return dayOf(new Date(Date.parse(`${day}T00:00:00.000Z`) + offset * DAY_MS));
}

/** 解析日期范围（默认最近 30 个 UTC 自然日，含首尾）：返回 { from, to, startIso, endIso, dates }。 */
export function resolveRange({ from, to, now = new Date() } = {}) {
  const today = typeof now === 'string' ? now.slice(0, 10) : dayOf(now instanceof Date ? now : new Date(now));
  const toDay = to === undefined || to === null || String(to).trim() === '' ? today : parseDateOnly(to, 'to');
  const fromDay = from === undefined || from === null || String(from).trim() === '' ? addDays(toDay, -(DEFAULT_RANGE_DAYS - 1)) : parseDateOnly(from, 'from');
  if (fromDay > toDay) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '开始日期不能晚于结束日期', { details: { field: 'range', from: fromDay, to: toDay } });
  }
  const span = Math.round((Date.parse(`${toDay}T00:00:00.000Z`) - Date.parse(`${fromDay}T00:00:00.000Z`)) / DAY_MS) + 1;
  if (span > MAX_RANGE_DAYS) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `日期范围不能超过 ${MAX_RANGE_DAYS} 天`, { details: { field: 'range', maxDays: MAX_RANGE_DAYS } });
  }
  const dates = Array.from({ length: span }, (_, index) => addDays(fromDay, index));
  return {
    from: fromDay, to: toDay, dates,
    startIso: `${fromDay}T00:00:00.000Z`, endIso: `${addDays(toDay, 1)}T00:00:00.000Z`,
  };
}

/** 计算看板：{ range: { from, to }, days: [...], totals: {...} }。 */
export function buildDashboard(db, { from, to, now } = {}) {
  const range = resolveRange({ from, to, now });
  const start = range.startIso; const end = range.endIso;

  const orderRows = db.prepare(`
    SELECT substr(paid_at, 1, 10) AS day, COUNT(*) AS orderCount, COALESCE(SUM(total_cents), 0) AS gmvCents
    FROM orders
    WHERE paid_at IS NOT NULL AND paid_at >= ? AND paid_at < ? AND status IN ${PAID_STATUSES}
    GROUP BY substr(paid_at, 1, 10)`).all(start, end);
  const userRows = db.prepare(`
    SELECT day, COUNT(*) AS activeUsers FROM (
      SELECT substr(created_at, 1, 10) AS day, buyer_id AS uid FROM orders WHERE created_at >= ? AND created_at < ?
      UNION
      SELECT substr(created_at, 1, 10) AS day, seller_id AS uid FROM orders WHERE created_at >= ? AND created_at < ?
    ) GROUP BY day`).all(start, end, start, end);
  const complaintRows = db.prepare(`
    SELECT substr(resolved_at, 1, 10) AS day, COUNT(*) AS resolvedComplaints,
           AVG(handling_duration_ms) AS avgMs
    FROM complaints
    WHERE resolved_at IS NOT NULL AND resolved_at >= ? AND resolved_at < ?
    GROUP BY substr(resolved_at, 1, 10)`).all(start, end);
  const totalsRow = db.prepare(`
    SELECT COUNT(*) AS resolvedComplaints, AVG(handling_duration_ms) AS avgMs
    FROM complaints WHERE resolved_at IS NOT NULL AND resolved_at >= ? AND resolved_at < ?`).get(start, end);

  const orderByDay = new Map(orderRows.map((row) => [row.day, row]));
  const usersByDay = new Map(userRows.map((row) => [row.day, Number(row.activeUsers)]));
  const complaintsByDay = new Map(complaintRows.map((row) => [row.day, row]));

  let orderCount = 0; let gmvCents = 0; let resolvedComplaints = 0; let peakActiveUsers = 0;
  const days = range.dates.map((date) => {
    const orders = orderByDay.get(date);
    const complaints = complaintsByDay.get(date);
    const dayOrderCount = Number(orders?.orderCount ?? 0);
    const dayGmvCents = Number(orders?.gmvCents ?? 0);
    const dayActiveUsers = usersByDay.get(date) ?? 0;
    const dayResolved = Number(complaints?.resolvedComplaints ?? 0);
    const avg = dayResolved > 0 && complaints?.avgMs !== null && complaints?.avgMs !== undefined ? Math.round(Number(complaints.avgMs)) : null;
    orderCount += dayOrderCount; gmvCents += dayGmvCents; resolvedComplaints += dayResolved;
    if (dayActiveUsers > peakActiveUsers) peakActiveUsers = dayActiveUsers;
    return {
      date, orderCount: dayOrderCount, activeUsers: dayActiveUsers, gmvCents: dayGmvCents,
      avgComplaintHandlingMs: avg, resolvedComplaints: dayResolved,
    };
  });

  const totalResolved = Number(totalsRow?.resolvedComplaints ?? 0);
  const totals = {
    orderCount, gmvCents,
    avgComplaintHandlingMs: totalResolved > 0 && totalsRow?.avgMs !== null && totalsRow?.avgMs !== undefined
      ? Math.round(Number(totalsRow.avgMs)) : null,
    resolvedComplaints, peakActiveUsers,
  };
  return { range: { from: range.from, to: range.to }, days, totals };
}

export const CSV_HEADER = 'date,orderCount,activeUsers,gmvCents,gmvYuan,resolvedComplaints,avgComplaintHandlingMs';

/** 把看板渲染为 CSV 文本（表头固定，行尾 `\n`）。 */
export function renderDailyCsv(dashboard) {
  const lines = [CSV_HEADER];
  for (const day of dashboard.days) {
    lines.push([
      day.date, day.orderCount, day.activeUsers, day.gmvCents, centsToYuan(day.gmvCents),
      day.resolvedComplaints, day.avgComplaintHandlingMs === null ? '' : day.avgComplaintHandlingMs,
    ].join(','));
  }
  return `${lines.join('\n')}\n`;
}
