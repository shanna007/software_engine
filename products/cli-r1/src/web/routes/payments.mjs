/** 支付 API 路由（FR-06）：签名回调幂等入账与沙箱支付（两者走同一 applyPaymentCallback 处理函数）。 */
import {
  AppError, ERROR_CODES, LOG_EVENTS, PAYMENT, assertCallbackSignature, normalizeCallbackPayload, sendJson,
} from '../../shared/index.mjs';
import { findByIdOrNo } from '../../data/orders.mjs';
import { applyPaymentCallback, payOrderSandbox } from '../../data/payments.mjs';
import { forbiddenError, requireUser } from '../context.mjs';

function headerValue(req, name) {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export const routes = [
  {
    method: 'POST',
    path: '/api/payments/callback',
    handler(ctx) {
      const raw = Buffer.isBuffer(ctx.rawBody) ? ctx.rawBody : Buffer.alloc(0);
      assertCallbackSignature(ctx.config.paymentWebhookSecret, raw, headerValue(ctx.req, PAYMENT.SIGNATURE_HEADER));
      let json;
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, '支付回调报文必须为合法 JSON');
      }
      const normalized = normalizeCallbackPayload(json, { headerToken: headerValue(ctx.req, PAYMENT.TOKEN_HEADER) ?? null });
      ctx.logger.info(LOG_EVENTS.PAYMENT_CALLBACK_RECEIVED, {
        callbackToken: normalized.callbackToken, orderNo: normalized.orderNo,
        amountCents: normalized.amountCents, status: normalized.status,
      });
      const outcome = applyPaymentCallback(ctx.db, normalized, { ip: ctx.clientIp });
      if (outcome.result === 'duplicate') {
        ctx.logger.info(LOG_EVENTS.PAYMENT_CALLBACK_DUPLICATE, {
          orderNo: outcome.orderNo, callbackToken: normalized.callbackToken, firstSeenAt: outcome.firstSeenAt,
        });
        sendJson(ctx.res, 200, {
          result: 'duplicate', duplicate: true, orderNo: outcome.orderNo, status: outcome.status,
          callbackResult: outcome.callbackResult, firstSeenAt: outcome.firstSeenAt, order: outcome.order ?? null,
        });
        return;
      }
      if (outcome.result === 'rejected') {
        ctx.logger.warn(LOG_EVENTS.PAYMENT_CALLBACK_REJECTED, {
          orderNo: outcome.orderNo, callbackToken: normalized.callbackToken, code: outcome.code, reason: outcome.message,
        });
        throw new AppError(outcome.code, outcome.message, { details: outcome.details });
      }
      if (outcome.status === 'failed') {
        sendJson(ctx.res, 200, {
          result: 'applied', duplicate: false, orderNo: outcome.orderNo, status: 'failed', order: outcome.order,
        });
        return;
      }
      ctx.logger.info(LOG_EVENTS.PAYMENT_CALLBACK_APPLIED, {
        orderNo: outcome.orderNo, callbackToken: normalized.callbackToken,
        providerTransactionId: outcome.providerTransactionId, amountCents: outcome.amountCents,
        from: 'pending_payment', to: 'paid',
      });
      sendJson(ctx.res, 200, {
        result: 'applied', duplicate: false, orderNo: outcome.orderNo, status: 'paid',
        providerTransactionId: outcome.providerTransactionId, amountCents: outcome.amountCents,
        paidAt: outcome.paidAt, order: outcome.order,
      });
    },
  },
  {
    method: 'POST',
    path: '/api/orders/:id/pay',
    handler(ctx) {
      const user = requireUser(ctx);
      const order = findByIdOrNo(ctx.db, ctx.params.id);
      if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: ctx.params.id } });
      ctx.orderNo = order.order_no;
      if (user.id !== order.buyer_id) {
        throw forbiddenError(ctx, 'order.buyer', '仅买家可支付该订单', { orderId: order.id });
      }
      const outcome = payOrderSandbox(ctx.db, {
        orderId: order.id, buyerId: user.id, secret: ctx.config.paymentWebhookSecret, ip: ctx.clientIp,
      });
      ctx.logger.info(LOG_EVENTS.PAYMENT_CALLBACK_APPLIED, {
        orderNo: outcome.orderNo, providerTransactionId: outcome.providerTransactionId,
        amountCents: outcome.amountCents, from: 'pending_payment', to: 'paid',
      });
      sendJson(ctx.res, 200, { order: outcome.order, payment: outcome.payment });
    },
  },
];

export default { routes };
