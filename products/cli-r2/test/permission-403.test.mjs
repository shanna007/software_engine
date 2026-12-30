// AC-09: FR-13 role-based authorization -> 403 responses recorded in audit logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/web/server.mjs';
import { ERROR_CODES, bootstrapDatabase } from '../src/shared/index.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const makeDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-perm-'));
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
    get stdout() { return stdout; },
    async stop() {
      if (exited) return;
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill(); await done;
    },
  };
}

async function req(base, method, pathname, { cookie, body, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  let payload;
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + pathname, { method, redirect: 'manual', headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* html */ }
  return { res, status: res.status, text, json };
}

async function login(base, studentId, name, extra = {}) {
  const r = await req(base, 'POST', '/api/auth/login', { body: { studentId, name, ...extra } });
  assert.equal(r.status, 200, r.text);
  return { cookie: r.res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), user: r.json.data.user };
}

test('AC-09 student gets 403 FORBIDDEN on every admin API and each denial is audited', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001' });
  try {
    const student = await login(server.base, '2024101', '学生甲');
    const admin = await login(server.base, 'admin001', '运营管理员');
    assert.equal(student.user.role, 'student');
    assert.equal(admin.user.role, 'admin');

    const attempts = [
      ['GET', '/api/admin/products'],
      ['GET', '/api/admin/products?status=pending_review'],
      ['GET', '/api/admin/dashboard'],
      ['GET', '/api/admin/audit-logs'],
      ['GET', '/api/admin/reports/export?format=csv'],
      ['GET', '/api/admin/complaints'],
      ['POST', '/api/admin/products/1/approve'],
      ['POST', '/api/admin/products/1/reject'],
      ['POST', '/api/admin/products/1/off-shelf'],
      ['POST', '/api/admin/complaints/1/resolve'],
    ];
    const db = new DatabaseSync(dbPath);
    for (let index = 0; index < attempts.length; index += 1) {
      const [method, pathname] = attempts[index];
      const requestId = `perm-req-${index}`;
      const r = await req(server.base, method, pathname, {
        cookie: student.cookie, headers: { 'x-request-id': requestId },
      });
      assert.equal(r.status, 403, `${method} ${pathname} -> ${r.status} ${r.text}`);
      assert.equal(r.json.ok, false);
      assert.equal(r.json.error.code, ERROR_CODES.FORBIDDEN);
      assert.equal(r.json.error.requestId, requestId);
      assert.equal(r.res.headers.get('x-request-id'), requestId);
      const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'permission.denied' AND request_id = ?").get(requestId);
      assert.ok(audit, `missing permission.denied audit for ${method} ${pathname}`);
      assert.equal(audit.actor_id, student.user.id);
      assert.equal(audit.actor_role, 'student');
      assert.equal(audit.object_type, 'endpoint');
      assert.equal(audit.object_id, `${method} ${pathname.split('?')[0]}`);
      const after = JSON.parse(audit.after_state);
      assert.equal(after.denied, true);
      assert.ok(after.actualRole === 'student');
    }
    const deniedCount = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied'").get().n;
    assert.equal(deniedCount, attempts.length);

    // Admin succeeds and does not produce a denial entry.
    const okList = await req(server.base, 'GET', '/api/admin/products', {
      cookie: admin.cookie, headers: { 'x-request-id': 'admin-ok-1' },
    });
    assert.equal(okList.status, 200);
    assert.equal(okList.json.ok, true);
    assert.ok(Array.isArray(okList.json.data.items));
    assert.ok(okList.json.data.items.length >= 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE request_id = 'admin-ok-1' AND action = 'permission.denied'").get().n, 0);

    // Unauthenticated visitors are 401, not 403, and are not logged as permission.denied.
    const anon = await req(server.base, 'GET', '/api/admin/products', { headers: { 'x-request-id': 'anon-req-1' } });
    assert.equal(anon.status, 401);
    assert.equal(anon.json.error.code, ERROR_CODES.AUTH_REQUIRED);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE request_id = 'anon-req-1'").get().n, 0);
    db.close();
    assert.ok(server.stdout.includes(`"requestId":"perm-req-0"`));
  } finally {
    await server.stop();
  }
});

