// AC-13（NFR-07 / FR-01 / FR-06 / FR-16）：SQLite 幂等迁移与重启后账号/会话/购物车/订单/支付幂等/退款/审计持久化。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TABLES } from '../src/shared/constants.mjs';
import { loadConfig } from '../src/shared/config.mjs';

const ROOT = process.cwd();
const SERVER = path.join(ROOT, 'src', 'web', 'server.mjs');
const SECRET = 'persist-test-webhook-secret';
const sign = (raw) => `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;

/** 定位真实数据库模块（数据层 src/data 或契约路径 src/db）的 openDatabase/closeDatabase/getSchemaVersion。 */
async function loadDbApi() {
  for (const [connPath, migPath] of [['../src/data/connection.mjs', '../src/data/migrate.mjs'], ['../src/db/index.mjs', null]]) {
    try {
      const conn = await import(connPath);
      const mig = migPath ? await import(migPath) : conn;
      if (typeof conn.openDatabase === 'function' && typeof conn.closeDatabase === 'function' && typeof mig.getSchemaVersion === 'function') {
        return { openDatabase: conn.openDatabase, closeDatabase: conn.closeDatabase, getSchemaVersion: mig.getSchemaVersion };
      }
    } catch { /* 尝试下一个入口 */ }
  }
  return null;
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], {
      cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT: '0', LOG_LEVEL: 'info', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = ''; let err = ''; let settled = false;
    const fail = (message) => { if (settled) return; settled = true; clearTimeout(timer); reject(new Error(`${message}\nstdout:\n${out}\nstderr:\n${err}`)); };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } fail('服务启动超时'); }, 20000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      for (const line of out.split(/\r?\n/)) {
        if (!line.startsWith('{')) continue;
        let record; try { record = JSON.parse(line); } catch { continue; }
        if (settled || record.event !== 'server.started' || !Number.isInteger(record.port)) continue;
        settled = true; clearTimeout(timer);
        resolve({ child, base: `http://127.0.0.1:${record.port}`, stop: () => stopServer(child), logs: () => `${out}\n${err}` });
      }
    });
    child.stderr.on('data', (chunk) => { err += chunk.toString('utf8'); });
    child.once('exit', (code) => fail(`服务提前退出 code=${code}`));
  });
}

