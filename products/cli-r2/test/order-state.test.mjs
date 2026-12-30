// FR-05 six-state order machine + cancel stock release + action refund +
// FR-09 reviews/credit + FR-10 complaint SLA escalation and resolution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { allowedActions } from '../src/shared/index.mjs';
import { applyOrderAction } from '../src/services/order-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

async function launch(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-order-'));
  const dbPath = path.join(dir, 'app.db');
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ADMIN_STUDENT_IDS: 'admin001', DB_PATH: dbPath, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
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
    base: `http://127.0.0.1:${listening.port}`, dbPath,
    async stop() {
      if (exited) return;
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill(); await done;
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

async function setupProduct(base, seller, admin, overrides = {}) {
  const created = await req(base, 'POST', '/api/products', {
    cookie: seller.cookie,
    body: {
      title: '状态机测试商品', description: '用于六态订单状态机测试', conditionGrade: 'good',
      priceCents: 1999, stock: 2, category: 'textbooks', department: '数学学院',
      campus: '主校区', ...overrides,
    },
  });
  assert.equal(created.status, 201, created.text);
  const id = created.json.data.product.id;
  const approved = await req(base, 'POST', `/api/admin/products/${id}/approve`, { cookie: admin.cookie, body: {} });
  assert.equal(approved.status, 200, approved.text);
  return id;
}

test('order state machine: illegal transitions 409, cancel restores stock, refund action settles after-sale', async () => {
  const server = await launch({});
  try {
    const buyer = await login(server.base, '2024801', '买家甲');
    const seller = await login(server.base, '2024802', '卖家乙');
    const admin = await login(server.base, 'admin001', '运营管理员');
    const productId = await setupProduct(server.base, seller, admin);
    const db = new DatabaseSync(server.dbPath);
    assert.deepEqual(allowedActions('pending_payment'), ['pay', 'cancel']);
    assert.equal(typeof applyOrderAction, 'function');

    const first = await req(server.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId, quantity: 2 }], pickupCampus: '主校区' },
    });
    assert.equal(first.status, 201, first.text);
    const order1 = first.json.data.order;
    assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock, 0);
    const illegal = await req(server.base, 'POST', `/api/orders/${order1.id}/actions`, { cookie: buyer.cookie, body: { action: 'complete' } });
    assert.equal(illegal.status, 409);
    assert.equal(illegal.json.error.code, 'ORDER_INVALID_TRANSITION');
    assert.equal(illegal.json.error.details.from, 'pending_payment');
    assert.deepEqual(illegal.json.error.details.allowedActions, ['pay', 'cancel']);
    const payByBuyer = await req(server.base, 'POST', `/api/orders/${order1.id}/actions`, { cookie: buyer.cookie, body: { action: 'pay' } });
    assert.equal(payByBuyer.status, 403);
    assert.equal(payByBuyer.json.error.code, 'ORDER_FORBIDDEN');
    const prepareEarly = await req(server.base, 'POST', `/api/orders/${order1.id}/actions`, { cookie: seller.cookie, body: { action: 'prepare' } });
    assert.equal(prepareEarly.status, 409);
    const cancel = await req(server.base, 'POST', `/api/orders/${order1.id}/actions`, { cookie: buyer.cookie, body: { action: 'cancel', reason: '不想要了' } });
    assert.equal(cancel.status, 200, cancel.text);
    assert.equal(cancel.json.data.order.status, 'cancelled');
    assert.equal(db.prepare('SELECT stock FROM products WHERE id = ?').get(productId).stock, 2);
    const cancelAgain = await req(server.base, 'POST', `/api/orders/${order1.id}/actions`, { cookie: buyer.cookie, body: { action: 'cancel' } });
    assert.equal(cancelAgain.status, 409);
    assert.equal(cancelAgain.json.error.code, 'ORDER_INVALID_TRANSITION');
    assert.equal(cancelAgain.json.error.details.allowedActions.length, 0);

    const second = await req(server.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
    });
    const order2 = second.json.data.order;
    const paid = await req(server.base, 'POST', `/api/orders/${order2.id}/sandbox-pay`, { cookie: buyer.cookie });
    assert.equal(paid.status, 200, paid.text);
    assert.equal(paid.json.data.orderStatus, 'paid');
    const prepared = await req(server.base, 'POST', `/api/orders/${order2.id}/actions`, { cookie: seller.cookie, body: { action: 'prepare' } });
    assert.equal(prepared.json.data.order.status, 'awaiting_delivery');
    const completed = await req(server.base, 'POST', `/api/orders/${order2.id}/actions`, { cookie: buyer.cookie, body: { action: 'complete' } });
    assert.equal(completed.json.data.order.status, 'completed');
    assert.equal(db.prepare('SELECT shipped, status FROM orders WHERE id = ?').get(order2.id).shipped, 1);
    const toAfterSale = await req(server.base, 'POST', `/api/orders/${order2.id}/actions`, { cookie: buyer.cookie, body: { action: 'open_after_sale', reason: '有瑕疵' } });
    assert.equal(toAfterSale.json.data.order.status, 'after_sale');
    const resolved = await req(server.base, 'POST', `/api/orders/${order2.id}/actions`, { cookie: admin.cookie, body: { action: 'resolve_after_sale' } });
    assert.equal(resolved.json.data.order.status, 'completed');
    const reopen = await req(server.base, 'POST', `/api/orders/${order2.id}/actions`, { cookie: buyer.cookie, body: { action: 'open_after_sale', reason: '仍未解决' } });
    assert.equal(reopen.json.data.order.status, 'after_sale');
    const refund = await req(server.base, 'POST', `/api/orders/${order2.id}/actions`, { cookie: admin.cookie, body: { action: 'refund', reason: '同意退款' } });
    assert.equal(refund.status, 200, refund.text);
    assert.equal(refund.json.data.refund.amountCents, 1999 - 500);
    assert.equal(refund.json.data.order.status, 'cancelled');
    assert.equal(refund.json.data.order.refundedAmountCents, 1499);
    const events = db.prepare('SELECT action, from_status, to_status FROM order_events WHERE order_id = ? ORDER BY id').all(order2.id);
    assert.deepEqual(events.map((e) => e.action), ['create', 'pay', 'prepare', 'complete', 'open_after_sale', 'resolve_after_sale', 'open_after_sale', 'refund']);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM refunds WHERE order_id = ?').get(order2.id).n, 1);
    const audits = await req(server.base, 'GET', `/api/admin/audit-logs?orderNo=${encodeURIComponent(order2.orderNo)}`, { cookie: admin.cookie });
    const actions = audits.json.data.items.map((i) => i.action);
    assert.ok(actions.includes('order.create') && actions.includes('payment.callback') && actions.includes('order.transition') && actions.includes('refund.complete'));
    db.close();
  } finally {
    await server.stop();
  }
});

