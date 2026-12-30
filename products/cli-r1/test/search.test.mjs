// AC-03（FR-03）：SQLite 索引组合筛选（关键词/分类/院系/价格区间）、发布时间/价格排序、分页与浏览器表单（真实服务 + 临时 SQLite）。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeTempEnv, startServer, call, login, publishAndApprove, withDb,
} from '../test-support/harness.mjs';

const t = makeTempEnv('campus-w3-search-', { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' });
let srv; let admin; let seller; let ids = {};

const SEED = [
  ['A', '高等数学 同济第七版 上册', '微积分 教材 九成新 笔记齐全', '教材', '数学', '12.50', '2026-12-01T08:00:00.000Z'],
  ['B', '线性代数 同济第六版', '线性代数 教材 附习题解答', '教材', '数学', '8.00', '2026-12-02T08:00:00.000Z'],
  ['C', '大学英语四级真题', '英语 四级 听力 阅读 真题', '教材', '外国语', '15.00', '2026-12-03T08:00:00.000Z'],
  ['D', '二手机械键盘 87键', '键盘 机械轴 青轴 手感好', '数码', '计算机', '120.00', '2026-12-04T08:00:00.000Z'],
  ['E', '27寸显示器 2K', '显示器 数码 屏幕 高清', '数码', '计算机', '550.00', '2026-12-05T08:00:00.000Z'],
  ['F', '蓝牙耳机 主动降噪', '耳机 蓝牙 数码 配件', '数码', '计算机', '89.90', '2026-12-06T08:00:00.000Z'],
  ['G', 'C语言程序设计', 'C语言 编程 计算机 教材', '教材', '计算机', '20.00', '2026-12-07T08:00:00.000Z'],
];

const search = (query) => call(srv.base, 'GET', `/api/products?${new URLSearchParams(query).toString()}`);
const titles = (res) => res.body.items.map((item) => item.title);

before(async () => {
  srv = await startServer(t.env);
  admin = await login(srv.base, 'admin', '任意');
  seller = await login(srv.base, '2023021', '搜索卖家');
  for (const [key, title, description, category, department, price, publishedAt] of SEED) {
    const product = await publishAndApprove(srv.base, seller.token, admin.token, {
      title, description, condition: 'good', price, campus: '东校区', category, department, stock: 5,
    });
    withDb(t.dbPath, (db) => db.prepare('UPDATE products SET published_at = ? WHERE id = ?').run(publishedAt, product.id));
    ids[key] = product.id;
  }
  // H：待审核（未上架，不应出现在搜索中）
  const pending = await call(srv.base, 'POST', '/api/products', {
    token: seller.token, body: { title: '待审核 高数 秘密商品', description: '尚未审核的高数物品', condition: 'good', price: '9.90', campus: '东校区', category: '教材', department: '数学' },
  });
  assert.equal(pending.status, 201, pending.text);
  ids.H = pending.body.product.id;
  // I：先上架再下架（不应出现在搜索中）
  const delisted = await publishAndApprove(srv.base, seller.token, admin.token, {
    title: '已下架 高数 商品', description: '违规下架的高数商品', condition: 'good', price: '1.00', campus: '东校区', category: '教材', department: '数学',
  });
  const off = await call(srv.base, 'POST', `/api/admin/products/${delisted.id}/delist`, { token: admin.token, body: { reason: '违规' } });
  assert.equal(off.status, 200, off.text);
  ids.I = delisted.id;
});

after(async () => {
  if (srv) await srv.stop();
  t.cleanup();
});

test('AC-03 关键词（FTS5/LIKE）与分类、院系、价格区间组合筛选', async () => {
  // 关键词 ≥3 字符：标题命中与描述命中（SQLite FTS5 trigram）
  let res = await search({ keyword: '高等数学' });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(titles(res).map((x) => x.slice(0, 4)), ['高等数学']);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.items[0].priceCents, 1250);
  assert.equal((await search({ keyword: '微积分' })).body.items[0].id, ids.A);
  assert.equal((await search({ keyword: '机械轴' })).body.items[0].id, ids.D);
  // 待审核/已下架商品即便标题含关键词也不可见；关键词'数学'（2 字符）走 LIKE
  res = await search({ keyword: '数学' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.A]);
  // 仅隐藏商品（待审核 H / 已下架 I）标题含连续子串 '高数' → 搜索结果必须为 0
  assert.equal((await search({ keyword: '高数' })).body.total, 0);
  assert.equal((await search({ keyword: '耳机' })).body.items[0].id, ids.F);
  // 通配符 % / _ 被转义为字面量，不会匹配全部商品
  assert.equal((await search({ keyword: '%' })).body.total, 0);
  assert.equal((await search({ keyword: '_' })).body.total, 0);
  // 分类 / 院系
  res = await search({ category: '数码' });
  assert.deepEqual(titles(res), ['蓝牙耳机 主动降噪', '27寸显示器 2K', '二手机械键盘 87键']);
  assert.deepEqual((await search({ department: '计算机' })).body.items.map((x) => x.id), [ids.G, ids.F, ids.E, ids.D]);
  res = await search({ category: '教材', department: '数学' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.B, ids.A]);
  assert.deepEqual((await search({ category: '教材', department: '计算机' })).body.items.map((x) => x.id), [ids.G]);
  // 关键词 + 分类 + 院系 + 价格区间组合
  res = await search({ keyword: '教材', category: '教材', department: '数学', minPrice: '9', maxPrice: '13' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.A]);
  assert.equal(res.body.total, 1);
  // 价格区间（元字符串与整数分两种入口）：10 ≤ price ≤ 100
  res = await search({ minPrice: '10', maxPrice: '100' });
  assert.equal(res.body.total, 4);
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.G, ids.F, ids.C, ids.A]);
  for (const item of res.body.items) {
    assert.ok(item.priceCents >= 1000 && item.priceCents <= 10000);
    assert.equal(item.status, 'on_sale');
  }
  res = await search({ minPriceCents: '800', maxPriceCents: '1250', sort: 'price_asc' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.B, ids.A]);
  res = await search({ minPrice: '89.90', maxPrice: '89.90' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.F]);
});

