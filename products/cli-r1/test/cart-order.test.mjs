// AC-04（FR-04 / NFR-03 / NFR-07）：购物车持久化、SQLite 事务原子预占库存、超卖/库存不足明确拒绝、按卖家拆单与整单回滚（真实服务 + 临时 SQLite）。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeTempEnv, startServer, call, login, publishAndApprove, withDb,
} from '../test-support/harness.mjs';

const t = makeTempEnv('campus-w3-cartorder-', { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' });
let srv; let admin; let seller1; let seller2; let p1; let p2; let p3; let p4; let p5;

const count = (table, where = '', ...args) => withDb(t.dbPath, (db) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ''}`).get(...args).n);
const stockOf = (id) => withDb(t.dbPath, (db) => db.prepare('SELECT stock FROM products WHERE id = ?').get(id).stock);
const stockSnap = () => ({ p1: stockOf(p1.id), p2: stockOf(p2.id), p3: stockOf(p3.id) });
const orderCounts = () => ({ orders: count('orders'), items: count('order_items'), payments: count('payments') });
const addToCart = (token, productId, quantity) => call(srv.base, 'POST', '/api/cart/items', { token, body: { productId, quantity } });
const placeOrder = (token, body = {}) => call(srv.base, 'POST', '/api/orders', { token, body });

before(async () => {
  srv = await startServer(t.env);
  admin = await login(srv.base, 'admin', '任意');
  seller1 = await login(srv.base, '2023031', '卖家一号');
  seller2 = await login(srv.base, '2023032', '卖家二号');
  const mk = (title, price, stock, extra = {}) => publishAndApprove(srv.base, seller1.token, admin.token, {
    title, description: '交易测试商品', condition: 'good', price, campus: '东校区', category: '教材', department: '计算机', stock, ...extra,
  });
  p1 = await mk('库存五件教材', '10.00', 5);
  p2 = await mk('库存两件耳机', '20.00', 2);
  p3 = await publishAndApprove(srv.base, seller2.token, admin.token, {
    title: '卖家二号的台灯', description: '自提台灯', condition: 'like_new', price: '5.50', campus: '西校区', category: '生活', department: '电子', stock: 3,
  });
  p4 = (await call(srv.base, 'POST', '/api/products', { token: seller1.token, body: { title: '待审核不可购买', description: '尚未审核', condition: 'good', price: '3.00', campus: '东校区', stock: 2 } })).body.product;
  p5 = await mk('已下架不可购买', '4.00', 2);
  assert.equal((await call(srv.base, 'POST', `/api/admin/products/${p5.id}/delist`, { token: admin.token, body: { reason: '违规下架' } })).status, 200);
});

after(async () => {
  if (srv) await srv.stop();
  t.cleanup();
});

test('AC-04 购物车 SQLite 持久化：绝对数量 upsert、校验、删除/清空与未登录 401', async () => {
  const buyer = await login(srv.base, '2023041', '购物车买家');
  assert.equal((await call(srv.base, 'GET', '/api/cart')).status, 401);
  assert.equal((await addToCart(undefined, p1.id, 1)).status, 401);

  let res = await addToCart(buyer.token, p1.id, 2);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.items[0].productId, p1.id);
  assert.equal(res.body.items[0].quantity, 2);
  assert.equal(res.body.items[0].priceCents, 1000);
  assert.equal(res.body.items[0].subtotalCents, 2000);
  assert.equal(res.body.items[0].sellerName, '卖家一号');
  assert.equal(res.body.items[0].campus, '东校区');
  assert.equal(res.body.items[0].available, true);
  assert.equal(res.body.totalCents, 2000);
  assert.equal(res.body.count, 2);
  // 绝对数量 upsert：3 覆盖而不是累加（2+3=5）
  res = await addToCart(buyer.token, p1.id, 3);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.items[0].quantity, 3);
  assert.equal(res.body.totalCents, 3000);
  // 修改已存在购物车项数量（POST /api/cart/items/:productId，切片 src/cart 路由）；不存在 → 404 CART_ITEM_NOT_FOUND
  const patched = await call(srv.base, 'POST', `/api/cart/items/${p1.id}`, { token: buyer.token, body: { quantity: 4 } });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.body.items.find((item) => item.productId === p1.id).quantity, 4);
  assert.equal(patched.body.totalCents, 4000);
  const missingUpdate = await call(srv.base, 'POST', `/api/cart/items/${p2.id}`, { token: buyer.token, body: { quantity: 1 } });
  assert.equal(missingUpdate.status, 404);
  assert.equal(missingUpdate.body.code, 'CART_ITEM_NOT_FOUND');
  res = await addToCart(buyer.token, p1.id, 3);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.items[0].quantity, 3);
  res = await addToCart(buyer.token, p3.id, 1);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.items.length, 2);
  assert.equal(res.body.totalCents, 3550);
  assert.equal(res.body.count, 4);
  // 持久化在 SQLite cart_items 表（独立连接可读）
  const rows = withDb(t.dbPath, (db) => db.prepare('SELECT product_id, quantity FROM cart_items WHERE user_id = ? ORDER BY product_id').all(buyer.user.id));
  assert.deepEqual(rows.map((r) => [r.product_id, r.quantity]).sort(), [[p1.id, 3], [p3.id, 1]].sort());
  const got = await call(srv.base, 'GET', '/api/cart', { token: buyer.token });
  assert.equal(got.status, 200);
  assert.equal(got.body.totalCents, 3550);
  assert.equal(got.body.items.length, 2);

  // 非法数量 / 未上架 / 不存在 / 超库存 → 明确 4xx，购物车不变
  for (const qty of [0, 1000, 'abc', 1.5, -1]) {
    const bad = await addToCart(buyer.token, p1.id, qty);
    assert.equal(bad.status, 400, `${qty} → ${bad.text}`);
    assert.equal(bad.body.code, 'CART_INVALID_QUANTITY');
  }
  assert.equal((await addToCart(buyer.token, p4.id, 1)).body.code, 'PRODUCT_NOT_AVAILABLE');
  assert.equal((await addToCart(buyer.token, p5.id, 1)).body.code, 'PRODUCT_NOT_AVAILABLE');
  assert.equal((await addToCart(buyer.token, 'prd_not_exist', 1)).status, 404);
  const over = await addToCart(buyer.token, p1.id, 6);
  assert.equal(over.status, 409);
  assert.equal(over.body.code, 'ORDER_INSUFFICIENT_STOCK');
  assert.deepEqual(over.body.details.shortages, [{ productId: p1.id, requested: 6, available: 5 }]);
  assert.equal((await call(srv.base, 'GET', '/api/cart', { token: buyer.token })).body.totalCents, 3550, '失败加购不得改变购物车');
  // 移除单项 / 清空
  const removed = await call(srv.base, 'DELETE', `/api/cart/items/${p3.id}`, { token: buyer.token });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  assert.equal(removed.body.totalCents, 3000);
  assert.equal((await call(srv.base, 'DELETE', `/api/cart/items/${p3.id}`, { token: buyer.token })).body.removed, false);
  const cleared = await call(srv.base, 'DELETE', '/api/cart', { token: buyer.token });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.cleared, 1);
  assert.equal(cleared.body.items.length, 0);
  assert.equal(count('cart_items', 'user_id = ?', buyer.user.id), 0);
});

test('AC-04 购物车下单：按卖家拆单、事务扣减库存、写支付单/审计、清空已下单购物车项', async () => {
  const buyer = await login(srv.base, '2023042', '下单买家');
  const stockBefore = stockSnap();
  const ordersBefore = orderCounts();
  assert.equal((await addToCart(buyer.token, p1.id, 2)).status, 201);
  assert.equal((await addToCart(buyer.token, p3.id, 1)).status, 201);

  const res = await placeOrder(buyer.token, {});
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.orders.length, 2);
  assert.equal(res.body.orderIds.length, 2);
  assert.equal(res.body.order, null);
  assert.equal(res.body.totalCents, 2550);
  const bySeller = new Map(res.body.orders.map((o) => [o.sellerId, o]));
  const order1 = bySeller.get(seller1.user.id);
  const order3 = bySeller.get(seller2.user.id);
  assert.ok(order1 && order3);
  assert.equal(order1.status, 'pending_payment');
  assert.equal(order1.statusLabel, '待付款');
  assert.equal(order1.fulfillment, 'campus_pickup');
  assert.equal(order1.pickupCampus, '东校区');
  assert.equal(order1.itemsTotalCents, 2000);
  assert.equal(order1.totalCents, 2000);
  assert.equal(order1.itemCount, 2);
  assert.equal(order1.items.length, 1);
  assert.deepEqual(
    { productId: order1.items[0].productId, unitPriceCents: order1.items[0].unitPriceCents, quantity: order1.items[0].quantity, subtotalCents: order1.items[0].subtotalCents, title: order1.items[0].title },
    { productId: p1.id, unitPriceCents: 1000, quantity: 2, subtotalCents: 2000, title: '库存五件教材' },
  );
  assert.deepEqual(order1.actions, ['pay_success', 'cancel']);
  assert.match(order1.orderNo, /^O\d{8}[0-9A-F]{12}$/);
  assert.equal(order3.totalCents, 550);
  assert.equal(order3.pickupCampus, '西校区');

  // 库存、订单、明细、支付单、购物车、审计全部在同一事务的 SQLite 结果中可见
  assert.equal(stockOf(p1.id), stockBefore.p1 - 2);
  assert.equal(stockOf(p3.id), stockBefore.p3 - 1);
  assert.equal(stockOf(p2.id), stockBefore.p2);
  assert.equal(orderCounts().orders, ordersBefore.orders + 2);
  assert.equal(orderCounts().payments, ordersBefore.payments + 2);
  for (const order of [order1, order3]) {
    const pay = withDb(t.dbPath, (db) => db.prepare('SELECT * FROM payments WHERE order_id = ?').get(order.id));
    assert.equal(pay.status, 'pending');
    assert.equal(pay.amount_cents, order.totalCents);
    assert.ok(pay.callback_token && pay.callback_token.length >= 8);
    assert.equal(pay.order_no, order.orderNo);
    const audits = withDb(t.dbPath, (db) => db.prepare("SELECT * FROM audit_logs WHERE action = 'order.created' AND order_no = ?").all(order.orderNo));
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actor_id, buyer.user.id);
    assert.equal(JSON.parse(audits[0].after_state).totalCents, order.totalCents);
  }
  const tokens = withDb(t.dbPath, (db) => db.prepare('SELECT callback_token FROM payments WHERE order_id IN (?, ?)').all(order1.id, order3.id).map((r) => r.callback_token));
  assert.equal(new Set(tokens).size, 2, '每个支付单的回调令牌必须唯一');
  assert.equal((await call(srv.base, 'GET', '/api/cart', { token: buyer.token })).body.items.length, 0, '已下单购物车项应被清空');
  const createdLogs = srv.records().filter((r) => r.event === 'order.created' && r.requestId && [order1.id, order3.id].includes(r.orderId));
  assert.equal(createdLogs.length, 2, '每单一条 order.created 结构化日志');

  // 显式 items 下单：不清空未下单的其他购物车项；返回唯一 order
  assert.equal((await addToCart(buyer.token, p3.id, 1)).status, 201);
  const p1Before = stockOf(p1.id);
  const single = await placeOrder(buyer.token, { items: [{ productId: p1.id, quantity: 1 }] });
  assert.equal(single.status, 201, single.text);
  assert.equal(single.body.orders.length, 1);
  assert.ok(single.body.order && single.body.order.id === single.body.orders[0].id);
  assert.equal(single.body.order.totalCents, 1000);
  assert.equal(stockOf(p1.id), p1Before - 1);
  const cartAfter = await call(srv.base, 'GET', '/api/cart', { token: buyer.token });
  assert.equal(cartAfter.body.items.length, 1);
  assert.equal(cartAfter.body.items[0].productId, p3.id, '未下单的购物车项必须保留');

  // 非法履约方式 / 空 items / 空购物车
  const beforeInvalid = { stock: stockSnap(), counts: orderCounts() };
  const badFulfill = await placeOrder(buyer.token, { items: [{ productId: p1.id, quantity: 1 }], fulfillment: 'home_delivery' });
  assert.equal(badFulfill.status, 400);
  assert.equal(badFulfill.body.code, 'ORDER_FULFILLMENT_UNSUPPORTED');
  const emptyItems = await placeOrder(buyer.token, { items: [] });
  assert.equal(emptyItems.status, 400);
  assert.equal(emptyItems.body.code, 'ORDER_EMPTY');
  const emptyCartUser = await login(srv.base, '2023043', '空车买家');
  const emptyCart = await placeOrder(emptyCartUser.token, {});
  assert.equal(emptyCart.status, 400);
  assert.equal(emptyCart.body.code, 'CART_EMPTY');
  assert.deepEqual(stockSnap(), beforeInvalid.stock);
  assert.deepEqual(orderCounts(), beforeInvalid.counts);

  // 取消待付款订单 → 同事务回补库存
  const p1BeforeCancel = stockOf(p1.id);
  const placed = await placeOrder(emptyCartUser.token, { items: [{ productId: p1.id, quantity: 1 }] });
  assert.equal(placed.status, 201, placed.text);
  assert.equal(stockOf(p1.id), p1BeforeCancel - 1);
  const cancelled = await call(srv.base, 'POST', `/api/orders/${placed.body.order.id}/actions`, { token: emptyCartUser.token, body: { action: 'cancel', reason: '不想要了' } });
  assert.equal(cancelled.status, 200, cancelled.text);
  assert.equal(cancelled.body.order.status, 'cancelled');
  assert.equal(stockOf(p1.id), p1BeforeCancel, '取消订单必须回补库存');
  assert.equal(count('audit_logs', "action = 'order.cancelled' AND order_no = ?", placed.body.order.orderNo), 1);
});

test('AC-04 库存不足明确拒绝（不改量不改价）、多商品整单回滚、下单以 DB 当前价为准', async () => {
  const buyerA = await login(srv.base, '2023044', '库存买家A');
  const buyerB = await login(srv.base, '2023045', '库存买家B');
  assert.equal(stockOf(p2.id), 2);
  // A 加购 2 件（恰好等于当前库存），随后 B 买走 1 件
  const added = await addToCart(buyerA.token, p2.id, 2);
  assert.equal(added.status, 201);
  assert.equal(added.body.items[0].subtotalCents, 4000);
  const bOrder = await placeOrder(buyerB.token, { items: [{ productId: p2.id, quantity: 1 }] });
  assert.equal(bOrder.status, 201, bOrder.text);
  assert.equal(stockOf(p2.id), 1);

  // A 提交订单 → 409 库存不足（明确拒绝，不静默改成 1 件，也不改价）
  const beforeA = orderCounts();
  const rejected = await placeOrder(buyerA.token, {});
  assert.equal(rejected.status, 409, rejected.text);
  assert.equal(rejected.body.code, 'ORDER_INSUFFICIENT_STOCK');
  assert.deepEqual(rejected.body.details.shortages, [{ productId: p2.id, requested: 2, available: 1 }]);
  assert.equal(stockOf(p2.id), 1, '被拒绝的下单不得扣减库存');
  assert.deepEqual(orderCounts(), beforeA, '被拒绝的下单不得留下订单/明细/支付单');
  const cartStill = await call(srv.base, 'GET', '/api/cart', { token: buyerA.token });
  assert.equal(cartStill.body.items.length, 1);
  assert.equal(cartStill.body.items[0].quantity, 2, '库存不足时不得静默减少购物车数量');
  assert.equal(cartStill.body.items[0].priceCents, 2000, '库存不足时不得静默改价');
  const explicitRejected = await placeOrder(buyerA.token, { items: [{ productId: p2.id, quantity: 2 }] });
  assert.equal(explicitRejected.status, 409);
  assert.equal(explicitRejected.body.code, 'ORDER_INSUFFICIENT_STOCK');
  // A 主动改为 1 件后下单成功（按 DB 当前价 2000 分计价）
  assert.equal((await addToCart(buyerA.token, p2.id, 1)).status, 201);
  const okA = await placeOrder(buyerA.token, {});
  assert.equal(okA.status, 201, okA.text);
  assert.equal(okA.body.totalCents, 2000);
  assert.equal(stockOf(p2.id), 0);

  // 下单以 SQLite 当前价格为准：直接改库价格后，购物车与下单金额都读 DB 最新值
  const buyerC = await login(srv.base, '2023046', '改价买家');
  assert.equal((await addToCart(buyerC.token, p1.id, 1)).status, 201);
  withDb(t.dbPath, (db) => db.prepare('UPDATE products SET price_cents = 1250 WHERE id = ?').run(p1.id));
  const cartView = await call(srv.base, 'GET', '/api/cart', { token: buyerC.token });
  assert.equal(cartView.body.items[0].priceCents, 1250);
  assert.equal(cartView.body.totalCents, 1250);
  const p1StockBefore = stockOf(p1.id);
  const priced = await placeOrder(buyerC.token, {});
  assert.equal(priced.status, 201, priced.text);
  assert.equal(priced.body.totalCents, 1250);
  assert.equal(priced.body.order.totalCents, 1250);
  assert.equal(priced.body.order.items[0].unitPriceCents, 1250);
  assert.equal(stockOf(p1.id), p1StockBefore - 1);
  const dbOrder = withDb(t.dbPath, (db) => db.prepare('SELECT total_cents, items_total_cents FROM orders WHERE id = ?').get(priced.body.order.id));
  assert.deepEqual({ ...dbOrder }, { total_cents: 1250, items_total_cents: 1250 });

  // 多商品订单含库存不足项 → 整单回滚（另一商品库存不变、无订单/明细/支付残留）
  const buyerD = await login(srv.base, '2023047', '整单回滚买家');
  const stockBefore = stockSnap();
  const countsBefore = orderCounts();
  assert.ok(stockBefore.p1 >= 1, '需要 p1 至少 1 件库存');
  for (const items of [
    [{ productId: p1.id, quantity: 1 }, { productId: p2.id, quantity: 1 }],
    [{ productId: p2.id, quantity: 1 }, { productId: p1.id, quantity: 1 }],
  ]) {
    const rollback = await placeOrder(buyerD.token, { items });
    assert.equal(rollback.status, 409, rollback.text);
    assert.equal(rollback.body.code, 'ORDER_INSUFFICIENT_STOCK');
    assert.ok(rollback.body.details.shortages.some((s) => s.productId === p2.id && s.available === 0));
    assert.deepEqual(stockSnap(), stockBefore, '整单失败时其他商品库存不得变化');
    assert.deepEqual(orderCounts(), countsBefore, '整单失败时不得残留订单/明细/支付单');
  }
});
