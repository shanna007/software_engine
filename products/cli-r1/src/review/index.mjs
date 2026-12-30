/**
 * 评价与投诉工单模块（FR-09 / FR-10）统一出口。
 *
 * - policy.mjs   纯规则：评价资格/双向映射/信用分增量、投诉对象/SLA/状态迁移
 * - service.mjs  应用服务：评价提交与查询、工单创建/惰性升级/结案与审计日志
 * - sweeper.mjs  超时工单后台扫描器（可启停，事务内升级并写 complaint.escalated 审计）
 * - routes.mjs   HTTP 路由：/api/orders/:id/reviews、/api/complaints、/api/admin/complaints*
 *
 * 持久化统一由 src/data 的 SQLite 仓储与写事务负责（reviews / complaints / audit_logs / users.credit_score）。
 */
export {
  REVIEW_DIRECTIONS,
  reviewDirection,
  participantRole,
  resolveReviewParties,
  assertReviewableOrder,
  creditDeltaFor,
  normalizeReviewDraft,
  normalizeComplaintTarget,
  resolveSlaMs,
  computeComplaintSlaDue,
  isActiveComplaintStatus,
  needsEscalation,
  normalizeResolutionStatus,
  assertComplaintResolvable,
} from './policy.mjs';

export {
  requireOrder,
  submitReview,
  listOrderReviews,
  listReceivedReviews,
  listWrittenReviews,
  fileComplaint,
  listMyComplaints,
  sweepOverdueComplaints,
  listComplaintsForAdmin,
  handleComplaint,
  reviewService,
  complaintService,
} from './service.mjs';

export { createComplaintSweeper, normalizeSweepIntervalMs } from './sweeper.mjs';
export { routes, reviewRoutes, complaintRoutes } from './routes.mjs';