test('AC-03 排序、分页与非法查询参数', async () => {
  // 默认 newest：按发布时间倒序
  let res = await search({ category: '教材' });
  assert.equal(res.body.sort, 'newest');
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.G, ids.C, ids.B, ids.A]);
  for (let i = 1; i < res.body.items.length; i += 1) assert.ok(res.body.items[i - 1].publishedAt >= res.body.items[i].publishedAt);
  // 价格升序 / 降序
  res = await search({ category: '教材', sort: 'price_asc' });
  assert.equal(res.body.sort, 'price_asc');
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.B, ids.A, ids.C, ids.G]);
  assert.deepEqual(res.body.items.map((x) => x.priceCents), [800, 1250, 1500, 2000]);
  res = await search({ category: '教材', sort: 'price_desc' });
  assert.deepEqual(res.body.items.map((x) => x.priceCents), [2000, 1500, 1250, 800]);
  // 分页：total / totalPages / page / pageSize（每页 2，共 4 件）
  res = await search({ category: '教材', sort: 'price_asc', pageSize: '2', page: '1' });
  assert.equal(res.body.total, 4); assert.equal(res.body.totalPages, 2); assert.equal(res.body.page, 1); assert.equal(res.body.pageSize, 2);
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.B, ids.A]);
  res = await search({ category: '教材', sort: 'price_asc', pageSize: '2', page: '2' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.C, ids.G]);
  res = await search({ category: '教材', sort: 'price_asc', pageSize: '2', page: '3' });
  assert.equal(res.body.items.length, 0); assert.equal(res.body.total, 4);
  // pageSize 超过上限被截断为 100
  assert.equal((await search({ pageSize: '999' })).body.pageSize, 100);
  // 非法参数 → 400 且不返回结果
  for (const [query, code] of [
    [{ sort: 'bogus' }, 'VALIDATION_ERROR'], [{ minPrice: '100', maxPrice: '10' }, 'VALIDATION_ERROR'],
    [{ page: '0' }, 'VALIDATION_ERROR'], [{ pageSize: 'abc' }, 'VALIDATION_ERROR'],
    [{ minPrice: 'abc' }, 'MONEY_INVALID_AMOUNT'], [{ keyword: 'x'.repeat(101) }, 'VALIDATION_ERROR'],
  ]) {
    const bad = await search(query);
    assert.equal(bad.status, 400, `${JSON.stringify(query)} → ${bad.text}`);
    assert.equal(bad.body.code, code);
  }
});

