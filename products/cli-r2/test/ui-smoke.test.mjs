// Browser-facing web contract (FR-15, AC-11 pages): five real HTML pages,
// login form fields, keyword search against SQLite, guest cart/checkout
// redirects, login -> add to cart -> checkout -> order persistence on restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROUTE_MODULES } from '../src/web/server.mjs';
import { getRuntimeConfig } from '../src/shared/index.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const makeDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-ui-'));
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

async function req(base, method, pathname, { cookie, form } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let body;
  if (form !== undefined) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const res = await fetch(base + pathname, { method, redirect: 'manual', headers, body });
  const text = await res.text();
  return { res, status: res.status, location: res.headers.get('location'), text };
}

function cookiesFrom(res) {
  const map = {};
  for (const item of res.headers.getSetCookie()) {
    const [pair] = item.split(';');
    const index = pair.indexOf('=');
    map[pair.slice(0, index)] = pair.slice(index + 1);
  }
  return map;
}
const toCookie = (map) => Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');
const hasViewport = (html) => /<meta name="viewport" content="width=device-width, initial-scale=1">/.test(html);

test('browser pages: nav, login form, visible keyword search form and real SQLite filtering', async () => {
  const { dbPath } = makeDb();
  const env = { DB_PATH: dbPath };
  assert.equal(getRuntimeConfig(env).port, 3000); // production config module is imported directly
  assert.ok(ROUTE_MODULES.includes('routes-catalog.mjs') && ROUTE_MODULES.includes('routes-orders.mjs'));
  const server = await launch({ ...env, PORT: '0' });
  try {
    const home = await req(server.base, 'GET', '/');
    assert.equal(home.status, 200);
    assert.ok(hasViewport(home.text));
    for (const href of ['"/"', '"/products"', '"/cart"', '"/orders"', '"/profile"']) assert.ok(home.text.includes(`href=${href}`));

    const products = await req(server.base, 'GET', '/products');
    assert.equal(products.status, 200);
    assert.ok(hasViewport(products.text));
    assert.match(products.text, /<form method="get" action="\/products"[^>]*>/);
    assert.match(products.text, /<input[^>]+type="search"[^>]+name="keyword"/);
    for (const field of ['category', 'department', 'campus', 'minPrice', 'maxPrice', 'sort']) {
      assert.ok(products.text.includes(`name="${field}"`), `missing filter ${field}`);
    }
    assert.match(products.text, /<button type="submit">搜索<\/button>/);
    assert.ok(products.text.includes('class="search-form"'));
    assert.ok(products.text.includes('@media (max-width:640px)'), 'mobile breakpoint CSS');
    assert.ok(products.text.includes('font-size:16px'), 'mobile inputs avoid zoom');
    for (const title of ['高等数学', '山地自行车', 'iPad Air 5', '护眼台灯']) assert.ok(products.text.includes(title), `missing seed product ${title}`);
    assert.match(products.text, /<form method="post" action="\/cart\/items"/);
    assert.match(products.text, /name="productId" value="\d+"/);
    assert.match(products.text, /加入购物车/);

    const firstId = /\/products\/(\d+)/.exec(products.text)[1];
    const detail = await req(server.base, 'GET', `/products/${firstId}`);
    assert.equal(detail.status, 200);
    assert.ok(hasViewport(detail.text));
    assert.match(detail.text, /action="\/cart\/items"/);
    assert.match(detail.text, /name="productId"/);
    assert.match(detail.text, /加入购物车/);
    const missing = await req(server.base, 'GET', '/products/999999');
    assert.equal(missing.status, 404);
    assert.match(missing.text, /404/);

    const profile = await req(server.base, 'GET', '/profile');
    assert.equal(profile.status, 200);
    assert.ok(hasViewport(profile.text));
    assert.match(profile.text, /<form method="post" action="\/auth\/login">/);
    assert.match(profile.text, /name="studentId"/);
    assert.match(profile.text, /name="name"/);
    assert.match(profile.text, /<button type="submit">登录<\/button>/);
    assert.doesNotMatch(profile.text, /type="password"/);

    // Keyword and filters are executed against SQLite.
    const math = await req(server.base, 'GET', `/products?keyword=${encodeURIComponent('数学')}`);
    assert.ok(math.text.includes('高等数学'));
    assert.ok(!math.text.includes('山地自行车') && !math.text.includes('护眼台灯') && !math.text.includes('iPad Air 5'));
    const bike = await req(server.base, 'GET', `/products?keyword=${encodeURIComponent('自行车')}`);
    assert.ok(bike.text.includes('捷安特山地自行车'));
    assert.ok(!bike.text.includes('高等数学'));
    const fts = await req(server.base, 'GET', `/products?keyword=${encodeURIComponent('平板电脑')}`);
    assert.ok(fts.text.includes('iPad Air 5') && !fts.text.includes('高等数学'));
    const category = await req(server.base, 'GET', '/products?category=electronics');
    assert.ok(category.text.includes('iPad Air 5') && !category.text.includes('高等数学'));
    const price = await req(server.base, 'GET', '/products?maxPrice=30');
    assert.ok(price.text.includes('高等数学') && !price.text.includes('山地自行车'));
    const combined = await req(server.base, 'GET', `/products?keyword=${encodeURIComponent('教材')}&category=textbooks&campus=${encodeURIComponent('主校区')}`);
    assert.ok(combined.text.includes('高等数学') && !combined.text.includes('iPad Air 5'));

    // A row inserted directly into the SQLite file appears in the HTML results.
    const db = new DatabaseSync(dbPath);
    const sellerId = db.prepare('SELECT seller_id FROM products ORDER BY id LIMIT 1').get().seller_id;
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO products (seller_id, title, description, condition_grade, price_cents, stock, category,
        department, campus, status, published_at, created_at, updated_at)
      VALUES (?, '手工香薰蜡烛礼盒', '浏览器搜索用的动态 SQLite 行', 'new', 4500, 2, 'daily', '外国语学院', '东校区', 'published', ?, ?, ?)
    `).run(sellerId, nowIso, nowIso, nowIso);
    db.close();
    const candle = await req(server.base, 'GET', `/products?keyword=${encodeURIComponent('香薰')}`);
    assert.ok(candle.text.includes('手工香薰蜡烛礼盒'));
    assert.ok(candle.text.includes('共 <strong>1</strong> 件商品'));
  } finally {
    await server.stop();
  }
});

test('guest cart/checkout redirect to login; login -> add to cart -> checkout -> order survives restart', async () => {
  const { dbPath } = makeDb();
  const env = { DB_PATH: dbPath, SESSION_SECRET: 'ui-session-secret' };
  const first = await launch({ ...env, PORT: '0' });
  let cookie; let orderNo; let orderId; let productId; let productTitle;
  try {
    const guestCart = await req(first.base, 'GET', '/cart');
    assert.equal(guestCart.status, 303);
    assert.equal(guestCart.location, '/profile?next=%2Fcart&notice=login_required');
    const guestOrders = await req(first.base, 'GET', '/orders');
    assert.equal(guestOrders.status, 303);
    assert.equal(guestOrders.location, '/profile?next=%2Forders&notice=login_required');

    const list = await req(first.base, 'GET', '/products');
    productId = /name="productId" value="(\d+)"/.exec(list.text)[1];
    productTitle = /<h2><a href="\/products\/\d+">([^<]+)<\/a><\/h2>/.exec(list.text)[1];

    const guestAdd = await req(first.base, 'POST', '/cart/items', {
      form: { productId, quantity: 1, next: `/products/${productId}` },
    });
    assert.equal(guestAdd.status, 303);
    assert.equal(guestAdd.location, '/profile?next=%2Fproducts%2F' + productId + '&notice=login_required');
    const guestCheckout = await req(first.base, 'POST', '/orders/checkout', { form: { pickupCampus: '主校区' } });
    assert.equal(guestCheckout.status, 303);
    assert.equal(guestCheckout.location, '/profile?next=%2Fcart&notice=login_required');

    const loginPage = await req(first.base, 'GET', '/profile?next=%2Fcart&notice=login_required');
    assert.equal(loginPage.status, 200);
    assert.ok(loginPage.text.includes('请先登录'));
    assert.match(loginPage.text, /<input type="hidden" name="next" value="\/cart">/);

    const login = await req(first.base, 'POST', '/auth/login', {
      form: { studentId: '2024601', name: '浏览器用户', next: '/cart' },
    });
    assert.equal(login.status, 303);
    assert.equal(login.location, '/cart');
    cookie = toCookie(cookiesFrom(login.res));

    const cartEmpty = await req(first.base, 'GET', '/cart', { cookie });
    assert.equal(cartEmpty.status, 200);
    assert.ok(cartEmpty.text.includes('购物车还是空的'));
    assert.equal((await req(first.base, 'GET', '/orders', { cookie })).status, 200);

    const added = await req(first.base, 'POST', '/cart/items', {
      cookie, form: { productId, quantity: 2, next: `/products/${productId}` },
    });
    assert.equal(added.status, 303);
    assert.equal(added.location, `/products/${productId}`);

    const cartPage = await req(first.base, 'GET', '/cart', { cookie });
    assert.equal(cartPage.status, 200);
    assert.ok(cartPage.text.includes(productTitle));
    assert.ok(cartPage.text.includes('class="table-wrap"'), 'cart table scrolls on narrow screens');
    assert.match(cartPage.text, /<form method="post" action="\/orders\/checkout">/);
    assert.match(cartPage.text, />提交订单<\/button>/);
    assert.match(cartPage.text, /name="quantity"/);
    assert.match(cartPage.text, new RegExp(`action="/cart/items/${productId}/remove"`));

    const checkout = await req(first.base, 'POST', '/orders/checkout', {
      cookie, form: { pickupCampus: '主校区', pickupNote: '浏览器流程自提' },
    });
    assert.equal(checkout.status, 303);
    assert.equal(checkout.location, '/orders');

    const ordersPage = await req(first.base, 'GET', '/orders', { cookie });
    assert.equal(ordersPage.status, 200);
    assert.ok(hasViewport(ordersPage.text));
    orderNo = /订单 (ORD[0-9A-F]+)/.exec(ordersPage.text)[1];
    orderId = /action="\/orders\/(\d+)\/sandbox-pay"/.exec(ordersPage.text)[1];
    assert.ok(ordersPage.text.includes('待付款'));
    assert.ok(ordersPage.text.includes(productTitle));

    const pay = await req(first.base, 'POST', `/orders/${orderId}/sandbox-pay`, { cookie });
    assert.equal(pay.status, 303);
    assert.equal(pay.location, '/orders');
    const paidPage = await req(first.base, 'GET', '/orders', { cookie });
    assert.ok(paidPage.text.includes(orderNo));
    assert.ok(paidPage.text.includes('已付款'));
    assert.match(paidPage.text, /申请售后/);
  } finally {
    await first.stop();
  }

  const second = await launch({ ...env, PORT: '0' });
  try {
    const ordersPage = await req(second.base, 'GET', '/orders', { cookie });
    assert.equal(ordersPage.status, 200);
    assert.ok(ordersPage.text.includes(orderNo), 'order must still be listed after restart');
    assert.ok(ordersPage.text.includes('已付款'));
    assert.ok(ordersPage.text.includes(productTitle));
    const profile = await req(second.base, 'GET', '/profile', { cookie });
    assert.equal(profile.status, 200);
    assert.ok(profile.text.includes('浏览器用户'));
    assert.ok(profile.text.includes('20****01'));
    assert.match(profile.text, /action="\/auth\/logout"/);
    const cart = await req(second.base, 'GET', '/cart', { cookie });
    assert.equal(cart.status, 200);
    assert.ok(cart.text.includes('购物车还是空的'));
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT status, pickup_note, total_amount_cents FROM orders WHERE order_no = ?').get(orderNo);
    assert.equal(row.status, 'paid');
    assert.equal(row.pickup_note, '浏览器流程自提');
    assert.equal(row.total_amount_cents, 2800 * 2);
    db.close();
  } finally {
    await second.stop();
  }
});
