/**
 * 支付 / 退款只读仓储视图（FR-06 / FR-07 / NFR-07）。
 *
 * 所有数据都直接读取 SQLite 中已持久化的 payments、payment_callbacks、refunds、
 * refund_compensations 表（经由 src/data 的领域仓储），本模块不缓存任何记录，
 * 因此服务重启后仍能读到同一份幂等记录、退款与补偿队列。
 */
import {
  findById as findPaymentRow,
  findByOrderId as findPaymentRowByOrderId,
  findByOrderNo as findPaymentRowByOrderNo,
  findCallback as findCallbackRow,
  listCallbacksByOrder as listCallbackRows,
  callbackToView,
} from '../data/payments.mjs';
import {
  findRefundById as findRefundRow,
  listRefundsByOrder as listRefundRows,
  findActiveRefund as findActiveRefundRow,
  findCompensationById as findCompensationRow,
  findCompensationByRefund as findCompensationRowByRefund,
  listCompensations as listCompensationRows,
} from '../data/refunds.mjs';
import { compensationRowToView, paymentRowToView, refundRowToView } from '../data/mappers.mjs';

/** 支付单视图（不含 callbackToken 等内部字段），不存在返回 null。 */
export function getPayment(db, paymentId) {
  return paymentRowToView(findPaymentRow(db, paymentId));
}

/** 按订单 id 查询唯一支付单视图。 */
export function getPaymentByOrderId(db, orderId) {
  return paymentRowToView(findPaymentRowByOrderId(db, orderId));
}

/** 按订单号查询唯一支付单视图。 */
export function getPaymentByOrderNo(db, orderNo) {
  return paymentRowToView(findPaymentRowByOrderNo(db, orderNo));
}

/** 支付回调幂等记录视图（内部字段，callbackToken 仅用于核对，日志/响应须脱敏）。 */
export function getCallbackRecord(db, callbackToken) {
  return callbackToView(findCallbackRow(db, callbackToken));
}

/** 某个订单已落库的全部回调幂等记录（按接收时间升序）。 */
export function listOrderCallbacks(db, orderId) {
  return listCallbackRows(db, orderId).map(callbackToView);
}

/** 该 callbackToken 是否已被持久化记录（服务重启/多连接后仍以 SQLite 主键为准）。 */
export function hasCallbackRecord(db, callbackToken) {
  return Boolean(findCallbackRow(db, callbackToken));
}

/** 退款记录视图。 */
export function getRefund(db, refundId) {
  return refundRowToView(findRefundRow(db, refundId));
}

/** 某个订单的全部退款记录（按创建时间升序）。 */
export function listOrderRefunds(db, orderId) {
  return listRefundRows(db, orderId).map(refundRowToView);
}

/** 该订单当前进行中的退款（pending / compensating），无则返回 null。 */
export function getActiveRefund(db, orderId) {
  return refundRowToView(findActiveRefundRow(db, orderId));
}

/** 补偿任务视图。 */
export function getCompensation(db, compensationId) {
  return compensationRowToView(findCompensationRow(db, compensationId));
}

/** 某笔退款最近一条补偿任务视图。 */
export function getCompensationByRefund(db, refundId) {
  return compensationRowToView(findCompensationRowByRefund(db, refundId));
}

/** 补偿队列（可按 status 过滤，如 queued / resolved），按创建时间倒序。 */
export function listCompensationQueue(db, { status } = {}) {
  return listCompensationRows(db, { status });
}

export const paymentRepo = Object.freeze({
  getPayment,
  getPaymentByOrderId,
  getPaymentByOrderNo,
  getCallbackRecord,
  listOrderCallbacks,
  hasCallbackRecord,
  getRefund,
  listOrderRefunds,
  getActiveRefund,
  getCompensation,
  getCompensationByRefund,
  listCompensationQueue,
});

export default paymentRepo;
