/**
 * FR-06 sandbox payment callback service with persistent idempotency.
 *
 * Flow (all inside ONE SQLite write transaction after raw-body signature check):
 *   1. Verify HMAC over the exact raw bytes -> 401 PAYMENT_SIGNATURE_INVALID.
 *   2. Parse + validate payload -> 400 PAYMENT_CALLBACK_INVALID.
 *   3. Look up payment_callbacks(provider, callback_token):
 *        - same payload hash  -> return persisted first response, duplicate:true
 *        - other payload hash -> 409 PAYMENT_CALLBACK_TOKEN_CONFLICT
 *   4. New token: load order, verify amount + pending_payment, update
 *      payments/orders, append order_events + audit_logs, insert callback row.
 * Because the decision and the insert share one transaction and one UNIQUE
 * constraint, replays after a crash/restart can never credit or ship twice.
 */
import {
  AUDIT_ACTIONS,
  AppError,
  ERROR_CODES,
  LOG_EVENTS,
  appendAuditLog,
  createSandboxCallback,
  logEvent,
  parsePaymentCallback,
  resolvePaymentSecret,
  withWriteTransaction,
} from '../shared/index.mjs';
import { assertCallbackSignature, signCallbackBody } from './signature.mjs';
import { findOrderRow, loadPublicOrder } from './order-lookup.mjs';

