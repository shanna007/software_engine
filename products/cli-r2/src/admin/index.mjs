/**
 * P2.T9 运营后台与内容治理模块统一出口（src/admin/**）。
 *
 * 面向 HTTP 层与其他领域服务的稳定门面：
 *   - moderation.mjs  FR-11 商品审核（approve/reject）与违规下架（off_shelf），
 *                     状态迁移与只追加审计在同一 SQLite 写事务中完成；
 *   - dashboard.mjs   FR-12 日维度运营看板（成交量/活跃用户/GMV/投诉处理时长）
 *                     与 CSV 报表导出，全部来自 SQLite 聚合查询；
 *   - audit.mjs       审计日志筛选、分页与运营操作审计写入辅助。
 *
 * 所有导出函数名称与既有服务层保持一致，HTTP 路由可直接替换引用：
 *   adminListProducts / moderateProduct / listAdminAuditLogs /
 *   getAdminDashboard / exportDashboardCsv
 */
import {
  adminListProducts,
  getModerationSummary,
  moderateProduct,
} from './moderation.mjs';
import { exportDashboardCsv, getAdminDashboard } from './dashboard.mjs';
import { listAdminAuditLogs, listAdminAuditLogsPage } from './audit.mjs';

export * from './moderation.mjs';
export * from './dashboard.mjs';
export * from './audit.mjs';

/** 绑定一个已打开的 SQLite 连接，返回运营后台模块门面（无内存状态）。 */
export function createAdminModule({ db } = {}) {
  if (!db) throw new TypeError('createAdminModule 需要已打开的数据库连接');
  const moderate = (action) => (input = {}) => moderateProduct(db, { ...input, action });
  return Object.freeze({
    db,
    listProducts: (filters = {}) => adminListProducts(db, filters),
    moderationSummary: () => getModerationSummary(db),
    moderateProduct: (input = {}) => moderateProduct(db, input),
    approveProduct: moderate('approve'),
    rejectProduct: moderate('reject'),
    offShelfProduct: moderate('off_shelf'),
    dashboard: (input = {}, options = {}) => getAdminDashboard(db, input, options),
    exportCsv: (input = {}, options = {}) => exportDashboardCsv(db, input, options),
    auditLogs: (filters = {}) => listAdminAuditLogs(db, filters),
    auditLogsPage: (filters = {}) => listAdminAuditLogsPage(db, filters),
  });
}
