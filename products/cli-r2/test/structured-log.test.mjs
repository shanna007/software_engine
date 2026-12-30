// NFR-06: one-line JSON structured logs, sensitive-field redaction,
// requestId correlation and replayable order -> payment -> refund timeline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LOG_EVENTS, logEvent, newRequestId, resolveRequestId, sanitizeLogFields,
} from '../src/services/logger.mjs';
import { parseLogLines, signPaymentCallback, toReplayTimeline } from '../src/shared/index.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PAY_SECRET = 'log-pay-secret';
const SESSION_SECRET = 'log-session-secret';

test('logEvent emits one JSON line, auto ts/level, redacts sensitive keys and never throws', () => {
  const lines = [];
  const stream = { write: (chunk) => { lines.push(chunk); } };
  const circular = { keep: 'ok' };
  circular.self = circular;
  const record = logEvent('unit.test', {
    studentId: '2024950', phone: '13800001111', accessToken: 'tok-secret', nested: { cookie: 'cm_session=abc', safe: 1 },
    big: 10n, circular, level: 'info',
  }, { stream });
  assert.equal(lines.length, 1);
  assert.ok(lines[0].endsWith('\n'));
  assert.equal(lines[0].trim().includes('\n'), false);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.event, 'unit.test');
  assert.equal(parsed.level, 'info');
  assert.ok(!Number.isNaN(Date.parse(parsed.ts)));
  assert.equal(parsed.studentId, '[REDACTED]');
  assert.equal(parsed.phone, '[REDACTED]');
  assert.equal(parsed.accessToken, '[REDACTED]');
  assert.equal(parsed.nested.cookie, '[REDACTED]');
  assert.equal(parsed.nested.safe, 1);
  assert.equal(parsed.big, '10');
  assert.equal(parsed.circular.self, '[CIRCULAR]');
  assert.equal(record.event, 'unit.test');
  const safe = sanitizeLogFields({ ssoTicket: 'x', rawBody: '{"a":1}', password: 'p', ok: 'yes' });
  assert.deepEqual(safe, { ssoTicket: '[REDACTED]', rawBody: '[REDACTED]', password: '[REDACTED]', ok: 'yes' });
  assert.doesNotThrow(() => logEvent('unit.broken', { ok: 1 }, { stream: { write() { throw new Error('EPIPE'); } } }));
  assert.equal(resolveRequestId('trace-abc.1'), 'trace-abc.1');
  assert.match(resolveRequestId('bad id !!!'), /^[0-9a-f-]{36}$/);
  assert.notEqual(newRequestId(), newRequestId());
  assert.ok(Object.values(LOG_EVENTS).includes('payment.callback'));
});

