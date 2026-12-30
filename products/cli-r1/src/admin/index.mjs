/**
 * 运营后台与内容治理模块统一出口（FR-11 / FR-12）。
 *
 * 能力：
 *  - 商品审核/驳回/下架（原因 + 操作人 + 前后状态审计，领域写事务）；
 *  - 审计日志检索与运营动作追加（只追加表）；
 *  - 日维度运营看板（成交量、活跃用户数、GMV、投诉处理时长，全部 SQLite 聚合）；
 *  - 日报表 CSV 导出（附 report.exported 审计）；
 *  - 投诉队列查看/处理与退款补偿队列重试。
 */
export {
  MODERATION_ACTIONS,
  REASON_REQUIRED_ACTIONS,
  isModerationAction,
  moderateProduct,
  approveProduct,
  rejectProduct,
  delistProduct,
  moderation,
} from './moderation.mjs';

export {
  REPORT_AUDIT_OBJECT_TYPE,
  DAILY_CSV_OBJECT_ID,
  normalizeAuditQuery,
  queryAuditLogs,
  countAdminAuditLogs,
  appendAdminAudit,
  recordReportExport,
  audit,
} from './audit.mjs';

export {
  MAX_RANGE_DAYS,
  DEFAULT_RANGE_DAYS,
  CSV_HEADER,
  resolveRange,
  buildDashboard,
  renderDailyCsv,
  dashboard,
} from './dashboard.mjs';

export {
  CSV_CONTENT_TYPE,
  csvFileName,
  exportDailyReport,
  reports,
} from './reports.mjs';

export {
  listComplaintsForAdmin,
  handleComplaint,
  complaints,
} from './complaints.mjs';

export {
  listCompensationsForAdmin,
  retryCompensationForAdmin,
  compensations,
} from './compensations.mjs';
