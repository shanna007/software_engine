// AC-11（FR-15）：真实服务下五个浏览器可操作页面、keyword 搜索表单过滤 SQLite、个人中心登录表单、
// 未登录加购/下单引导登录、加购/下单/查看订单基础操作、移动端视口与表单可操作性、重启后会话与数据保留。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, makeTempEnv, startServer, call, postForm, login, publishAndApprove, withDb,
} from '../test-support/harness.mjs';

const ADMIN_ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' };
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const cookieOf = (res) => (res.headers.get('set-cookie') ?? '').split(';')[0];

function assertHtml(res, expectedStatus = 200) {
  assert.equal(res.status, expectedStatus, `期望 ${expectedStatus}，实际 ${res.status}: ${String(res.text).slice(0, 400)}`);
  assert.match(res.headers.get('content-type') ?? '', /text\/html;?\s*charset=utf-8/i);
  if (expectedStatus >= 200 && expectedStatus < 300) assertHtmlDocument(res.text);
}

function assertHtmlDocument(html) {
  assert.match(html, /^<!doctype html>/i, '必须是完整 HTML 文档');
  assert.match(html, /<meta\s+name="viewport"\s+content="width=device-width, initial-scale=1"/, '移动端需要 viewport 元信息');
  assert.match(html, /flex-wrap\s*:\s*wrap/, '布局在窄屏下可换行（移动端可操作）');
}

