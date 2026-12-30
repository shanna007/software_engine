// AC-07 (FR-09 / FR-10): bilateral post-completion reviews that update credit
// scores (one review per side per order, enforced in SQLite) and complaint
// tickets that auto-escalate to operations once the 24h SLA deadline passes,
// are resolved by admins, and survive an abrupt server restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CREDIT_POLICY, TTL, applyCreditDelta, complaintDueAt, creditDeltaForRating, isComplaintOverdue,
} from '../src/shared/index.mjs';
import { sweepOverdueComplaints } from '../src/services/interaction-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const makeDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cm-review-')), 'app.db');
const plain = (rows) => rows.map((row) => ({ ...row }));
const find = (items, id) => items.find((item) => item.id === id);

async function launch(env) {
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = ''; let stderr = ''; let exited = false;
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('exit', () => { exited = true; });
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
  return {
    base: `http://127.0.0.1:${listening.port}`,
    async stop() {
      if (exited) return;
      child.kill(); await new Promise((resolve) => child.once('exit', resolve));
    },
  };
}

async function req(base, method, pathname, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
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

async function createPublishedProduct(base, seller, admin, overrides = {}) {
  const created = await req(base, 'POST', '/api/products', { cookie: seller.cookie, body: {
    title: 'AC-07 评价证据商品', description: '用于评价与投诉验收的真实 SQLite 商品', conditionGrade: 'good',
    priceCents: 1200, stock: 1, category: 'textbooks', department: '数学学院', campus: '主校区', ...overrides,
  } });
  assert.equal(created.status, 201, created.text);
  const id = created.json.data.product.id;
  const approved = await req(base, 'POST', `/api/admin/products/${id}/approve`, { cookie: admin.cookie, body: {} });
  assert.equal(approved.status, 200, approved.text);
  return id;
}

function expectError(result, status, code) {
  assert.equal(result.status, status, result.text);
  assert.equal(result.json?.error?.code, code);
  return result.json.error;
}

test('FR-09/FR-10 policy helpers: review deltas, credit bounds and 24h complaint SLA window', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(creditDeltaForRating), [-2, -1, 0, 1, 2]);
  assert.equal(applyCreditDelta(CREDIT_POLICY.DEFAULT_SCORE, 2), 102);
  assert.equal(applyCreditDelta(CREDIT_POLICY.MIN_SCORE, -2), CREDIT_POLICY.MIN_SCORE);
  assert.equal(applyCreditDelta(CREDIT_POLICY.MAX_SCORE, 2), CREDIT_POLICY.MAX_SCORE);
  const now = new Date('2026-03-01T08:00:00.000Z');
  const due = complaintDueAt(now);
  assert.equal(TTL.COMPLAINT_SLA_MS, 24 * 60 * 60 * 1000);
  assert.equal(Date.parse(due) - now.getTime(), TTL.COMPLAINT_SLA_MS);
  assert.equal(isComplaintOverdue({ status: 'open', due_at: due }, now.getTime() + TTL.COMPLAINT_SLA_MS - 1), false);
  assert.equal(isComplaintOverdue({ status: 'open', due_at: due }, now.getTime() + TTL.COMPLAINT_SLA_MS), true);
  assert.equal(isComplaintOverdue({ status: 'resolved', due_at: due }, now.getTime() + 1), false);
});