test('AC-03 搜索来自 SQLite 实时查询（直接改库立即生效）且查询计划命中索引', async () => {
  // 直接改 SQLite：B 改标题后 FTS 触发器同步，关键词立即可搜到 B；C 改为 delisted 后立即从结果消失
  withDb(t.dbPath, (db) => {
    db.prepare('UPDATE products SET title = ? WHERE id = ?').run('数据库系统概论 线性代数', ids.B);
    db.prepare("UPDATE products SET status = 'delisted' WHERE id = ?").run(ids.C);
  });
  let res = await search({ keyword: '数据库系统' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.B]);
  res = await search({ category: '教材' });
  assert.deepEqual(res.body.items.map((x) => x.id), [ids.G, ids.B, ids.A], '已下架商品应立即从 SQLite 搜索结果消失');
  withDb(t.dbPath, (db) => db.prepare('UPDATE products SET title = ? WHERE id = ?').run('线性代数 同济第六版', ids.B));

  // EXPLAIN QUERY PLAN：排序/筛选/关键词均走复合索引或 FTS5，而不是全表扫描
  const plans = withDb(t.dbPath, (db) => ({
    newest: db.prepare("EXPLAIN QUERY PLAN SELECT p.id FROM products p WHERE p.status = 'on_sale' ORDER BY p.published_at DESC, p.id DESC LIMIT 20").all().map((r) => r.detail),
    category: db.prepare("EXPLAIN QUERY PLAN SELECT p.id FROM products p WHERE p.status = 'on_sale' AND p.category = ? ORDER BY p.published_at DESC, p.id DESC LIMIT 20").all('教材').map((r) => r.detail),
    combo: db.prepare("EXPLAIN QUERY PLAN SELECT p.id FROM products p WHERE p.status = 'on_sale' AND p.category = ? AND p.department = ? AND p.price_cents >= ? AND p.price_cents <= ? ORDER BY p.price_cents ASC, p.published_at DESC, p.id DESC LIMIT 20").all('教材', '计算机', 100, 20000).map((r) => r.detail),
    fts: db.prepare("EXPLAIN QUERY PLAN SELECT p.id FROM products p WHERE p.status = 'on_sale' AND p.rowid IN (SELECT rowid FROM products_fts WHERE products_fts MATCH ?) ORDER BY p.published_at DESC, p.id DESC LIMIT 20").all('"机械轴"').map((r) => r.detail),
  }));
  assert.ok(plans.newest.some((d) => d.includes('idx_products_status_published')), plans.newest.join(' | '));
  assert.ok(plans.category.some((d) => d.includes('idx_products_status_category')), plans.category.join(' | '));
  assert.ok(plans.combo.some((d) => d.includes('USING INDEX idx_products_status_')), plans.combo.join(' | '));
  assert.ok(plans.fts.some((d) => d.includes('products_fts')), plans.fts.join(' | '));
});

test('AC-03 浏览器 /products 搜索表单真实过滤 SQLite 结果', async () => {
  const page = await call(srv.base, 'GET', `/products?keyword=${encodeURIComponent('键盘')}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<form[^>]*method="get"[^>]*action="\/products"/);
  for (const name of ['keyword', 'category', 'department', 'minPrice', 'maxPrice', 'sort']) {
    assert.ok(page.text.includes(`name="${name}"`), `搜索表单缺少字段 ${name}`);
  }
  assert.match(page.text, /<button type="submit">搜索<\/button>/);
  assert.ok(page.text.includes('二手机械键盘 87键'), '应显示匹配 SQLite 关键词的商品');
  assert.ok(page.text.includes(`value="键盘"`), '关键词回填到输入框');
  assert.equal(page.text.includes('高等数学 同济第七版 上册'), false, '不匹配关键词的商品不应出现');
  const empty = await call(srv.base, 'GET', `/products?keyword=${encodeURIComponent('不存在的关键词xyz')}`);
  assert.equal(empty.status, 200);
  assert.ok(empty.text.includes('未找到符合条件的商品'));
  const badSort = await call(srv.base, 'GET', '/products?sort=bogus');
  assert.equal(badSort.status, 400);
  assert.ok(badSort.text.includes('name="keyword"'), '非法参数时仍渲染可提交的搜索表单');
});