function insertCallbackRow(db, payload, order, data, timestamp) {
  db.prepare(`
    INSERT INTO payment_callbacks
      (provider, callback_token, order_id, order_no, amount_cents, payload_hash, result,
       http_status, response_json, received_at, processed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    payload.provider, payload.callbackToken, order.id, order.order_no, payload.amountCents,
    payload.rawHash, data.result === 'applied' ? 'applied' : 'rejected', data.httpStatus,
    JSON.stringify(data), timestamp, timestamp,
  );
}

function applyCallbackInTransaction(db, payload, { requestId, now }) {
  const timestamp = new Date(now).toISOString();
  const existing = db.prepare(
    'SELECT * FROM payment_callbacks WHERE provider = ? AND callback_token = ?',
  ).get(payload.provider, payload.callbackToken);
  if (existing) {
    if (existing.payload_hash !== payload.rawHash) {
      throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_TOKEN_CONFLICT, {
        details: { callbackToken: payload.callbackToken },
      });
    }
    const stored = JSON.parse(existing.response_json);
    return { ...stored, duplicate: true, httpStatus: existing.http_status };
  }

  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(payload.orderNo);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, { details: { orderNo: payload.orderNo } });
  if (payload.amountCents !== order.total_amount_cents) {
    throw new AppError(ERROR_CODES.PAYMENT_AMOUNT_MISMATCH, {
      message: '支付金额与订单金额不一致',
      details: { expectedCents: order.total_amount_cents, receivedCents: payload.amountCents },
    });
  }
  if (order.status !== 'pending_payment') {
    throw new AppError(ERROR_CODES.PAYMENT_ORDER_NOT_PAYABLE, {
      message: `订单状态 ${order.status} 不接受支付回调`,
      details: { status: order.status },
    });
  }
  const payment = db.prepare('SELECT * FROM payments WHERE order_id = ?').get(order.id);
  if (!payment) throw new AppError(ERROR_CODES.PAYMENT_ORDER_NOT_PAYABLE, { details: { orderId: order.id } });

  if (payload.status === 'failed') {
    if (payment.status === 'pending') {
      db.prepare("UPDATE payments SET status = 'failed', updated_at = ? WHERE id = ?").run(timestamp, payment.id);
    }
    const data = {
      applied: false, duplicate: false, result: 'applied', orderNo: order.order_no,
      orderStatus: order.status, paymentStatus: 'failed', amountCents: payload.amountCents,
      callbackToken: payload.callbackToken, httpStatus: 200,
    };
    insertCallbackRow(db, payload, order, data, timestamp);
    return data;
  }

  const paidAt = payload.paidAt ?? timestamp;
  db.prepare(`
    UPDATE payments SET status = 'succeeded', provider_txn_id = ?, paid_at = ?, updated_at = ?
    WHERE order_id = ?
  `).run(payload.providerTxnId ?? null, paidAt, timestamp, order.id);
  db.prepare(`
    UPDATE orders SET status = 'paid', paid_at = ?, updated_at = ?, version = version + 1
    WHERE id = ? AND status = 'pending_payment'
  `).run(paidAt, timestamp, order.id);
  db.prepare(`
    INSERT INTO order_events (order_id, from_status, to_status, action, actor_id, actor_role, reason, created_at)
    VALUES (?, 'pending_payment', 'paid', 'pay', NULL, 'system', ?, ?)
  `).run(order.id, '支付回调确认', timestamp);
  appendAuditLog(db, {
    actorId: null,
    actorRole: 'system',
    action: AUDIT_ACTIONS.PAYMENT_CALLBACK,
    objectType: 'order',
    objectId: order.id,
    orderNo: order.order_no,
    before: { status: 'pending_payment', paymentStatus: payment.status },
    after: {
      status: 'paid', paymentStatus: 'succeeded', amountCents: payload.amountCents,
      provider: payload.provider, callbackToken: payload.callbackToken,
    },
    requestId,
    now,
  });
  const data = {
    applied: true, duplicate: false, result: 'applied', orderNo: order.order_no,
    orderStatus: 'paid', paymentStatus: 'succeeded', amountCents: payload.amountCents,
    callbackToken: payload.callbackToken, paidAt, httpStatus: 200,
  };
  insertCallbackRow(db, payload, order, data, timestamp);
  return data;
}

/**
 * Verify + apply one signed payment callback. Duplicate tokens return the
 * persisted first response; conflicting payloads raise 409.
 */
export function processPaymentCallback(db, {
  rawBody,
  signature,
  env = process.env,
  requestId = null,
  now = new Date(),
} = {}) {
  const secret = resolvePaymentSecret(env);
  let payload = null;
  let outcome;
  try {
    assertCallbackSignature({ rawBody, signature, secret });
    payload = parsePaymentCallback(rawBody);
    outcome = withWriteTransaction(db, () => applyCallbackInTransaction(db, payload, { requestId, now }));
  } catch (error) {
    logEvent(LOG_EVENTS.PAYMENT_CALLBACK, {
      level: 'warn',
      ...(payload ? {
        orderNo: payload.orderNo,
        provider: payload.provider,
        callbackToken: payload.callbackToken,
        amountCents: payload.amountCents,
        status: payload.status,
      } : {}),
      result: 'rejected',
      errorCode: error instanceof AppError ? error.code : 'INTERNAL_ERROR',
      requestId,
    });
    throw error;
  }

  logEvent(LOG_EVENTS.PAYMENT_CALLBACK, {
    orderNo: payload.orderNo,
    provider: payload.provider,
    callbackToken: payload.callbackToken,
    amountCents: payload.amountCents,
    status: payload.status,
    result: outcome.duplicate ? 'duplicate' : 'applied',
    requestId,
  });
  return outcome;
}

/** Browser "模拟支付" flow: build a signed sandbox callback and process it. */
export function sandboxPay(db, {
  user,
  idOrOrderNo,
  env = process.env,
  requestId = null,
  now = new Date(),
} = {}) {
  const order = findOrderRow(db, idOrOrderNo);
  if (Number(order.buyer_id) !== Number(user.id)) {
    throw new AppError(ERROR_CODES.ORDER_FORBIDDEN, {
      message: '只有订单买家可以发起支付',
      details: { requiredRoles: ['buyer'], actualRole: user.role },
    });
  }
  if (order.status !== 'pending_payment') {
    throw new AppError(ERROR_CODES.PAYMENT_ORDER_NOT_PAYABLE, {
      message: `订单状态 ${order.status} 不可支付`,
      details: { status: order.status },
    });
  }
  const secret = resolvePaymentSecret(env);
  const callback = createSandboxCallback(
    { orderNo: order.order_no, amountCents: order.total_amount_cents, now: new Date(now).getTime() },
    secret,
  );
  const outcome = processPaymentCallback(db, {
    rawBody: callback.rawBody,
    signature: callback.signature ?? signCallbackBody(callback.rawBody, secret),
    env,
    requestId,
    now,
  });
  const { httpStatus, ...data } = outcome;
  return { ...data, httpStatus, order: loadPublicOrder(db, order.id) };
}