test('FR-09 bilateral reviews: completed orders only, one review per side, credit updated in SQLite', async () => {
  const dbPath = makeDb();
  const server = await launch({ DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001' });
  try {
    const buyer = await login(server.base, '2024901', '评价买家');
    const seller = await login(server.base, '2024902', '评价卖家');
    const stranger = await login(server.base, '2024903', '无关路人');
    const admin = await login(server.base, 'admin001', '运营管理员');
    const productId = await createPublishedProduct(server.base, seller, admin);
    const ordered = await req(server.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
    });
    assert.equal(ordered.status, 201, ordered.text);
    const order = ordered.json.data.order;
    const db = new DatabaseSync(dbPath);
    const creditOf = (userId) => db.prepare('SELECT credit_score FROM users WHERE id = ?').get(userId).credit_score;
    const review = (cookie, body) => req(server.base, 'POST', `/api/orders/${order.id}/reviews`, { cookie, body });
    const act = (cookie, action) => req(server.base, 'POST', `/api/orders/${order.id}/actions`, { cookie, body: { action } });
    expectError(await req(server.base, 'POST', `/api/orders/${order.id}/reviews`, { body: { rating: 5 } }), 401, 'AUTH_REQUIRED');
    // Not completed yet: pending_payment -> paid -> awaiting_delivery are all rejected.
    assert.equal(expectError(await review(buyer.cookie, { rating: 5 }), 409, 'REVIEW_NOT_ALLOWED').details.status, 'pending_payment');
    assert.equal((await req(server.base, 'POST', `/api/orders/${order.id}/sandbox-pay`, { cookie: buyer.cookie })).status, 200);
    assert.equal(expectError(await review(buyer.cookie, { rating: 5 }), 409, 'REVIEW_NOT_ALLOWED').details.status, 'paid');
    assert.equal((await act(seller.cookie, 'prepare')).status, 200);
    assert.equal(expectError(await review(seller.cookie, { rating: 5 }), 409, 'REVIEW_NOT_ALLOWED').details.status, 'awaiting_delivery');
    assert.equal((await act(buyer.cookie, 'complete')).status, 200);
    expectError(await review(stranger.cookie, { rating: 5 }), 403, 'ORDER_FORBIDDEN');
    for (const rating of [0, 6, 3.5, '5.5', null]) expectError(await review(buyer.cookie, { rating }), 400, 'VALIDATION_ERROR');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
    assert.equal(creditOf(seller.user.id), 100);
    const buyerReview = await review(buyer.cookie, { rating: 5, comment: '描述一致，自提守时' });
    assert.equal(buyerReview.status, 201, buyerReview.text);
    const rb = buyerReview.json.data.review;
    assert.deepEqual(
      { orderId: rb.orderId, reviewerId: rb.reviewerId, revieweeId: rb.revieweeId, reviewerRole: rb.reviewerRole, rating: rb.rating, creditDelta: rb.creditDelta, comment: rb.comment },
      { orderId: order.id, reviewerId: buyer.user.id, revieweeId: seller.user.id, reviewerRole: 'buyer', rating: 5, creditDelta: 2, comment: '描述一致，自提守时' },
    );
    assert.equal(creditOf(seller.user.id), 102);
    const dupBuyer = expectError(await review(buyer.cookie, { rating: 1, comment: '改差评' }), 409, 'REVIEW_ALREADY_EXISTS');
    assert.equal(dupBuyer.details.orderId, order.id);
    assert.equal(creditOf(seller.user.id), 102, 'rejected duplicate must not touch credit');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews WHERE order_id = ?').get(order.id).n, 1);
    // Uniqueness is enforced by SQLite itself, not only by the application check.
    assert.throws(() => db.prepare(`
      INSERT INTO reviews (order_id, reviewer_id, reviewee_id, reviewer_role, rating, comment, credit_delta, created_at)
      VALUES (?, ?, ?, 'buyer', 5, '', 2, ?)
    `).run(order.id, buyer.user.id, seller.user.id, new Date().toISOString()), /UNIQUE/);
    const sellerReview = await review(seller.cookie, { rating: 2, comment: '沟通不畅' });
    assert.equal(sellerReview.status, 201, sellerReview.text);
    const rs = sellerReview.json.data.review;
    assert.deepEqual(
      { reviewerId: rs.reviewerId, revieweeId: rs.revieweeId, reviewerRole: rs.reviewerRole, rating: rs.rating, creditDelta: rs.creditDelta },
      { reviewerId: seller.user.id, revieweeId: buyer.user.id, reviewerRole: 'seller', rating: 2, creditDelta: -1 },
    );
    assert.equal(creditOf(buyer.user.id), 99);
    expectError(await review(seller.cookie, { rating: 5 }), 409, 'REVIEW_ALREADY_EXISTS');
    const rows = db.prepare('SELECT reviewer_role, rating, credit_delta FROM reviews WHERE order_id = ? ORDER BY id').all(order.id);
    assert.deepEqual(rows.map((r) => `${r.reviewer_role}:${r.rating}:${r.credit_delta}`), ['buyer:5:2', 'seller:2:-1']);
    assert.equal((await req(server.base, 'GET', '/api/auth/me', { cookie: seller.cookie })).json.data.user.creditScore, 102);
    db.close();
  } finally {
    await server.stop();
  }
});

test('FR-10 complaints: product/seller tickets, SLA auto-escalation to operations, idempotent sweep, resolution and restart', async () => {
  const dbPath = makeDb();
  const env = { DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001', SESSION_SECRET: 'review-complaint-secret' };
  const first = await launch(env);
  let buyer; let seller; let admin; let a; let b; let c;
  try {
    buyer = await login(first.base, '2024911', '投诉买家');
    seller = await login(first.base, '2024912', '被投诉卖家');
    admin = await login(first.base, 'admin001', '运营管理员');
    const stranger = await login(first.base, '2024913', '无关同学');
    const complaint = (cookie, body) => req(first.base, 'POST', '/api/complaints', { cookie, body });
    const catalog = await req(first.base, 'GET', '/api/products?pageSize=5');
    assert.equal(catalog.status, 200, catalog.text);
    const seedProduct = catalog.json.data.items[0];
    const byProduct = await complaint(buyer.cookie, { targetType: 'product', productId: seedProduct.id, subject: '商品与描述不符', description: '收到的教材缺页且封面破损' });
    assert.equal(byProduct.status, 201, byProduct.text);
    a = byProduct.json.data.complaint;
    assert.match(a.complaintNo, /^CMP\d{14}[0-9A-F]{8}$/);
    assert.deepEqual(
      { status: a.status, statusLabel: a.statusLabel, targetType: a.targetType, productId: a.productId, sellerId: a.sellerId, complainantId: a.complainantId, escalatedAt: a.escalatedAt },
      { status: 'open', statusLabel: '待处理', targetType: 'product', productId: seedProduct.id, sellerId: seedProduct.sellerId, complainantId: buyer.user.id, escalatedAt: null },
    );
    assert.equal(Date.parse(a.dueAt) - Date.parse(a.createdAt), TTL.COMPLAINT_SLA_MS);
    const bySeller = await complaint(buyer.cookie, { targetType: 'seller', sellerId: seller.user.id, subject: '卖家拒绝沟通', description: '约定自提时间后多次失联' });
    assert.equal(bySeller.status, 201, bySeller.text);
    b = bySeller.json.data.complaint;
    assert.deepEqual({ targetType: b.targetType, sellerId: b.sellerId }, { targetType: 'seller', sellerId: seller.user.id });
    assert.notEqual(b.complaintNo, a.complaintNo);
    const third = await complaint(buyer.cookie, { targetType: 'seller', sellerId: seller.user.id, subject: '已提前解决的工单', description: '用于验证终态工单不会再次升级' });
    assert.equal(third.status, 201, third.text);
    c = third.json.data.complaint;
    expectError(await req(first.base, 'POST', '/api/complaints', { body: { targetType: 'seller', sellerId: seller.user.id, subject: '匿名', description: '未登录不能发起投诉' } }), 401, 'AUTH_REQUIRED');
    expectError(await complaint(buyer.cookie, { targetType: 'seller', sellerId: seller.user.id, description: '缺少主题' }), 400, 'VALIDATION_ERROR');
    expectError(await complaint(buyer.cookie, { targetType: 'product', subject: '缺少商品', description: '没有 productId' }), 400, 'VALIDATION_ERROR');
    expectError(await complaint(buyer.cookie, { targetType: 'product', productId: 999999, subject: '不存在的商品', description: '应返回 404' }), 404, 'PRODUCT_NOT_FOUND');
    const db = new DatabaseSync(dbPath);
    const eventsOf = (id) => plain(db.prepare('SELECT type, actor_id, note FROM complaint_events WHERE complaint_id = ? ORDER BY id').all(id));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM complaints').get().n, 3);
    assert.deepEqual(eventsOf(a.id).map((e) => e.type), ['created']);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'complaint.create'").get().n, 3);
    expectError(await req(first.base, 'GET', '/api/admin/complaints', { cookie: buyer.cookie }), 403, 'FORBIDDEN');
    expectError(await req(first.base, 'GET', '/api/admin/complaints'), 401, 'AUTH_REQUIRED');
    const resolvedEarly = await req(first.base, 'POST', `/api/admin/complaints/${c.id}/resolve`, { cookie: admin.cookie, body: { action: 'resolve', resolution: '已联系双方并提醒卖家' } });
    assert.equal(resolvedEarly.status, 200, resolvedEarly.text);
    assert.equal(resolvedEarly.json.data.complaint.status, 'resolved');
    const beforeSla = await req(first.base, 'GET', '/api/admin/complaints', { cookie: admin.cookie });
    assert.equal(beforeSla.status, 200, beforeSla.text);
    assert.deepEqual([a.id, b.id, c.id].map((id) => find(beforeSla.json.data.items, id).status), ['open', 'open', 'resolved']);
    // Simulate the 24h SLA passing: open ticket A and already-resolved ticket C are overdue.
    const past = '2000-01-01T00:00:00.000Z';
    db.prepare('UPDATE complaints SET due_at = ? WHERE id IN (?, ?)').run(past, a.id, c.id);
    // Production sweep on an independent SQLite connection escalates only overdue open/processing tickets.
    const sweepDb = new DatabaseSync(dbPath);
    assert.equal(sweepOverdueComplaints(sweepDb, { now: new Date() }), 1);
    assert.equal(sweepOverdueComplaints(sweepDb, { now: new Date() }), 0, 'second sweep must be idempotent');
    sweepDb.close();
    // Overdue ticket B (processing) is escalated by the sweep that runs before the operations queue is listed.
    db.prepare("UPDATE complaints SET due_at = ?, status = 'processing' WHERE id = ?").run(past, b.id);
    const escalated = await req(first.base, 'GET', '/api/admin/complaints', { cookie: admin.cookie });
    assert.equal(escalated.status, 200, escalated.text);
    const ea = find(escalated.json.data.items, a.id); const eb = find(escalated.json.data.items, b.id); const ec = find(escalated.json.data.items, c.id);
    assert.deepEqual({ status: ea.status, statusLabel: ea.statusLabel }, { status: 'escalated', statusLabel: '已升级' });
    assert.ok(ea.escalatedAt);
    assert.equal(eb.status, 'escalated');
    assert.ok(eb.escalatedAt);
    assert.deepEqual({ status: ec.status, escalatedAt: ec.escalatedAt }, { status: 'resolved', escalatedAt: null });
    const again = await req(first.base, 'GET', '/api/admin/complaints', { cookie: admin.cookie });
    assert.equal(find(again.json.data.items, a.id).escalatedAt, ea.escalatedAt);
    assert.equal(find(again.json.data.items, b.id).escalatedAt, eb.escalatedAt);
    const evA = eventsOf(a.id); const evB = eventsOf(b.id);
    assert.deepEqual(evA.map((e) => e.type), ['created', 'escalated']);
    assert.deepEqual(evB.map((e) => e.type), ['created', 'escalated']);
    assert.equal(evA[1].actor_id, null);
    assert.match(evA[1].note, /自动升级/);
    const escalations = plain(db.prepare("SELECT actor_id, actor_role, object_type, object_id, before_state, after_state FROM audit_logs WHERE action = 'complaint.escalate' ORDER BY id").all());
    assert.equal(escalations.length, 2);
    assert.ok(escalations.every((row) => row.actor_id === null && row.actor_role === 'system' && row.object_type === 'complaint'));
    const escA = escalations.find((row) => row.object_id === String(a.id));
    const escB = escalations.find((row) => row.object_id === String(b.id));
    assert.deepEqual(JSON.parse(escA.before_state), { status: 'open' });
    assert.deepEqual(JSON.parse(escB.before_state), { status: 'processing' });
    assert.equal(JSON.parse(escA.after_state).status, 'escalated');
    assert.equal(JSON.parse(escB.after_state).status, 'escalated');
    const mine = await req(first.base, 'GET', '/api/complaints', { cookie: buyer.cookie });
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.json.data.items.map((item) => item.id).sort((x, y) => x - y), [a.id, b.id, c.id]);
    assert.equal(find(mine.json.data.items, a.id).status, 'escalated');
    assert.equal((await req(first.base, 'GET', '/api/complaints', { cookie: stranger.cookie })).json.data.items.length, 0);
    const resolve = (id, body) => req(first.base, 'POST', `/api/admin/complaints/${id}/resolve`, { cookie: admin.cookie, body });
    expectError(await resolve(a.id, { action: 'escalate' }), 400, 'VALIDATION_ERROR');
    expectError(await resolve(999999, { action: 'resolve' }), 404, 'COMPLAINT_NOT_FOUND');
    const resolved = await resolve(a.id, { action: 'resolve', resolution: '已协调卖家补发并退款' });
    assert.equal(resolved.status, 200, resolved.text);
    const ra = resolved.json.data.complaint;
    assert.deepEqual({ status: ra.status, statusLabel: ra.statusLabel, resolution: ra.resolution }, { status: 'resolved', statusLabel: '已解决', resolution: '已协调卖家补发并退款' });
    assert.ok(ra.resolvedAt);
    assert.equal(expectError(await resolve(a.id, { action: 'close' }), 409, 'COMPLAINT_INVALID_TRANSITION').details.from, 'resolved');
    const rejected = await resolve(b.id, { action: 'reject', resolution: '证据不足' });
    assert.equal(rejected.status, 200, rejected.text);
    assert.equal(rejected.json.data.complaint.status, 'rejected');
    const resolveAudits = plain(db.prepare("SELECT actor_id, actor_role, reason, object_id FROM audit_logs WHERE action = 'complaint.resolve' ORDER BY id").all());
    assert.equal(resolveAudits.length, 3);
    assert.ok(resolveAudits.every((row) => row.actor_id === admin.user.id && row.actor_role === 'admin'));
    assert.ok(resolveAudits.some((row) => row.object_id === String(a.id) && row.reason === '已协调卖家补发并退款'));
    db.close();
  } finally {
    await first.stop();
  }

  // Abrupt restart: tickets, SLA escalation stamps, resolutions and audit trail are still in SQLite.
  const second = await launch(env);
  try {
    const mine = await req(second.base, 'GET', '/api/complaints', { cookie: buyer.cookie });
    assert.equal(mine.status, 200, mine.text);
    assert.deepEqual([a.id, b.id, c.id].map((id) => find(mine.json.data.items, id).status), ['resolved', 'rejected', 'resolved']);
    const ra = find(mine.json.data.items, a.id);
    assert.equal(ra.resolution, '已协调卖家补发并退款');
    assert.ok(ra.escalatedAt);
    assert.equal(find(mine.json.data.items, c.id).escalatedAt, null);
    const verify = new DatabaseSync(dbPath, { readOnly: true });
    assert.deepEqual(plain(verify.prepare('SELECT id, status FROM complaints ORDER BY id').all()), [
      { id: a.id, status: 'resolved' }, { id: b.id, status: 'rejected' }, { id: c.id, status: 'resolved' },
    ]);
    assert.equal(verify.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'complaint.escalate'").get().n, 2);
    assert.equal(verify.prepare("SELECT COUNT(*) AS n FROM complaint_events WHERE type = 'escalated'").get().n, 2);
    assert.equal(verify.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'complaint.resolve'").get().n, 3);
    verify.close();
  } finally {
    await second.stop();
  }
});
