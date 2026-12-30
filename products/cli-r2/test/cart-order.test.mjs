// AC-04 / FR-04: persistent cart + batch checkout that atomically reserves
// stock inside a SQLite write transaction; insufficient stock rejects the
// whole batch with STOCK_INSUFFICIENT (never a partial order or silent price).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  bootstrapDatabase, createPiiProtector, provisionCampusUser, resolvePiiSecret,
} from '../src/shared/index.mjs';
import {
  addCartItem, getCart, removeCartItem, updateCartItem,
} from '../src/services/cart-service.mjs';
import { createOrders } from '../src/services/order-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

async function launch(env) {
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ADMIN_STUDENT_IDS: 'admin001', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const listening = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`start timeout\n${stdout}\n${stderr}`)), 10000);
    child.stdout.on('data', () => {
      for (const line of stdout.split('\n')) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === 'server.listening') { clearTimeout(timer); resolve(parsed); return; }
        } catch { /* partial line */ }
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
      child.kill();
      await done;
    },
  };
}

async function req(base, method, pathname, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + pathname, { method, redirect: 'manual', headers, body: payload });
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

async function publishProduct(base, seller, admin, overrides) {
  const created = await req(base, 'POST', '/api/products', {
    cookie: seller.cookie,
    body: {
      title: '下单测试商品', description: '用于购物车与批量下单测试', conditionGrade: 'good',
      stock: 2, category: 'textbooks', department: '数学学院', campus: '主校区', ...overrides,
    },
  });
  assert.equal(created.status, 201, created.text);
  const id = created.json.data.product.id;
  const approved = await req(base, 'POST', `/api/admin/products/${id}/approve`, { cookie: admin.cookie, body: {} });
  assert.equal(approved.status, 200, approved.text);
  return id;
}

test('cart + batch checkout reserve stock atomically and reject oversell through real HTTP', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-cart-ac04-'));
  const dbPath = path.join(dir, 'app.db');
  const server = await launch({ DB_PATH: dbPath });
  try {
    const sellerA = await login(server.base, '2025201', '卖家甲');
    const sellerB = await login(server.base, '2025202', '卖家乙');
    const buyer = await login(server.base, '2025203', '买家丙');
    const admin = await login(server.base, 'admin001', '运营管理员');
    const productA = await publishProduct(server.base, sellerA, admin, { title: '批量下单教材甲', priceCents: 1000, stock: 3 });
    const productB = await publishProduct(server.base, sellerB, admin, { title: '批量下单耳机乙', priceCents: 2500, stock: 2 });

    assert.equal((await req(server.base, 'GET', '/api/cart')).status, 401);
    const addA = await req(server.base, 'POST', '/api/cart/items', { cookie: buyer.cookie, body: { productId: productA, quantity: 2 } });
    assert.equal(addA.status, 201, addA.text);
    assert.equal(addA.json.data.item.quantity, 2);
    const overAdd = await req(server.base, 'POST', '/api/cart/items', { cookie: buyer.cookie, body: { productId: productA, quantity: 2 } });
    assert.equal(overAdd.status, 409, overAdd.text);
    assert.equal(overAdd.json.error.code, 'STOCK_INSUFFICIENT');
    assert.equal((await req(server.base, 'GET', '/api/cart', { cookie: buyer.cookie })).json.data.items[0].quantity, 2);

    const addB = await req(server.base, 'POST', '/api/cart/items', { cookie: buyer.cookie, body: { productId: productB, quantity: 1 } });
    assert.equal(addB.status, 201, addB.text);
    const overPatch = await req(server.base, 'PATCH', `/api/cart/items/${productB}`, { cookie: buyer.cookie, body: { quantity: 3 } });
    assert.equal(overPatch.status, 409, overPatch.text);
    assert.equal(overPatch.json.error.code, 'STOCK_INSUFFICIENT');
    const patchOk = await req(server.base, 'PATCH', `/api/cart/items/${productB}`, { cookie: buyer.cookie, body: { quantity: 2 } });
    assert.equal(patchOk.status, 200, patchOk.text);
    const cart = await req(server.base, 'GET', '/api/cart', { cookie: buyer.cookie });
    assert.equal(cart.json.data.count, 2);
    assert.equal(cart.json.data.totalCents, 7000);
    assert.equal(cart.json.data.totalYuan, '70.00');

    const checkout = await req(server.base, 'POST', '/api/orders', { cookie: buyer.cookie, body: { useCart: true, pickupCampus: '主校区' } });
    assert.equal(checkout.status, 201, checkout.text);
    const { orders, checkoutGroupNo } = checkout.json.data;
    assert.equal(orders.length, 2, 'one order per seller inside one checkout group');
    assert.ok(orders.every((o) => o.checkoutGroupNo === checkoutGroupNo && o.status === 'pending_payment'));
    assert.deepEqual(orders.map((o) => o.totalAmountCents).sort((a, b) => a - b), [2000, 5000]);
    assert.equal((await req(server.base, 'GET', '/api/cart', { cookie: buyer.cookie })).json.data.count, 0, 'cart cleared after checkout');

    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productA).stock, 1);
    assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productB).stock, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cart_items WHERE user_id = ?').get(buyer.user.id).n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE buyer_id = ?').get(buyer.user.id).n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_events WHERE action = 'create' AND to_status = 'pending_payment'").get().n, 2);
    const before = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;

    // Batch atomicity: A has 1 left (would succeed), B has 0 -> whole batch rolls back.
    const atomic = await req(server.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId: productA, quantity: 1 }, { productId: productB, quantity: 1 }] },
    });
    assert.equal(atomic.status, 409, atomic.text);
    assert.equal(atomic.json.error.code, 'STOCK_INSUFFICIENT');
    assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productA).stock, 1, 'earlier line must be rolled back');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, before, 'no partial order created');
    const single = await req(server.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId: productA, quantity: 2 }] },
    });
    assert.equal(single.status, 409, single.text);
    assert.equal(single.json.error.code, 'STOCK_INSUFFICIENT');
    db.close();

    // Remove flow over HTTP.
    assert.equal((await req(server.base, 'POST', '/api/cart/items', { cookie: buyer.cookie, body: { productId: productA, quantity: 1 } })).status, 201);
    const removed = await req(server.base, 'DELETE', `/api/cart/items/${productA}`, { cookie: buyer.cookie });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.json.data.removed, true);
    assert.equal(removed.json.data.cart.count, 0);
    const missing = await req(server.base, 'DELETE', `/api/cart/items/${productA}`, { cookie: buyer.cookie });
    assert.equal(missing.status, 404, missing.text);
    assert.equal(missing.json.error.code, 'CART_ITEM_NOT_FOUND');
  } finally {
    await server.stop();
  }
});