test('AC-11 FR-15 五个页面、搜索表单、登录表单与移动端交互（真实服务 + 临时 SQLite + 重启）', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.scripts.start, 'node src/web/server.mjs', 'npm start 必须启动 src/web/server.mjs');
  assert.equal(pkg.scripts.test, 'node --test', 'npm test 使用 Node 自动发现测试');
  assert.ok(/^>=\s*24/.test(pkg.engines.node), 'engines.node 必须声明 >= 24');
  assert.equal(pkg.dependencies, undefined, '不引入 npm 依赖');

  const env = makeTempEnv('campus-w4-ui-', ADMIN_ENV);
  let srv = await startServer(env.env);
  let base = srv.base;
  try {
    /* 1. 准备真实数据：卖家发布 + 管理员审核两件在售商品（走 JSON API 落 SQLite） */
    const admin = await login(base, 'admin', '任意');
    const seller = await login(base, '2024200', '界面卖家');
    const p1 = await publishAndApprove(base, seller.token, admin.token, {
      title: '线性代数习题册', description: '高教版，封面完好，适合期末复习', condition: 'like_new',
      price: '18.80', campus: '东校区', category: '教材', department: '数学', stock: 5,
    });
    const p2 = await publishAndApprove(base, seller.token, admin.token, {
      title: '蓝牙降噪耳机', description: '充一次电可用两天，支持自提试听', condition: 'good',
      price: '99.00', campus: '西校区', category: '数码', department: '电子', stock: 3,
    });

    /* 2. 匿名可访问：首页、商品列表（keyword 搜索表单）、商品详情 */
    const home = await call(base, 'GET', '/');
    assertHtml(home);
    for (const href of ['/products', '/cart', '/orders', '/profile']) assert.ok(home.text.includes(`href="${href}"`), `首页缺少链接 ${href}`);

    const list = await call(base, 'GET', '/products');
    assertHtml(list);
    assert.match(list.text, /<form[^>]*method="get"[^>]*action="\/products"[^>]*>/, '/products 必须提供可提交的 GET 搜索表单');
    assert.match(list.text, /<form[^>]*role="search"[^>]*>|<form[^>]*action="\/products"[^>]*role="search"/);
    assert.match(list.text, /<input[^>]*type="search"[^>]*name="keyword"/, '搜索关键词字段名必须为 keyword');
    assert.match(list.text, /<button[^>]*type="submit"[^>]*>搜索<\/button>/);
    assert.ok(list.text.includes(p1.title) && list.text.includes(p2.title), '列表页由 SQLite 在售商品渲染');
    assert.ok(list.text.includes(`href="/products/${p1.id}"`), '列表页提供可点击的商品详情链接');

    // 提交 keyword 表单后实际过滤 SQLite 结果
    const filtered = await call(base, 'GET', `/products?keyword=${encodeURIComponent('线性代数')}`);
    assertHtml(filtered);
    assert.ok(filtered.text.includes(p1.title), '关键词命中的商品必须展示');
    assert.equal(filtered.text.includes(p2.title), false, '关键词未命中的商品不得展示');
    assert.match(filtered.text, /共\s*1\s*件/, '过滤后总数来自真实查询');
    assert.ok(filtered.text.includes('value="线性代数"'), '搜索框回显关键词');
    const byCategory = await call(base, 'GET', `/products?category=${encodeURIComponent('数码')}&maxPrice=100`);
    assertHtml(byCategory);
    assert.ok(byCategory.text.includes(p2.title) && !byCategory.text.includes(p1.title), '分类+价格筛选必须生效');
    const empty = await call(base, 'GET', `/products?keyword=${encodeURIComponent('不存在的商品词')}`);
    assertHtml(empty);
    assert.ok(empty.text.includes('未找到符合条件的商品'));
    assert.match(empty.text, /<input[^>]*name="keyword"/, '无结果时仍保留可提交搜索表单');

    const detail = await call(base, 'GET', `/products/${p1.id}`);
    assertHtml(detail);
    assert.ok(detail.text.includes(p1.title) && detail.text.includes('高教版，封面完好') && detail.text.includes('18.80'));
    assert.match(detail.text, /<form[^>]*method="post"[^>]*action="\/cart\/items"[^>]*>/, '详情页提供加购表单');
    assert.ok(detail.text.includes(`name="productId" value="${p1.id}"`) && detail.text.includes('name="quantity"'));
    assert.ok(detail.text.includes('加入购物车'));
    assertHtml(await call(base, 'GET', '/products/prd_not_exist'), 404);

    /* 3. 未登录访问购物车/订单、加购、下单均引导至登录入口（个人中心登录表单） */
    const anonCart = await call(base, 'GET', '/cart');
    assert.equal(anonCart.status, 303);
    assert.equal(anonCart.headers.get('location'), '/profile?next=/cart');
    const anonOrders = await call(base, 'GET', '/orders');
    assert.equal(anonOrders.status, 303);
    assert.equal(anonOrders.headers.get('location'), '/profile?next=/orders');
    const anonAdd = await postForm(base, '/cart/items', { productId: p1.id, quantity: '1' });
    assert.equal(anonAdd.status, 303);
    assert.ok(anonAdd.headers.get('location').startsWith('/profile?next='), '未登录加购必须引导到登录入口');
    const anonOrder = await postForm(base, '/orders', { productId: p1.id, quantity: '1' });
    assert.equal(anonOrder.status, 303);
    assert.ok(anonOrder.headers.get('location').startsWith('/profile?next='), '未登录下单必须引导到登录入口');
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM orders').get().n), 0, '未登录不得产生订单');

    const loginPage = await call(base, 'GET', '/profile?next=/cart');
    assertHtml(loginPage);
    assert.match(loginPage.text, /<form[^>]*method="post"[^>]*action="\/auth\/login"[^>]*>/, '个人中心提供浏览器可提交登录表单');
    assert.match(loginPage.text, /<input[^>]*name="studentId"[^>]*required/);
    assert.match(loginPage.text, /<input[^>]*name="name"[^>]*required/);
    assert.match(loginPage.text, /<button[^>]*type="submit"[^>]*>登录<\/button>/);
    assert.equal(/type="password"/.test(loginPage.text), false, '复用校园统一身份认证，不新建独立密码体系');

    /* 4. 移动端 UA 访问匿名页面：HTTP 200、viewport、可点击链接/按钮/表单齐全 */
    for (const url of ['/', '/products', `/products/${p1.id}`, '/profile']) {
      const mobile = await call(base, 'GET', url, { headers: { 'user-agent': MOBILE_UA } });
      assertHtml(mobile);
      assert.match(mobile.text, /<(a|button|form)\b/, `${url} 移动端需要可操作元素`);
    }

    /* 5. 浏览器登录表单：失败重渲染且不发 Cookie；成功 303 + HttpOnly Cookie 进入 next 页面 */
    const badLogin = await postForm(base, '/auth/login', { studentId: '2024201', name: '' });
    assert.equal(badLogin.status, 400, badLogin.text);
    assert.ok(badLogin.text.includes('name="studentId"') && badLogin.text.includes('name="name"'), '失败时重渲染登录表单');
    assert.equal(badLogin.headers.get('set-cookie'), null, '登录失败不得建立会话');

    const goodLogin = await postForm(base, '/auth/login', { studentId: '2024201', name: '浏览器买家', next: '/cart' });
    assert.equal(goodLogin.status, 303, goodLogin.text);
    assert.equal(goodLogin.headers.get('location'), '/cart', '登录后跳回原目标页面');
    const setCookie = goodLogin.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /^sid=[^;]+;/, '登录成功必须建立 sid 会话 Cookie');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookie = cookieOf(goodLogin);

    const profile = await call(base, 'GET', '/profile', { cookie });
    assertHtml(profile);
    assert.ok(profile.text.includes('个人中心') && profile.text.includes('浏览器买家'));
    assert.equal(profile.text.includes('2024201'), false, '个人中心不得原样展示学号');
    assert.match(profile.text, /<form[^>]*method="post"[^>]*action="\/auth\/logout"/);
    assert.match(profile.text, /<form[^>]*method="post"[^>]*action="\/products"[^>]*enctype="multipart\/form-data"/);

    /* 6. 登录后五个页面均可打开并完成基础操作：浏览 → 加购 → 查看购物车 → 提交订单 → 查看订单 → 支付 */
    const cartEmpty = await call(base, 'GET', '/cart', { cookie });
    assertHtml(cartEmpty);
    assert.ok(cartEmpty.text.includes('购物车为空'));

    const added = await postForm(base, '/cart/items', { productId: p1.id, quantity: '2' }, { cookie });
    assert.equal(added.status, 303, added.text);
    assert.equal(added.headers.get('location'), '/cart');
    const cart = await call(base, 'GET', '/cart', { cookie, headers: { 'user-agent': MOBILE_UA } });
    assertHtml(cart);
    assert.ok(cart.text.includes(p1.title) && cart.text.includes('37.60'), '购物车展示商品与小计');
    assert.ok(cart.text.includes(`action="/cart/items/${p1.id}/update"`) && cart.text.includes(`action="/cart/items/${p1.id}/remove"`));
    assert.match(cart.text, /<form[^>]*method="post"[^>]*action="\/orders"[^>]*>/, '购物车提供提交订单表单');
    assert.ok(cart.text.includes('提交订单'));
    assert.ok(cart.text.includes(p1.id) && cart.text.includes('name="quantity" value="2"'));
    // 移动端进入购物车后可操作：改数量表单
    const updated = await postForm(base, `/cart/items/${p1.id}/update`, { quantity: '2' }, { cookie });
    assert.equal(updated.status, 303, updated.text);

    const ordered = await postForm(base, '/orders', {}, { cookie });
    assert.equal(ordered.status, 303, ordered.text);
    assert.equal(ordered.headers.get('location'), '/orders');
    const orderRow = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM orders').get());
    assert.ok(orderRow, '浏览器下单必须写入 SQLite orders 表');
    assert.equal(orderRow.total_cents, 3760);
    assert.equal(orderRow.status, 'pending_payment');
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT stock FROM products WHERE id = ?').get(p1.id).stock), 3);

    const ordersPage = await call(base, 'GET', '/orders', { cookie, headers: { 'user-agent': MOBILE_UA } });
    assertHtml(ordersPage);
    assert.ok(ordersPage.text.includes(orderRow.order_no), '订单页展示订单号');
    assert.ok(ordersPage.text.includes('待付款') && ordersPage.text.includes('去支付（沙箱）') && ordersPage.text.includes('取消订单'));
    assert.ok(ordersPage.text.includes('我买到的（买家）') && ordersPage.text.includes('我卖出的（卖家）'));
    assert.ok(ordersPage.text.includes(`action="/orders/${orderRow.id}/pay"`));

    const paid = await postForm(base, `/orders/${orderRow.id}/pay`, {}, { cookie });
    assert.equal(paid.status, 303, paid.text);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT status FROM orders WHERE id = ?').get(orderRow.id).status), 'paid');
    const ordersPaid = await call(base, 'GET', '/orders', { cookie });
    assertHtml(ordersPaid);
    assert.ok(ordersPaid.text.includes('已付款') && ordersPaid.text.includes('申请退款'));

    /* 7. 重启服务后：Cookie 会话、商品、订单保留，页面仍可打开且搜索仍过滤 SQLite */
    await srv.stop();
    srv = await startServer(env.env);
    base = srv.base;
    const ordersAfterRestart = await call(base, 'GET', '/orders', { cookie });
    assertHtml(ordersAfterRestart);
    assert.ok(ordersAfterRestart.text.includes(orderRow.order_no) && ordersAfterRestart.text.includes('已付款'), '重启后会话与订单保留');
    const profileAfterRestart = await call(base, 'GET', '/profile', { cookie });
    assertHtml(profileAfterRestart);
    assert.ok(profileAfterRestart.text.includes('个人中心') && profileAfterRestart.text.includes('浏览器买家'));
    const searchAfterRestart = await call(base, 'GET', `/products?keyword=${encodeURIComponent('线性代数')}`);
    assertHtml(searchAfterRestart);
    assert.ok(searchAfterRestart.text.includes(p1.title) && !searchAfterRestart.text.includes(p2.title));

    /* 8. 浏览器退出登录：撤销会话、清 Cookie；旧 Cookie 再访问购物车被引导登录 */
    const logout = await postForm(base, '/auth/logout', {}, { cookie });
    assert.equal(logout.status, 303, logout.text);
    assert.equal(logout.headers.get('location'), '/profile');
    assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);
    const afterLogout = await call(base, 'GET', '/cart', { cookie });
    assert.equal(afterLogout.status, 303);
    assert.equal(afterLogout.headers.get('location'), '/profile?next=/cart');
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
