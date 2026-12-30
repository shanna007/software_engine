// AC-15（NFR-01）：1 万条 SQLite 商品数据规模下，商品搜索/筛选/排序接口 p95 < 300ms，且 EXPLAIN QUERY PLAN 命中复合索引 / FTS5（真实服务 + 临时 SQLite）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  makeTempEnv, startServer, call, login, withDb,
} from '../test-support/harness.mjs';

const TOTAL = 10_000;
const SAMPLES = 40;
const CATEGORIES = ['教材', '数码', '生活', '运动', '服饰', '乐器', '图书', '美妆', '食品', '文具'];
const DEPARTMENTS = ['计算机', '数学', '外国语', '物理', '化学', '经济', '法学', '艺术'];

function seedProducts(dbPath, sellerId) {
  const db = withDb(dbPath, (conn) => {
    const insert = conn.prepare(`
      INSERT INTO products (id, seller_id, title, description, condition, price_cents, campus, category, department,
        stock, status, fulfillment, created_at, updated_at, published_at)
      VALUES (?, ?, ?, ?, 'good', ?, ?, ?, ?, 5, 'on_sale', 'campus_pickup', ?, ?, ?)`);
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    conn.exec('BEGIN IMMEDIATE');
    for (let i = 0; i < TOTAL; i += 1) {
      const id = `prd_seed_${String(i).padStart(5, '0')}`;
      const category = CATEGORIES[i % CATEGORIES.length];
      const department = DEPARTMENTS[(i * 7) % DEPARTMENTS.length];
      const priceCents = 100 + ((i * 37) % 50_000);
      let title;
      if (i % 5 === 0) title = `数据结构与算法 第${i}版 教材`;
      else if (i % 3 === 0) title = `二手${category}物品 编号${i}`;
      else title = `校园闲置 ${department}${category} ${i}`;
      const description = i % 10 === 0 ? '适合计算机专业 数据结构 课程学习 成色良好' : `成色良好 校内自提 编号${i}`;
      const publishedAt = new Date(base + i * 60_000).toISOString();
      insert.run(id, sellerId, title, description, priceCents, i % 2 ? '东校区' : '西校区', category, department, publishedAt, publishedAt, publishedAt);
    }
    conn.exec('COMMIT');
    return conn;
  });
  return db;
}