async function call(base, method, pathname, { token, body, raw, headers } = {}) {
  const finalHeaders = { ...(headers ?? {}) };
  if (token) finalHeaders.authorization = `Bearer ${token}`;
  let payload = raw;
  if (raw === undefined && body !== undefined) { finalHeaders['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`${base}${pathname}`, { method, headers: finalHeaders, body: payload });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* 非 JSON 响应保留 text */ }
  return { status: res.status, headers: res.headers, body: json, text };
}

function withDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try { db.exec('PRAGMA busy_timeout = 5000'); return fn(db); } finally { db.close(); }
}

test('AC-13 迁移幂等、核心状态持久化与重启后支付幂等重放', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-persist-'));
  const dbPath = path.join(dir, 'persist.sqlite');
  const env = { DB_PATH: dbPath, PAYMENT_WEBHOOK_SECRET: SECRET, ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' };
  let server = null;
  try {
    server = await startServer(env);
    let base = server.base;
    assert.ok(fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0, '首次启动必须创建非空 DB 文件');

    /* 1. 迁移：schema_migrations 有版本行、15 张业务表真实存在、WAL、重复 openDatabase 幂等 */
    const schema = withDb(dbPath, (db) => ({
      migrations: db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all(),
      tables: db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name),
      journal: db.prepare('PRAGMA journal_mode').get().journal_mode,
      userCols: db.prepare('PRAGMA table_info(users)').all().map((r) => r.name),
      orderCols: db.prepare('PRAGMA table_info(orders)').all().map((r) => r.name),
      paymentCols: db.prepare('PRAGMA table_info(payments)').all().map((r) => r.name),
      auditCols: db.prepare('PRAGMA table_info(audit_logs)').all().map((r) => r.name),
      auditIndexes: db.prepare('PRAGMA index_list(audit_logs)').all().map((idx) => db.prepare(`PRAGMA index_info(${idx.name})`).all().map((c) => c.name)),
    }));
    assert.ok(schema.migrations.length >= 1);
    assert.equal(schema.migrations[0].version, 1);
    assert.equal(String(schema.journal).toLowerCase(), 'wal');
    for (const table of Object.values(TABLES)) assert.ok(schema.tables.includes(table), `缺少业务表 ${table}`);
    assert.ok(schema.userCols.includes('student_id_enc') && schema.userCols.includes('student_id_hash'));
    assert.ok(schema.orderCols.includes('total_cents'));
    assert.ok(schema.paymentCols.includes('callback_token'));
    assert.ok(schema.auditCols.includes('order_no') && schema.auditCols.includes('after_state'));
    assert.ok(schema.auditIndexes.some((cols) => cols[0] === 'order_no'), 'audit_logs 需要 (order_no, …) 索引');
    const cfg = loadConfig(env);
    const dbApi = await loadDbApi();
    if (dbApi) {
      const connA = dbApi.openDatabase(cfg);
      const versionA = dbApi.getSchemaVersion(connA);
      const countA = connA.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
      dbApi.closeDatabase(connA);
      const connB = dbApi.openDatabase(cfg);
      const countB = connB.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
      dbApi.closeDatabase(connB);
      assert.ok(versionA >= 1);
      assert.equal(countB, countA, '重复迁移不得新增迁移行');
      assert.equal(countB, schema.migrations.length);
    } else {
      const raw = new DatabaseSync(dbPath);
      try { assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, schema.migrations.length); } finally { raw.close(); }
    }

    /* 2. 写入买家/卖家/管理员账号与会话 */
    const loginBuyer = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023101', name: '买家甲', phone: '13900139000' } });
    const loginSeller = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023102', name: '卖家乙' } });
    const loginAdmin = await call(base, 'POST', '/api/auth/login', { body: { studentId: 'admin', name: '管理员' } });
    for (const r of [loginBuyer, loginSeller, loginAdmin]) assert.equal(r.status, 200, r.text);
    const buyer = loginBuyer.body;
    const seller = loginSeller.body;
    const admin = loginAdmin.body;
    assert.equal(admin.user.role, 'admin');

    /* 3. 已审核商品 + 库存（真实 SQLite 商品，不使用样例数组） */
    const publish = async (title, price, stock) => {
      const created = await call(base, 'POST', '/api/products', { token: seller.token, body: { title, description: '九成新教材', condition: 'good', price, campus: '东校区', category: '教材', department: '计算机', stock } });
      assert.equal(created.status, 201, created.text);
      const id = created.body.product.id;
      const approved = await call(base, 'POST', `/api/admin/products/${id}/approve`, { token: admin.token, body: { reason: '审核通过' } });
      assert.equal(approved.status, 200, approved.text);
      assert.equal(approved.body.product.status, 'on_sale');
      return approved.body.product;
    };
    const p1 = await publish('持久化测试教材', '19.90', 5);
    const p2 = await publish('未下单购物车商品', '5.00', 3);
    const p3 = await publish('退款测试商品', '8.00', 2);
    assert.equal(p1.priceCents, 1990);

    /* 4. 购物车（未下单项）+ 下单（显式 items）+ 待支付单 */
    const cartAdd = await call(base, 'POST', '/api/cart/items', { token: buyer.token, body: { productId: p2.id, quantity: 1 } });
    assert.ok(cartAdd.status >= 200 && cartAdd.status < 300, cartAdd.text);
    const order1Res = await call(base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId: p1.id, quantity: 2 }] } });
    assert.equal(order1Res.status, 201, order1Res.text);
    const order1 = order1Res.body.order ?? order1Res.body.orders[0];
    assert.equal(order1.totalCents, 3980);
    assert.equal(order1.status, 'pending_payment');
    const pending = withDb(dbPath, (db) => db.prepare('SELECT * FROM payments WHERE order_id = ?').get(order1.id));
    assert.equal(pending.status, 'pending');
    assert.equal(pending.amount_cents, 3980);

    /* 5. 支付回调成功入账（幂等行落库） */
    const rawCallback = JSON.stringify({ callbackToken: pending.callback_token, orderNo: order1.orderNo, amountCents: 3980, providerTransactionId: 'sbx_tx_persist_0001', status: 'succeeded' });
    const cbHeaders = { 'content-type': 'application/json', 'x-payment-signature': sign(rawCallback), 'x-payment-token': pending.callback_token };
    const cb = await call(base, 'POST', '/api/payments/callback', { raw: rawCallback, headers: cbHeaders });
    assert.equal(cb.status, 200, cb.text);
    assert.equal(cb.body.result, 'applied');
    assert.equal(cb.body.duplicate, false);
    assert.equal(cb.body.status, 'paid');

    /* 6. 第二笔订单：支付后未发货退款成功（保留 refunds 记录） */
    const order2Res = await call(base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId: p3.id, quantity: 1 }] } });
    assert.equal(order2Res.status, 201, order2Res.text);
    const order2 = order2Res.body.order ?? order2Res.body.orders[0];
    const pay2 = await call(base, 'POST', `/api/orders/${order2.id}/pay`, { token: buyer.token });
    assert.equal(pay2.status, 200, pay2.text);
    const refund2 = await call(base, 'POST', `/api/orders/${order2.id}/refunds`, { token: buyer.token, body: { reason: '不想要了' } });
    assert.equal(refund2.status, 200, refund2.text);
    assert.equal(refund2.body.refund.status, 'succeeded');
    assert.equal(refund2.body.refund.amountCents, 800);

    /* 7. 重启前快照 */
    const before = withDb(dbPath, (db) => ({
      migrations: db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all(),
      auditIds: db.prepare('SELECT id FROM audit_logs ORDER BY id').all().map((r) => r.id),
      callbacks: db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n,
      refunds: db.prepare('SELECT * FROM refunds').all(),
      buyerUser: db.prepare('SELECT * FROM users WHERE id = ?').get(buyer.user.id),
      paidAt: db.prepare('SELECT paid_at, status FROM orders WHERE id = ?').get(order1.id),
      stock1: db.prepare('SELECT stock FROM products WHERE id = ?').get(p1.id).stock,
    }));
    assert.equal(before.stock1, 3);
    assert.equal(before.paidAt.status, 'paid');
    assert.equal(before.callbacks, 2); // order1 签名回调 + order2 沙箱 /pay 各 1 条幂等行
    assert.equal(before.refunds.length, 1);
    assert.ok(before.buyerUser.student_id_enc.startsWith('v1:') && before.buyerUser.phone_enc.startsWith('v1:'));

    /* 8. 停止并重启（同一 DB_PATH） */
    await server.stop();
    server = await startServer(env);
    base = server.base;
    const afterMigrations = withDb(dbPath, (db) => db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all());
    assert.deepEqual(afterMigrations, before.migrations, '重启后迁移记录不得变化');

    /* 9. 旧会话仍可 /me、可刷新；刷新后旧 token 失效 */
    const me = await call(base, 'GET', '/api/auth/me', { token: buyer.token });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.user.id, buyer.user.id);
    assert.equal(JSON.stringify(me.body).includes('2023101'), false);
    const refreshed = await call(base, 'POST', '/api/auth/refresh', { token: buyer.token });
    assert.equal(refreshed.status, 200, refreshed.text);
    const buyerToken = refreshed.body.token;
    assert.equal((await call(base, 'GET', '/api/auth/me', { token: buyer.token })).status, 401);
    assert.equal((await call(base, 'GET', '/api/auth/me', { token: buyerToken })).status, 200);
    assert.equal((await call(base, 'GET', '/api/auth/me', { token: seller.token })).status, 200);

    /* 10. 重启后：购物车未下单项、订单状态/金额/orderNo、库存、退款、审计保留 */
    const cart = await call(base, 'GET', '/api/cart', { token: buyerToken });
    assert.equal(cart.status, 200, cart.text);
    assert.equal(cart.body.items.length, 1);
    assert.equal(cart.body.items[0].productId, p2.id);
    assert.equal(cart.body.items[0].quantity, 1);
    assert.equal(cart.body.totalCents, 500);
    const orderView = await call(base, 'GET', `/api/orders/${order1.id}`, { token: buyerToken });
    assert.equal(orderView.status, 200, orderView.text);
    assert.equal(orderView.body.order.orderNo, order1.orderNo);
    assert.equal(orderView.body.order.status, 'paid');
    assert.equal(orderView.body.order.totalCents, 3980);
    assert.equal(orderView.body.order.items[0].unitPriceCents, 1990);
    assert.equal(orderView.body.order.items[0].quantity, 2);
    assert.equal(orderView.body.order.items[0].subtotalCents, 3980);
    assert.ok(orderView.body.order.paidAt);
    const productView = await call(base, 'GET', `/api/products/${p1.id}`);
    assert.equal(productView.status, 200, productView.text);
    assert.equal(productView.body.product.stock, 3, '重启后库存不得回弹');
    assert.equal(productView.body.product.priceCents, 1990);

    /* 11. 重放同一 callbackToken → duplicate，不重复入账、不新增幂等行/审计 */
    const replay = await call(base, 'POST', '/api/payments/callback', { raw: rawCallback, headers: cbHeaders });
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.body.result, 'duplicate');
    assert.equal(replay.body.duplicate, true);
    assert.equal(replay.body.orderNo, order1.orderNo);

    /* 12. 独立 DatabaseSync 连接核对：全部表可读、幂等行/退款/审计/加密均保留 */
    const after = withDb(dbPath, (db) => ({
      tableCounts: Object.fromEntries(Object.values(TABLES).map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n])),
      auditIds: db.prepare('SELECT id FROM audit_logs ORDER BY id').all().map((r) => r.id),
      auditActions: db.prepare('SELECT DISTINCT action FROM audit_logs').all().map((r) => r.action),
      callbacks: db.prepare('SELECT * FROM payment_callbacks').all(),
      payments: db.prepare('SELECT * FROM payments WHERE order_id = ?').all(order1.id),
      paidAt: db.prepare('SELECT paid_at, status, total_cents FROM orders WHERE id = ?').get(order1.id),
      stock1: db.prepare('SELECT stock FROM products WHERE id = ?').get(p1.id).stock,
      refunds: db.prepare('SELECT * FROM refunds').all(),
      buyerUser: db.prepare('SELECT * FROM users WHERE id = ?').get(buyer.user.id),
      sessions: db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,
    }));
    for (const table of Object.values(TABLES)) assert.equal(typeof after.tableCounts[table], 'number');
    assert.ok(after.tableCounts.users >= 3 && after.tableCounts.products >= 3 && after.tableCounts.orders >= 2 && after.tableCounts.audit_logs > 0);
    assert.deepEqual(after.auditIds, before.auditIds, '重复回调/只读查询不得新增或删除审计行');
    for (const action of ['auth.login', 'order.created', 'payment.succeeded', 'refund.succeeded']) {
      assert.ok(after.auditActions.includes(action), `缺少审计动作 ${action}`);
    }
    assert.equal(after.callbacks.length, before.callbacks, '重放回调不得新增幂等行');
    const replayed = after.callbacks.filter((row) => row.callback_token === pending.callback_token);
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0].result, 'applied');
    assert.equal(after.payments.length, 1);
    assert.equal(after.payments[0].status, 'succeeded');
    assert.equal(after.payments[0].amount_cents, 3980);
    assert.equal(after.paidAt.status, 'paid');
    assert.equal(after.paidAt.total_cents, 3980);
    assert.equal(after.paidAt.paid_at, before.paidAt.paid_at);
    assert.equal(after.stock1, 3);
    assert.equal(after.refunds.length, 1);
    assert.equal(after.refunds[0].status, 'succeeded');
    assert.equal(after.refunds[0].amount_cents, 800);
    assert.ok(after.sessions >= 3);
    assert.ok(after.buyerUser.student_id_enc.startsWith('v1:'));
    assert.ok(after.buyerUser.phone_enc.startsWith('v1:'));
    assert.equal(after.buyerUser.student_id_enc, before.buyerUser.student_id_enc);
    for (const file of [dbPath, `${dbPath}-wal`]) {
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.includes(Buffer.from('2023101')), false, `${path.basename(file)} 不得包含学号明文`);
      assert.equal(bytes.includes(Buffer.from('13900139000')), false, `${path.basename(file)} 不得包含手机号明文`);
    }
  } finally {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
