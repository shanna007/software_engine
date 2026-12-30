// 浏览器契约（FR-15 / FR-01 / FR-02 / FR-04 / FR-05 / FR-08）：真实 HTML 页面、可见可提交表单、Cookie 会话、未登录引导登录与完整页面交互。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempEnv, startServer, call, postForm, postMultipart, login, withDb,
} from '../test-support/harness.mjs';
import { encodePng } from '../src/web/images/png.mjs';

const ADMIN_ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' };

const cookieOf = (res) => (res.headers.get('set-cookie') ?? '').split(';')[0];
const formLogin = async (base, studentId, name, next) => {
  const res = await postForm(base, '/auth/login', { studentId, name, ...(next !== undefined ? { next } : {}) });
  assert.equal(res.status, 303, res.text);
  return { res, cookie: cookieOf(res), location: res.headers.get('location') };
};

test('浏览器页面契约：登录表单、搜索表单、加购/下单/支付/消息/评价/审核全流程（真实服务 + 临时 SQLite）', async () => {
  const env = makeTempEnv('campus-w3-pages-', ADMIN_ENV);
  const srv = await startServer(env.env);
  const base = srv.base;
  try {
    /* 1. 首页（真实 HTML，含导航链接与搜索入口）与匿名页面 */
    const home = await call(base, 'GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    for (const href of ['/products', '/cart', '/orders', '/profile']) assert.ok(home.text.includes(`href="${href}"`), `首页缺少导航链接 ${href}`);
    assert.match(home.text, /<form[^>]*method="get"[^>]*action="\/products"/);
    assert.match(home.text, /<input[^>]*name="keyword"/);

    const profileAnon = await call(base, 'GET', '/profile');
    assert.equal(profileAnon.status, 200);
    assert.match(profileAnon.headers.get('content-type'), /text\/html/);
    assert.ok(profileAnon.text.includes('name="viewport"'));
    assert.match(profileAnon.text, /<form[^>]*method="post"[^>]*action="\/auth\/login"/);
    assert.match(profileAnon.text, /<input[^>]*name="studentId"/);
    assert.match(profileAnon.text, /<input[^>]*name="name"/);
    assert.match(profileAnon.text, /<button type="submit">登录<\/button>/);
    // 未登录访问受保护页面 → 303 引导至登录入口
    assert.equal((await call(base, 'GET', '/cart')).headers.get('location'), '/profile?next=/cart');
    assert.equal((await call(base, 'GET', '/orders')).headers.get('location'), '/profile?next=/orders');
    const anonCartPost = await postForm(base, '/cart/items', { productId: 'prd_x', quantity: '1' });
    assert.equal(anonCartPost.status, 303);
    assert.ok(anonCartPost.headers.get('location').startsWith('/profile?next='), '未登录加购必须引导至登录入口');

    /* 2. 表单登录：失败重渲染、成功 303 + Cookie；next 仅允许站内路径 */
    const badLogin = await postForm(base, '/auth/login', { studentId: 'x', name: '' });
    assert.equal(badLogin.status, 400, badLogin.text);
    assert.ok(badLogin.text.includes('name="studentId"'), '失败时重渲染登录表单');
    assert.equal(badLogin.headers.get('set-cookie'), null);
    const buyerLogin = await formLogin(base, '2023201', '页面买家', '/cart');
    assert.equal(buyerLogin.location, '/cart');
    assert.match(buyerLogin.res.headers.get('set-cookie'), /^sid=[^;]+;.*HttpOnly/i);
    assert.match(buyerLogin.res.headers.get('set-cookie'), /SameSite=Lax/i);
    const openRedirect = await formLogin(base, '2023201', '页面买家', '//evil.example/x');
    assert.equal(openRedirect.location, '/profile', 'next 不允许协议相对外站地址');
    const openRedirect2 = await formLogin(base, '2023201', '页面买家', 'https://evil.example/');
    assert.equal(openRedirect2.location, '/profile');
    const buyer = { cookie: buyerLogin.cookie };
    const sellerLogin = await formLogin(base, '2023202', '页面卖家');
    const seller = { cookie: sellerLogin.cookie };
    const adminLogin = await formLogin(base, 'admin', '任意');
    const admin = { cookie: adminLogin.cookie };
    const strLogin = await formLogin(base, '2023203', '页面路人');
    const stranger = { cookie: strLogin.cookie };

    /* 3. 个人中心（已登录）：公开资料脱敏、退出、发布商品 multipart 表单、我的商品 */
    const profile = await call(base, 'GET', '/profile', { cookie: buyer.cookie });
    assert.equal(profile.status, 200);
    assert.ok(profile.text.includes('20***01'), '学号脱敏展示');
    assert.equal(profile.text.includes('2023201'), false, '页面不得出现原样学号');
    assert.match(profile.text, /<form[^>]*method="post"[^>]*action="\/products"[^>]*enctype="multipart\/form-data"/);
    for (const name of ['title', 'description', 'condition', 'price', 'campus', 'category', 'department', 'stock', 'images']) {
      assert.ok(profile.text.includes(`name="${name}"`), `发布商品表单缺少字段 ${name}`);
    }
    assert.match(profile.text, /action="\/auth\/logout"/);

    const smallPng = Buffer.from(encodePng({ width: 16, height: 12, data: new Uint8Array(16 * 12 * 4).fill(200) }));
    const published = await postMultipart(base, '/products', {
      cookie: seller.cookie,
      fields: { title: '浏览器测试专用教材', description: '通过页面表单发布的商品', condition: 'good', price: '18.80', campus: '东校区', category: '教材', department: '计算机', stock: '4' },
      files: [{ buffer: smallPng, mimeType: 'image/png', fileName: 'cover.png' }],
    });
    assert.equal(published.status, 303, published.text);
    assert.equal(published.headers.get('location'), '/profile');
    const productRow = withDb(env.dbPath, (db) => db.prepare("SELECT * FROM products WHERE title = '浏览器测试专用教材'").get());
    assert.ok(productRow, '表单发布必须写入 SQLite');
    assert.equal(productRow.status, 'pending_review');
    assert.equal(productRow.price_cents, 1880);
    const imageCount = withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM product_images WHERE product_id = ?').get(productRow.id).n);
    assert.equal(imageCount, 1);
    const sellerProfile = await call(base, 'GET', '/profile', { cookie: seller.cookie });
    assert.ok(sellerProfile.text.includes('浏览器测试专用教材'));
    assert.ok(sellerProfile.text.includes('待审核'));
    // 表单发布失败（非法金额）：按 AppError.status 重渲染错误页，不写入新商品
    const badPublish = await postForm(base, '/products', { title: '非法价格商品', description: 'x', condition: 'good', price: '19.999', campus: '东校区' }, { cookie: seller.cookie });
    assert.equal(badPublish.status, 400, badPublish.text);
    assert.ok(badPublish.text.includes('错误码'));
    assert.equal(withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM products WHERE title = '非法价格商品'").get().n), 0);

    /* 4. 运营后台页面（管理员 Cookie）：看板 + 待审核商品审批；学生访问 → 403 */
    const studentAdmin = await call(base, 'GET', '/admin', { cookie: buyer.cookie });
    assert.equal(studentAdmin.status, 403);
    const adminPage = await call(base, 'GET', '/admin', { cookie: admin.cookie });
    assert.equal(adminPage.status, 200, adminPage.text);
    assert.ok(adminPage.text.includes('日维度经营看板'));
    assert.ok(adminPage.text.includes('待审核商品'));
    assert.ok(adminPage.text.includes('浏览器测试专用教材'));
    assert.ok(adminPage.text.includes('/api/admin/reports/daily.csv'));
    const approveForm = await postForm(base, `/admin/products/${productRow.id}/approve`, { reason: '页面审核通过' }, { cookie: admin.cookie });
    assert.equal(approveForm.status, 303, approveForm.text);
    assert.equal(approveForm.headers.get('location'), '/admin');
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT status FROM products WHERE id = ?').get(productRow.id).status), 'on_sale');
    const csvByCookie = await call(base, 'GET', '/api/admin/reports/daily.csv', { cookie: admin.cookie });
    assert.equal(csvByCookie.status, 200);
    assert.match(csvByCookie.headers.get('content-type'), /text\/csv/);

    /* 5. 商品列表搜索表单与详情页加购表单 */
    const listPage = await call(base, 'GET', `/products?keyword=${encodeURIComponent('浏览器测试专用')}`);
    assert.equal(listPage.status, 200);
    assert.match(listPage.text, /<form[^>]*method="get"[^>]*action="\/products"/);
    assert.match(listPage.text, /<input[^>]*name="keyword"/);
    assert.ok(listPage.text.includes('浏览器测试专用教材'));
    const detailPage = await call(base, 'GET', `/products/${productRow.id}`);
    assert.equal(detailPage.status, 200);
    assert.ok(detailPage.text.includes('浏览器测试专用教材'));
    assert.ok(detailPage.text.includes('18.80'));
    assert.match(detailPage.text, /<form[^>]*method="post"[^>]*action="\/cart\/items"/);
    assert.ok(detailPage.text.includes(`name="productId" value="${productRow.id}"`));
    assert.match(detailPage.text, /<input[^>]*name="quantity"/);
    assert.ok(detailPage.text.includes('/uploads/'), '详情页展示商品图片');
    const missingPage = await call(base, 'GET', '/products/prd_not_exist');
    assert.equal(missingPage.status, 404);
    assert.ok(missingPage.text.includes('商品不存在'));

    /* 6. 浏览器加购 → 改数量 → 提交订单 → 支付 */
    const addForm = await postForm(base, '/cart/items', { productId: productRow.id, quantity: '2' }, { cookie: buyer.cookie });
    assert.equal(addForm.status, 303, addForm.text);
    assert.equal(addForm.headers.get('location'), '/cart');
    const cartPage = await call(base, 'GET', '/cart', { cookie: buyer.cookie });
    assert.equal(cartPage.status, 200);
    assert.ok(cartPage.text.includes('浏览器测试专用教材'));
    assert.ok(cartPage.text.includes('37.60'));
    assert.match(cartPage.text, /<form[^>]*method="post"[^>]*action="\/orders"/);
    assert.ok(cartPage.text.includes('提交订单'));
    assert.ok(cartPage.text.includes(`action="/cart/items/${productRow.id}/update"`));
    assert.ok(cartPage.text.includes(`action="/cart/items/${productRow.id}/remove"`));
    const updateForm = await postForm(base, `/cart/items/${productRow.id}/update`, { quantity: '1' }, { cookie: buyer.cookie });
    assert.equal(updateForm.status, 303, updateForm.text);
    const orderForm = await postForm(base, '/orders', {}, { cookie: buyer.cookie });
    assert.equal(orderForm.status, 303, orderForm.text);
    assert.equal(orderForm.headers.get('location'), '/orders');
    const order = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM orders').get());
    assert.equal(order.buyer_id, withDb(env.dbPath, (db) => db.prepare("SELECT id FROM users WHERE name = '页面买家'").get().id));
    assert.equal(order.seller_id, withDb(env.dbPath, (db) => db.prepare("SELECT id FROM users WHERE name = '页面卖家'").get().id));
    assert.equal(order.total_cents, 1880);
    assert.equal(order.status, 'pending_payment');
    let ordersPage = await call(base, 'GET', '/orders', { cookie: buyer.cookie });
    assert.equal(ordersPage.status, 200);
    assert.ok(ordersPage.text.includes(order.order_no));
    assert.ok(ordersPage.text.includes('待付款'));
    assert.ok(ordersPage.text.includes(`action="/orders/${order.id}/pay"`));
    assert.ok(ordersPage.text.includes('取消订单'));
    assert.ok(ordersPage.text.includes('站内消息会商'));
    const payForm = await postForm(base, `/orders/${order.id}/pay`, {}, { cookie: buyer.cookie });
    assert.equal(payForm.status, 303, payForm.text);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status), 'paid');
    ordersPage = await call(base, 'GET', '/orders', { cookie: buyer.cookie });
    assert.ok(ordersPage.text.includes('已付款'));
    assert.ok(ordersPage.text.includes('申请退款'));
    assert.ok(ordersPage.text.includes('发起售后'));

    /* 7. 卖家页面确认备货 → 买家确认自提 → 评价 → 双方订单消息 */
    const sellerOrders = await call(base, 'GET', '/orders', { cookie: seller.cookie });
    assert.equal(sellerOrders.status, 200);
    assert.ok(sellerOrders.text.includes(order.order_no));
    assert.ok(sellerOrders.text.includes('确认备货'));
    const deliverForm = await postForm(base, `/orders/${order.id}/actions`, { action: 'start_delivery' }, { cookie: seller.cookie });
    assert.equal(deliverForm.status, 303, deliverForm.text);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status), 'pending_delivery');
    const confirmForm = await postForm(base, `/orders/${order.id}/actions`, { action: 'confirm_receipt' }, { cookie: buyer.cookie });
    assert.equal(confirmForm.status, 303, confirmForm.text);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status), 'completed');
    const reviewForm = await postForm(base, `/orders/${order.id}/reviews`, { rating: '5', comment: '教材很新，自提顺利' }, { cookie: buyer.cookie });
    assert.equal(reviewForm.status, 303, reviewForm.text);
    const review = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM reviews WHERE order_id = ?').get(order.id));
    assert.equal(review.rating, 5);
    assert.equal(review.credit_delta, 5);
    const msgForm = await postForm(base, `/orders/${order.id}/messages`, { body: '周末东门自提可以吗' }, { cookie: buyer.cookie });
    assert.equal(msgForm.status, 303, msgForm.text);
    assert.equal(msgForm.headers.get('location'), '/orders');
    const sellerOrdersAfter = await call(base, 'GET', '/orders', { cookie: seller.cookie });
    assert.ok(sellerOrdersAfter.text.includes('周末东门自提可以吗'), '卖家可在订单内看到消息');
    assert.ok(sellerOrdersAfter.text.includes('教材很新，自提顺利'), '订单评价可见');
    // 站内通知流（切片 src/notice 路由）：卖家收到对端新消息提醒；买家本人最新发言无未读；无关用户不可见该订单通知
    const sellerFeed = await call(base, 'GET', '/api/notifications', { cookie: seller.cookie });
    assert.equal(sellerFeed.status, 200, sellerFeed.text);
    const sellerMsg = sellerFeed.body.items.find((item) => item.type === 'message' && item.orderId === order.id);
    assert.ok(sellerMsg, '卖家应收到该订单的对端消息提醒');
    assert.equal(sellerMsg.unreadCount, 1);
    const buyerFeed = await call(base, 'GET', '/api/notifications', { cookie: buyer.cookie });
    assert.equal(buyerFeed.status, 200);
    assert.equal(buyerFeed.body.items.some((item) => item.type === 'message' && item.orderId === order.id), false);
    assert.equal((await call(base, 'GET', '/api/notifications')).status, 401);
    // 订单隔离：无关用户看不到该订单与消息（页面不显示、API 403）
    const strangerOrders = await call(base, 'GET', '/orders', { cookie: stranger.cookie });
    assert.equal(strangerOrders.status, 200);
    assert.equal(strangerOrders.text.includes(order.order_no), false);
    assert.equal(strangerOrders.text.includes('周末东门自提可以吗'), false);
    const strangerToken = await login(base, '2023203', '页面路人');
    const strangerApi = await call(base, 'GET', `/api/orders/${order.id}/messages`, { token: strangerToken.token });
    assert.equal(strangerApi.status, 403);
    const strangerFeed = await call(base, 'GET', '/api/notifications', { cookie: stranger.cookie });
    assert.equal(strangerFeed.status, 200);
    assert.equal(strangerFeed.body.items.some((item) => item.orderId === order.id), false, '无关用户的通知流不得出现该订单');

    /* 8. 浏览器退出登录：清 Cookie 撤销会话；旧 Cookie 再访问受保护页面被引导登录 */
    const logoutForm = await postForm(base, '/auth/logout', {}, { cookie: buyer.cookie });
    assert.equal(logoutForm.status, 303);
    assert.equal(logoutForm.headers.get('location'), '/profile');
    assert.match(logoutForm.headers.get('set-cookie'), /Max-Age=0/);
    const afterLogout = await call(base, 'GET', '/cart', { cookie: buyer.cookie });
    assert.equal(afterLogout.status, 303);
    assert.equal(afterLogout.headers.get('location'), '/profile?next=/cart');
    assert.equal(fs.existsSync(env.dbPath), true);
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
