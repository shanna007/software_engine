// AC-06（FR-06 / NFR-03 / NFR-07）：支付回调 HMAC 验签、报文校验、持久化幂等去重、并发回调仅入账一次、重启后重放仍幂等。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { makeTempEnv, startServer, call, login, publishAndApprove, withDb, sleep, ROOT } from '../test-support/harness.mjs';

const SECRET = 'payment-idempotent-test-secret';
const ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员', PAYMENT_WEBHOOK_SECRET: SECRET };
const sign = (raw, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const cbRaw = (fields) => JSON.stringify(fields);
const cbHeaders = (raw, token, sig = sign(raw)) => ({
  'content-type': 'application/json', 'x-payment-signature': sig, ...(token ? { 'x-payment-token': token } : {}),
});
async function waitRecords(srv, predicate, expected, label, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hits = srv.records().filter(predicate);
    if (hits.length >= expected) return hits;
    if (Date.now() > deadline) throw new Error(`等待日志超时(${hits.length}/${expected})：${label}\n${srv.logs().slice(-1500)}`);
    await sleep(25);
  }
}
async function setup(base, sellerId, buyerId, stock) {
  const admin = await login(base, 'admin', '任意');
  const seller = await login(base, sellerId, '支付卖家');
  const buyer = await login(base, buyerId, '支付买家');
  const product = await publishAndApprove(base, seller.token, admin.token, {
    title: '幂等测试教材', description: '支付回调测试', condition: 'good', price: '19.90', campus: '东校区', stock,
  });
  return { admin, seller, buyer, product };
}

