/**
 * Operations dashboard aggregation contract (FR-12). Every metric is computed
 * by SQLite aggregate queries over orders / sessions / complaints; only sparse
 * day buckets are zero-filled here for display. Definitions:
 *  - orderCount: orders with paid_at in the day (paid, awaiting, completed, after-sale, refunded)
 *  - gmvCents: SUM(total_amount_cents - refunded_amount_cents) of those orders (net GMV)
 *  - activeUsers: distinct users who created/refreshed a session, last seen, or placed an order that day
 *  - avgComplaintResolutionHours: AVG(resolved_at - created_at) over complaints resolved that day
 */
import { invalid } from './errors.mjs';
import { formatCents } from './money.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;

function parseDay(value, field) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) throw invalid(field, '日期格式必须为 YYYY-MM-DD');
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw invalid(field, '不是合法日期');
  return date;
}

function dayString(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function round2(value) {
  return Math.round(Number(value ?? 0) * 100) / 100;
}

/**
 * Resolve and validate an inclusive UTC date range.
 * @returns {{ from: string, to: string, startIso: string, endExclusiveIso: string, dates: string[] }}
 */
export function normalizeReportRange(input = {}, { now = new Date(), defaultDays = 7 } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs)) throw new TypeError('invalid now');
  const today = dayString(nowMs);
  const to = input.to === undefined || input.to === null || input.to === '' ? today : String(input.to);
  const toDate = parseDay(to, 'to');
  let from = input.from;
  if (from === undefined || from === null || from === '') {
    from = dayString(toDate.getTime() - (defaultDays - 1) * DAY_MS);
  }
  from = String(from);
  const fromDate = parseDay(from, 'from');
  const dayCount = Math.round((toDate.getTime() - fromDate.getTime()) / DAY_MS) + 1;
  if (dayCount <= 0) throw invalid('from', '开始日期不能晚于结束日期');
  if (dayCount > MAX_RANGE_DAYS) throw invalid('from', `查询区间不能超过 ${MAX_RANGE_DAYS} 天`);
  const dates = Array.from({ length: dayCount }, (_, index) => dayString(fromDate.getTime() + index * DAY_MS));
  return {
    from,
    to,
    startIso: `${from}T00:00:00.000Z`,
    endExclusiveIso: `${dayString(toDate.getTime() + DAY_MS)}T00:00:00.000Z`,
    dates,
  };
}

/**
 * Query daily metrics from SQLite and zero-fill missing days.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ from?: string, to?: string }} [input]
 * @param {{ now?: Date|number }} [options]
 */
export function queryDailyDashboard(db, input = {}, { now = new Date() } = {}) {
  const range = normalizeReportRange(input, { now });
  const start = range.startIso;
  const end = range.endExclusiveIso;

  const orderRows = db.prepare(`
    SELECT substr(paid_at, 1, 10) AS day,
           COUNT(*) AS order_count,
           COALESCE(SUM(total_amount_cents), 0) AS gross_cents,
           COALESCE(SUM(refunded_amount_cents), 0) AS refunded_cents,
           COALESCE(SUM(total_amount_cents - refunded_amount_cents), 0) AS gmv_cents
    FROM orders
    WHERE paid_at IS NOT NULL AND paid_at >= ? AND paid_at < ?
    GROUP BY substr(paid_at, 1, 10)
  `).all(start, end);

  const activeRows = db.prepare(`
    SELECT day, COUNT(DISTINCT user_id) AS active_users FROM (
      SELECT buyer_id AS user_id, substr(created_at, 1, 10) AS day
        FROM orders WHERE created_at >= ? AND created_at < ?
      UNION ALL
      SELECT user_id, substr(created_at, 1, 10) AS day
        FROM sessions WHERE created_at >= ? AND created_at < ?
      UNION ALL
      SELECT user_id, substr(COALESCE(last_seen_at, created_at), 1, 10) AS day
        FROM sessions
       WHERE COALESCE(last_seen_at, created_at) >= ? AND COALESCE(last_seen_at, created_at) < ?
    ) GROUP BY day
  `).all(start, end, start, end, start, end);

  const complaintRows = db.prepare(`
    SELECT substr(resolved_at, 1, 10) AS day,
           COUNT(*) AS resolved_count,
           AVG((julianday(resolved_at) - julianday(created_at)) * 24.0) AS avg_hours
    FROM complaints
    WHERE resolved_at IS NOT NULL AND resolved_at >= ? AND resolved_at < ?
    GROUP BY substr(resolved_at, 1, 10)
  `).all(start, end);

  const orderByDay = new Map(orderRows.map((row) => [row.day, row]));
  const activeByDay = new Map(activeRows.map((row) => [row.day, Number(row.active_users)]));
  const complaintByDay = new Map(complaintRows.map((row) => [row.day, row]));
  const totals = {
    orderCount: 0,
    grossCents: 0,
    refundedCents: 0,
    gmvCents: 0,
    complaintResolvedCount: 0,
    avgComplaintResolutionHours: 0,
  };
  let resolutionHoursSum = 0;

  const days = range.dates.map((date) => {
    const order = orderByDay.get(date);
    const complaint = complaintByDay.get(date);
    const row = {
      date,
      orderCount: Number(order?.order_count ?? 0),
      grossCents: Number(order?.gross_cents ?? 0),
      refundedCents: Number(order?.refunded_cents ?? 0),
      gmvCents: Number(order?.gmv_cents ?? 0),
      gmvYuan: formatCents(Number(order?.gmv_cents ?? 0)),
      activeUsers: activeByDay.get(date) ?? 0,
      complaintResolvedCount: Number(complaint?.resolved_count ?? 0),
      avgComplaintResolutionHours: round2(complaint?.avg_hours),
    };
    totals.orderCount += row.orderCount;
    totals.grossCents += row.grossCents;
    totals.refundedCents += row.refundedCents;
    totals.gmvCents += row.gmvCents;
    totals.complaintResolvedCount += row.complaintResolvedCount;
    resolutionHoursSum += Number(complaint?.avg_hours ?? 0) * row.complaintResolvedCount;
    return row;
  });
  totals.avgComplaintResolutionHours = totals.complaintResolvedCount > 0
    ? round2(resolutionHoursSum / totals.complaintResolvedCount)
    : 0;
  return { from: range.from, to: range.to, days, totals };
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Serialize dashboard rows to CSV (UTF-8 BOM is added by the HTTP layer if desired). */
export function dashboardToCsv(rows) {
  const header = ['date', 'orderCount', 'gmvCents', 'gmvYuan', 'refundedCents', 'activeUsers', 'complaintResolvedCount', 'avgComplaintResolutionHours'];
  const lines = [header.join(',')];
  for (const row of rows) lines.push(header.map((key) => csvCell(row[key])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
