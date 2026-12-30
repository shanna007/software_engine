// FR-02 / FR-11 / FR-12: product image constraints (<= 9 images, <= 5 MB each,
// MIME whitelist), content-addressed storage, moderation audit, dashboard CSV.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertImageConstraints, LIMITS } from '../src/shared/index.mjs';
import { storeImages } from '../src/services/image-store.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function launch(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-catalog-'));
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
    base: `http://127.0.0.1:${listening.port}`, dbPath, dir,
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
  if (body !== undefined) { h['content-type'] = 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); }
  const res = await fetch(base + pathname, { method, redirect: 'manual', headers: h, body: payload });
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

test('image constraints are enforced by shared validators and the image store', () => {
  assert.equal(LIMITS.IMAGE_MAX_COUNT, 9);
  assert.equal(LIMITS.IMAGE_MAX_BYTES, 5 * 1024 * 1024);
  assert.throws(() => assertImageConstraints(Array.from({ length: 10 }, () => ({ mimeType: 'image/png', sizeBytes: 1 }))), /图片数量超过上限/);
  assert.throws(() => assertImageConstraints([{ mimeType: 'image/png', sizeBytes: LIMITS.IMAGE_MAX_BYTES + 1 }]), /超过 5 MB/);
  assert.throws(() => assertImageConstraints([{ mimeType: 'application/pdf', sizeBytes: 1 }]), /不支持的图片类型/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-imgstore-'));
  const stored = storeImages([{ mimeType: 'image/png', dataBase64: PNG_B64 }], { env: { UPLOAD_DIR: path.join(dir, 'uploads') } });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].mimeType, 'image/png');
  assert.equal(stored[0].sizeBytes, Buffer.from(PNG_B64, 'base64').length);
  assert.match(stored[0].storageKey, /^[a-f0-9]{64}$/);
  assert.ok(fs.existsSync(path.join(dir, 'uploads', stored[0].storageKey)));
});

