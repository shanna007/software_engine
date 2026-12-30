// AC-14（NFR-03 / NFR-05 / FR-04 / FR-06）：20 并发 HTTP 下单不超卖、10 并发同令牌回调仅入账一次、多连接 worker_threads 并发下单、取消回补、200 并发浏览。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  makeTempEnv, startServer, call, login, publishAndApprove, withDb, ROOT,
} from '../test-support/harness.mjs';

const SECRET = 'concurrency-webhook-secret';
const ADMIN_ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' };

async function makeBuyers(base, prefix, n) {
  const buyers = [];
  for (let i = 0; i < n; i += 1) {
    const res = await login(base, `${prefix}${String(i).padStart(4, '0')}`, `并发买家${i}`);
    assert.equal(res.res.status, 200, res.res.text);
    buyers.push(res);
  }
  return buyers;
}

test('AC-14 20 并发 HTTP 下单（库存 5）不超卖 + 10 并发回调幂等 + 整单回滚 + 取消回补 + 200 并发浏览', async () => {
  const env = makeTempEnv('campus-w3-conc-', { ...ADMIN_ENV, PAYMENT_WEBHOOK_SECRET: SECRET });
  const srv = await startServer(env.env);
  try {
    const admin = await login(srv.base, 'admin', '任意');
    const seller = await login(srv.base, '2023081', '并发卖家');
    const product = await publishAndApprove(srv.base, seller.token, admin.token, {
      title: '限量五件教材', description: '并发下单测试', condition: 'good', price: '12.50', campus: '东校区', category: '教材', department: '计算机', stock: 5,
    });
    const buyers = await makeBuyers(srv.base, 'CB', 20);
    const stockOf = (id) => withDb(env.dbPath, (db) => db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock);
    const countRows = (sql, ...args) => withDb(env.dbPath, (db) => db.prepare(sql).get(...args).n);

    // 1) 20 个并发 HTTP POST /api/orders（每单 1 件，库存 5）同时到达
    const results = await Promise.all(buyers.map((b) => call(srv.base, 'POST', '/api/orders', {
      token: b.token, body: { items: [{ productId: product.id, quantity: 1 }] },
    })));
    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);
    assert.equal(created.length, 5, `恰好 5 个 201，实际 ${created.length}；其他状态：${results.filter((r) => r.status !== 201 && r.status !== 409).map((r) => r.status).join(',')}`);
    assert.equal(rejected.length, 15);
    for (const r of rejected) {
      assert.equal(r.body.code, 'ORDER_INSUFFICIENT_STOCK');
      assert.ok(Array.isArray(r.body.details.shortages) && r.body.details.shortages[0].productId === product.id);
      assert.equal(r.body.details.shortages[0].requested, 1);
    }
    // 独立 SQLite 连接核对不变量：库存 0、订单 5、明细数量和 5、支付单 5、无负库存
    const snap = withDb(env.dbPath, (db) => ({
      stock: db.prepare('SELECT stock FROM products WHERE id = ?').get(product.id).stock,
      orders: db.prepare('SELECT COUNT(*) AS n FROM orders').get().n,
      itemQty: db.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM order_items').get().n,
      items: db.prepare('SELECT COUNT(*) AS n FROM order_items').get().n,
      payments: db.prepare('SELECT COUNT(*) AS n FROM payments').get().n,
      negStock: db.prepare('SELECT COUNT(*) AS n FROM products WHERE stock < 0').get().n,
      orderIds: db.prepare('SELECT id FROM orders ORDER BY id').all().map((r) => r.id),
      paymentAmounts: db.prepare('SELECT DISTINCT amount_cents FROM payments').all().map((r) => r.amount_cents),
    }));
    assert.equal(snap.stock, 0);
    assert.equal(snap.orders, 5);
    assert.equal(snap.itemQty, 5);
    assert.equal(snap.items, 5);
    assert.equal(snap.payments, 5);
    assert.equal(snap.negStock, 0);
    assert.deepEqual(snap.orderIds, created.map((r) => r.body.order.id).sort());
    assert.deepEqual(snap.paymentAmounts, [1250]);
    assert.equal(new Set(created.map((r) => r.body.order.buyerId)).size, 5, '5 个成功订单属于 5 个不同买家');

    // 2) 同一 callbackToken 并发 10 次签名回调 → 恰好 1 个 applied、9 个 duplicate，只入账一次
    const paidOrder = created[0].body.order;
    const pendingPayment = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM payments WHERE order_id = ?').get(paidOrder.id));
    assert.equal(pendingPayment.status, 'pending');
    assert.equal(pendingPayment.amount_cents, 1250);
    const raw = JSON.stringify({
      callbackToken: pendingPayment.callback_token, orderNo: paidOrder.orderNo, amountCents: 1250,
      providerTransactionId: 'sbx_tx_conc_0001', status: 'succeeded',
    });
    const signature = `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;
    const headers = { 'content-type': 'application/json', 'x-payment-signature': signature, 'x-payment-token': pendingPayment.callback_token };
    const callbacks = await Promise.all(Array.from({ length: 10 }, () => call(srv.base, 'POST', '/api/payments/callback', { raw, headers })));
    const applied = callbacks.filter((r) => r.status === 200 && r.body.result === 'applied' && r.body.duplicate === false);
    const duplicate = callbacks.filter((r) => r.status === 200 && r.body.result === 'duplicate' && r.body.duplicate === true);
    assert.equal(applied.length, 1, `恰好 1 个 applied，实际 ${applied.length}`);
    assert.equal(duplicate.length, 9);
    assert.equal(applied[0].body.status, 'paid');
    assert.equal(applied[0].body.orderNo, paidOrder.orderNo);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE callback_token = ?').get(pendingPayment.callback_token).n), 1);
    const payRow = withDb(env.dbPath, (db) => db.prepare('SELECT status, provider_transaction_id FROM payments WHERE order_id = ?').get(paidOrder.id));
    assert.equal(payRow.status, 'succeeded');
    assert.equal(payRow.provider_transaction_id, 'sbx_tx_conc_0001');
    const orderRow = withDb(env.dbPath, (db) => db.prepare('SELECT status, paid_at FROM orders WHERE id = ?').get(paidOrder.id));
    assert.equal(orderRow.status, 'paid');
    assert.ok(orderRow.paid_at);
    assert.equal(countRows("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.succeeded' AND order_no = ?", paidOrder.orderNo), 1, '支付入账审计不得重复');
    assert.equal(countRows("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'order.created'"), 5);

    // 3) 多商品订单含库存不足项 → 整单回滚（另一商品库存不变、无订单/支付残留）
    const pA = await publishAndApprove(srv.base, seller.token, admin.token, { title: '多商品A', description: '回滚测试', condition: 'good', price: '5.00', campus: '东校区', stock: 2 });
    const pB = await publishAndApprove(srv.base, seller.token, admin.token, { title: '多商品B', description: '回滚测试', condition: 'good', price: '6.00', campus: '东校区', stock: 1 });
    const ordersBefore = countRows('SELECT COUNT(*) AS n FROM orders');
    const multi = await call(srv.base, 'POST', '/api/orders', { token: buyers[19].token, body: { items: [{ productId: pA.id, quantity: 1 }, { productId: pB.id, quantity: 2 }] } });
    assert.equal(multi.status, 409, multi.text);
    assert.equal(multi.body.code, 'ORDER_INSUFFICIENT_STOCK');
    assert.equal(stockOf(pA.id), 2, '整单回滚：其他商品库存不变');
    assert.equal(stockOf(pB.id), 1);
    assert.equal(countRows('SELECT COUNT(*) AS n FROM orders'), ordersBefore);
    assert.equal(countRows('SELECT COUNT(*) AS n FROM payments'), 5);

    // 4) 取消订单 → 同事务回补库存
    const single = await call(srv.base, 'POST', '/api/orders', { token: buyers[19].token, body: { items: [{ productId: pB.id, quantity: 1 }] } });
    assert.equal(single.status, 201, single.text);
    assert.equal(stockOf(pB.id), 0);
    const cancelled = await call(srv.base, 'POST', `/api/orders/${single.body.order.id}/actions`, { token: buyers[19].token, body: { action: 'cancel' } });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.body.order.status, 'cancelled');
    assert.equal(stockOf(pB.id), 1, '取消后库存回补');

    // 5) 200 并发用户浏览商品列表全部成功
    const browsing = await Promise.all(Array.from({ length: 200 }, (_, i) => call(srv.base, 'GET', `/api/products?pageSize=10&page=${(i % 5) + 1}`)));
    assert.equal(browsing.filter((r) => r.status === 200 && r.body && Array.isArray(r.body.items)).length, 200);
  } finally {
    await srv.stop();
    env.cleanup();
  }
});

test('AC-14 多独立 SQLite 连接（worker_threads 各自 openDatabase）并发下单：库存 3 恰好 3 成功', async () => {
  const env = makeTempEnv('campus-w3-conc-workers-', ADMIN_ENV);
  const srv = await startServer(env.env);
  try {
    const admin = await login(srv.base, 'admin', '任意');
    const seller = await login(srv.base, '2023091', '多连接卖家');
    const product = await publishAndApprove(srv.base, seller.token, admin.token, {
      title: '多连接限量三件', description: 'worker 并发', condition: 'good', price: '9.90', campus: '东校区', stock: 3,
    });
    const buyers = await makeBuyers(srv.base, 'CW', 10);
    const dataUrl = pathToFileURL(path.join(ROOT, 'src', 'data', 'index.mjs')).href;
    const workerSource = `
      import { parentPort, workerData } from 'node:worker_threads';
      const data = await import(workerData.dataUrl);
      const db = data.openDatabase(workerData.dbPath);
      try {
        const result = data.createOrders(db, { buyerId: workerData.buyerId, items: [{ productId: workerData.productId, quantity: 1 }] });
        parentPort.postMessage({ ok: true, orderId: result.order.id, buyerId: workerData.buyerId });
      } catch (error) {
        parentPort.postMessage({ ok: false, code: error?.code ?? String(error?.message ?? error), message: error?.message ?? '' });
      } finally {
        data.closeDatabase(db);
      }
    `;
    const workerUrl = new URL(`data:text/javascript;base64,${Buffer.from(workerSource, 'utf8').toString('base64')}`);
    const runWorker = (buyer) => new Promise((resolve, reject) => {
      const worker = new Worker(workerUrl, {
        workerData: { dataUrl, dbPath: env.dbPath, buyerId: buyer.user.id, productId: product.id },
      });
      worker.once('message', (msg) => { worker.terminate(); resolve(msg); });
      worker.once('error', reject);
    });
    const outcomes = await Promise.all(buyers.map(runWorker));
    const ok = outcomes.filter((o) => o.ok);
    const failed = outcomes.filter((o) => !o.ok);
    assert.equal(ok.length, 3, `多连接并发恰好 3 成功，实际 ${ok.length}：${JSON.stringify(failed)}`);
    assert.equal(failed.length, 7);
    for (const f of failed) assert.equal(f.code, 'ORDER_INSUFFICIENT_STOCK', JSON.stringify(f));
    assert.equal(new Set(ok.map((o) => o.buyerId)).size, 3);
    const snap = withDb(env.dbPath, (db) => ({
      stock: db.prepare('SELECT stock FROM products WHERE id = ?').get(product.id).stock,
      orders: db.prepare('SELECT COUNT(*) AS n FROM orders').get().n,
      itemQty: db.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM order_items').get().n,
      payments: db.prepare('SELECT COUNT(*) AS n FROM payments').get().n,
      negStock: db.prepare('SELECT COUNT(*) AS n FROM products WHERE stock < 0').get().n,
    }));
    assert.deepEqual({ ...snap }, { stock: 0, orders: 3, itemQty: 3, payments: 3, negStock: 0 });
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
