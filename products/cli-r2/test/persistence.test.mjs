// AC-13: NFR-07 / FR-01 / FR-06 SQLite persistence across restart:
// accounts, sessions, products, stock, cart, orders, payments idempotency,
// messages, reviews, complaints and audit logs are all still there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { signPaymentCallback } from '../src/shared/index.mjs';
import { processPaymentCallback } from '../src/services/payment-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PAY_SECRET = 'persist-pay-secret';
const makeDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-persist-'));
  return { dir, dbPath: path.join(dir, 'app.db') };
};

async function launch(env) {
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = ''; let stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const listening = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`start timeout\n${stdout}\n${stderr}`)), 10000);
    child.stdout.on('data', () => {
      for (const line of stdout.split('\n')) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === 'server.listening') { clearTimeout(timer); resolve(parsed); return; }
        } catch { /* partial */ }
      }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`exited ${code}\n${stdout}\n${stderr}`)); });
  });
  let exited = false;
  child.once('exit', () => { exited = true; });
  return {
    base: `http://127.0.0.1:${listening.port}`,
    async stop() {
      if (exited) return;
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill(); await done;
    },
  };
}

async function req(base, method, pathname, { cookie, body, raw, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  let payload;
  if (raw !== undefined) { h['content-type'] = 'application/json'; payload = raw; }
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + pathname, { method, redirect: 'manual', headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* html */ }
  return { res, status: res.status, text, json };
}

async function login(base, studentId, name) {
  const r = await req(base, 'POST', '/api/auth/login', { body: { studentId, name } });
  assert.equal(r.status, 200, r.text);
  return { cookie: r.res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), user: r.json.data.user };
}

const TABLES = ['users', 'sessions', 'products', 'cart_items', 'orders', 'order_items', 'payments',
  'payment_callbacks', 'messages', 'reviews', 'complaints', 'refunds', 'audit_logs'];

function snapshot(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const counts = {};
  for (const table of TABLES) counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  counts.migrations = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
  db.close();
  return counts;
}