test('AC-06 支付回调签名校验、非法报文/拒绝/失败路径与持久化幂等去重（不重复入账、不重复发货）', async () => {
  const env = makeTempEnv('campus-w5-pay-', ENV);
  const srv = await startServer(env.env);
  try {
    const { buyer, product } = await setup(srv.base, '2023501', '2023502', 20);
    const outsider = await login(srv.base, '2023503', '无关用户');
    const mkOrder = async () => {
      const res = await call(srv.base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId: product.id, quantity: 1 }] } });
      assert.equal(res.status, 201, res.text);
      const pay = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM payments WHERE order_id = ?').get(res.body.order.id));
      assert.deepEqual([pay.status, pay.amount_cents], ['pending', 1990]);
      return { order: res.body.order, pay };
    };
    const counts = () => withDb(env.dbPath, (db) => ({
      callbacks: db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n,
      audits: db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n,
      succeeded: db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.succeeded'").get().n,
    }));
    const snap = (orderId) => withDb(env.dbPath, (db) => ({
      order: { ...db.prepare('SELECT status, paid_at FROM orders WHERE id = ?').get(orderId) },
      payment: { ...db.prepare('SELECT status, provider_transaction_id, paid_at FROM payments WHERE order_id = ?').get(orderId) },
    }));

    // A. 验签失败（错误密钥/伪造签名/缺签名头/格式非法/篡改报文）：401 且零写入、不消耗令牌
    const { order: o1, pay: pay1 } = await mkOrder();
    const good = cbRaw({ callbackToken: pay1.callback_token, orderNo: o1.orderNo, amountCents: 1990, providerTransactionId: 'sbx_tx_w5_0001', status: 'succeeded' });
    const base0 = counts();
    const badCases = [
      cbHeaders(good, pay1.callback_token, sign(good, 'wrong-secret')),
      cbHeaders(good, pay1.callback_token, `sha256=${'0'.repeat(64)}`),
      { 'content-type': 'application/json' },
      cbHeaders(good, pay1.callback_token, 'sha256=not-a-hex'),
    ];
    for (const headers of badCases) {
      const r = await call(srv.base, 'POST', '/api/payments/callback', { raw: good, headers });
      assert.deepEqual([r.status, r.body.code, r.body.error.code], [401, 'PAYMENT_INVALID_SIGNATURE', 'PAYMENT_INVALID_SIGNATURE'], r.text);
    }
    const tampered = await call(srv.base, 'POST', '/api/payments/callback', { raw: good.replace('1990', '1'), headers: cbHeaders(good, pay1.callback_token) });
    assert.equal(tampered.status, 401, tampered.text);
    assert.deepEqual(counts(), base0, '验签失败不得写入幂等行/支付/审计');
    assert.equal(snap(o1.id).order.status, 'pending_payment');

    // 合法签名首次回调 → applied；篡改签名尝试过的同一 callbackToken 未被消耗
    const applied = await call(srv.base, 'POST', '/api/payments/callback', { raw: good, headers: cbHeaders(good, pay1.callback_token) });
    assert.equal(applied.status, 200, applied.text);
    assert.deepEqual([applied.body.result, applied.body.duplicate, applied.body.orderNo, applied.body.status, applied.body.providerTransactionId], ['applied', false, o1.orderNo, 'paid', 'sbx_tx_w5_0001']);
    assert.equal(applied.body.order.status, 'paid');
    const firstRow = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM payment_callbacks WHERE callback_token = ?').get(pay1.callback_token));
    assert.deepEqual([firstRow.result, firstRow.status, firstRow.amount_cents, firstRow.reject_reason], ['applied', 'succeeded', 1990, null]);
    const paidSnap = snap(o1.id);
    assert.equal(paidSnap.order.status, 'paid');
    assert.ok(paidSnap.order.paid_at && paidSnap.payment.paid_at);
    assert.equal(paidSnap.payment.status, 'succeeded');
    assert.equal(paidSnap.payment.provider_transaction_id, 'sbx_tx_w5_0001');
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT stock FROM products WHERE id = ?').get(product.id).stock), 19, '仅首次入账扣减库存');

    // 重复回调（完全相同 / 同令牌改报文）→ duplicate：不重复入账、不重复发货、不新增幂等行/审计
    const dupSame = await call(srv.base, 'POST', '/api/payments/callback', { raw: good, headers: cbHeaders(good, pay1.callback_token) });
    assert.deepEqual([dupSame.status, dupSame.body.result, dupSame.body.duplicate, dupSame.body.orderNo, dupSame.body.status, dupSame.body.callbackResult, dupSame.body.firstSeenAt],
      [200, 'duplicate', true, o1.orderNo, 'succeeded', 'applied', firstRow.received_at], dupSame.text);
    const altered = cbRaw({ callbackToken: pay1.callback_token, orderNo: o1.orderNo, amountCents: 1, providerTransactionId: 'sbx_tx_evil', status: 'failed' });
    const dupAltered = await call(srv.base, 'POST', '/api/payments/callback', { raw: altered, headers: cbHeaders(altered, pay1.callback_token) });
    assert.equal(dupAltered.status, 200, dupAltered.text);
    assert.deepEqual([dupAltered.body.result, dupAltered.body.duplicate, dupAltered.body.status, dupAltered.body.callbackResult], ['duplicate', true, 'succeeded', 'applied']);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE callback_token = ?').get(pay1.callback_token).n), 1);
    assert.deepEqual(snap(o1.id), paidSnap, '重复回调不得改动订单/支付状态与入账时间');
    const auditO1 = withDb(env.dbPath, (db) => ({
      succeeded: db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.succeeded' AND order_no = ?").get(o1.orderNo).n,
      transitions: db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'order.status_changed' AND order_no = ?").get(o1.orderNo).n,
    }));
    assert.deepEqual(auditO1, { succeeded: 1, transitions: 0 });

    // B. 合法签名但报文非法：400 且零写入；令牌未被消耗（随后以 x-payment-token 头提交仍可入账）
    const { order: o2, pay: pay2 } = await mkOrder();
    const t2 = pay2.callback_token;
    const beforeB = counts();
    const noToken = cbRaw({ orderNo: o2.orderNo, amountCents: 1990, providerTransactionId: 'sbx_tx_w5_0002', status: 'succeeded' });
    const missing = await call(srv.base, 'POST', '/api/payments/callback', { raw: noToken, headers: cbHeaders(noToken, null) });
    assert.deepEqual([missing.status, missing.body.code], [400, 'PAYMENT_TOKEN_MISSING'], missing.text);
    const badPayloads = [
      cbRaw({ callbackToken: t2, orderNo: o2.orderNo, amountCents: 0, providerTransactionId: 'x', status: 'succeeded' }),
      cbRaw({ callbackToken: t2, orderNo: o2.orderNo, amountCents: '1990', providerTransactionId: 'x', status: 'succeeded' }),
      cbRaw({ callbackToken: t2, orderNo: o2.orderNo, amountCents: 1990, providerTransactionId: 'x', status: 'pending' }),
      cbRaw({ callbackToken: t2, orderNo: o2.orderNo, amountCents: 1990, status: 'succeeded' }),
      '{not-json',
    ];
    for (const raw of badPayloads) {
      const r = await call(srv.base, 'POST', '/api/payments/callback', { raw, headers: cbHeaders(raw, t2) });
      assert.deepEqual([r.status, r.body.code], [400, 'PAYMENT_CALLBACK_INVALID'], `${raw} → ${r.text}`);
    }
    assert.deepEqual(counts(), beforeB, '非法报文不得写入幂等行/审计');
    const viaHeader = cbRaw({ orderNo: o2.orderNo, amountCents: 1990, providerTransactionId: 'sbx_tx_w5_0002', status: 'succeeded' });
    const applied2 = await call(srv.base, 'POST', '/api/payments/callback', { raw: viaHeader, headers: cbHeaders(viaHeader, t2) });
    assert.deepEqual([applied2.status, applied2.body.result], [200, 'applied'], applied2.text);
    assert.deepEqual(withDb(env.dbPath, (db) => db.prepare('SELECT callback_token, result, status FROM payment_callbacks WHERE order_id = ?').all(o2.id).map((r) => ({ ...r }))),
      [{ callback_token: t2, result: 'applied', status: 'succeeded' }]);

    // 订单不存在 → 404 且不落幂等行
    const ghostRaw = cbRaw({ callbackToken: 'ghost_token_never_consumed_0001', orderNo: 'ORD-NOT-EXIST-0001', amountCents: 1990, providerTransactionId: 'sbx_tx_ghost', status: 'succeeded' });
    const ghost = await call(srv.base, 'POST', '/api/payments/callback', { raw: ghostRaw, headers: cbHeaders(ghostRaw, 'ghost_token_never_consumed_0001') });
    assert.deepEqual([ghost.status, ghost.body.code], [404, 'ORDER_NOT_FOUND'], ghost.text);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE callback_token = ?').get('ghost_token_never_consumed_0001').n), 0);

    // C. 金额不符 → 409 + rejected 幂等行；同令牌修正重放仍 duplicate；failed 回调只落幂等行不入账
    const { order: o3, pay: pay3 } = await mkOrder();
    const t3 = pay3.callback_token;
    const mismatchRaw = cbRaw({ callbackToken: t3, orderNo: o3.orderNo, amountCents: 1989, providerTransactionId: 'sbx_tx_w5_0003', status: 'succeeded' });
    const mismatch = await call(srv.base, 'POST', '/api/payments/callback', { raw: mismatchRaw, headers: cbHeaders(mismatchRaw, t3) });
    assert.deepEqual([mismatch.status, mismatch.body.code], [409, 'PAYMENT_AMOUNT_MISMATCH'], mismatch.text);
    const rejectedRow = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM payment_callbacks WHERE callback_token = ?').get(t3));
    assert.deepEqual([rejectedRow.result, rejectedRow.status, rejectedRow.reject_reason], ['rejected', 'succeeded', 'PAYMENT_AMOUNT_MISMATCH']);
    const o3State = () => withDb(env.dbPath, (db) => ({
      order: db.prepare('SELECT status FROM orders WHERE id = ?').get(o3.id).status,
      payment: db.prepare('SELECT status FROM payments WHERE order_id = ?').get(o3.id).status,
      audits: db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.succeeded' AND order_no = ?").get(o3.orderNo).n,
      rows: db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE order_id = ?').get(o3.id).n,
    }));
    assert.deepEqual(o3State(), { order: 'pending_payment', payment: 'pending', audits: 0, rows: 1 });
    const correctedRaw = cbRaw({ callbackToken: t3, orderNo: o3.orderNo, amountCents: 1990, providerTransactionId: 'sbx_tx_w5_0003', status: 'succeeded' });
    const corrected = await call(srv.base, 'POST', '/api/payments/callback', { raw: correctedRaw, headers: cbHeaders(correctedRaw, t3) });
    assert.deepEqual([corrected.status, corrected.body.result, corrected.body.duplicate, corrected.body.callbackResult], [200, 'duplicate', true, 'rejected'], corrected.text);
    assert.deepEqual(o3State(), { order: 'pending_payment', payment: 'pending', audits: 0, rows: 1 });
    const failToken = 'fail_callback_token_0003';
    const failedRaw = cbRaw({ callbackToken: failToken, orderNo: o3.orderNo, amountCents: 1990, status: 'failed' });
    const failed = await call(srv.base, 'POST', '/api/payments/callback', { raw: failedRaw, headers: cbHeaders(failedRaw, failToken) });
    assert.deepEqual([failed.status, failed.body.result, failed.body.duplicate, failed.body.status, failed.body.order.status], [200, 'applied', false, 'failed', 'pending_payment'], failed.text);
    assert.deepEqual(withDb(env.dbPath, (db) => { const r = db.prepare('SELECT status, result FROM payment_callbacks WHERE callback_token = ?').get(failToken); return [r.status, r.result]; }), ['failed', 'applied']);
    const failedDup = await call(srv.base, 'POST', '/api/payments/callback', { raw: failedRaw, headers: cbHeaders(failedRaw, failToken) });
    assert.deepEqual([failedDup.status, failedDup.body.result, failedDup.body.status, failedDup.body.callbackResult], [200, 'duplicate', 'failed', 'applied'], failedDup.text);
    assert.deepEqual(o3State(), { order: 'pending_payment', payment: 'pending', audits: 0, rows: 2 });
    const okToken = 'ok_after_failed_token_0003';
    const okRaw = cbRaw({ callbackToken: okToken, orderNo: o3.orderNo, amountCents: 1990, providerTransactionId: 'sbx_tx_w5_0004', status: 'succeeded' });
    const okAfter = await call(srv.base, 'POST', '/api/payments/callback', { raw: okRaw, headers: cbHeaders(okRaw, okToken) });
    assert.deepEqual([okAfter.status, okAfter.body.result, okAfter.body.status], [200, 'applied', 'paid'], okAfter.text);
    assert.deepEqual(o3State(), { order: 'paid', payment: 'succeeded', audits: 1, rows: 3 });

    // D. 沙箱 /pay 走同一处理函数并写幂等行；用其回调令牌重放 → duplicate；重复 /pay → 409
    const { order: o4 } = await mkOrder();
    const paid = await call(srv.base, 'POST', `/api/orders/${o4.id}/pay`, { token: buyer.token });
    assert.deepEqual([paid.status, paid.body.order.status, paid.body.payment.status], [200, 'paid', 'succeeded'], paid.text);
    const payRow = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM payment_callbacks WHERE order_id = ?').get(o4.id));
    assert.equal(payRow.result, 'applied');
    const payToken = payRow.callback_token;
    const payRaw = cbRaw({ callbackToken: payToken, orderNo: o4.orderNo, amountCents: 1990, providerTransactionId: payRow.provider_transaction_id, status: 'succeeded' });
    const payReplay = await call(srv.base, 'POST', '/api/payments/callback', { raw: payRaw, headers: cbHeaders(payRaw, payToken) });
    assert.deepEqual([payReplay.status, payReplay.body.result, payReplay.body.duplicate], [200, 'duplicate', true], payReplay.text);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE order_id = ?').get(o4.id).n), 1);
    const payAgain = await call(srv.base, 'POST', `/api/orders/${o4.id}/pay`, { token: buyer.token });
    assert.deepEqual([payAgain.status, payAgain.body.code], [409, 'ORDER_ALREADY_PAID'], payAgain.text);
    assert.equal(withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.succeeded' AND order_no = ?").get(o4.orderNo).n), 1);
    assert.equal((await call(srv.base, 'POST', `/api/orders/${o4.id}/pay`, { token: outsider.token })).status, 403);

    // E. 结构化日志：签名失败/非法报文无 payment.callback.* 事件；applied 仅首次；callbackToken 值脱敏
    await waitRecords(srv, (r) => r.event === 'payment.callback.duplicate' && r.orderNo === o1.orderNo && r.firstSeenAt, 2, 'o1 duplicate');
    await waitRecords(srv, (r) => r.event === 'payment.callback.applied' && r.orderNo === o3.orderNo, 1, 'o3 applied');
    await waitRecords(srv, (r) => r.event === 'payment.callback.rejected' && r.orderNo === o3.orderNo, 1, 'o3 rejected');
    await waitRecords(srv, (r) => r.event === 'authz.forbidden', 1, 'outsider pay forbidden');
    await sleep(120);
    const recs = srv.records();
    const byOrder = (orderNo, event) => recs.filter((r) => r.orderNo === orderNo && r.event === event);
    assert.deepEqual([byOrder(o1.orderNo, 'payment.callback.received').length, byOrder(o1.orderNo, 'payment.callback.applied').length, byOrder(o1.orderNo, 'payment.callback.duplicate').length], [3, 1, 2]);
    assert.deepEqual([byOrder(o2.orderNo, 'payment.callback.received').length, byOrder(o2.orderNo, 'payment.callback.applied').length], [1, 1]);
    assert.deepEqual([byOrder(o3.orderNo, 'payment.callback.received').length, byOrder(o3.orderNo, 'payment.callback.applied').length, byOrder(o3.orderNo, 'payment.callback.duplicate').length, byOrder(o3.orderNo, 'payment.callback.rejected').length], [5, 1, 2, 1]);
    assert.deepEqual([byOrder(o3.orderNo, 'payment.callback.rejected')[0].level, byOrder(o3.orderNo, 'payment.callback.rejected')[0].code], ['warn', 'PAYMENT_AMOUNT_MISMATCH']);
    const appliedLog = byOrder(o1.orderNo, 'payment.callback.applied')[0];
    assert.deepEqual([appliedLog.from, appliedLog.to, appliedLog.providerTransactionId, appliedLog.amountCents], ['pending_payment', 'paid', 'sbx_tx_w5_0001', 1990]);
    // received 仅来自合法回调：o1 3 + o2 1 + ghost 1 + o3 5 + o4 重放 1 = 11
    assert.equal(recs.filter((r) => r.event === 'payment.callback.received').length, 11);
    assert.ok(byOrder('ORD-NOT-EXIST-0001', 'payment.callback.received').length === 1 && byOrder('ORD-NOT-EXIST-0001', 'payment.callback.applied').length === 0);
    for (const r of recs.filter((x) => x.event.startsWith('payment.callback.'))) {
      if (r.event !== 'payment.callback.applied' || 'callbackToken' in r) assert.equal(r.callbackToken, '[REDACTED]', `${r.event} 的 callbackToken 值必须脱敏`);
    }
    assert.equal(srv.logs().includes(SECRET), false, '日志不得包含回调密钥');
    for (const tok of [pay1.callback_token, t2, t3, failToken, okToken, payToken]) assert.equal(srv.logs().includes(tok), false, '日志不得包含原始回调令牌');
  } finally {
    await srv.stop();
    env.cleanup();
  }
});

