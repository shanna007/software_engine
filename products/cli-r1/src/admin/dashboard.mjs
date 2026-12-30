/**
 * 运营看板与日报表（FR-12）：所有指标均由 SQLite 聚合查询实时计算，
 * 不读取任何硬编码样例数据，也不在进程内缓存业务统计。
 *
 * 统计口径（UTC 自然日）：
 *  - orderCount / gmvCents：按 paid_at 分日，订单状态属于
 *    (paid, pending_delivery, completed, after_sale) 且 paid_at 非空；金额为整数分求和；
 *  - activeUsers：当日创建的订单中出现的去重买家/卖家数（UNION 去重）；
 *  - resolvedComplaints / avgComplaintHandlingMs：按 resolved_at 分日统计已处理工单数与
 *    平均处理时长（毫秒，四舍五入；无工单时为 null）。
 */
import {
  AppError, ERROR_CODES, centsToYuan, parseDateOnly,
} from '../shared/index.mjs';

const DAY_MS = 86_400_000;
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_RANGE_DAYS = 30;

const PAID_STATUSES = "('paid', 'pending_delivery', 'completed', 'after_sale')";

export const CSV_HEADER = 'date,orderCount,activeUsers,gmvCents,gmvYuan,resolvedComplaints,avgComplaintHandlingMs';

function utcDay(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(day, offset) {
  return utcDay(new Date(Date.parse(`${day}T00:00:00.000Z`) + offset * DAY_MS));
}

function todayOf(now) {
  if (typeof now === 'string') {
    const text = now.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return parseDateOnly(text, 'now');
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'now 不是合法时间', { details: { field: 'now' } });
    }
    return utcDay(parsed);
  }
  const date = now === undefined || now === null ? new Date() : now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'now 不是合法时间', {
      details: { field: 'now' },
    });
  }
  return utcDay(date);
}

/**
 * 解析日期范围（默认最近 30 个 UTC 自然日，含首尾；最长 366 天）。
 * @returns {{ from: string, to: string, dates: string[], startIso: string, endIso: string }}
 */
export function resolveRange({ from, to, now } = {}) {
  const today = todayOf(now);
  const toDay = to === undefined || to === null || String(to).trim() === ''
    ? today
    : parseDateOnly(to, 'to');
  const fromDay = from === undefined || from === null || String(from).trim() === ''
    ? addDays(toDay, -(DEFAULT_RANGE_DAYS - 1))
    : parseDateOnly(from, 'from');

  if (fromDay > toDay) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '开始日期不能晚于结束日期', {
      details: { field: 'range', from: fromDay, to: toDay },
    });
  }
  const span = Math.round(
    (Date.parse(`${toDay}T00:00:00.000Z`) - Date.parse(`${fromDay}T00:00:00.000Z`)) / DAY_MS,
  ) + 1;
  if (span > MAX_RANGE_DAYS) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `日期范围不能超过 ${MAX_RANGE_DAYS} 天`, {
      details: { field: 'range', maxDays: MAX_RANGE_DAYS },
    });
  }
  const dates = Array.from({ length: span }, (_, index) => addDays(fromDay, index));
  return {
    from: fromDay,
    to: toDay,
    dates,
    startIso: `${fromDay}T00:00:00.000Z`,
    endIso: `${addDays(toDay, 1)}T00:00:00.000Z`,
  };
}

/** 查询逐日销售额/订单量（严格按 paid_at 前 10 位 UTC 日期分日）。 */
function queryOrderAggregates(db, from, to) {
  return db.prepare(`
    SELECT substr(paid_at, 1, 10) AS day,
           COUNT(*) AS orderCount,
           COALESCE(SUM(total_cents), 0) AS gmvCents
    FROM orders
    WHERE paid_at IS NOT NULL AND substr(paid_at, 1, 10) BETWEEN ? AND ?
      AND status IN ${PAID_STATUSES}
    GROUP BY substr(paid_at, 1, 10)
  `).all(from, to);
}

/** 查询逐日活跃用户数（当日订单中出现过的买家/卖家去重）。 */
function queryActiveUsers(db, from, to) {
  return db.prepare(`
    SELECT day, COUNT(*) AS activeUsers FROM (
      SELECT substr(created_at, 1, 10) AS day, buyer_id AS uid
      FROM orders WHERE substr(created_at, 1, 10) BETWEEN ? AND ?
      UNION
      SELECT substr(created_at, 1, 10) AS day, seller_id AS uid
      FROM orders WHERE substr(created_at, 1, 10) BETWEEN ? AND ?
    ) GROUP BY day
  `).all(from, to, from, to);
}

