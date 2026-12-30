// AC-10: NFR-02 all money is stored and computed as integer cents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addCents, assertCents, formatCents, mulCents, parseYuanToCents, signPaymentCallback, sumCents,
} from '../src/shared/index.mjs';
import { createProduct } from '../src/services/catalog-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const makeDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-money-'));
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

test('AC-10 integer-cent helpers reject floats and avoid binary floating point drift', () => {
  assert.notEqual(0.1 + 0.2, 0.3); // IEEE-754 drift that cents arithmetic must never see
  assert.equal(parseYuanToCents('0.1') + parseYuanToCents('0.2'), 30);
  assert.equal(addCents(parseYuanToCents('0.1'), parseYuanToCents('0.2')), 30);
  assert.equal(parseYuanToCents('19.99'), 1999);
  assert.equal(parseYuanToCents(19.99), 1999);
  assert.equal(parseYuanToCents('0.10'), 10);
  assert.equal(parseYuanToCents('.5'), 50);
  assert.equal(formatCents(1999), '19.99');
  assert.equal(formatCents(30), '0.30');
  assert.equal(mulCents(1999, 3), 5997);
  assert.equal(sumCents([1999, 1000, 1]), 3000);
  assert.equal(assertCents(2800), 2800);
  assert.throws(() => assertCents(19.99), /整数分/);
  assert.throws(() => assertCents(0.1 + 0.2), /整数分/);
  assert.throws(() => assertCents(Number.MAX_SAFE_INTEGER + 1), /整数分/);
  assert.throws(() => parseYuanToCents('19.999'), /两位小数/);
  assert.throws(() => parseYuanToCents('1.234'), /两位小数/);
  assert.throws(() => parseYuanToCents('1e3'), /两位小数/);
  assert.throws(() => parseYuanToCents(0.30000000000000004), /两位小数/);
  assert.throws(() => parseYuanToCents('-1.00'), /两位小数/);
  assert.throws(() => parseYuanToCents('abc'), /两位小数/);
  assert.throws(() => mulCents(1.5, 2), /整数分/);
  assert.throws(() => addCents(10.5, 1), /整数分/);
  assert.equal(typeof createProduct, 'function');
});

