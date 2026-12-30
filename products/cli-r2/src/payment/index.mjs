/**
 * Payment & refund callback module (FR-06, FR-07, NFR-03, NFR-07).
 *
 * Public API:
 *  - signature:     signCallbackBody / verifyCallbackSignature / assertCallbackSignature
 *  - callback:      processPaymentCallback / sandboxPay (raw-body HMAC, persistent
 *                   payment_callbacks dedupe inside one SQLite write transaction)
 *  - refund:        refundOrder / refundOrderCore (shipped-aware refundable amount,
 *                   failed refunds enter compensation queue + critical alert)
 *  - compensation:  retryRefundCompensation / listDueCompensations / compensationSummary
 *  - order-lookup:  findOrderRow / loadPublicOrder / publicRefund
 *  - policy:        calculateRefundableCents / assertRefundRequest re-exported
 */
export * from './signature.mjs';
export * from './callback.mjs';
export * from './refund.mjs';
export * from './compensation.mjs';
export * from './order-lookup.mjs';
export {
  SHIPPED_REFUND_DEDUCTION_CENTS,
  calculateRefundableCents,
  calculateRefundableForOrder,
  isRefundEligibleStatus,
  assertRefundRequest,
  needsCompensation,
} from '../shared/refunds.mjs';