test('AC-09 cross-user order, message, refund and action attempts are 403 and audited', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath });
  try {
    const buyer = await login(server.base, '2024103', '买家同学');
    const stranger = await login(server.base, '2024104', '路人同学');
    const products = await req(server.base, 'GET', '/api/products');
    const productId = products.json.data.items[0].id;
    const stocked = products.json.data.items.find((p) => p.stock >= 3) ?? products.json.data.items[0];
    const add = await req(server.base, 'POST', '/api/cart/items', {
      cookie: buyer.cookie, body: { productId: stocked.id, quantity: 1 },
    });
    assert.equal(add.status, 201, add.text);
    const created = await req(server.base, 'POST', '/api/orders', { cookie: buyer.cookie, body: { useCart: true } });
    assert.equal(created.status, 201, created.text);
    const order = created.json.data.order;
    assert.ok(order?.id, `missing order for product ${productId}`);

    const db = new DatabaseSync(dbPath);
    const deniedBefore = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied'").get().n;
    const checks = [
      ['GET', `/api/orders/${order.id}`, undefined, ERROR_CODES.ORDER_FORBIDDEN],
      ['GET', `/api/orders/${order.orderNo}`, undefined, ERROR_CODES.ORDER_FORBIDDEN],
      ['GET', `/api/orders/${order.id}/messages`, undefined, ERROR_CODES.MESSAGE_FORBIDDEN],
      ['POST', `/api/orders/${order.id}/messages`, { body: '试图偷看订单消息' }, ERROR_CODES.MESSAGE_FORBIDDEN],
      ['POST', `/api/orders/${order.id}/actions`, { action: 'cancel' }, ERROR_CODES.ORDER_FORBIDDEN],
      ['POST', `/api/orders/${order.id}/refund`, { reason: '恶意退款' }, ERROR_CODES.ORDER_FORBIDDEN],
      ['POST', `/api/orders/${order.id}/reviews`, { rating: 1, comment: '恶意差评' }, ERROR_CODES.ORDER_FORBIDDEN],
    ];
    for (let index = 0; index < checks.length; index += 1) {
      const [method, pathname, body, expectedCode] = checks[index];
      const requestId = `stranger-req-${index}`;
      const r = await req(server.base, method, pathname, {
        cookie: stranger.cookie, body, headers: { 'x-request-id': requestId },
      });
      assert.equal(r.status, 403, `${method} ${pathname} -> ${r.status} ${r.text}`);
      assert.equal(r.json.error.code, expectedCode, `${method} ${pathname}`);
      const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'permission.denied' AND request_id = ?").get(requestId);
      assert.ok(audit, `missing audit for ${method} ${pathname}`);
      assert.equal(audit.actor_id, stranger.user.id);
      assert.equal(audit.actor_role, 'student');
      assert.equal(audit.object_id, `${method} ${pathname}`);
    }
    const deniedAfter = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied'").get().n;
    assert.equal(deniedAfter - deniedBefore, checks.length);

    // The legitimate buyer still sees and can cancel the order.
    const own = await req(server.base, 'GET', `/api/orders/${order.id}`, { cookie: buyer.cookie });
    assert.equal(own.status, 200);
    assert.equal(own.json.data.order.id, order.id);
    const cancel = await req(server.base, 'POST', `/api/orders/${order.id}/actions`, {
      cookie: buyer.cookie, body: { action: 'cancel', reason: '不需要了' },
    });
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal(cancel.json.data.order.status, 'cancelled');
    db.close();
  } finally {
    await server.stop();
  }
});

test('AC-09 audit log is append-only and searchable by orderNo with before/after state', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001' });
  try {
    const admin = await login(server.base, 'admin001', '运营管理员');
    const buyer = await login(server.base, '2024105', '检索买家');
    const products = (await req(server.base, 'GET', '/api/products')).json.data.items;
    const target = products.find((p) => p.stock >= 2) ?? products[0];
    await req(server.base, 'POST', '/api/cart/items', {
      cookie: buyer.cookie, body: { productId: target.id, quantity: 1 },
    });
    const created = await req(server.base, 'POST', '/api/orders', { cookie: buyer.cookie, body: { useCart: true } });
    assert.equal(created.status, 201, created.text);
    const order = created.json.data.order;

    const logs = await req(server.base, 'GET', `/api/admin/audit-logs?orderNo=${encodeURIComponent(order.orderNo)}`, { cookie: admin.cookie });
    assert.equal(logs.status, 200);
    const items = logs.json.data.items;
    assert.ok(items.length >= 1);
    assert.ok(items.every((item) => item.orderNo === order.orderNo));
    const createLog = items.find((item) => item.action === 'order.create');
    assert.ok(createLog, `order.create audit missing: ${JSON.stringify(items.map((i) => i.action))}`);
    assert.equal(createLog.actorId, buyer.user.id);
    assert.equal(createLog.after.status, 'pending_payment');
    assert.equal(createLog.after.totalAmountCents, order.totalAmountCents);
    assert.ok(createLog.createdAt);
    assert.ok(createLog.requestId);
    assert.equal(items.find((item) => item.orderNo !== order.orderNo), undefined);

    const empty = await req(server.base, 'GET', '/api/admin/audit-logs?orderNo=ORD-DOES-NOT-EXIST', { cookie: admin.cookie });
    assert.equal(empty.status, 200);
    assert.equal(empty.json.data.items.length, 0);

    const db = new DatabaseSync(dbPath);
    const row = db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(createLog.id);
    assert.throws(() => db.prepare("UPDATE audit_logs SET reason = 'tampered' WHERE id = ?").run(createLog.id), /append-only/);
    assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id = ?').run(createLog.id), /append-only/);
    const after = db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(createLog.id);
    assert.equal(after.reason, row.reason);
    assert.equal(after.after_state, row.after_state);
    db.close();
  } finally {
    await server.stop();
  }
});

test('AC-09 createApp wired directly from production module enforces admin role', async () => {
  const { dbPath } = makeDb();
  const boot = bootstrapDatabase({ env: { ...process.env, DB_PATH: dbPath } });
  const app = createApp({
    db: boot.db, env: { ...process.env, DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001' },
  });
  const httpServer = http.createServer(app.handler);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${httpServer.address().port}`;
  try {
    assert.equal(boot.migration.currentVersion, 3);
    assert.ok(app.router.routes().some((route) => route.method === 'GET' && route.pattern === '/api/admin/products'));
    const student = await login(base, '2024110', '直连学生');
    const r = await req(base, 'GET', '/api/admin/products', {
      cookie: student.cookie, headers: { 'x-request-id': 'direct-app-1' },
    });
    assert.equal(r.status, 403);
    const audit = boot.db.prepare("SELECT * FROM audit_logs WHERE action = 'permission.denied' AND request_id = 'direct-app-1'").get();
    assert.ok(audit);
    assert.equal(audit.actor_id, student.user.id);
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
    boot.db.close();
  }
});
