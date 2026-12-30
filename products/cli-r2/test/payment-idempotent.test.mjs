// FR-06 payment callback: raw-body signature verification, amount/order
// checks, failed-then-success retry and persistent callback-token idempotency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { signPaymentCallback } from '../src/shared/index.mjs';
import { processPaymentCallback } from '../src/services/payment-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SECRET = 'payment-test-secret';

async function launch(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-pay-'));
  const dbPath = env.DB_PATH ?? path.join(dir, 'app.db');
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', PAYMENT_CALLBACK_SECRET: SECRET, DB_PATH: dbPath, ...env },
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
    get stdout() { return stdout; },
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

test('payment callback verifies raw signature, amount and order state, then deduplicates tokens across restart', async () => {
  const server = await launch({});
  let restarted = null;
  try {
    const { dbPath } = server;
    const buyer = await login(server.base, '2024701', '支付买家');
    const products = (await req(server.base, 'GET', '/api/products?pageSize=100')).json.data.items;
    const product = products.find((item) => item.stock >= 1);
    const ordered = await req(server.base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId: product.id, quantity: 1 }], pickupCampus: '主校区' },
    });
    assert.equal(ordered.status, 201, ordered.text);
    const order = ordered.json.data.order;
    const db = new DatabaseSync(dbPath);
    const post = (raw, signature) => req(server.base, 'POST', '/api/payments/callback', {
      raw, headers: signature === undefined ? {} : { 'x-payment-signature': signature },
    });

    const goodRaw = (overrides = {}) => JSON.stringify({
      provider: 'campus-sandbox-pay', callbackToken: 'pay-cb-1', orderNo: order.orderNo,
      amountCents: order.totalAmountCents, status: 'succeeded', providerTxnId: 'txn-1', ...overrides,
    });

    const missingSig = await post(goodRaw(), undefined);
    assert.equal(missingSig.status, 401);
    assert.equal(missingSig.json.error.code, 'PAYMENT_SIGNATURE_INVALID');
    const badSig = await post(goodRaw(), `sha256=${'0'.repeat(64)}`);
    assert.equal(badSig.status, 401);
    assert.equal(badSig.json.error.code, 'PAYMENT_SIGNATURE_INVALID');
    const rawOne = goodRaw();
    const sigOne = signPaymentCallback(rawOne, SECRET);
    const whitespaceRaw = JSON.stringify({
      provider: 'campus-sandbox-pay', callbackToken: 'pay-cb-1', orderNo: order.orderNo,
      amountCents: order.totalAmountCents, status: 'succeeded', providerTxnId: 'txn-1',
    }, null, 1);
    const tamperedRaw = await post(whitespaceRaw, sigOne);
    assert.equal(tamperedRaw.status, 401, 'signature must bind exact raw bytes');
    assert.equal(tamperedRaw.json.error.code, 'PAYMENT_SIGNATURE_INVALID');

    const mismatchRaw = goodRaw({ amountCents: order.totalAmountCents + 100 });
    const mismatch = await post(mismatchRaw, signPaymentCallback(mismatchRaw, SECRET));
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.json.error.code, 'PAYMENT_AMOUNT_MISMATCH');
    const unknownRaw = goodRaw({ orderNo: 'ORD-DOES-NOT-EXIST' });
    const unknown = await post(unknownRaw, signPaymentCallback(unknownRaw, SECRET));
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, 'ORDER_NOT_FOUND');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n, 0);
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'pending_payment');

    const failedRaw = goodRaw({ callbackToken: 'pay-cb-failed', status: 'failed', providerTxnId: null });
    const failedSig = signPaymentCallback(failedRaw, SECRET);
    const failed = await post(failedRaw, failedSig);
    assert.equal(failed.status, 200, failed.text);
    assert.equal(failed.json.data.applied, false);
    assert.equal(failed.json.data.orderStatus, 'pending_payment');
    assert.equal(failed.json.data.paymentStatus, 'failed');
    assert.equal(db.prepare('SELECT status FROM payments WHERE order_id = ?').get(order.id).status, 'failed');
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'pending_payment');
    const failedReplay = await post(failedRaw, failedSig);
    assert.equal(failedReplay.status, 200);
    assert.equal(failedReplay.json.data.duplicate, true);
    assert.equal(failedReplay.json.data.applied, false);

    const success = await post(rawOne, sigOne);
    assert.equal(success.status, 200, success.text);
    assert.equal(success.json.data.applied, true);
    assert.equal(success.json.data.duplicate, false);
    assert.equal(success.json.data.orderStatus, 'paid');
    assert.equal(success.json.data.amountCents, order.totalAmountCents);
    const paidAt = success.json.data.paidAt;
    assert.ok(paidAt);
    assert.equal(db.prepare('SELECT status FROM payments WHERE order_id = ?').get(order.id).status, 'succeeded');
    assert.equal(db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'paid');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND action = 'pay'").get(order.id).n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n, 2);

    const replay = await post(rawOne, sigOne);
    assert.equal(replay.status, 200);
    assert.equal(replay.json.data.duplicate, true);
    assert.equal(replay.json.data.applied, true);
    assert.equal(replay.json.data.paidAt, paidAt);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND action = 'pay'").get(order.id).n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payment.callback'").get().n, 1);

    const conflictRaw = goodRaw({ providerTxnId: 'txn-other' });
    const conflict = await post(conflictRaw, signPaymentCallback(conflictRaw, SECRET));
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error.code, 'PAYMENT_CALLBACK_TOKEN_CONFLICT');
    const newTokenRaw = goodRaw({ callbackToken: 'pay-cb-second' });
    const notPayable = await post(newTokenRaw, signPaymentCallback(newTokenRaw, SECRET));
    assert.equal(notPayable.status, 409);
    assert.equal(notPayable.json.error.code, 'PAYMENT_ORDER_NOT_PAYABLE');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 1);
    db.close();

    // Structured replay logs use the shared event name and expose no signature.
    assert.ok(server.stdout.includes('"event":"payment.callback"'));
    assert.ok(server.stdout.includes('"result":"duplicate"'));
    assert.ok(!server.stdout.includes(sigOne));
    assert.ok(!server.stdout.includes(SECRET));

    // The production service itself also reports the replay as duplicate on the same SQLite file.
    const { dbPath: samePath } = server;
    const direct = new DatabaseSync(samePath);
    try {
      const outcome = processPaymentCallback(direct, {
        rawBody: rawOne, signature: sigOne, env: { ...process.env, PAYMENT_CALLBACK_SECRET: SECRET },
      });
      assert.equal(outcome.duplicate, true);
      assert.equal(outcome.orderStatus, 'paid');
    } finally {
      direct.close();
    }

    // Abrupt restart on the same DB_PATH: the dedup record is in SQLite, so a
    // replayed signed callback must still not double-credit or re-emit `pay`.
    await server.stop();
    restarted = await launch({ DB_PATH: dbPath });
    const replayed = await req(restarted.base, 'POST', '/api/payments/callback', {
      raw: rawOne, headers: { 'x-payment-signature': sigOne },
    });
    assert.equal(replayed.status, 200, replayed.text);
    assert.equal(replayed.json.data.duplicate, true);
    assert.equal(replayed.json.data.applied, true);
    assert.equal(replayed.json.data.orderStatus, 'paid');
    assert.equal(replayed.json.data.paidAt, paidAt);
    const verify = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(verify.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 1);
    assert.equal(verify.prepare('SELECT COUNT(*) AS n FROM payment_callbacks').get().n, 2);
    assert.equal(verify.prepare("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND action = 'pay'").get(order.id).n, 1);
    verify.close();
  } finally {
    await server.stop();
    if (restarted) await restarted.stop();
  }
});