test('real server logs correlate requestId/orderNo and can replay order -> payment -> refund', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-log-'));
  const dbPath = path.join(dir, 'app.db');
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DB_PATH: dbPath, PAYMENT_CALLBACK_SECRET: PAY_SECRET, SESSION_SECRET },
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
  const base = `http://127.0.0.1:${listening.port}`;
  const call = async (method, pathname, { cookie, body, raw, requestId } = {}) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (requestId) headers['x-request-id'] = requestId;
    let payload;
    if (raw !== undefined) { headers['content-type'] = 'application/json'; payload = raw; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + pathname, { method, redirect: 'manual', headers, body: payload });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* html */ }
    return { res, status: res.status, json };
  };
  try {
    assert.equal(listening.schemaVersion, 3);
    const login = await call('POST', '/api/auth/login', { body: { studentId: '2024950', name: '日志用户' }, requestId: 'trace-login-1' });
    assert.equal(login.status, 200, JSON.stringify(login.json));
    assert.equal(login.res.headers.get('x-request-id'), 'trace-login-1');
    const setCookies = login.res.headers.getSetCookie();
    const cookie = setCookies.map((c) => c.split(';')[0]).join('; ');
    const accessToken = decodeURIComponent(cookie.match(/cm_session=([^;]+)/)[1]);
    const userId = login.json.data.user.id;

    const missing = await call('GET', '/api/products/999999', { requestId: 'trace-missing-1' });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error.requestId, 'trace-missing-1');
    assert.equal(missing.res.headers.get('x-request-id'), 'trace-missing-1');
    const invalidId = await call('GET', '/api/products', { requestId: 'bad id !!!' });
    const generated = invalidId.res.headers.get('x-request-id');
    assert.match(generated, /^[0-9a-f-]{36}$/);
    assert.notEqual(generated, 'bad id !!!');

    const firstProduct = (await call('GET', '/api/products')).json.data.items[0];
    const ordered = await call('POST', '/api/orders', {
      cookie, body: { items: [{ productId: firstProduct.id, quantity: 1 }], pickupCampus: '主校区' }, requestId: 'trace-order-1',
    });
    assert.equal(ordered.status, 201, JSON.stringify(ordered.json));
    const order = ordered.json.data.order;

    const raw = JSON.stringify({
      provider: 'campus-sandbox-pay', callbackToken: 'log-callback-1', orderNo: order.orderNo,
      amountCents: order.totalAmountCents, status: 'succeeded', providerTxnId: 'log-txn-1',
    });
    const signature = signPaymentCallback(raw, PAY_SECRET);
    // First send without the signature header: rejected with 401 and logged as rejected.
    const unsigned = await call('POST', '/api/payments/callback', { raw, requestId: 'trace-pay-1' });
    assert.equal(unsigned.status, 401);
    const paidRes = await fetch(`${base}/api/payments/callback`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-payment-signature': signature, 'x-request-id': 'trace-pay-2' }, body: raw,
    });
    assert.equal(paidRes.status, 200, await paidRes.clone().text());
    const refund = await call('POST', `/api/orders/${order.id}/refund`, {
      cookie, body: { amountCents: 1000, reason: '日志回放测试' }, requestId: 'trace-refund-1',
    });
    assert.equal(refund.status, 200, JSON.stringify(refund.json));
    const refundNo = refund.json.data.refund.refundNo;

    const second = await call('POST', '/api/orders', {
      cookie, body: { items: [{ productId: firstProduct.id, quantity: 1 }], pickupCampus: '主校区' }, requestId: 'trace-order-2',
    });
    assert.equal(second.status, 201, JSON.stringify(second.json));
    const cancelled = await call('POST', `/api/orders/${second.json.data.order.id}/actions`, {
      cookie, body: { action: 'cancel', reason: '日志取消测试' }, requestId: 'trace-cancel-2',
    });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.json));
    await new Promise((resolve) => setTimeout(resolve, 100));

    const rawLines = stdout.split(/\r?\n/).filter((line) => line.trim());
    const records = parseLogLines(stdout);
    assert.equal(records.length, rawLines.length, 'every stdout line must be structured JSON');
    const byEvent = (name) => records.filter((r) => r.event === name);
    assert.ok(byEvent('server.listening').length === 1);
    assert.equal(byEvent('server.listening')[0].port, listening.port);
    const authLogin = byEvent('auth.login').find((r) => r.requestId === 'trace-login-1');
    assert.equal(authLogin.actorId, userId);
    assert.equal(authLogin.role, 'student');
    assert.equal(authLogin.created, true);
    const reqMissing = byEvent('http.request').find((r) => r.requestId === 'trace-missing-1');
    assert.equal(reqMissing.status, 404);
    assert.equal(reqMissing.path, '/api/products/999999');
    const reqOrder = byEvent('http.request').find((r) => r.requestId === 'trace-order-1');
    assert.deepEqual({ method: reqOrder.method, path: reqOrder.path, status: reqOrder.status, actorId: reqOrder.actorId }, { method: 'POST', path: '/api/orders', status: 201, actorId: userId });
    assert.equal(typeof reqOrder.durationMs, 'number');

    const orderCreated = byEvent('order.created').find((r) => r.orderNo === order.orderNo);
    assert.equal(orderCreated.actorId, userId);
    assert.equal(orderCreated.totalAmountCents, order.totalAmountCents);
    assert.equal(orderCreated.requestId, 'trace-order-1');
    const payment = byEvent('payment.callback').find((r) => r.requestId === 'trace-pay-2');
    assert.equal(payment.result, 'applied');
    assert.equal(payment.orderNo, order.orderNo);
    assert.equal(payment.callbackToken, 'log-callback-1');
    assert.equal(payment.amountCents, order.totalAmountCents);
    const rejectedPayment = byEvent('payment.callback').find((r) => r.requestId === 'trace-pay-1');
    assert.equal(rejectedPayment.result, 'rejected');
    assert.equal(rejectedPayment.errorCode, 'PAYMENT_SIGNATURE_INVALID');
    const refundRequested = byEvent('refund.requested').find((r) => r.refundNo === refundNo);
    const refundSucceeded = byEvent('refund.succeeded').find((r) => r.refundNo === refundNo);
    assert.equal(refundRequested.orderNo, order.orderNo);
    assert.equal(refundSucceeded.amountCents, 1000);
    assert.equal(refundSucceeded.result, 'succeeded');
    const cancelledLog = byEvent('order.cancelled').find((r) => r.orderNo === second.json.data.order.orderNo);
    assert.equal(cancelledLog.requestId, 'trace-cancel-2');

    const timeline = toReplayTimeline(records, { orderNo: order.orderNo });
    const stages = timeline.map((entry) => entry.stage);
    assert.ok(stages.includes('order') && stages.includes('payment') && stages.includes('refund'));
    assert.ok(timeline.findIndex((e) => e.event === 'order.created') < timeline.findIndex((e) => e.event === 'payment.callback'));
    assert.ok(timeline.findIndex((e) => e.event === 'payment.callback') < timeline.findIndex((e) => e.event === 'refund.succeeded'));
    assert.ok(timeline.some((e) => e.event === 'refund.succeeded' && e.refundNo === refundNo));

    assert.ok(!stdout.includes('2024950'), 'raw student id must not be logged');
    assert.ok(!stdout.includes(accessToken), 'session token must not be logged');
    assert.ok(!stdout.includes(PAY_SECRET) && !stdout.includes(SESSION_SECRET));
    assert.ok(!stdout.includes(signature), 'payment signature must not be logged');
    assert.ok(!stdout.includes('"rawBody"'));
    assert.equal(stderr.trim(), '', `unexpected stderr: ${stderr}`);
  } finally {
    const done = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await done;
  }
});