test('AC-10 products, orders, payments and refunds persist integer cents only', async () => {
  const { dbPath } = makeDb();
  const paymentSecret = 'money-payment-secret';
  const server = await launch({ DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001', PAYMENT_CALLBACK_SECRET: paymentSecret });
  try {
    const seller = await login(server.base, '2024201', '卖家甲');
    const admin = await login(server.base, 'admin001', '运营管理员');
    const buyer = await login(server.base, '2024202', '买家乙');

    const baseProduct = {
      title: '整数金额测试商品', description: '金额整数分测试描述', conditionGrade: 'good',
      stock: 5, category: 'textbooks', department: '数学学院', campus: '主校区',
    };
    for (const bad of [{ priceCents: 19.99 }, { priceCents: '19.99' }, { price: '19.999' }, { price: 'abc' }, { price: 0 }]) {
      const rejected = await req(server.base, 'POST', '/api/products', {
        cookie: seller.cookie, body: { ...baseProduct, ...bad },
      });
      assert.equal(rejected.status, 400, `expected 400 for ${JSON.stringify(bad)}, got ${rejected.status} ${rejected.text}`);
      assert.equal(rejected.json.error.code, 'VALIDATION_ERROR');
    }

    const created = await req(server.base, 'POST', '/api/products', {
      cookie: seller.cookie, body: { ...baseProduct, price: '19.99' },
    });
    assert.equal(created.status, 201, created.text);
    const product = created.json.data.product;
    assert.equal(product.priceCents, 1999);
    assert.ok(Number.isInteger(product.priceCents));
    assert.equal(product.priceYuan, '19.99');

    const db = new DatabaseSync(dbPath);
    const row = db.prepare('SELECT price_cents, typeof(price_cents) AS kind FROM products WHERE id = ?').get(product.id);
    assert.equal(row.price_cents, 1999);
    assert.equal(row.kind, 'integer');
    assert.throws(() => db.prepare('UPDATE products SET price_cents = 19.99 WHERE id = ?').run(product.id), /CHECK|constraint/i);
    assert.equal(db.prepare('SELECT price_cents FROM products WHERE id = ?').get(product.id).price_cents, 1999);

    const approved = await req(server.base, 'POST', `/api/admin/products/${product.id}/approve`, {
      cookie: admin.cookie, body: {},
    });
    assert.equal(approved.status, 200, approved.text);
    const added = await req(server.base, 'POST', '/api/cart/items', {
      cookie: buyer.cookie, body: { productId: product.id, quantity: 3 },
    });
    assert.equal(added.status, 201, added.text);
    assert.equal(added.json.data.item.subtotalCents, 5997);
    const cartRow = db.prepare('SELECT quantity, typeof(quantity) AS kind FROM cart_items WHERE product_id = ?').get(product.id);
    assert.equal(cartRow.quantity, 3);
    assert.equal(cartRow.kind, 'integer');

    const ordered = await req(server.base, 'POST', '/api/orders', { cookie: buyer.cookie, body: { useCart: true } });
    assert.equal(ordered.status, 201, ordered.text);
    const order = ordered.json.data.order;
    assert.equal(order.goodsAmountCents, 5997);
    assert.equal(order.handlingFeeCents, 0);
    assert.equal(order.totalAmountCents, 5997);
    assert.ok(Number.isInteger(order.totalAmountCents));
    assert.equal(order.totalAmountYuan, '59.97');
    const orderRow = db.prepare('SELECT goods_amount_cents, handling_fee_cents, total_amount_cents, typeof(total_amount_cents) AS kind FROM orders WHERE id = ?').get(order.id);
    assert.deepEqual({ ...orderRow }, { goods_amount_cents: 5997, handling_fee_cents: 0, total_amount_cents: 5997, kind: 'integer' });
    const itemRow = db.prepare('SELECT unit_price_cents, quantity, subtotal_cents, typeof(subtotal_cents) AS kind FROM order_items WHERE order_id = ?').get(order.id);
    assert.deepEqual({ ...itemRow }, { unit_price_cents: 1999, quantity: 3, subtotal_cents: 5997, kind: 'integer' });

    // Non-integer callback amount is rejected before touching the database.
    const badRaw = JSON.stringify({
      callbackToken: 'bad-float-token', orderNo: order.orderNo, amountCents: 5996.5, status: 'succeeded',
    });
    const badCallback = await req(server.base, 'POST', '/api/payments/callback', {
      raw: badRaw, headers: { 'x-payment-signature': signPaymentCallback(badRaw, paymentSecret) },
    });
    assert.equal(badCallback.status, 400);
    assert.equal(badCallback.json.error.code, 'PAYMENT_CALLBACK_INVALID');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n, 0);

    const callbackRaw = JSON.stringify({
      provider: 'campus-sandbox-pay', callbackToken: 'money-token-1', orderNo: order.orderNo,
      amountCents: 5997, status: 'succeeded', providerTxnId: 'money-txn-1',
    });
    const paid = await req(server.base, 'POST', '/api/payments/callback', {
      raw: callbackRaw, headers: { 'x-payment-signature': signPaymentCallback(callbackRaw, paymentSecret) },
    });
    assert.equal(paid.status, 200, paid.text);
    assert.equal(paid.json.data.orderStatus, 'paid');
    const payRow = db.prepare('SELECT amount_cents, typeof(amount_cents) AS kind FROM payments WHERE order_id = ?').get(order.id);
    assert.equal(payRow.amount_cents, 5997);
    assert.equal(payRow.kind, 'integer');

    const badRefund = await req(server.base, 'POST', `/api/orders/${order.id}/refund`, {
      cookie: buyer.cookie, body: { amountCents: 10.5 },
    });
    assert.equal(badRefund.status, 400);
    assert.equal(badRefund.json.error.code, 'VALIDATION_ERROR');

    const partial = await req(server.base, 'POST', `/api/orders/${order.id}/refund`, {
      cookie: buyer.cookie, body: { amountCents: 1000, reason: '部分退款' },
    });
    assert.equal(partial.status, 200, partial.text);
    assert.equal(partial.json.data.refund.amountCents, 1000);
    assert.equal(partial.json.data.refund.amountYuan, '10.00');
    assert.equal(partial.json.data.refund.status, 'succeeded');
    assert.equal(partial.json.data.order.refundedAmountCents, 1000);
    assert.equal(partial.json.data.order.status, 'paid');

    const remaining = await req(server.base, 'POST', `/api/orders/${order.id}/refund`, {
      cookie: buyer.cookie, body: { amount: '49.97', reason: '退还剩余' },
    });
    assert.equal(remaining.status, 200, remaining.text);
    assert.equal(remaining.json.data.refund.amountCents, 4997);
    assert.equal(remaining.json.data.order.refundedAmountCents, 5997);
    assert.equal(remaining.json.data.order.status, 'cancelled');
    const refundRows = db.prepare('SELECT amount_cents, typeof(amount_cents) AS kind FROM refunds WHERE order_id = ? ORDER BY id').all(order.id);
    assert.deepEqual(refundRows.map((r) => ({ ...r })), [
      { amount_cents: 1000, kind: 'integer' }, { amount_cents: 4997, kind: 'integer' },
    ]);
    assert.equal(refundRows.reduce((sum, r) => sum + r.amount_cents, 0), order.totalAmountCents);
    const orderFinal = db.prepare('SELECT refunded_amount_cents, total_amount_cents, typeof(refunded_amount_cents) AS kind FROM orders WHERE id = ?').get(order.id);
    assert.equal(orderFinal.refunded_amount_cents, 5997);
    assert.equal(orderFinal.total_amount_cents, 5997);
    assert.equal(orderFinal.kind, 'integer');
    db.close();
  } finally {
    await server.stop();
  }
});