test('cart services and createOrders run in SQLite transactions visible to an independent connection', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-cart-svc-'));
  const env = { DB_PATH: path.join(dir, 'app.db') };
  const { db } = bootstrapDatabase({ env });
  const observer = new DatabaseSync(env.DB_PATH);
  try {
    const pii = createPiiProtector(resolvePiiSecret(env));
    const { user: seller } = provisionCampusUser(db, { studentId: '2025211', name: '服务卖家', role: 'student' }, { pii });
    const { user: buyer } = provisionCampusUser(db, { studentId: '2025212', name: '服务买家', role: 'student' }, { pii });
    const nowIso = new Date().toISOString();
    const insert = db.prepare(`
      INSERT INTO products (seller_id, title, description, condition_grade, price_cents, stock, category,
        department, campus, status, published_at, created_at, updated_at)
      VALUES (?, ?, '服务级事务测试', 'good', ?, ?, 'textbooks', '数学学院', '主校区', 'published', ?, ?, ?)
    `);
    const p1 = Number(insert.run(seller.id, '事务商品一', 1200, 5, nowIso, nowIso, nowIso).lastInsertRowid);
    const p2 = Number(insert.run(seller.id, '事务商品二', 800, 2, nowIso, nowIso, nowIso).lastInsertRowid);

    addCartItem(db, { userId: buyer.id, input: { productId: p1, quantity: 2 } });
    addCartItem(db, { userId: buyer.id, input: { productId: p1, quantity: 1 } });
    addCartItem(db, { userId: buyer.id, input: { productId: p2, quantity: 1 } });
    assert.equal(getCart(db, buyer.id).count, 2);
    assert.equal(getCart(db, buyer.id).totalCents, 3 * 1200 + 800);
    assert.equal(observer.prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND product_id = ?').get(buyer.id, p1).quantity, 3);
    updateCartItem(db, { userId: buyer.id, productId: p1, quantity: 1 });
    assert.throws(() => updateCartItem(db, { userId: buyer.id, productId: p1, quantity: 9 }), (e) => e.code === 'STOCK_INSUFFICIENT');
    removeCartItem(db, { userId: buyer.id, productId: p2 });
    assert.throws(() => removeCartItem(db, { userId: buyer.id, productId: p2 }), (e) => e.code === 'CART_ITEM_NOT_FOUND');

    // Failing batch: p1 line would fit, p2 line exceeds stock -> nothing is reserved.
    assert.throws(
      () => createOrders(db, {
        user: buyer, input: { items: [{ productId: p1, quantity: 1 }, { productId: p2, quantity: 3 }] },
      }),
      (error) => error.code === 'STOCK_INSUFFICIENT' && error.status === 409,
    );
    assert.equal(observer.prepare('SELECT stock FROM products WHERE id = ?').get(p1).stock, 5, 'rollback restores p1');
    assert.equal(observer.prepare('SELECT stock FROM products WHERE id = ?').get(p2).stock, 2);
    assert.equal(observer.prepare('SELECT COUNT(*) AS n FROM orders WHERE buyer_id = ?').get(buyer.id).n, 0);

    // Successful cart checkout commits stock, orders, items, events, payments and audit atomically.
    addCartItem(db, { userId: buyer.id, input: { productId: p2, quantity: 2 } });
    const result = createOrders(db, { user: buyer, input: { useCart: true, pickupCampus: '主校区', pickupNote: '服务级自提' } });
    assert.equal(result.orders.length, 1);
    const order = result.orders[0];
    assert.equal(order.totalAmountCents, 1200 + 2 * 800);
    assert.equal(observer.prepare('SELECT stock FROM products WHERE id = ?').get(p1).stock, 4);
    assert.equal(observer.prepare('SELECT stock FROM products WHERE id = ?').get(p2).stock, 0);
    assert.equal(observer.prepare('SELECT COUNT(*) AS n FROM cart_items WHERE user_id = ?').get(buyer.id).n, 0);
    const row = observer.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
    assert.equal(row.status, 'pending_payment');
    assert.equal(row.goods_amount_cents, 2800);
    assert.equal(row.total_amount_cents, 2800);
    assert.equal(observer.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?').get(order.id).n, 2);
    assert.equal(observer.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = ?').get(order.id).n, 1);
    assert.equal(observer.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'order.create' AND order_no = ?").get(row.order_no).n, 1);
  } finally {
    observer.close();
    db.close();
  }
});
