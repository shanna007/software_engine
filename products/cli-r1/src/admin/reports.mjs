/**
 * 运营报表导出（FR-12）：基于 SQLite 聚合结果生成日维度 CSV，
 * 每次导出都会追加一条 report.exported 审计记录。
 */
import { AppError, ERROR_CODES } from '../shared/index.mjs';
import { withWriteTransaction } from '../data/tx.mjs';
import { buildDashboard, renderDailyCsv, CSV_HEADER } from './dashboard.mjs';
import { recordReportExport } from './audit.mjs';

export const CSV_CONTENT_TYPE = 'text/csv; charset=utf-8';

/** 校验并返回导出管理员身份（运营后台仅管理员可用）。 */
function requireExportActor(actor) {
  if (!actor || !actor.id) {
    throw new AppError(ERROR_CODES.FORBIDDEN, '仅运营管理员可导出报表', {
      details: { permission: 'report:export' },
    });
  }
  const role = actor.role ?? 'admin';
  if (role !== 'admin') {
    throw new AppError(ERROR_CODES.FORBIDDEN, '仅运营管理员可导出报表', {
      details: { permission: 'report:export' },
    });
  }
  return { ...actor, role };
}

export function csvFileName(range) {
  return `daily-report-${range.from}_${range.to}.csv`;
}

/** 导出审计时间与报表时钟保持一致（未传 now 时由审计层取当前时间）。 */
function auditTimestamp(now) {
  if (now === undefined || now === null) return undefined;
  if (now instanceof Date) return Number.isNaN(now.getTime()) ? undefined : now.toISOString();
  return String(now);
}

/**
 * 生成日维度 CSV 报表并记录 report.exported 审计。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ from?: string, to?: string, actor: { id: string, role?: string }, ip?: string | null,
 *           now?: string | Date }} options
 * @returns {{ csv: string, range: { from: string, to: string }, rows: number,
 *             contentType: string, fileName: string, header: string, audit: object }}
 */
export function exportDailyReport(db, options = {}) {
  const actor = requireExportActor(options.actor);
  // 看板聚合与 report.exported 审计在同一 SQLite 写事务内完成：避免导出内容与审计记录不一致，
  // 审计写入失败时整体回滚，不返回未留痕的报表。
  return withWriteTransaction(db, (tx) => {
    const dashboard = buildDashboard(tx, { from: options.from, to: options.to, now: options.now });
    const csv = renderDailyCsv(dashboard);
    const audit = recordReportExport(tx, {
      admin: actor,
      range: dashboard.range,
      rows: dashboard.days.length,
      format: 'csv',
      ip: options.ip ?? null,
      createdAt: auditTimestamp(options.now),
    });
    return {
      csv,
      range: dashboard.range,
      rows: dashboard.days.length,
      contentType: CSV_CONTENT_TYPE,
      fileName: csvFileName(dashboard.range),
      header: CSV_HEADER,
      audit,
    };
  });
}

export const reports = Object.freeze({
  CSV_CONTENT_TYPE,
  csvFileName,
  exportDailyReport,
});

export default reports;
