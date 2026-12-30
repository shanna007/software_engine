// AC-08 / FR-11 / FR-12: operations admins moderate pending products, take
// violating listings off shelf with a reason, every action records actor +
// reason in audit_logs, and the daily dashboard/CSV export are aggregated
// from SQLite (verified by mutating SQLite directly and observing the trends).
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
  adminListProducts, exportDashboardCsv, getAdminDashboard, listAdminAuditLogs, moderateProduct,
} from '../src/services/admin-service.mjs';
import { createProduct } from '../src/services/catalog-service.mjs';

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
  try { json = text ? JSON.parse(text) : null; } catch { /* csv/html */ }
  return { res, status: res.status, text, json };
}

async function login(base, studentId, name) {
  const r = await req(base, 'POST', '/api/auth/login', { body: { studentId, name } });
  assert.equal(r.status, 200, r.text);
  return { cookie: r.res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), user: r.json.data.user };
}

test('moderateProduct enforces reasons, transitions and audit rows in SQLite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-admin-svc-'));
  const env = { DB_PATH: path.join(dir, 'app.db') };
  const { db } = bootstrapDatabase({ env });
  try {
    const pii = createPiiProtector(resolvePiiSecret(env));
    const { user: seller } = provisionCampusUser(db, { studentId: '2025301', name: '审核卖家', role: 'student' }, { pii });
    const { user: admin } = provisionCampusUser(db, { studentId: 'admin001', name: '审核管理员', role: 'admin' }, { pii });
    const { product } = createProduct(db, {
      user: seller,
      input: {
        title: '待审核违规商品', description: '用于运营审核与下架测试', conditionGrade: 'good',
        priceCents: 6600, stock: 2, category: 'other', campus: '主校区',
      },
    });
    assert.equal(product.status, 'pending_review');
    assert.equal(adminListProducts(db, { status: 'pending_review' }).some((p) => p.id === product.id), true);

    assert.throws(() => moderateProduct(db, { admin, productId: product.id, action: 'reject', input: {} }),
      (error) => error.code === 'VALIDATION_ERROR');
    assert.throws(() => moderateProduct(db, { admin, productId: product.id, action: 'off_shelf', input: { reason: '' } }),
      (error) => error.code === 'VALIDATION_ERROR');
    assert.throws(() => moderateProduct(db, { admin, productId: product.id, action: 'off_shelf', input: { reason: '未发布不能下架' } }),
      (error) => error.code === 'PRODUCT_INVALID_STATUS');
    assert.throws(() => moderateProduct(db, { admin, productId: 999999, action: 'approve', input: {} }),
      (error) => error.code === 'PRODUCT_NOT_FOUND');

    const rejected = moderateProduct(db, { admin, productId: product.id, action: 'reject', input: { reason: '描述与实物不符' } });
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.rejectReason, '描述与实物不符');
    assert.equal(adminListProducts(db, { status: 'rejected' }).some((p) => p.id === product.id), true);

    const approved = moderateProduct(db, { admin, productId: product.id, action: 'approve', input: {}, requestId: 'admin-req-1' });
    assert.equal(approved.status, 'published');
    assert.ok(approved.publishedAt);
    const off = moderateProduct(db, { admin, productId: product.id, action: 'off_shelf', input: { reason: '疑似违禁品' }, requestId: 'admin-req-2' });
    assert.equal(off.status, 'off_shelf');
    assert.equal(off.offShelfReason, '疑似违禁品');
    assert.equal(adminListProducts(db, { status: 'off_shelf' }).some((p) => p.id === product.id), true);
    assert.throws(() => moderateProduct(db, { admin, productId: product.id, action: 'off_shelf', input: { reason: '重复下架' } }),
      (error) => error.code === 'PRODUCT_INVALID_STATUS');

    const logs = listAdminAuditLogs(db, { objectType: 'product', limit: 50 }).filter((l) => String(l.objectId) === String(product.id));
    assert.deepEqual(logs.map((l) => l.action).sort(), ['product.approve', 'product.create', 'product.off_shelf', 'product.reject']);
    const offLog = logs.find((l) => l.action === 'product.off_shelf');
    assert.equal(offLog.actorId, admin.id);
    assert.equal(offLog.actorRole, 'admin');
    assert.equal(offLog.reason, '疑似违禁品');
    assert.equal(offLog.requestId, 'admin-req-2');
    assert.deepEqual(offLog.before.status, 'published');
    assert.deepEqual(offLog.after.status, 'off_shelf');
    assert.equal(offLog.before.status, 'published');
    assert.equal(offLog.after.status, 'off_shelf');
    const raw = db.prepare("SELECT actor_id, actor_role, reason, request_id, before_state, after_state FROM audit_logs WHERE action = 'product.off_shelf' AND object_id = ?").get(String(product.id));
    assert.equal(raw.actor_id, admin.id);
    assert.equal(raw.reason, '疑似违禁品');
    assert.equal(JSON.parse(raw.before_state).status, 'published');
    assert.equal(JSON.parse(raw.after_state).status, 'off_shelf');
    assert.equal(db.prepare('SELECT reviewed_by, off_shelf_reason FROM products WHERE id = ?').get(product.id).reviewed_by, admin.id);

    // Dashboard/CSV helpers read directly from SQLite tables.
    const dashboard = getAdminDashboard(db, {});
    assert.equal(dashboard.days.length, 7);
    const csv = exportDashboardCsv(db, {});
    assert.match(csv.csv, /^date,orderCount,gmvCents,gmvYuan,refundedCents,activeUsers,complaintResolvedCount,avgComplaintResolutionHours/);
    assert.equal(csv.csv.trim().split('\r\n').length, 8);
  } finally {
    db.close();
  }
});

