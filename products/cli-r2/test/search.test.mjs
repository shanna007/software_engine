// AC-03 / FR-03: keyword + category + department + price-range combined
// filtering and newest/price sorting are executed by SQLite (FTS5 trigram +
// composite indexes), with parameterized SQL and pagination.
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
import { buildProductSearchQuery, explainProductSearch, searchProducts } from '../src/shared/search.mjs';
import { listProducts } from '../src/services/catalog-service.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

async function launch(env) {
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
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

async function getJson(base, pathname) {
  const res = await fetch(base + pathname, { redirect: 'manual' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, text, json };
}

function insertProduct(db, sellerId, p, publishedAt) {
  const now = new Date().toISOString();
  return Number(db.prepare(`
    INSERT INTO products (seller_id, title, description, condition_grade, price_cents, stock, category,
      department, campus, status, published_at, created_at, updated_at)
    VALUES (?, ?, ?, 'good', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(sellerId, p.title, p.description, p.priceCents, p.stock ?? 5, p.category, p.department, p.campus,
    p.status ?? 'published', publishedAt, now, now).lastInsertRowid);
}

const FIXTURES = [
  { title: '高等数学 同济第七版 上册', description: '教材内页整洁，附赠习题解答', category: 'textbooks', department: '数学学院', campus: '主校区', priceCents: 2800, publishedAt: '2026-03-01T08:00:00.000Z' },
  { title: '线性代数 工程数学', description: '少量笔记，适合期末复习', category: 'textbooks', department: '数学学院', campus: '主校区', priceCents: 1500, publishedAt: '2026-03-05T08:00:00.000Z' },
  { title: '概率论与数理统计 教材', description: '数学学院指定教材，九成新', category: 'textbooks', department: '数学学院', campus: '东校区', priceCents: 3200, publishedAt: '2026-03-03T08:00:00.000Z' },
  { title: '大学英语精读 第二册', description: '外国语学院英语课程教材', category: 'textbooks', department: '外国语学院', campus: '主校区', priceCents: 1200, publishedAt: '2026-03-04T08:00:00.000Z' },
  { title: '线性代数 辅导讲义', description: '考研数学复习资料，含真题', category: 'textbooks', department: '数学学院', campus: '主校区', priceCents: 4200, publishedAt: '2026-03-06T08:00:00.000Z' },
  { title: 'iPad Air 5 平板电脑', description: '64G 深空灰，含保护壳与充电器', category: 'electronics', department: '计算机学院', campus: '主校区', priceCents: 289000, publishedAt: '2026-03-02T08:00:00.000Z' },
  { title: '蓝牙机械键盘', description: '数学建模竞赛备用键盘，手感良好', category: 'electronics', department: '数学学院', campus: '主校区', priceCents: 9900, publishedAt: '2026-03-07T08:00:00.000Z' },
  { title: '山地自行车 捷安特', description: '骑行社退役车辆，变速正常', category: 'sports', department: '体育学院', campus: '东校区', priceCents: 38000, publishedAt: '2026-03-02T09:00:00.000Z' },
  { title: '线性代数 未审核草稿', description: '不应出现在公开搜索结果', category: 'textbooks', department: '数学学院', campus: '主校区', priceCents: 100, publishedAt: null, status: 'pending_review' },
  { title: '线性代数 违规下架', description: '不应出现在公开搜索结果', category: 'textbooks', department: '数学学院', campus: '主校区', priceCents: 100, publishedAt: '2026-03-08T08:00:00.000Z', status: 'off_shelf' },
];

test('SQLite search: combined filters, FTS keyword, sorting, pagination and parameterized plan', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-search-ac03-'));
  const env = { DB_PATH: path.join(dir, 'app.db') };
  const { db } = bootstrapDatabase({ env });
  try {
    const pii = createPiiProtector(resolvePiiSecret(env));
    const { user: seller } = provisionCampusUser(db, { studentId: '2025101', name: '搜索卖家', role: 'student' }, { pii });
    db.exec('DELETE FROM products'); // drop auto-seeded rows so the fixture set is exact
    for (const p of FIXTURES) insertProduct(db, seller.id, p, p.publishedAt);

    const all = searchProducts(db, {});
    assert.equal(all.total, 8, 'only published products are searchable');
    assert.deepEqual(all.items.map((r) => r.title).slice(0, 2), ['蓝牙机械键盘', '线性代数 辅导讲义']);

    // Keyword only (FTS trigram for >= 3 chars, LIKE fallback for 2 chars).
    assert.equal(searchProducts(db, { keyword: '线性代数' }).total, 2, 'pending/off_shelf rows are excluded');
    assert.equal(searchProducts(db, { keyword: '线性代数' }).items.some((r) => r.status !== 'published'), false);
    assert.equal(searchProducts(db, { keyword: '数学' }).total, 5);

    // Category + department + price range + keyword combined.
    const combined = searchProducts(db, {
      keyword: '线性代数', category: 'textbooks', department: '数学学院', minPrice: '10', maxPrice: '50',
    });
    assert.deepEqual(combined.items.map((r) => r.title), ['线性代数 辅导讲义', '线性代数 工程数学']);
    assert.equal(combined.total, 2);
    const narrowed = searchProducts(db, { keyword: '线性代数', maxPriceCents: 2000 });
    assert.deepEqual(narrowed.items.map((r) => r.title), ['线性代数 工程数学']);
    const otherDept = searchProducts(db, { keyword: '线性代数', department: '外国语学院' });
    assert.equal(otherDept.total, 0);
    const electronicsMath = searchProducts(db, { category: 'electronics', keyword: '数学' });
    assert.deepEqual(electronicsMath.items.map((r) => r.title), ['蓝牙机械键盘']);

    // Sorting by publish time and both price directions.
    assert.deepEqual(searchProducts(db, { category: 'textbooks', sort: 'newest' }).items.map((r) => r.price_cents), [4200, 1500, 1200, 3200, 2800]);
    assert.deepEqual(searchProducts(db, { category: 'textbooks', sort: 'price_asc' }).items.map((r) => r.price_cents), [1200, 1500, 2800, 3200, 4200]);
    assert.deepEqual(searchProducts(db, { category: 'textbooks', sort: 'price_desc' }).items.map((r) => r.price_cents), [4200, 3200, 2800, 1500, 1200]);

    // Pagination is performed in SQL.
    const page1 = searchProducts(db, { category: 'textbooks', sort: 'price_asc', page: 1, pageSize: 2 });
    const page2 = searchProducts(db, { category: 'textbooks', sort: 'price_asc', page: 2, pageSize: 2 });
    assert.equal(page1.total, 5);
    assert.equal(page1.totalPages, 3);
    assert.deepEqual(page1.items.map((r) => r.price_cents), [1200, 1500]);
    assert.deepEqual(page2.items.map((r) => r.price_cents), [2800, 3200]);

    // Public service maps rows to publicProduct without leaking unpublished rows.
    const listed = listProducts(db, { keyword: '线性代数', sort: 'price_desc' });
    assert.equal(listed.total, 2);
    assert.equal(listed.items[0].priceCents, 4200);
    assert.equal(listed.items[0].priceYuan, '42.00');
    assert.ok(Array.isArray(listed.items[0].images));

    // SQL injection-shaped keyword is bound as a parameter, never concatenated.
    const hostile = "x' OR 1=1 --";
    const query = buildProductSearchQuery({ keyword: hostile, campus: '主校区', sort: 'newest' });
    assert.ok(!query.rowsSql.includes(hostile) && !query.countSql.includes(hostile));
    assert.ok(query.rowsParams.includes(`"${hostile}"`));
    assert.equal(searchProducts(db, { keyword: hostile }).total, 0);
    assert.throws(() => searchProducts(db, { minPrice: '90', maxPrice: '10' }), (error) => error.code === 'VALIDATION_ERROR');
    assert.throws(() => searchProducts(db, { category: '不存在分类' }), (error) => error.code === 'VALIDATION_ERROR');

    // EXPLAIN QUERY PLAN proves composite indexes / FTS virtual table are used.
    const planText = (filters) => explainProductSearch(db, filters).map((row) => row.detail).join('\n');
    assert.match(planText({ department: '数学学院', sort: 'newest' }), /USING INDEX idx_products_department_time/);
    assert.match(planText({ category: 'textbooks', minPrice: '10', maxPrice: '50', sort: 'price_asc' }), /USING INDEX idx_products_/);
    assert.match(planText({ campus: '主校区', sort: 'newest' }), /USING INDEX idx_products_campus_time/);
    const ftsPlan = planText({ keyword: '线性代数', category: 'textbooks' });
    assert.match(ftsPlan, /product_fts/);
    assert.match(ftsPlan, /USING INDEX idx_products_/);
    assert.doesNotMatch(ftsPlan, /SCAN p\b/);
  } finally {
    db.close();
  }
});

test('HTTP /api/products reflects live SQLite rows, filters and sorting without caching', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-search-http-'));
  const dbPath = path.join(dir, 'app.db');
  const server = await launch({ DB_PATH: dbPath });
  try {
    const initial = await getJson(server.base, '/api/products?sort=price_asc');
    assert.equal(initial.status, 200, initial.text);
    assert.equal(initial.json.data.total, 4, 'fresh DB seeds four published products');

    const writer = new DatabaseSync(dbPath);
    const sellerId = writer.prepare('SELECT seller_id FROM products ORDER BY id LIMIT 1').get().seller_id;
    const cheapId = insertProduct(writer, sellerId, {
      title: '数据结构与算法 考研教材', description: '计算机学院专业课教材，含真题解析',
      category: 'textbooks', department: '计算机学院', campus: '主校区', priceCents: 1999,
    }, '2099-03-20T10:00:00.000Z');
    insertProduct(writer, sellerId, {
      title: '数据结构 习题册', description: '配套教材的习题解答，计算机学院适用',
      category: 'textbooks', department: '计算机学院', campus: '东校区', priceCents: 800,
    }, '2099-03-21T10:00:00.000Z');
    insertProduct(writer, sellerId, {
      title: '数据结构 稀有典藏版', description: '待审核，不应出现在结果里',
      category: 'textbooks', department: '计算机学院', campus: '主校区', priceCents: 100, status: 'pending_review',
    }, null);

    const keyword = await getJson(server.base, `/api/products?keyword=${encodeURIComponent('数据结构')}&sort=price_asc`);
    assert.equal(keyword.status, 200, keyword.text);
    assert.deepEqual(keyword.json.data.items.map((p) => p.title), ['数据结构 习题册', '数据结构与算法 考研教材']);
    assert.equal(keyword.json.data.total, 2);
    assert.equal(keyword.json.data.meta ?? keyword.json.meta.total, 2);

    const filtered = await getJson(server.base, `/api/products?keyword=${encodeURIComponent('数据结构')}&category=textbooks&department=${encodeURIComponent('计算机学院')}&minPrice=10&maxPrice=25&campus=${encodeURIComponent('主校区')}`);
    assert.deepEqual(filtered.json.data.items.map((p) => p.id), [cheapId]);

    const newest = await getJson(server.base, `/api/products?category=textbooks&sort=newest`);
    assert.deepEqual(newest.json.data.items.map((p) => p.title)[0], '数据结构 习题册');
    const priceDesc = await getJson(server.base, `/api/products?category=textbooks&sort=price_desc`);
    assert.deepEqual(priceDesc.json.data.items.map((p) => p.priceCents), [2800, 1999, 800]);
    const priceAsc = await getJson(server.base, `/api/products?category=textbooks&sort=price_asc`);
    assert.deepEqual(priceAsc.json.data.items.map((p) => p.priceCents), [800, 1999, 2800]);

    // Mutating SQLite directly changes API output immediately (no in-process cache).
    writer.prepare('UPDATE products SET price_cents = 500 WHERE id = ?').run(cheapId);
    const afterUpdate = await getJson(server.base, '/api/products?category=textbooks&sort=price_asc');
    assert.equal(afterUpdate.json.data.items[0].id, cheapId);
    writer.prepare('DELETE FROM products WHERE id = ?').run(cheapId);
    const afterDelete = await getJson(server.base, `/api/products?keyword=${encodeURIComponent('考研教材')}`);
    assert.equal(afterDelete.json.data.total, 0);
    writer.close();

    const invalid = await getJson(server.base, '/api/products?minPrice=abc');
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error.code, 'VALIDATION_ERROR');
  } finally {
    await server.stop();
  }
});