test('AC-06 同一令牌 12 并发 HTTP 回调仅入账一次；重启后重放与 6 个独立 SQLite 连接并发仍幂等', async () => {
  const env = makeTempEnv('campus-w5-pay-restart-', ENV);
  let srv = await startServer(env.env);
  try {
    const { buyer, product } = await setup(srv.base, '2023511', '2023512', 5);
    const other = await login(srv.base, '2023513', '并发买家乙');
    // 订单 1（2 件 × 19.90）：同一 callbackToken 12 个并发 HTTP 回调 → 恰好 1 applied / 11 duplicate
    const created1 = await call(srv.base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId: product.id, quantity: 2 }] } });
    assert.equal(created1.status, 201, created1.text);
    const order1 = created1.body.order;
    const pay1 = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM payments WHERE order_id = ?').get(order1.id));
    assert.equal(pay1.amount_cents, 3980);
    const raw1 = cbRaw({ callbackToken: pay1.callback_token, orderNo: order1.orderNo, amountCents: 3980, providerTransactionId: 'sbx_tx_w5_conc_0001', status: 'succeeded' });
    const headers1 = cbHeaders(raw1, pay1.callback_token);
    const responses = await Promise.all(Array.from({ length: 12 }, () => call(srv.base, 'POST', '/api/payments/callback', { raw: raw1, headers: headers1 })));
    const applied = responses.filter((r) => r.status === 200 && r.body.result === 'applied' && r.body.duplicate === false);
    const dups = responses.filter((r) => r.status === 200 && r.body.result === 'duplicate' && r.body.duplicate === true);
    assert.equal(applied.length, 1, `恰好 1 个 applied，实际 ${applied.length}；异常响应：${responses.filter((r) => !r.body || !r.body.result).map((r) => `${r.status}:${r.text.slice(0, 80)}`).join(' | ')}`);
    assert.equal(dups.length, 11);
    assert.ok(dups.every((d) => d.body.orderNo === order1.orderNo && d.body.status === 'succeeded'));
    const snapshot = (orderId, orderNo, token) => withDb(env.dbPath, (db) => ({
      callbacks: db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE callback_token = ?').get(token).n,
      payment: { ...db.prepare('SELECT status, provider_transaction_id, paid_at FROM payments WHERE order_id = ?').get(orderId) },
      order: { ...db.prepare('SELECT status, paid_at FROM orders WHERE id = ?').get(orderId) },
      succeeded: db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.succeeded' AND order_no = ?").get(orderNo).n,
      audits: db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n,
      auditIds: db.prepare('SELECT id FROM audit_logs ORDER BY id').all().map((r) => r.id),
      stock: db.prepare('SELECT stock FROM products WHERE id = ?').get(product.id).stock,
    }));
    const before = snapshot(order1.id, order1.orderNo, pay1.callback_token);
    assert.deepEqual([before.callbacks, before.payment.status, before.payment.provider_transaction_id, before.order.status, before.succeeded, before.stock], [1, 'succeeded', 'sbx_tx_w5_conc_0001', 'paid', 1, 3], '仅入账一次：不重复入账/不重复扣库存发货');
    assert.ok(before.order.paid_at && before.payment.paid_at);
    await waitRecords(srv, (r) => r.event === 'payment.callback.duplicate' && r.orderNo === order1.orderNo, 11, '并发 duplicate 日志');
    await sleep(120);
    const recs = srv.records().filter((r) => r.orderNo === order1.orderNo && r.event.startsWith('payment.callback.'));
    assert.equal(recs.filter((r) => r.event === 'payment.callback.applied').length, 1);
    assert.equal(recs.filter((r) => r.event === 'payment.callback.duplicate').length, 11);

    // 重启（同一 DB_PATH）：重放同一回调仍 duplicate，幂等行/支付/订单/审计/库存完全不变
    const receivedAt = withDb(env.dbPath, (db) => db.prepare('SELECT received_at FROM payment_callbacks WHERE callback_token = ?').get(pay1.callback_token).received_at);
    await srv.stop();
    srv = await startServer(env.env);
    const replay = await Promise.all(Array.from({ length: 3 }, () => call(srv.base, 'POST', '/api/payments/callback', { raw: raw1, headers: headers1 })));
    for (const r of replay) {
      assert.equal(r.status, 200, r.text);
      assert.deepEqual([r.body.result, r.body.duplicate, r.body.orderNo, r.body.status, r.body.firstSeenAt], ['duplicate', true, order1.orderNo, 'succeeded', receivedAt]);
      assert.equal(r.body.order.status, 'paid');
    }
    assert.deepEqual(snapshot(order1.id, order1.orderNo, pay1.callback_token), before, '重启后重复回调不得改变幂等行/支付/订单/审计/库存');
    await waitRecords(srv, (r) => r.event === 'payment.callback.duplicate' && r.orderNo === order1.orderNo && r.firstSeenAt === receivedAt, 3, '重启后 duplicate 日志');
    await sleep(120);
    const post = srv.records().filter((r) => r.orderNo === order1.orderNo && r.event.startsWith('payment.callback.'));
    assert.equal(post.filter((r) => r.event === 'payment.callback.applied').length, 0, '幂等记录若只在内存中，重启后会重新输出 applied');
    assert.equal(post.filter((r) => r.event === 'payment.callback.duplicate').length, 3);
    assert.equal((await call(srv.base, 'POST', `/api/orders/${order1.id}/pay`, { token: buyer.token })).status, 409, '重启后已支付订单仍不可重复支付');

    // 订单 2（1 件）：6 个 worker_threads 各开独立 SQLite 连接并发调用 applyPaymentCallback → 仅 1 个 applied
    const created2 = await call(srv.base, 'POST', '/api/orders', { token: other.token, body: { items: [{ productId: product.id, quantity: 1 }] } });
    assert.equal(created2.status, 201, created2.text);
    const order2 = created2.body.order;
    const pay2 = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM payments WHERE order_id = ?').get(order2.id));
    const payload = { callbackToken: pay2.callback_token, orderNo: order2.orderNo, amountCents: 1990, providerTransactionId: 'sbx_tx_w5_conc_0002', status: 'succeeded' };
    const dataUrl = pathToFileURL(path.join(ROOT, 'src', 'data', 'index.mjs')).href;
    const workerSource = `import { parentPort, workerData } from 'node:worker_threads';
      const data = await import(workerData.dataUrl);
      const db = data.openDatabase(workerData.dbPath);
      try { const o = data.applyPaymentCallback(db, workerData.payload, { ip: '127.0.0.1' }); parentPort.postMessage({ ok: true, result: o.result, duplicate: o.duplicate === true }); }
      catch (e) { parentPort.postMessage({ ok: false, code: e?.code ?? String(e?.message ?? e) }); }
      finally { data.closeDatabase(db); }`;
    const workerUrl = new URL(`data:text/javascript;base64,${Buffer.from(workerSource, 'utf8').toString('base64')}`);
    const runWorker = () => new Promise((resolve, reject) => {
      const worker = new Worker(workerUrl, { workerData: { dataUrl, dbPath: env.dbPath, payload } });
      worker.once('message', (msg) => { worker.terminate(); resolve(msg); });
      worker.once('error', reject);
    });
    const outcomes = await Promise.all(Array.from({ length: 6 }, runWorker));
    assert.equal(outcomes.filter((o) => o.ok && o.result === 'applied' && o.duplicate === false).length, 1, `多连接并发恰好 1 个 applied：${JSON.stringify(outcomes)}`);
    assert.equal(outcomes.filter((o) => o.ok && o.result === 'duplicate' && o.duplicate === true).length, 5);
    const snap2 = withDb(env.dbPath, (db) => ({
      callbacks: db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE callback_token = ?').get(pay2.callback_token).n,
      order: db.prepare('SELECT status FROM orders WHERE id = ?').get(order2.id).status,
      payment: db.prepare('SELECT status FROM payments WHERE order_id = ?').get(order2.id).status,
      succeeded: db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.succeeded' AND order_no = ?").get(order2.orderNo).n,
      stock: db.prepare('SELECT stock FROM products WHERE id = ?').get(product.id).stock,
    }));
    assert.deepEqual({ ...snap2 }, { callbacks: 1, order: 'paid', payment: 'succeeded', succeeded: 1, stock: 2 });
  } finally { await srv.stop(); env.cleanup(); }
});