test('messages, bilateral reviews with credit updates, complaint SLA escalation and resolution', async () => {
  const server = await launch({});
  try {
    const buyer = await login(server.base, '2024811', '评价买家');
    const seller = await login(server.base, '2024812', '评价卖家');
    const admin = await login(server.base, 'admin001', '运营管理员');
    const productId = await setupProduct(server.base, seller, admin, { title: '评价与投诉测试商品', priceCents: 1000, stock: 1 });
    const db = new DatabaseSync(server.dbPath);
    const ordered = await req(server.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
    });
    const order = ordered.json.data.order;

    const earlyReview = await req(server.base, 'POST', `/api/orders/${order.id}/reviews`, { cookie: buyer.cookie, body: { rating: 5 } });
    assert.equal(earlyReview.status, 409);
    assert.equal(earlyReview.json.error.code, 'REVIEW_NOT_ALLOWED');

    const m1 = await req(server.base, 'POST', `/api/orders/${order.id}/messages`, { cookie: buyer.cookie, body: { body: '什么时候可以自提？' } });
    assert.equal(m1.status, 201, m1.text);
    const m2 = await req(server.base, 'POST', `/api/orders/${order.id}/messages`, { cookie: seller.cookie, body: { body: '今晚七点主校区门口' } });
    assert.equal(m2.status, 201, m2.text);
    const m3 = await req(server.base, 'POST', `/api/orders/${order.id}/messages`, { cookie: buyer.cookie, body: { body: '收到，谢谢' } });
    assert.equal(m3.status, 201, m3.text);
    const listed = await req(server.base, 'GET', `/api/orders/${order.id}/messages`, { cookie: seller.cookie });
    assert.equal(listed.json.data.items.length, 3);

    assert.equal((await req(server.base, 'POST', `/api/orders/${order.id}/sandbox-pay`, { cookie: buyer.cookie })).status, 200);
    assert.equal((await req(server.base, 'POST', `/api/orders/${order.id}/actions`, { cookie: seller.cookie, body: { action: 'prepare' } })).status, 200);
    assert.equal((await req(server.base, 'POST', `/api/orders/${order.id}/actions`, { cookie: buyer.cookie, body: { action: 'complete' } })).status, 200);
    const reviewBuyer = await req(server.base, 'POST', `/api/orders/${order.id}/reviews`, { cookie: buyer.cookie, body: { rating: 5, comment: '非常好' } });
    assert.equal(reviewBuyer.status, 201, reviewBuyer.text);
    assert.equal(reviewBuyer.json.data.review.creditDelta, 2);
    assert.equal(reviewBuyer.json.data.review.reviewerRole, 'buyer');
    const duplicateReview = await req(server.base, 'POST', `/api/orders/${order.id}/reviews`, { cookie: buyer.cookie, body: { rating: 1 } });
    assert.equal(duplicateReview.status, 409);
    assert.equal(duplicateReview.json.error.code, 'REVIEW_ALREADY_EXISTS');
    const reviewSeller = await req(server.base, 'POST', `/api/orders/${order.id}/reviews`, { cookie: seller.cookie, body: { rating: 3, comment: '一般' } });
    assert.equal(reviewSeller.status, 201, reviewSeller.text);
    assert.equal(reviewSeller.json.data.review.creditDelta, 0);
    assert.equal(db.prepare('SELECT credit_score FROM users WHERE id = ?').get(seller.user.id).credit_score, 102);
    assert.equal(db.prepare('SELECT credit_score FROM users WHERE id = ?').get(buyer.user.id).credit_score, 100);

    const complaint = await req(server.base, 'POST', '/api/complaints', {
      cookie: buyer.cookie, body: { targetType: 'product', productId, subject: '商品描述不符', description: '与描述有差异' },
    });
    assert.equal(complaint.status, 201, complaint.text);
    assert.equal(complaint.json.data.complaint.status, 'open');
    assert.equal(complaint.json.data.complaint.sellerId, seller.user.id);
    const complaintId = complaint.json.data.complaint.id;
    db.prepare("UPDATE complaints SET due_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(complaintId);
    const adminList = await req(server.base, 'GET', '/api/admin/complaints', { cookie: admin.cookie });
    assert.equal(adminList.status, 200);
    const escalated = adminList.json.data.items.find((item) => item.id === complaintId);
    assert.equal(escalated.status, 'escalated');
    assert.ok(escalated.escalatedAt);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'complaint.escalate' AND object_id = ?").get(String(complaintId)).n, 1);

    const resolved = await req(server.base, 'POST', `/api/admin/complaints/${complaintId}/resolve`, {
      cookie: admin.cookie, body: { action: 'resolve', resolution: '已协调退货' },
    });
    assert.equal(resolved.status, 200, resolved.text);
    assert.equal(resolved.json.data.complaint.status, 'resolved');
    assert.equal(resolved.json.data.complaint.resolution, '已协调退货');
    assert.ok(resolved.json.data.complaint.resolvedAt);
    const again = await req(server.base, 'POST', `/api/admin/complaints/${complaintId}/resolve`, {
      cookie: admin.cookie, body: { action: 'close' },
    });
    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, 'COMPLAINT_INVALID_TRANSITION');
    const mine = await req(server.base, 'GET', '/api/complaints', { cookie: buyer.cookie });
    assert.equal(mine.json.data.items.length, 1);
    db.close();
  } finally {
    await server.stop();
  }
});
