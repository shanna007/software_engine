/**
 * 支付与退款回调模块统一出口（P2.T6 · FR-06 / FR-07 / NFR-03 / NFR-07）。
 *
 * 典型用法（与 src/web/routes/payments.mjs、src/web/routes/refunds.mjs 相同的领域语义）：
 *   import { handlePaymentCallback, payWithSandbox, previewRefund, requestRefund,
 *            retryRefundCompensation, signCallbackBody, createLogger } from '../payment/index.mjs';
 *
 *   // 支付回调：原始体验签 + 持久化幂等去重（重复/并发/重启后返回 duplicate，不重复入账）
 *   const { statusCode, body } = handlePaymentCallback(db, {
 *     rawBody, headers: req.headers, secret: config.paymentWebhookSecret, ip, logger,
 *   });
 *   // 沙箱支付：与 webhook 共用 applyPaymentCallback
 *   payWithSandbox(db, { orderId, buyerId, secret: config.paymentWebhookSecret, ip, logger });
 *   // 退款与补偿：未发货 100% / 已发货 90%；失败入补偿队列并输出 error 级告警
 *   previewRefund(db, orderId);
 *   requestRefund(db, { orderId, requestedBy, reason, simulateFailure, ip, logger });
 *   retryRefundCompensation(db, { compensationId, adminId, ip, logger });
 *
 * 设计约束：
 *  - 唯一事实源是 DB_PATH 指向的 SQLite：payments / payment_callbacks / refunds / refund_compensations；
 *    幂等去重依赖 payment_callbacks.callback_token 主键与 BEGIN IMMEDIATE 写事务，不使用任何进程内锁或缓存；
 *  - 所有写路径复用 src/data/payments.mjs、src/data/refunds.mjs 的既有事务实现（单一实现，避免两套幂等逻辑）；
 *  - 日志一律经结构化 logger 输出（callbackToken 自动脱敏为 [REDACTED]），退款失败/补偿入队为 error 级告警；
 *  - 本模块不注册路由：Web 入口仍由 src/web/routes/*.mjs 自动发现，鉴权/越权审计由调用方在进入本模块前完成。
 */
export * from './callback.mjs';
export * from './refund.mjs';
export * from './repo.mjs';
/** 结构化日志器（与示例用法一致；callbackToken 自动脱敏为 [REDACTED]）。 */
export { createLogger, createNullLogger } from '../shared/logging.mjs';

import paymentCallbackService from './callback.mjs';
import refundService from './refund.mjs';
import paymentRepo from './repo.mjs';

/** 分子模块聚合（callback / refund / repo），便于按领域引用。 */
export const paymentService = Object.freeze({
  callback: paymentCallbackService,
  refund: refundService,
  repo: paymentRepo,
});

/** 默认导出：扁平聚合全部领域函数 + 分子模块命名空间。 */
const payment = Object.freeze({
  ...paymentCallbackService,
  ...refundService,
  ...paymentRepo,
  callback: paymentCallbackService,
  refund: refundService,
  repo: paymentRepo,
});

export default payment;
