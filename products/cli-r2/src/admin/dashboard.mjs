/**
 * FR-12 运营数据看板与报表导出。
 *
 * 所有指标均由 SQLite 聚合查询实时计算（orders / sessions / complaints），
 * 不使用任何硬编码样例数据。只有区间内没有数据的日子在展示层补零。
 *
 * 指标口径（UTC 自然日）：
 *  - orderCount: 当日 paid_at 非空的订单数（已支付及后续状态）
 *  - grossCents: 上述订单 total_amount_cents 之和（整数分）
 *  - refundedCents: 上述订单 refunded_amount_cents 之和（整数分）
 *  - gmvCents: SUM(total_amount_cents - refunded_amount_cents)，即净 GMV
 *  - activeUsers: 当日创建/刷新会话、最近活跃或下单的去重用户数
 *  - complaintResolvedCount: 当日解决的投诉工单数
 *  - avgComplaintResolutionHours: 当日解决工单的平均处理时长（小时，两位小数）
 */
import { formatCents, normalizeReportRange } from '../shared/index.mjs';

export const DASHBOARD_CSV_COLUMNS = Object.freeze([
  'date',
  'orderCount',
  'gmvCents',
  'gmvYuan',
  'refundedCents',
  'activeUsers',
  'complaintResolvedCount',
  'avgComplaintResolutionHours',
]);

function round2(value) {
  return Math.round(Number(value ?? 0) * 100) / 100;
}

/** 按日聚合已支付订单（GMV 与退款均为整数分）。 */
function queryOrderMetrics(db, startIso, endExclusiveIso) {
  return db.prepare(`
    SELECT substr(paid_at, 1, 10) AS day,
           COUNT(*) AS order_count,
           COALESCE(SUM(total_amount_cents), 0) AS gross_cents,
           COALESCE(SUM(refunded_amount_cents), 0) AS refunded_cents,
           COALESCE(SUM(total_amount_cents - refunded_amount_cents), 0) AS gmv_cents
    FROM orders
    WHERE paid_at IS NOT NULL AND paid_at >= ? AND paid_at < ?
    GROUP BY substr(paid_at, 1, 10)
  `).all(startIso, endExclusiveIso);
}

/** 按日统计活跃用户：下单 / 创建会话 / 会话最近活跃，取并集去重。 */
function queryActiveUsers(db, startIso, endExclusiveIso) {
  return db.prepare(`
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
  `).all(startIso, endExclusiveIso, startIso, endExclusiveIso, startIso, endExclusiveIso);
}

/** 按日统计已解决投诉的处理数量与平均处理时长（小时）。 */
function queryComplaintMetrics(db, startIso, endExclusiveIso) {
  return db.prepare(`
    SELECT substr(resolved_at, 1, 10) AS day,
           COUNT(*) AS resolved_count,
           AVG((julianday(resolved_at) - julianday(created_at)) * 24.0) AS avg_hours
    FROM complaints
    WHERE resolved_at IS NOT NULL AND resolved_at >= ? AND resolved_at < ?
    GROUP BY substr(resolved_at, 1, 10)
  `).all(startIso, endExclusiveIso);
}

/**
 * 查询日维度运营看板。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ from?: string, to?: string }} [input]
 * @param {{ now?: Date|number }} [options]
 */
export function getAdminDashboard(db, input = {}, { now = new Date() } = {}) {
  const range = normalizeReportRange(input ?? {}, { now });
  const orderRows = queryOrderMetrics(db, range.startIso, range.endExclusiveIso);
  const activeRows = queryActiveUsers(db, range.startIso, range.endExclusiveIso);
  const complaintRows = queryComplaintMetrics(db, range.startIso, range.endExclusiveIso);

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
    const orderCount = Number(order?.order_count ?? 0);
    const grossCents = Number(order?.gross_cents ?? 0);
    const refundedCents = Number(order?.refunded_cents ?? 0);
    const gmvCents = Number(order?.gmv_cents ?? 0);
    const complaintResolvedCount = Number(complaint?.resolved_count ?? 0);
    const avgComplaintResolutionHours = round2(complaint?.avg_hours);

    totals.orderCount += orderCount;
    totals.grossCents += grossCents;
    totals.refundedCents += refundedCents;
    totals.gmvCents += gmvCents;
    totals.complaintResolvedCount += complaintResolvedCount;
    resolutionHoursSum += Number(complaint?.avg_hours ?? 0) * complaintResolvedCount;

    return {
      date,
      orderCount,
      grossCents,
      refundedCents,
      gmvCents,
      gmvYuan: formatCents(gmvCents),
      activeUsers: activeByDay.get(date) ?? 0,
      complaintResolvedCount,
      avgComplaintResolutionHours,
    };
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

/** 将看板日数据序列化为 CSV（CRLF 行结束；UTF-8 BOM 由下载响应头层添加）。 */
export function dashboardRowsToCsv(rows) {
  const lines = [DASHBOARD_CSV_COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(DASHBOARD_CSV_COLUMNS.map((column) => csvCell(row[column])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * 导出看板 CSV。
 * @returns {{ from: string, to: string, csv: string }}
 */
export function exportDashboardCsv(db, input = {}, { now = new Date() } = {}) {
  const data = getAdminDashboard(db, input, { now });
  return { from: data.from, to: data.to, csv: dashboardRowsToCsv(data.days) };
}