test('admin moderation, off-shelf audit and SQLite-driven dashboard/CSV work through real HTTP', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-admin-http-'));
  const dbPath = path.join(dir, 'app.db');
  const server = await launch({ DB_PATH: dbPath });
  try {
    const seller = await login(server.base, '2025311', '运营卖家');
    const buyer = await login(server.base, '2025312', '运营买家');
    const student = await login(server.base, '2025313', '普通学生');
    const admin = await login(server.base, 'admin001', '运营管理员');
    assert.equal(student.user.role, 'student');
    assert.equal(admin.user.role, 'admin');

    const create = (title, priceCents) => req(server.base, 'POST', '/api/products', {
      cookie: seller.cookie,
      body: { title, description: '运营审核测试用商品描述', conditionGrade: 'new', priceCents, stock: 2, category: 'textbooks', campus: '主校区' },
    });
    const pending = await create('待审核运营测试商品', 3000);
    assert.equal(pending.status, 201, pending.text);
    const productId = pending.json.data.product.id;

    // Students are rejected from every ops endpoint, and each 403 is audited.
    for (const [method, url, body] of [
      ['GET', '/api/admin/products'], ['GET', '/api/admin/dashboard'], ['GET', '/api/admin/reports/export?format=csv'],
      ['POST', `/api/admin/products/${productId}/approve`, {}], ['POST', `/api/admin/products/${productId}/off-shelf`, { reason: 'x' }],
    ]) {
      const denied = await req(server.base, method, url, { cookie: student.cookie, body });
      assert.equal(denied.status, 403, `${method} ${url}: ${denied.text}`);
      assert.equal(denied.json.error.code, 'FORBIDDEN');
    }
    const deniedAnonymous = await req(server.base, 'GET', '/api/admin/products');
    assert.equal(deniedAnonymous.status, 401);
    assert.equal(deniedAnonymous.json.error.code, 'AUTH_REQUIRED');
    const db = new DatabaseSync(dbPath);
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied' AND actor_id = ?").get(student.user.id).n >= 5);

    // Admin rejects (reason required), then approves and lists it publicly.
    assert.equal((await req(server.base, 'POST', `/api/admin/products/${productId}/reject`, { cookie: admin.cookie, body: {} })).status, 400);
    const rejected = await req(server.base, 'POST', `/api/admin/products/${productId}/reject`, { cookie: admin.cookie, body: { reason: '图片模糊需重传' } });
    assert.equal(rejected.status, 200, rejected.text);
    assert.equal(rejected.json.data.product.status, 'rejected');
    assert.equal(rejected.json.data.product.rejectReason, '图片模糊需重传');
    assert.equal((await req(server.base, 'GET', `/api/products/${productId}`)).status, 404);

    const approved = await req(server.base, 'POST', `/api/admin/products/${productId}/approve`, { cookie: admin.cookie, body: {} });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.data.product.status, 'published');
    assert.equal((await req(server.base, 'GET', `/api/products/${productId}`)).status, 200);

    // Buyer pays for the product so the SQLite-backed dashboard has real GMV.
    const order = await req(server.base, 'POST', '/api/orders', { cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' } });
    assert.equal(order.status, 201, order.text);
    const orderId = order.json.data.order.id;
    const paid = await req(server.base, 'POST', `/api/orders/${orderId}/sandbox-pay`, { cookie: buyer.cookie });
    assert.equal(paid.status, 200, paid.text);

    // Admin takes the listing off shelf: reason mandatory, audit records actor + reason.
    const offNoReason = await req(server.base, 'POST', `/api/admin/products/${productId}/off-shelf`, { cookie: admin.cookie, body: { reason: '' } });
    assert.equal(offNoReason.status, 400, offNoReason.text);
    assert.equal(offNoReason.json.error.code, 'VALIDATION_ERROR');
    const off = await req(server.base, 'POST', `/api/admin/products/${productId}/off-shelf`, { cookie: admin.cookie, body: { reason: '违规商品，含虚假描述' } });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.json.data.product.status, 'off_shelf');
    assert.equal(off.json.data.product.offShelfReason, '违规商品，含虚假描述');
    assert.equal((await req(server.base, 'GET', `/api/products/${productId}`)).status, 404);
    const searchAfter = await req(server.base, 'GET', `/api/products?keyword=${encodeURIComponent('待审核运营测试商品')}`);
    assert.equal(searchAfter.json.data.total, 0);

    const auditList = await req(server.base, 'GET', '/api/admin/audit-logs?action=product.off_shelf', { cookie: admin.cookie });
    assert.equal(auditList.status, 200, auditList.text);
    const offAudit = auditList.json.data.items.find((i) => String(i.objectId) === String(productId));
    assert.ok(offAudit, 'off-shelf audit entry is queryable');
    assert.equal(offAudit.actorId, admin.user.id);
    assert.equal(offAudit.actorRole, 'admin');
    assert.equal(offAudit.reason, '违规商品，含虚假描述');
    assert.equal(offAudit.before.status, 'published');
    assert.equal(offAudit.after.status, 'off_shelf');

    // Dashboard aggregates paid orders from SQLite.
    const today = new Date().toISOString().slice(0, 10);
    const dash1 = await req(server.base, 'GET', `/api/admin/dashboard?from=${today}&to=${today}`, { cookie: admin.cookie });
    assert.equal(dash1.status, 200, dash1.text);
    const day1 = dash1.json.data.days[0];
    assert.equal(dash1.json.data.days.length, 1);
    assert.equal(day1.date, today);
    assert.equal(day1.orderCount, 1);
    assert.equal(day1.grossCents, 3000);
    assert.equal(day1.gmvCents, 3000);
    assert.equal(day1.gmvYuan, '30.00');
    assert.ok(day1.activeUsers >= 2, 'logged-in and ordering users are counted as active');
    assert.equal(dash1.json.data.totals.gmvCents, 3000);
    const sqlGmv = db.prepare('SELECT COALESCE(SUM(total_amount_cents - refunded_amount_cents), 0) AS gmv FROM orders WHERE paid_at >= ? AND paid_at < ?')
      .get(`${today}T00:00:00.000Z`, `${today}T23:59:59.999Z`).gmv;
    assert.equal(dash1.json.data.totals.gmvCents, sqlGmv);

    // Inserting a paid order straight into SQLite moves the dashboard by exactly that amount.
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO orders (order_no, checkout_group_no, buyer_id, seller_id, status, goods_amount_cents,
        handling_fee_cents, total_amount_cents, refunded_amount_cents, pickup_campus, paid_at, created_at, updated_at)
      VALUES ('ORD-DIRECT-SQL-0001', 'CHK-DIRECT-0001', ?, ?, 'paid', 12345, 0, 12345, 0, '主校区', ?, ?, ?)
    `).run(buyer.user.id, seller.user.id, nowIso, nowIso, nowIso);
    const dash2 = await req(server.base, 'GET', `/api/admin/dashboard?from=${today}&to=${today}`, { cookie: admin.cookie });
    assert.equal(dash2.json.data.days[0].orderCount, 2);
    assert.equal(dash2.json.data.days[0].grossCents, 15345);
    assert.equal(dash2.json.data.totals.gmvCents, 15345);
    db.close();

    const csv = await req(server.base, 'GET', `/api/admin/reports/export?format=csv&from=${today}&to=${today}`, { cookie: admin.cookie });
    assert.equal(csv.status, 200, csv.text);
    assert.match(csv.res.headers.get('content-type'), /text\/csv/);
    const rawCsv = Buffer.from(await (await fetch(
      server.base + `/api/admin/reports/export?format=csv&from=${today}&to=${today}`,
      { headers: { cookie: admin.cookie } },
    )).arrayBuffer());
    assert.deepEqual([...rawCsv.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'CSV carries UTF-8 BOM');
    const lines = csv.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    assert.equal(lines[0], 'date,orderCount,gmvCents,gmvYuan,refundedCents,activeUsers,complaintResolvedCount,avgComplaintResolutionHours');
    assert.ok(lines[1].startsWith(`${today},2,15345,153.45,0,`), lines[1]);
    const badFormat = await req(server.base, 'GET', '/api/admin/reports/export?format=xlsx', { cookie: admin.cookie });
    assert.equal(badFormat.status, 400);
    assert.equal(badFormat.json.error.code, 'VALIDATION_ERROR');

    const db2 = new DatabaseSync(dbPath, { readOnly: true });
    assert.ok(db2.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.dashboard.view' AND actor_id = ?").get(admin.user.id).n >= 2);
    assert.equal(db2.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.report.export' AND actor_id = ?").get(admin.user.id).n, 2);
    assert.equal(db2.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'product.off_shelf' AND object_id = ? AND actor_id = ? AND reason = ?").get(String(productId), admin.user.id, '违规商品，含虚假描述').n, 1);
    db2.close();
  } finally {
    await server.stop();
  }
});