/** 查询逐日投诉处理量/平均处理时长（严格按 resolved_at 前 10 位日期分日）。 */
function queryComplaintAggregates(db, from, to) {
  return db.prepare(`
    SELECT substr(resolved_at, 1, 10) AS day,
           COUNT(*) AS resolvedComplaints,
           AVG(handling_duration_ms) AS avgMs
    FROM complaints
    WHERE resolved_at IS NOT NULL AND substr(resolved_at, 1, 10) BETWEEN ? AND ?
    GROUP BY substr(resolved_at, 1, 10)
  `).all(from, to);
}

function toAverageMs(avgMs) {
  if (avgMs === null || avgMs === undefined) return null;
  const value = Number(avgMs);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/**
 * 计算运营看板：{ range: { from, to }, days: [...], totals: {...} }。
 * 缺失日期按 0 补齐；无投诉时平均处理时长为 null。
 */
export function buildDashboard(db, { from, to, now } = {}) {
  const range = resolveRange({ from, to, now });
  const { from: fromDay, to: toDay } = range;

  const orderByDay = new Map(queryOrderAggregates(db, fromDay, toDay).map((row) => [row.day, row]));
  const activeByDay = new Map(queryActiveUsers(db, fromDay, toDay).map((row) => [row.day, Number(row.activeUsers)]));
  const complaintByDay = new Map(queryComplaintAggregates(db, fromDay, toDay).map((row) => [row.day, row]));

  let orderCount = 0;
  let gmvCents = 0;
  let resolvedComplaints = 0;
  let peakActiveUsers = 0;

  const days = range.dates.map((date) => {
    const order = orderByDay.get(date);
    const complaint = complaintByDay.get(date);
    const dayOrderCount = Number(order?.orderCount ?? 0);
    const dayGmvCents = Number(order?.gmvCents ?? 0);
    const dayActiveUsers = activeByDay.get(date) ?? 0;
    const dayResolved = Number(complaint?.resolvedComplaints ?? 0);
    const dayAvgMs = dayResolved > 0 ? toAverageMs(complaint?.avgMs) : null;

    orderCount += dayOrderCount;
    gmvCents += dayGmvCents;
    resolvedComplaints += dayResolved;
    if (dayActiveUsers > peakActiveUsers) peakActiveUsers = dayActiveUsers;

    return {
      date,
      orderCount: dayOrderCount,
      activeUsers: dayActiveUsers,
      gmvCents: dayGmvCents,
      avgComplaintHandlingMs: dayAvgMs,
      resolvedComplaints: dayResolved,
    };
  });

  const complaintTotals = db.prepare(`
    SELECT COUNT(*) AS resolvedComplaints, AVG(handling_duration_ms) AS avgMs
    FROM complaints
    WHERE resolved_at IS NOT NULL AND substr(resolved_at, 1, 10) BETWEEN ? AND ?
  `).get(fromDay, toDay);
  const totalResolved = Number(complaintTotals?.resolvedComplaints ?? 0);

  return {
    range: { from: range.from, to: range.to },
    days,
    totals: {
      orderCount,
      gmvCents,
      avgComplaintHandlingMs: totalResolved > 0 ? toAverageMs(complaintTotals?.avgMs) : null,
      resolvedComplaints,
      peakActiveUsers,
    },
  };
}

/** 把看板渲染为 CSV（固定表头，换行符 `\n`，末尾带换行）。 */
export function renderDailyCsv(dashboard) {
  const lines = [CSV_HEADER];
  for (const day of dashboard.days) {
    lines.push([
      day.date,
      day.orderCount,
      day.activeUsers,
      day.gmvCents,
      centsToYuan(day.gmvCents),
      day.resolvedComplaints,
      day.avgComplaintHandlingMs === null ? '' : day.avgComplaintHandlingMs,
    ].join(','));
  }
  return `${lines.join('\n')}\n`;
}

export const dashboard = Object.freeze({
  CSV_HEADER,
  MAX_RANGE_DAYS,
  DEFAULT_RANGE_DAYS,
  resolveRange,
  buildDashboard,
  renderDailyCsv,
});

export default dashboard;
