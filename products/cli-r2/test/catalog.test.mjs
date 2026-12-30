// AC-02 / FR-02: seller publishes products with title, description, condition,
// price and campus; up to nine images per upload within size/MIME limits are
// stored as real SQLite rows + content-addressed files (never sample arrays).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { createProduct as publishProduct, prepareImage } from '../src/catalog/index.mjs';
import {
  LIMITS, bootstrapDatabase, createPiiProtector, provisionCampusUser, resolvePiiSecret,
} from '../src/shared/index.mjs';
import {
  addProductImages, createProduct, getPublishedProduct, listProducts,
} from '../src/services/catalog-service.mjs';
import { storeImages } from '../src/services/image-store.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const makeDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-catalog-ac02-'));
  return { dir, dbPath: path.join(dir, 'app.db') };
};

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

const tinyImage = (index = 0) => ({
  mimeType: 'image/png',
  dataBase64: Buffer.concat([Buffer.from(PNG_B64, 'base64'), Buffer.from([index])]).toString('base64'),
});

// Build a valid 64x64 RGB PNG whose IDAT is deliberately stored uncompressed
// (zlib level 0) so the production pipeline has real compression headroom.
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function storedPng(width = 64, height = 64) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = y * stride + 1 + x * 3;
      // Mostly flat colour: trivially compressible once re-deflated at level 9.
      raw[o] = (x + y) % 16 === 0 ? 240 : 30;
      raw[o + 1] = 120;
      raw[o + 2] = 200;
    }
  }
  const idat = zlib.deflateSync(raw, { level: 0 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('product publishing validates all FR-02 fields and runs through the real HTTP server', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath });
  try {
    const seller = await login(server.base, '2025001', '发布卖家');
    const admin = await login(server.base, 'admin001', '运营管理员');
    const valid = {
      title: 'FR02 发布测试台灯', description: '九成新护眼台灯，主校区自提', conditionGrade: 'like_new',
      priceCents: 4500, stock: 3, category: 'daily', department: '外国语学院', campus: '主校区',
    };
    assert.equal((await req(server.base, 'POST', '/api/products', { body: valid })).status, 401);

    for (const missing of ['title', 'description', 'conditionGrade', 'priceCents', 'campus']) {
      const bad = { ...valid };
      delete bad[missing];
      const r = await req(server.base, 'POST', '/api/products', { cookie: seller.cookie, body: bad });
      assert.equal(r.status, 400, `missing ${missing}: ${r.text}`);
      assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    }
    const floatPrice = await req(server.base, 'POST', '/api/products', { cookie: seller.cookie, body: { ...valid, priceCents: 45.5 } });
    assert.equal(floatPrice.status, 400, floatPrice.text);
    const badCondition = await req(server.base, 'POST', '/api/products', { cookie: seller.cookie, body: { ...valid, conditionGrade: 'broken' } });
    assert.equal(badCondition.status, 400, badCondition.text);

    const nine = Array.from({ length: 9 }, (_, i) => tinyImage(i));
    const created = await req(server.base, 'POST', '/api/products', {
      cookie: seller.cookie, body: { ...valid, images: nine },
    });
    assert.equal(created.status, 201, created.text);
    const product = created.json.data.product;
    assert.equal(product.status, 'pending_review');
    assert.equal(product.title, valid.title);
    assert.equal(product.conditionGrade, 'like_new');
    assert.equal(product.priceCents, 4500);
    assert.equal(product.campus, '主校区');
    assert.equal(product.images.length, 9);

    const tooMany = await req(server.base, 'POST', '/api/products', {
      cookie: seller.cookie, body: { ...valid, title: '十张图商品', images: [...nine, tinyImage(9)] },
    });
    assert.equal(tooMany.status, 400, tooMany.text);
    assert.equal(tooMany.json.error.code, 'IMAGE_COUNT_EXCEEDED');

    const tenth = await req(server.base, 'POST', `/api/products/${product.id}/images`, {
      cookie: seller.cookie, body: { images: [tinyImage(10)] },
    });
    assert.equal(tenth.status, 400, tenth.text);
    assert.equal(tenth.json.error.code, 'IMAGE_COUNT_EXCEEDED');

    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT * FROM products WHERE id = ?').get(product.id);
    assert.equal(row.seller_id, seller.user.id);
    assert.equal(row.title, valid.title);
    assert.equal(row.price_cents, 4500);
    assert.equal(row.status, 'pending_review');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM product_images WHERE product_id = ?').get(product.id).n, 9);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'product.create' AND object_id = ?").get(String(product.id)).n, 1);
    db.close();
    assert.equal(fs.readdirSync(path.join(path.dirname(dbPath), 'uploads')).length, 9);

    // Uploaded images are served back as real bytes; pending products stay hidden.
    const served = await fetch(server.base + product.images[0].url);
    assert.equal(served.status, 200);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), Buffer.from(nine[0].dataBase64, 'base64'));
    const hidden = await req(server.base, 'GET', `/api/products/${product.id}`);
    assert.equal(hidden.status, 404);

    const approved = await req(server.base, 'POST', `/api/admin/products/${product.id}/approve`, { cookie: admin.cookie, body: {} });
    assert.equal(approved.status, 200, approved.text);
    const visible = await req(server.base, 'GET', `/api/products/${product.id}`);
    assert.equal(visible.status, 200, visible.text);
    assert.equal(visible.json.data.product.images.length, 9);
    const listed = await req(server.base, 'GET', `/api/products?keyword=${encodeURIComponent('FR02 发布测试台灯')}`);
    assert.equal(listed.json.data.total, 1);
    assert.equal(listed.json.data.items[0].id, product.id);
  } finally {
    await server.stop();
  }
});

