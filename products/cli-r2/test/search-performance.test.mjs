// Search performance (NFR-01 / FR-03): 10k published products in a real SQLite
// file, FTS5 trigram + composite indexes, p95 < 300 ms over the service and
// real HTTP server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/web/server.mjs';
import { listProducts } from '../src/services/catalog-service.mjs';
import {
  bootstrapDatabase, explainProductSearch, getRuntimeConfig, withWriteTransaction,
} from '../src/shared/index.mjs';

const CATEGORIES = ['textbooks', 'electronics', 'sports', 'daily', 'clothing', 'other'];
const CAMPUSES = ['主校区', '东校区', '西校区'];
const DEPARTMENTS = ['数学学院', '计算机学院', '外国语学院', '体育学院', '物理学院', '艺术学院'];

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(0.95 * (sorted.length - 1))];
}

test('10k products: keyword/FTS + composite filter queries stay under p95 300ms (SQLite + HTTP)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-perf-'));
  const dbPath = path.join(dir, 'perf.db');
  const env = { ...process.env, DB_PATH: dbPath, SESSION_SECRET: 'perf-secret' };
  assert.equal(getRuntimeConfig({ DB_PATH: dbPath }).dbPath, dbPath);
  const boot = bootstrapDatabase({ env });
  const db = boot.db;
  const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
  try {
    const sellerId = db.prepare('SELECT seller_id FROM products ORDER BY id LIMIT 1').get().seller_id;
    const insert = db.prepare(`
      INSERT INTO products (seller_id, title, description, condition_grade, price_cents, stock, category,
        department, campus, status, published_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    withWriteTransaction(db, () => {
      for (let i = 0; i < 10000; i += 1) {
        const parts = ['二手商品'];
        if (i % 10 === 0) parts.push('高等数学教材');
        if (i % 5 === 0) parts.push('蓝牙耳机');
        if (i % 7 === 0) parts.push('山地自行车');
        if (i % 3 === 0) parts.push('宿舍台灯');
        parts.push(`编号${i}`);
        const title = parts.join(' ');
        const description = `索引搜索性能测试商品 ${i} 校园自提 成色良好 价格实惠 ${DEPARTMENTS[i % DEPARTMENTS.length]}`;
        const publishedAt = new Date(baseMs - i * 60_000).toISOString();
        insert.run(
          sellerId, title, description, i % 2 === 0 ? 'good' : 'like_new', 100 + ((i * 37) % 200000),
          1 + (i % 20), CATEGORIES[i % CATEGORIES.length], DEPARTMENTS[i % DEPARTMENTS.length],
          CAMPUSES[i % CAMPUSES.length], 'published', publishedAt, publishedAt, publishedAt,
        );
      }
      // Unpublished rows must never leak into public search results.
      for (let j = 0; j < 200; j += 1) {
        const ts = new Date(baseMs).toISOString();
        insert.run(sellerId, `待审核隔离商品 ${j}`, '未发布商品不应被搜索到', 'good', 999, 1, 'other', '', '主校区',
          'pending_review', ts, ts, ts);
      }
    });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE status = 'published'").get().n, 10004);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM products WHERE status = 'pending_review'").get().n, 200);

    const queries = [
      { keyword: '高等数学' }, { keyword: '山地自行车' }, { keyword: '蓝牙耳机' }, { keyword: '性能测试' },
      { keyword: '数学' }, { keyword: '教材' }, { keyword: '台灯' },
      { category: 'electronics', campus: '东校区', sort: 'price_asc' },
      { department: '计算机学院', minPriceCents: 1000, maxPriceCents: 80000, sort: 'price_desc' },
      { keyword: '数学', category: 'textbooks', sort: 'price_desc', page: 2 },
      { minPrice: '10', maxPrice: '500', sort: 'price_asc' },
      { category: 'sports', department: '体育学院', campus: '主校区' },
    ];
    const validate = (query, result) => {
      assert.ok(result.total > 0, `expected hits for ${JSON.stringify(query)}`);
      assert.ok(result.items.length > 0 && result.items.length <= result.pageSize);
      for (const item of result.items) {
        if (query.keyword) {
          const haystack = `${item.title} ${item.description}`;
          assert.ok(haystack.includes(query.keyword), `${item.title} does not contain ${query.keyword}`);
        }
        if (query.category) assert.equal(item.category, query.category);
        if (query.campus) assert.equal(item.campus, query.campus);
        if (query.department) assert.equal(item.department, query.department);
      }
    };
    for (const query of queries) validate(query, listProducts(db, query));
    const hidden = listProducts(db, { keyword: '待审核隔离' });
    assert.equal(hidden.total, 0);
    assert.equal(listProducts(db, { keyword: '编号99' }).items.every((item) => item.status === 'published'), true);

    const durations = [];
    for (let round = 0; round < 4; round += 1) {
      for (const query of queries) {
        const started = performance.now();
        const result = listProducts(db, query);
        durations.push(performance.now() - started);
        validate(query, result);
      }
    }
    const serviceP95 = p95(durations);
    assert.ok(serviceP95 < 300, `service p95 ${serviceP95.toFixed(2)}ms exceeds 300ms`);
    const top = listProducts(db, { sort: 'price_desc', pageSize: 100 });
    assert.equal(top.items.length, 100);
    assert.ok(top.items.every((item, index) => index === 0 || top.items[index - 1].priceCents >= item.priceCents));

    const ftsPlan = explainProductSearch(db, { keyword: '高等数学' }).map((row) => row.detail).join(' | ');
    assert.match(ftsPlan, /product_fts/i, `FTS plan: ${ftsPlan}`);
    const categoryPlan = explainProductSearch(db, { category: 'electronics', sort: 'price_asc' }).map((row) => row.detail).join(' | ');
    assert.match(categoryPlan, /idx_products_/i, `index plan: ${categoryPlan}`);
    const likePlan = explainProductSearch(db, { keyword: '数学', category: 'textbooks' }).map((row) => row.detail).join(' | ');
    assert.match(likePlan, /idx_products_/i, `2-char keyword plan: ${likePlan}`);
  } finally {
    db.close();
  }

  const handle = await startServer({ env: { ...env, PORT: '0', HOST: '127.0.0.1' } });
  try {
    const base = `http://127.0.0.1:${handle.port}`;
    const urls = [
      `/api/products?keyword=${encodeURIComponent('高等数学')}`,
      `/api/products?keyword=${encodeURIComponent('山地自行车')}&sort=price_asc`,
      `/api/products?keyword=${encodeURIComponent('宿舍台灯')}&category=daily`,
      `/api/products?keyword=${encodeURIComponent('数学')}&category=textbooks`,
      '/api/products?category=electronics&campus=' + encodeURIComponent('东校区') + '&sort=price_asc',
      '/api/products?department=' + encodeURIComponent('计算机学院') + '&minPrice=10&maxPrice=500&page=2',
    ];
    const httpDurations = [];
    for (let round = 0; round < 4; round += 1) {
      for (const url of urls) {
        const started = performance.now();
        const res = await fetch(base + url);
        const body = await res.json();
        httpDurations.push(performance.now() - started);
        assert.equal(res.status, 200, JSON.stringify(body));
        assert.equal(body.ok, true);
        assert.ok(body.data.total > 0, url);
      }
    }
    const httpP95 = p95(httpDurations);
    assert.ok(httpP95 < 300, `HTTP p95 ${httpP95.toFixed(2)}ms exceeds 300ms`);
    const page = await (await fetch(`${base}/products?keyword=${encodeURIComponent('数学')}`)).text();
    assert.ok(page.includes('高等数学教材'));
    assert.ok(!page.includes('待审核隔离商品'));
  } finally {
    await handle.close();
  }
});
