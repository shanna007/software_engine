// AC-14: NFR-03/05/FR-04 concurrent ordering never oversells and concurrent
// payment callbacks never double-credit. Uses independent SQLite connections
// (worker threads) and multiple real server processes on the same DB file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  bootstrapDatabase, createPiiProtector, provisionCampusUser, resolvePiiSecret, signPaymentCallback,
} from '../src/shared/index.mjs';
import { createOrders } from '../src/services/order-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHARED_URL = pathToFileURL(path.join(ROOT, 'src/shared/index.mjs')).href;
const ORDER_SERVICE_URL = pathToFileURL(path.join(ROOT, 'src/services/order-service.mjs')).href;
const PAY_SECRET = 'concurrency-pay-secret';
const makeDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-conc-'));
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

const WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  try {
    const shared = await import(workerData.sharedUrl);
    const { createOrders } = await import(workerData.orderServiceUrl);
    const db = shared.openDatabase(workerData.dbPath);
    try {
      const user = shared.findUserById(db, workerData.userId);
      createOrders(db, {
        user,
        input: { items: [{ productId: workerData.productId, quantity: 1 }], pickupCampus: '主校区' },
        requestId: workerData.requestId,
      });
      parentPort.postMessage({ ok: true });
    } finally { db.close(); }
  } catch (error) {
    parentPort.postMessage({ ok: false, code: error && error.code ? error.code : 'UNKNOWN', message: String(error && error.message ? error.message : error) });
  }
})();
`;

function runOrderWorker(payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_CODE, { eval: true, workerData: payload });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => { if (code !== 0) reject(new Error(`worker exit ${code}`)); });
  });
}

test('AC-14 20 independent SQLite connections racing for stock=5: exactly 5 orders, no oversell', async () => {
  const { dbPath } = makeDb();
  const env = { DB_PATH: dbPath, SESSION_SECRET: 'conc-session', PII_ENCRYPTION_KEY: 'conc-pii' };
  const boot = bootstrapDatabase({ env });
  const pii = createPiiProtector(resolvePiiSecret(env));
  let buyer;
  let productId;
  try {
    buyer = provisionCampusUser(boot.db, { studentId: '2024501', name: '并发买家', role: 'student' }, { pii }).user;
    const seller = boot.db.prepare("SELECT id FROM users WHERE name = '校园自营卖家'").get();
    const nowIso = new Date().toISOString();
    const inserted = boot.db.prepare(`
      INSERT INTO products (seller_id, title, description, condition_grade, price_cents, stock, category,
        department, campus, status, published_at, created_at, updated_at)
      VALUES (?, '并发抢购测试商品', '仅剩 5 件', 'good', 1000, 5, 'other', '', '主校区', 'published', ?, ?, ?)
    `).run(seller.id, nowIso, nowIso, nowIso);
    productId = Number(inserted.lastInsertRowid);
  } finally {
    boot.db.close();
  }
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => runOrderWorker({
    sharedUrl: SHARED_URL, orderServiceUrl: ORDER_SERVICE_URL, dbPath,
    userId: Number(buyer.id), productId, requestId: `worker-order-${index}`,
  })));
  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  assert.equal(ok.length, 5, JSON.stringify(results.filter((r) => !r.ok)));
  assert.equal(failed.length, 15);
  assert.ok(failed.every((r) => r.code === 'STOCK_INSUFFICIENT'), JSON.stringify(failed.slice(0, 3)));

  const db = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 5);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT order_no) AS n FROM orders').get().n, 5);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_items').get().n, 5);
  assert.equal(db.prepare('SELECT COALESCE(SUM(quantity), 0) AS n FROM order_items').get().n, 5);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'order.create'").get().n, 5);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE total_amount_cents <> 1000').get().n, 0);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  db.close();
  assert.equal(typeof createOrders, 'function');
});

test('AC-14 two real server processes: 20 parallel HTTP checkouts do not oversell; 200 concurrent browsers stay 200', async () => {
  const { dbPath } = makeDb();
  const env = { DB_PATH: dbPath, PAYMENT_CALLBACK_SECRET: PAY_SECRET, SESSION_SECRET: 'conc-http' };
  const first = await launch(env);
  const second = await launch(env);
  let productId;
  try {
    const setupDb = new DatabaseSync(dbPath);
    productId = setupDb.prepare('SELECT id FROM products ORDER BY id LIMIT 1').get().id;
    setupDb.prepare('UPDATE products SET stock = 3 WHERE id = ?').run(productId);
    setupDb.close();

    const buyer = await login(first.base, '2024510', '并发HTTP买家');
    const before = await req(second.base, 'GET', '/api/products?keyword=' + encodeURIComponent('数学'));
    assert.equal(before.status, 200); // same session cookie works on both processes (shared SQLite sessions)

    // NFR-05: at least 200 concurrent browsing users across the two processes.
    const browse = await Promise.all(Array.from({ length: 200 }, (_, index) => req(
      index % 2 === 0 ? first.base : second.base, 'GET', `/api/products?page=${(index % 3) + 1}&pageSize=10`,
    )));
    assert.equal(browse.length, 200);
    assert.ok(browse.every((r) => r.status === 200), `browse failures: ${browse.filter((r) => r.status !== 200).map((r) => r.status)}`);

    const attempts = await Promise.all(Array.from({ length: 20 }, (_, index) => req(
      index % 2 === 0 ? first.base : second.base, 'POST', '/api/orders', {
        cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
      },
    )));
    const created = attempts.filter((r) => r.status === 201);
    const rejected = attempts.filter((r) => r.status === 409);
    assert.equal(created.length, 3, `unexpected statuses: ${attempts.map((r) => r.status).join(',')}`);
    assert.equal(rejected.length, 17);
    assert.ok(rejected.every((r) => r.json?.error?.code === 'STOCK_INSUFFICIENT'));

    const orders = await req(second.base, 'GET', '/api/orders', { cookie: buyer.cookie });
    assert.equal(orders.json.data.items.length, 3);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'order.create'").get().n, 3);
    db.close();
  } finally {
    await Promise.all([first.stop(), second.stop()]);
  }
});

test('AC-14 concurrent duplicate and competing payment callbacks credit exactly once', async () => {
  const { dbPath } = makeDb();
  const env = { DB_PATH: dbPath, PAYMENT_CALLBACK_SECRET: PAY_SECRET, SESSION_SECRET: 'conc-pay' };
  const first = await launch(env);
  const second = await launch(env);
  try {
    const setupDb = new DatabaseSync(dbPath);
    const productId = setupDb.prepare('SELECT id FROM products ORDER BY id LIMIT 1').get().id;
    setupDb.prepare('UPDATE products SET stock = 10 WHERE id = ?').run(productId);
    setupDb.close();
    const buyer = await login(first.base, '2024520', '并发支付买家');
    const ordered = await req(first.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
    });
    assert.equal(ordered.status, 201, ordered.text);
    const order = ordered.json.data.order;

    const raw = JSON.stringify({
      provider: 'campus-sandbox-pay', callbackToken: 'concurrent-cb-same', orderNo: order.orderNo,
      amountCents: order.totalAmountCents, status: 'succeeded', providerTxnId: 'concurrent-txn-same',
    });
    const signature = signPaymentCallback(raw, PAY_SECRET);
    const sameToken = await Promise.all(Array.from({ length: 10 }, (_, index) => req(
      index % 2 === 0 ? first.base : second.base, 'POST', '/api/payments/callback', {
        raw, headers: { 'x-payment-signature': signature },
      },
    )));
    assert.ok(sameToken.every((r) => r.status === 200), sameToken.map((r) => `${r.status}:${r.text}`).join('\n'));
    assert.equal(sameToken.filter((r) => r.json.data.duplicate === false).length, 1);
    assert.equal(sameToken.filter((r) => r.json.data.duplicate === true).length, 9);

    const secondOrderRes = await req(second.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
    });
    assert.equal(secondOrderRes.status, 201, secondOrderRes.text);
    const order2 = secondOrderRes.json.data.order;
    const competing = await Promise.all(Array.from({ length: 10 }, (_, index) => {
      const body = JSON.stringify({
        provider: 'campus-sandbox-pay', callbackToken: `concurrent-cb-compete-${index}`, orderNo: order2.orderNo,
        amountCents: order2.totalAmountCents, status: 'succeeded', providerTxnId: `compete-txn-${index}`,
      });
      return req(index % 2 === 0 ? first.base : second.base, 'POST', '/api/payments/callback', {
        raw: body, headers: { 'x-payment-signature': signPaymentCallback(body, PAY_SECRET) },
      });
    }));
    const applied = competing.filter((r) => r.status === 200);
    const conflicts = competing.filter((r) => r.status === 409);
    assert.equal(applied.length, 1, competing.map((r) => `${r.status}:${r.text}`).join('\n'));
    assert.equal(conflicts.length, 9);
    assert.ok(conflicts.every((r) => r.json.error.code === 'PAYMENT_ORDER_NOT_PAYABLE'));

    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payment_callbacks WHERE callback_token = 'concurrent-cb-same'").get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks WHERE order_id = ?').get(order2.id).n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND action = 'pay'").get(order.id).n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND action = 'pay'").get(order2.id).n, 1);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'paid');
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order2.id).status, 'paid');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.callback'").get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.callback' AND order_no = ?").get(order.orderNo).n, 1);
    const sums = db.prepare('SELECT order_id, SUM(amount_cents) AS total FROM payments GROUP BY order_id').all();
    assert.ok(sums.every((row) => row.total === order.totalAmountCents));
    db.close();
  } finally {
    await Promise.all([first.stop(), second.stop()]);
  }
});