test('AC-13 full commerce state and payment idempotency survive an abrupt restart', async () => {
  const { dbPath } = makeDb();
  const env = {
    DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001', PAYMENT_CALLBACK_SECRET: PAY_SECRET,
    SESSION_SECRET: 'persist-session', PII_ENCRYPTION_KEY: 'persist-pii',
  };
  const first = await launch(env);
  let buyer; let seller; let admin; let productId; let order; let callbackRaw; let callbackSig; let paidAt;
  try {
    buyer = await login(first.base, '2024302', '持久买家');
    seller = await login(first.base, '2024301', '持久卖家');
    admin = await login(first.base, 'admin001', '持久运营');

    const createdProduct = await req(first.base, 'POST', '/api/products', {
      cookie: seller.cookie,
      body: {
        title: '持久化测试商品', description: '重启后仍可检索的商品', conditionGrade: 'like_new',
        priceCents: 2500, stock: 4, category: 'electronics', department: '计算机学院', campus: '主校区',
      },
    });
    assert.equal(createdProduct.status, 201, createdProduct.text);
    productId = createdProduct.json.data.product.id;
    assert.equal(createdProduct.json.data.product.status, 'pending_review');
    const hiddenSearch = await req(first.base, 'GET', `/api/products?keyword=${encodeURIComponent('持久化测试商品')}`);
    assert.equal(hiddenSearch.json.data.total, 0);
    const approved = await req(first.base, 'POST', `/api/admin/products/${productId}/approve`, { cookie: admin.cookie, body: {} });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.data.product.status, 'published');
    const visibleSearch = await req(first.base, 'GET', `/api/products?keyword=${encodeURIComponent('持久化测试商品')}`);
    assert.equal(visibleSearch.json.data.total, 1);

    const added = await req(first.base, 'POST', '/api/cart/items', { cookie: buyer.cookie, body: { productId, quantity: 2 } });
    assert.equal(added.status, 201, added.text);
    const ordered = await req(first.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { useCart: true, pickupCampus: '主校区', pickupNote: '中午自提' },
    });
    assert.equal(ordered.status, 201, ordered.text);
    order = ordered.json.data.order;
    assert.equal(order.totalAmountCents, 5000);
    const afterOrder = await req(first.base, 'GET', `/api/products/${productId}`);
    assert.equal(afterOrder.json.data.product.stock, 2);

    callbackRaw = JSON.stringify({
      provider: 'campus-sandbox-pay', callbackToken: 'persist-callback-1', orderNo: order.orderNo,
      amountCents: 5000, status: 'succeeded', providerTxnId: 'persist-txn-1',
    });
    callbackSig = signPaymentCallback(callbackRaw, PAY_SECRET);
    const paid = await req(first.base, 'POST', '/api/payments/callback', { raw: callbackRaw, headers: { 'x-payment-signature': callbackSig } });
    assert.equal(paid.status, 200, paid.text);
    assert.equal(paid.json.data.orderStatus, 'paid');
    assert.equal(paid.json.data.duplicate, false);
    paidAt = paid.json.data.paidAt;
    const replayBefore = await req(first.base, 'POST', '/api/payments/callback', { raw: callbackRaw, headers: { 'x-payment-signature': callbackSig } });
    assert.equal(replayBefore.status, 200);
    assert.equal(replayBefore.json.data.duplicate, true);

    const msg1 = await req(first.base, 'POST', `/api/orders/${order.id}/messages`, { cookie: buyer.cookie, body: { body: '请帮忙留货' } });
    assert.equal(msg1.status, 201, msg1.text);
    const msg2 = await req(first.base, 'POST', `/api/orders/${order.id}/messages`, { cookie: seller.cookie, body: { body: '好的，中午见' } });
    assert.equal(msg2.status, 201, msg2.text);
    const prepared = await req(first.base, 'POST', `/api/orders/${order.id}/actions`, { cookie: seller.cookie, body: { action: 'prepare' } });
    assert.equal(prepared.status, 200, prepared.text);
    assert.equal(prepared.json.data.order.status, 'awaiting_delivery');
    const completed = await req(first.base, 'POST', `/api/orders/${order.id}/actions`, { cookie: buyer.cookie, body: { action: 'complete' } });
    assert.equal(completed.status, 200, completed.text);
    assert.equal(completed.json.data.order.status, 'completed');
    const rev1 = await req(first.base, 'POST', `/api/orders/${order.id}/reviews`, { cookie: buyer.cookie, body: { rating: 5, comment: '很好的卖家' } });
    assert.equal(rev1.status, 201, rev1.text);
    const rev2 = await req(first.base, 'POST', `/api/orders/${order.id}/reviews`, { cookie: seller.cookie, body: { rating: 4, comment: '守时买家' } });
    assert.equal(rev2.status, 201, rev2.text);
    const complaint = await req(first.base, 'POST', '/api/complaints', {
      cookie: buyer.cookie,
      body: { targetType: 'seller', sellerId: seller.user.id, orderId: order.id, subject: '持久化投诉', description: '重启后投诉记录仍在' },
    });
    assert.equal(complaint.status, 201, complaint.text);

    const all = await req(first.base, 'GET', '/api/products?pageSize=100');
    const leftover = all.json.data.items.find((item) => item.id !== productId && item.stock > 0);
    assert.ok(leftover, 'expected a seed product for the leftover cart item');
    const leftoverAdd = await req(first.base, 'POST', '/api/cart/items', { cookie: buyer.cookie, body: { productId: leftover.id, quantity: 1 } });
    assert.equal(leftoverAdd.status, 201, leftoverAdd.text);
  } finally {
    await first.stop();
  }

  const before = snapshot(dbPath);
  assert.equal(before.migrations, 3);
  assert.equal(before.products, 5); // 4 seeded + 1 created
  assert.equal(before.orders, 1);
  assert.equal(before.order_items, 1);
  assert.equal(before.payments, 1);
  assert.equal(before.payment_callbacks, 1);
  assert.equal(before.messages, 2);
  assert.equal(before.reviews, 2);
  assert.equal(before.complaints, 1);
  assert.equal(before.cart_items, 1);
  assert.ok(before.users >= 4 && before.sessions >= 3 && before.audit_logs >= 5);

  const second = await launch(env);
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const orderRow = db.prepare('SELECT status, paid_at, total_amount_cents, refunded_amount_cents FROM orders WHERE id = ?').get(order.id);
    assert.equal(orderRow.status, 'completed');
    assert.equal(orderRow.paid_at, paidAt);
    assert.equal(orderRow.total_amount_cents, 5000);
    assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock, 2);
    assert.equal(db.prepare('SELECT credit_score FROM users WHERE id = ?').get(seller.user.id).credit_score, 102);
    assert.equal(db.prepare('SELECT credit_score FROM users WHERE id = ?').get(buyer.user.id).credit_score, 101);
    assert.equal(db.prepare('SELECT status FROM payments WHERE order_id = ?').get(order.id).status, 'succeeded');
    db.close();
    assert.deepEqual(snapshot(dbPath), before, 'restart must not duplicate migrations/seeds or lose rows');

    const ready = await req(second.base, 'GET', '/readyz');
    assert.equal(ready.status, 200);
    assert.equal(ready.json.schemaVersion, 3);

    const meBuyer = await req(second.base, 'GET', '/api/auth/me', { cookie: buyer.cookie });
    assert.equal(meBuyer.status, 200);
    assert.equal(meBuyer.json.data.user.id, buyer.user.id);
    const meSeller = await req(second.base, 'GET', '/api/auth/me', { cookie: seller.cookie });
    assert.equal(meSeller.status, 200);
    assert.equal(meSeller.json.data.user.id, seller.user.id);

    const relogin = await req(second.base, 'POST', '/api/auth/login', { body: { studentId: '2024302', name: '持久买家' } });
    assert.equal(relogin.json.data.created, false);
    assert.equal(relogin.json.data.user.id, buyer.user.id);

    const orders = await req(second.base, 'GET', '/api/orders', { cookie: buyer.cookie });
    assert.equal(orders.json.data.items.length, 1);
    assert.equal(orders.json.data.items[0].orderNo, order.orderNo);
    assert.equal(orders.json.data.items[0].status, 'completed');
    assert.equal(orders.json.data.items[0].items[0].title, '持久化测试商品');
    const detail = await req(second.base, 'GET', `/api/orders/${order.orderNo}`, { cookie: buyer.cookie });
    assert.equal(detail.status, 200);
    assert.equal(detail.json.data.order.totalAmountCents, 5000);

    const messages = await req(second.base, 'GET', `/api/orders/${order.id}/messages`, { cookie: buyer.cookie });
    assert.equal(messages.json.data.items.length, 2);
    const cart = await req(second.base, 'GET', '/api/cart', { cookie: buyer.cookie });
    assert.equal(cart.json.data.items.length, 1);
    const search = await req(second.base, 'GET', `/api/products?keyword=${encodeURIComponent('持久化测试商品')}`);
    assert.equal(search.json.data.total, 1);
    assert.equal(search.json.data.items[0].stock, 2);
    const complaints = await req(second.base, 'GET', '/api/complaints', { cookie: buyer.cookie });
    assert.equal(complaints.json.data.items.length, 1);
    assert.equal(complaints.json.data.items[0].subject, '持久化投诉');

    const replayAfter = await req(second.base, 'POST', '/api/payments/callback', { raw: callbackRaw, headers: { 'x-payment-signature': callbackSig } });
    assert.equal(replayAfter.status, 200, replayAfter.text);
    assert.equal(replayAfter.json.data.duplicate, true);
    assert.equal(replayAfter.json.data.orderStatus, 'paid');
    const afterReplay = snapshot(dbPath);
    assert.equal(afterReplay.payments, 1);
    assert.equal(afterReplay.payment_callbacks, 1);
    const db2 = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db2.prepare('SELECT paid_at FROM orders WHERE id = ?').get(order.id).paid_at, paidAt);
    db2.close();

    const auditLogs = await req(second.base, 'GET', `/api/admin/audit-logs?orderNo=${encodeURIComponent(order.orderNo)}`, { cookie: admin.cookie });
    assert.equal(auditLogs.status, 200);
    const actions = auditLogs.json.data.items.map((item) => item.action);
    for (const expected of ['order.create', 'payment.callback', 'order.transition']) {
      assert.ok(actions.includes(expected), `missing audit action ${expected}: ${actions.join(',')}`);
    }

    const refund = await req(second.base, 'POST', `/api/orders/${order.id}/refund`, { cookie: buyer.cookie, body: { reason: '重启后退款' } });
    assert.equal(refund.status, 200, refund.text);
    assert.equal(refund.json.data.refund.status, 'succeeded');
    // Shipped/completed order: first refund deducts the 500-cent handling fee once.
    assert.equal(refund.json.data.refund.amountCents, 4500);
    assert.equal(refund.json.data.order.refundedAmountCents, 4500);
    assert.equal(refund.json.data.compensationQueued, false);
  } finally {
    await second.stop();
  }
  // Direct production service call on the same SQLite file still detects the replay.
  const directDb = new DatabaseSync(dbPath);
  try {
    const directOutcome = processPaymentCallback(directDb, {
      rawBody: callbackRaw, signature: callbackSig,
      env: { ...process.env, PAYMENT_CALLBACK_SECRET: PAY_SECRET },
    });
    assert.equal(directOutcome.duplicate, true);
    assert.equal(directOutcome.orderStatus, 'paid');
  } finally {
    directDb.close();
  }
  const final = snapshot(dbPath);
  assert.equal(final.refunds, 1);
  assert.equal(final.orders, 1);
  assert.equal(final.migrations, 3);
  assert.equal(final.products, 5);
});