test('catalog service persists to SQLite via node:sqlite and images are content-addressed', () => {
  const { dir, dbPath } = makeDb();
  const env = { DB_PATH: dbPath, UPLOAD_DIR: path.join(dir, 'object-store') };
  const boot = bootstrapDatabase({ env });
  const db = boot.db;
  const pii = createPiiProtector(resolvePiiSecret(env));
  try {
    const { user: seller } = provisionCampusUser(db, { studentId: '2025011', name: '服务卖家', role: 'student' }, { pii });
    const stored = storeImages([tinyImage(1), tinyImage(1), tinyImage(2)], { env });
    assert.equal(stored.length, 3);
    assert.equal(stored[0].storageKey, stored[1].storageKey, 'identical bytes share one storage key');
    assert.notEqual(stored[0].storageKey, stored[2].storageKey);
    assert.equal(fs.readdirSync(env.UPLOAD_DIR).length, 2, 'deduplicated files on disk');
    assert.equal(LIMITS.IMAGE_MAX_COUNT, 9);

    // FR-02 auto-compression: a stored (uncompressed) PNG shrinks substantially
    // while keeping valid PNG magic/dimensions.
    const bigPng = storedPng();
    const prepared = prepareImage({ mimeType: 'image/png', dataBase64: bigPng.toString('base64') });
    assert.equal(prepared.compressed, true, 'large PNG must be recompressed');
    assert.equal(prepared.storedBytes, prepared.buffer.length);
    assert.ok(prepared.storedBytes < prepared.originalBytes / 2, `compressed ${prepared.storedBytes} vs original ${prepared.originalBytes}`);
    assert.equal(prepared.width, 64);
    assert.equal(prepared.height, 64);
    assert.deepEqual([...prepared.buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    const { product } = createProduct(db, {
      user: seller,
      input: {
        title: 'SQLite 直写商品', description: '直接调用生产服务写入商品表', conditionGrade: 'good',
        price: '88.50', stock: 4, category: 'textbooks', department: '数学学院', campus: '东校区',
      },
      images: [tinyImage(3)],
      env,
    });
    assert.equal(product.priceCents, 8850);
    assert.equal(product.status, 'pending_review');
    assert.equal(listProducts(db, { keyword: 'SQLite 直写商品' }).total, 0, 'pending products are not publicly searchable');

    // The same compression happens when the image flows through the catalog
    // publish module (src/catalog/publish.mjs -> prepareImages -> prepareImage).
    const { product: compressedProduct } = publishProduct(db, {
      user: seller,
      input: {
        title: 'PNG 自动压缩商品', description: '上传后无损重压缩的图片', conditionGrade: 'good',
        priceCents: 500, stock: 1, category: 'other', campus: '主校区',
      },
      images: [{ mimeType: 'image/png', dataBase64: bigPng.toString('base64') }],
      env,
    });
    const compressedRow = db.prepare('SELECT size_bytes, sha256 FROM product_images WHERE product_id = ?').get(compressedProduct.id);
    assert.equal(compressedRow.size_bytes, prepared.storedBytes);
    assert.ok(compressedRow.size_bytes < bigPng.length / 2);
    assert.equal(fs.readFileSync(path.join(env.UPLOAD_DIR, compressedRow.sha256)).length, prepared.storedBytes);

    const more = addProductImages(db, { user: seller, productId: product.id, images: [tinyImage(4)], env });
    assert.equal(more.images.length, 2);
    assert.throws(
      () => addProductImages(db, {
        user: seller, productId: product.id, env,
        images: Array.from({ length: 8 }, (_, i) => tinyImage(20 + i)),
      }),
      (error) => error.code === 'IMAGE_COUNT_EXCEEDED',
    );

    const raw = db.prepare('SELECT price_cents, typeof(price_cents) AS t, stock, campus FROM products WHERE id = ?').get(product.id);
    assert.deepEqual({ ...raw }, { price_cents: 8850, t: 'integer', stock: 4, campus: '东校区' });
    db.prepare("UPDATE products SET status = 'published', published_at = ? WHERE id = ?").run(new Date().toISOString(), product.id);
    const published = getPublishedProduct(db, product.id);
    assert.equal(published.images.length, 2);
    assert.equal(listProducts(db, { keyword: 'SQLite 直写商品' }).total, 1);
    db.close();

    // A second connection on the same SQLite file still sees the product after "restart".
    const reopened = new DatabaseSync(dbPath);
    assert.equal(reopened.prepare('SELECT title FROM products WHERE id = ?').get(product.id).title, 'SQLite 直写商品');
    reopened.close();
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
});