test('product images, moderation reasons and audit trail through real HTTP', async () => {
  const server = await launch({});
  try {
    const seller = await login(server.base, '2024901', '图片卖家');
    const other = await login(server.base, '2024902', '路过学生');
    const admin = await login(server.base, 'admin001', '运营管理员');
    const created = await req(server.base, 'POST', '/api/products', {
      cookie: seller.cookie,
      body: {
        title: '图片上传测试商品', description: '带图片的商品', conditionGrade: 'new',
        priceCents: 500, stock: 2, category: 'other', campus: '主校区',
      },
    });
    assert.equal(created.status, 201, created.text);
    const productId = created.json.data.product.id;
    assert.equal(created.json.data.product.status, 'pending_review');
    const hidden = await req(server.base, 'GET', `/api/products?keyword=${encodeURIComponent('图片上传测试商品')}`);
    assert.equal(hidden.json.data.total, 0, 'pending_review product must not appear in public search');

    const upload = (cookie, images) => req(server.base, 'POST', `/api/products/${productId}/images`, { cookie, body: { images } });
    const badMime = await upload(seller.cookie, [{ mimeType: 'application/pdf', sizeBytes: 10, dataBase64: PNG_B64 }]);
    assert.equal(badMime.status, 415, badMime.text);
    assert.equal(badMime.json.error.code, 'IMAGE_TYPE_UNSUPPORTED');
    const tooMany = await upload(seller.cookie, Array.from({ length: 10 }, () => ({ mimeType: 'image/png', sizeBytes: 10, dataBase64: PNG_B64 })));
    assert.equal(tooMany.status, 400, tooMany.text);
    assert.equal(tooMany.json.error.code, 'IMAGE_COUNT_EXCEEDED');
    const declaredTooBig = await upload(seller.cookie, [{ mimeType: 'image/png', sizeBytes: 5 * 1024 * 1024 + 1, dataBase64: PNG_B64 }]);
    assert.equal(declaredTooBig.status, 413, declaredTooBig.text);
    assert.equal(declaredTooBig.json.error.code, 'IMAGE_TOO_LARGE');
    const bigBuffer = Buffer.alloc(5 * 1024 * 1024 + 1, 1).toString('base64');
    const actualTooBig = await upload(seller.cookie, [{ mimeType: 'image/png', dataBase64: bigBuffer }]);
    assert.equal(actualTooBig.status, 413, actualTooBig.text);
    assert.equal(actualTooBig.json.error.code, 'IMAGE_TOO_LARGE');

    const forbidden = await upload(other.cookie, [{ mimeType: 'image/png', sizeBytes: 10, dataBase64: PNG_B64 }]);
    assert.equal(forbidden.status, 403, forbidden.text);
    assert.equal(forbidden.json.error.code, 'FORBIDDEN');

    const ok = await upload(seller.cookie, [{ mimeType: 'image/png', sizeBytes: Buffer.from(PNG_B64, 'base64').length, dataBase64: PNG_B64 }]);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.data.images.length, 1);
    const imageUrl = ok.json.data.images[0].url;
    assert.match(imageUrl, /^\/uploads\/[a-f0-9]{64}$/);
    const served = await fetch(server.base + imageUrl);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    const servedBytes = Buffer.from(await served.arrayBuffer());
    assert.deepEqual(servedBytes, Buffer.from(PNG_B64, 'base64'));

    // Fill up to 9 images, then the 10th is rejected.
    const others = [];
    for (let index = 0; index < 8; index += 1) {
      others.push({ mimeType: 'image/webp', sizeBytes: 10, dataBase64: Buffer.concat([Buffer.from('RIFF'), Buffer.from([index])]).toString('base64') });
    }
    const fill = await upload(seller.cookie, others);
    assert.equal(fill.status, 200, fill.text);
    assert.equal(fill.json.data.images.length, 9);
    const tenth = await upload(seller.cookie, [{ mimeType: 'image/png', dataBase64: PNG_B64 }]);
    assert.equal(tenth.status, 400);
    assert.equal(tenth.json.error.code, 'IMAGE_COUNT_EXCEEDED');

    const db = new DatabaseSync(server.dbPath, { readOnly: true });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM product_images WHERE product_id = ?').get(productId).n, 9);
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied' AND actor_id = ?").get(other.user.id).n >= 1);
    db.close();
    const uploadDir = path.join(path.dirname(server.dbPath), 'uploads');
    assert.ok(fs.readdirSync(uploadDir).length >= 2, 'image bytes are stored outside SQLite');

    const pendingList = await req(server.base, 'GET', '/api/admin/products?status=pending_review', { cookie: admin.cookie });
    assert.equal(pendingList.status, 200);
    assert.ok(pendingList.json.data.items.some((item) => item.id === productId && item.images.length === 9));

    const rejectNoReason = await req(server.base, 'POST', `/api/admin/products/${productId}/reject`, { cookie: admin.cookie, body: {} });
    assert.equal(rejectNoReason.status, 400, rejectNoReason.text);
    const rejected = await req(server.base, 'POST', `/api/admin/products/${productId}/reject`, { cookie: admin.cookie, body: { reason: '图片与描述不符' } });
    assert.equal(rejected.status, 200, rejected.text);
    assert.equal(rejected.json.data.product.status, 'rejected');
    assert.equal(rejected.json.data.product.rejectReason, '图片与描述不符');
    assert.equal((await req(server.base, 'GET', `/api/products?keyword=${encodeURIComponent('图片上传测试商品')}`)).json.data.total, 0);

    const approved = await req(server.base, 'POST', `/api/admin/products/${productId}/approve`, { cookie: admin.cookie, body: {} });
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.json.data.product.status, 'published');
    assert.ok(approved.json.data.product.publishedAt);
    const visible = await req(server.base, 'GET', `/api/products?keyword=${encodeURIComponent('图片上传测试商品')}`);
    assert.equal(visible.json.data.total, 1);
    assert.equal(visible.json.data.items[0].images.length, 9);

    const offNoReason = await req(server.base, 'POST', `/api/admin/products/${productId}/off-shelf`, { cookie: admin.cookie, body: {} });
    assert.equal(offNoReason.status, 400);
    const off = await req(server.base, 'POST', `/api/admin/products/${productId}/off-shelf`, { cookie: admin.cookie, body: { reason: '违规下架' } });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.json.data.product.status, 'off_shelf');
    assert.equal((await req(server.base, 'GET', `/api/products/${productId}`)).status, 404);
    const offAgain = await req(server.base, 'POST', `/api/admin/products/${productId}/off-shelf`, { cookie: admin.cookie, body: { reason: '重复' } });
    assert.equal(offAgain.status, 409);
    assert.equal(offAgain.json.error.code, 'PRODUCT_INVALID_STATUS');

    const dashboard = await req(server.base, 'GET', '/api/admin/dashboard', { cookie: admin.cookie });
    assert.equal(dashboard.status, 200, dashboard.text);
    assert.equal(dashboard.json.data.days.length, 7);
    assert.equal(typeof dashboard.json.data.totals.gmvCents, 'number');
    const csv = await req(server.base, 'GET', '/api/admin/reports/export?format=csv', { cookie: admin.cookie });
    assert.equal(csv.status, 200, csv.text);
    assert.match(csv.res.headers.get('content-type'), /text\/csv/);
    assert.ok(csv.text.includes('date,orderCount,gmvCents,gmvYuan'));
    const badFormat = await req(server.base, 'GET', '/api/admin/reports/export?format=json', { cookie: admin.cookie });
    assert.equal(badFormat.status, 400);

    const db2 = new DatabaseSync(server.dbPath, { readOnly: true });
    const actions = db2.prepare("SELECT action FROM audit_logs WHERE object_type = 'product' AND object_id = ?").all(String(productId)).map((r) => r.action);
    for (const expected of ['product.create', 'product.reject', 'product.approve', 'product.off_shelf']) {
      assert.ok(actions.includes(expected), `missing ${expected} in ${actions.join(',')}`);
    }
    assert.ok(db2.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.dashboard.view'").get().n >= 1);
    assert.ok(db2.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.report.export'").get().n >= 1);
    db2.close();
  } finally {
    await server.stop();
  }
});