function p95Of(durations) {
  const sorted = [...durations].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test('AC-15 万级 SQLite 商品：FTS/组合筛选/排序/分页 p95 < 300ms 且使用索引', async () => {
  const env = makeTempEnv('campus-w3-perf-', { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' });
  const srv = await startServer(env.env);
  try {
    const seller = await login(srv.base, '2023101', '性能卖家');
    assert.equal(seller.res.status, 200, seller.res.text);
    seedProducts(env.dbPath, seller.user.id);
    const dbStats = withDb(env.dbPath, (db) => ({
      products: db.prepare('SELECT COUNT(*) AS n FROM products').get().n,
      ftsRows: db.prepare('SELECT COUNT(*) AS n FROM products_fts').get().n,
      ftsMatch: db.prepare("SELECT COUNT(*) AS n FROM products_fts WHERE products_fts MATCH ?").get('"数据结构"').n,
    }));
    assert.equal(dbStats.products, TOTAL);
    assert.equal(dbStats.ftsRows, TOTAL, 'FTS5 索引行数应与商品数一致');
    assert.ok(dbStats.ftsMatch > 1000, `FTS 应命中大量商品，实际 ${dbStats.ftsMatch}`);

    const measure = async (pathname) => {
      const started = performance.now();
      const res = await call(srv.base, 'GET', pathname);
      const elapsed = performance.now() - started;
      return { res, elapsed };
    };
    const scenario = async (name, pathname, verify) => {
      for (let i = 0; i < 3; i += 1) assert.equal((await call(srv.base, 'GET', pathname)).status, 200);
      const durations = [];
      let last = null;
      for (let i = 0; i < SAMPLES; i += 1) {
        const { res, elapsed } = await measure(pathname);
        assert.equal(res.status, 200, `${name}: ${res.text?.slice(0, 200)}`);
        durations.push(elapsed);
        last = res.body;
      }
      verify(last);
      const p95 = p95Of(durations);
      assert.ok(p95 < 300, `${name} p95=${p95.toFixed(1)}ms 应低于 300ms（max=${Math.max(...durations).toFixed(1)}ms）`);
      return p95;
    };

    // 场景 1：FTS5 关键词 + 默认最新排序
    const ftsLikeTotal = withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM products WHERE status = 'on_sale' AND (title LIKE '%数据结构%' OR description LIKE '%数据结构%')").get().n);
    await scenario('FTS keyword newest', `/api/products?keyword=${encodeURIComponent('数据结构')}&pageSize=20`, (body) => {
      assert.equal(body.total, ftsLikeTotal);
      assert.equal(body.totalPages, Math.ceil(ftsLikeTotal / 20));
      assert.equal(body.items.length, 20);
      assert.equal(body.sort, 'newest');
      for (const item of body.items) {
        assert.ok(item.title.includes('数据结构') || item.description.includes('数据结构'));
        assert.equal(item.status, 'on_sale');
        assert.ok(Number.isSafeInteger(item.priceCents));
      }
      for (let i = 1; i < body.items.length; i += 1) assert.ok(body.items[i - 1].publishedAt >= body.items[i].publishedAt);
    });

    // 场景 2：FTS5 关键词 + 价格升序 + 翻页
    await scenario('FTS keyword price_asc page 2', `/api/products?keyword=${encodeURIComponent('数据结构')}&sort=price_asc&pageSize=20&page=2`, (body) => {
      assert.equal(body.page, 2);
      assert.equal(body.total, ftsLikeTotal);
      assert.equal(body.items.length, 20);
      for (let i = 1; i < body.items.length; i += 1) {
        assert.ok(body.items[i - 1].priceCents <= body.items[i].priceCents, '价格升序');
      }
    });

    // 场景 3：分类 + 院系 + 价格区间 + 价格升序（组合筛选 + 复合索引）
    const comboTotal = withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM products WHERE status = 'on_sale' AND category = '教材' AND department = '计算机' AND price_cents BETWEEN 1000 AND 20000").get().n);
    assert.ok(comboTotal > 0);
    await scenario('combo category+department+price range asc', `/api/products?category=${encodeURIComponent('教材')}&department=${encodeURIComponent('计算机')}&minPrice=10&maxPrice=200&sort=price_asc&pageSize=20&page=2`, (body) => {
      assert.equal(body.total, comboTotal);
      assert.equal(body.totalPages, Math.ceil(comboTotal / 20));
      assert.equal(body.items.length, 20);
      assert.equal(body.page, 2);
      let previous = -1;
      for (const item of body.items) {
        assert.equal(item.category, '教材');
        assert.equal(item.department, '计算机');
        assert.ok(item.priceCents >= 1000 && item.priceCents <= 20000);
        assert.ok(item.priceCents >= previous, '价格升序');
        previous = item.priceCents;
      }
    });

    // 场景 4：分类 + 价格降序
    const digitalTotal = withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM products WHERE status = 'on_sale' AND category = '数码'").get().n);
    await scenario('category price_desc', `/api/products?category=${encodeURIComponent('数码')}&sort=price_desc&pageSize=50`, (body) => {
      assert.equal(body.total, digitalTotal);
      assert.equal(body.items.length, 50);
      for (let i = 1; i < body.items.length; i += 1) assert.ok(body.items[i - 1].priceCents >= body.items[i].priceCents, '价格降序');
      for (const item of body.items) assert.equal(item.category, '数码');
    });

    // 场景 5：无筛选最新发布（默认排序）
    await scenario('newest first page', '/api/products?sort=newest&pageSize=50', (body) => {
      assert.equal(body.total, TOTAL);
      assert.equal(body.totalPages, TOTAL / 50);
      assert.equal(body.items.length, 50);
      for (let i = 1; i < body.items.length; i += 1) assert.ok(body.items[i - 1].publishedAt >= body.items[i].publishedAt);
    });

    // 场景 6：1-2 字符关键词（参数化 LIKE，全表 1 万行仍远低于阈值）
    const shortTotal = withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM products WHERE status = 'on_sale' AND (title LIKE '%二手%' OR description LIKE '%二手%')").get().n);
    await scenario('short keyword LIKE', `/api/products?keyword=${encodeURIComponent('二手')}&pageSize=20`, (body) => {
      assert.equal(body.total, shortTotal);
      assert.ok(shortTotal > 0);
      for (const item of body.items) assert.ok(item.title.includes('二手'));
    });

    // EXPLAIN QUERY PLAN：核心查询命中 SQLite 索引 / FTS5 虚表索引，而不是无索引全表过滤
    const plans = withDb(env.dbPath, (db) => ({
      newest: db.prepare("EXPLAIN QUERY PLAN SELECT p.id FROM products p WHERE p.status = 'on_sale' ORDER BY p.published_at DESC, p.id DESC LIMIT 20 OFFSET 0").all().map((r) => r.detail),
      combo: db.prepare("EXPLAIN QUERY PLAN SELECT p.id FROM products p WHERE p.status = 'on_sale' AND p.category = ? AND p.department = ? AND p.price_cents >= ? AND p.price_cents <= ? ORDER BY p.price_cents ASC, p.published_at DESC, p.id DESC LIMIT 20 OFFSET 20").all('教材', '计算机', 1000, 20000).map((r) => r.detail),
      comboCount: db.prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM products p WHERE p.status = 'on_sale' AND p.category = ? AND p.department = ? AND p.price_cents >= ? AND p.price_cents <= ?").all('教材', '计算机', 1000, 20000).map((r) => r.detail),
      fts: db.prepare("EXPLAIN QUERY PLAN SELECT p.id FROM products p WHERE p.status = 'on_sale' AND p.rowid IN (SELECT rowid FROM products_fts WHERE products_fts MATCH ?) ORDER BY p.published_at DESC, p.id DESC LIMIT 20 OFFSET 0").all('"数据结构"').map((r) => r.detail),
    }));
    assert.ok(plans.newest.some((d) => d.includes('USING') && d.includes('INDEX idx_products_status_published')), plans.newest.join(' | '));
    assert.ok(plans.combo.some((d) => d.includes('USING INDEX idx_products_status_')), plans.combo.join(' | '));
    assert.ok(plans.comboCount.some((d) => d.includes('USING INDEX idx_products_status_') || d.includes('USING COVERING INDEX idx_products_status_')), plans.comboCount.join(' | '));
    assert.ok(plans.fts.some((d) => d.includes('products_fts')), plans.fts.join(' | '));
    for (const [name, plan] of Object.entries(plans)) {
      assert.equal(plan.some((d) => /^SCAN p\b(?!.*USING)/.test(d)), false, `${name} 不得对 products 全表扫描：${plan.join(' | ')}`);
    }
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
