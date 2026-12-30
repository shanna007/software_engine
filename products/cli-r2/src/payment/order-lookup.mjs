/**
 * Order row lookup + public serialization shared by the payment module.
 */
import { AppError, ERROR_CODES, publicOrder } from '../shared/index.mjs';

/** Find an order by numeric id or orderNo; throws 404 ORDER_NOT_FOUND. */
export function findOrderRow(db, idOrOrderNo) {
  const raw = String(idOrOrderNo ?? '').trim();
  if (!raw) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  if (/^\d+$/.test(raw)) {
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(raw));
    if (row) return row;
  }
  const row = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(raw);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderNo: raw } });
  return row;
}

/** Return the public order representation with its line items. */
export function loadPublicOrder(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
  return publicOrder(row, items);
}

/** Public refund shape shared by refund + compensation results. */
export function publicRefund(row, orderNo = null) {
  if (!row) return null;
  return {
    id: Number(row.id),
    refundNo: row.refund_no,
    orderId: Number(row.order_id),
    orderNo,
    amountCents: row.amount_cents,
    reason: row.reason,
    status: row.status,
    providerRefundId: row.provider_refund_id,
    failureReason: row.failure_reason,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
