// AC-10（NFR-02）：所有金额以整数分存储与计算，禁止浮点参与金额运算（真实服务 + 临时 SQLite + 独立连接核对）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { makeTempEnv, startServer, call, login, publishAndApprove, withDb } from '../test-support/harness.mjs';
import {
  MAX_AMOUNT_CENTS, addCents, applyRateBps, mulCents, parseYuanToCents, quoteRefund, subCents,
} from '../src/shared/money.mjs';

const ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员', PAYMENT_WEBHOOK_SECRET: 'money-integer-test-secret' };
const SECRET = ENV.PAYMENT_WEBHOOK_SECRET;
const sign = (raw) => `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;
const isMoneyError = (expected) => (error) => {
  assert.equal(error?.code, expected, `期望 ${expected}，实际 ${error?.code}: ${error?.message}`);
  return true;
};

function assertCentsFieldsInteger(value, label = 'root') {
  if (Array.isArray(value)) { value.forEach((item, i) => assertCentsFieldsInteger(item, `${label}[${i}]`)); return; }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (key.endsWith('Cents')) {
      assert.ok(Number.isSafeInteger(item), `${label}.${key} 必须为安全整数分，实际 ${JSON.stringify(item)}`);
    } else if (item && typeof item === 'object') {
      assertCentsFieldsInteger(item, `${label}.${key}`);
    }
  }
}

function centsColumns(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const columns = [];
  for (const table of tables) {
    for (const col of db.prepare(`PRAGMA table_info("${table}")`).all()) {
      if (String(col.name).endsWith('_cents')) columns.push({ table, column: col.name, type: String(col.type).toUpperCase() });
    }
  }
  return columns;
}

test('NFR-02 金额工具纯函数：十进制字符串解析、整数分运算、拒绝浮点与溢出', () => {
  assert.equal(parseYuanToCents('19.90'), 1990);
  assert.equal(parseYuanToCents('￥19.9'), 1990);
  assert.equal(parseYuanToCents('0.01'), 1);
  assert.equal(parseYuanToCents('999999999.99'), MAX_AMOUNT_CENTS);
  assert.equal(addCents(parseYuanToCents('0.10'), parseYuanToCents('0.20')), 30);
  assert.equal(subCents(1990, 199), 1791);
  assert.equal(mulCents(1990, 3), 5970);
  assert.equal(applyRateBps(5970, 9000), 5373);
  assert.deepEqual(
    { ...quoteRefund({ orderAmountCents: 5970, shipped: true }) },
    { orderAmountCents: 5970, shipped: true, rateBps: 9000, feeCents: 597, alreadyRefundedCents: 0, refundableCents: 5373 },
  );
  assert.deepEqual(
    { ...quoteRefund({ orderAmountCents: 5970, shipped: false }) },
    { orderAmountCents: 5970, shipped: false, rateBps: 10000, feeCents: 0, alreadyRefundedCents: 0, refundableCents: 5970 },
  );
  // 浮点乘积/和产生的十进制字面量（0.1+0.2、0.29*100）与非法格式一律拒绝，绝不做浮点 × 100
  for (const bad of ['19.999', '-1', '1e3', '1,000', 'abc', '', '0.001', 0.1 + 0.2, 0.29 * 100, NaN, Infinity, null, undefined]) {
    assert.throws(() => parseYuanToCents(bad), isMoneyError('MONEY_INVALID_AMOUNT'), `parseYuanToCents(${String(bad)})`);
  }
  // 金额运算拒绝浮点分、负数与非整数数量
  assert.throws(() => addCents(19.9), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => addCents(-1), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => addCents(10, '20'), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => subCents(100, 150), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => subCents(10.5, 1), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => mulCents(100, 1.5), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => mulCents(10.5, 2), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => applyRateBps(100.5, 9000), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => applyRateBps(100, 9000.5), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => quoteRefund({ orderAmountCents: 19.9 }), isMoneyError('MONEY_INVALID_AMOUNT'));
  assert.throws(() => quoteRefund({ orderAmountCents: 100, alreadyRefundedCents: -1 }), isMoneyError('MONEY_INVALID_AMOUNT'));
  // 溢出由 BigInt 检测后抛 MONEY_OVERFLOW，不产生不精确浮点结果
  assert.throws(() => addCents(MAX_AMOUNT_CENTS, 1), isMoneyError('MONEY_OVERFLOW'));
  assert.throws(() => mulCents(MAX_AMOUNT_CENTS, 2), isMoneyError('MONEY_OVERFLOW'));
});

test('AC-10 整数分贯穿商品/下单/支付回调/退款全链路与 SQLite 列约束', async () => {
  const env = makeTempEnv('campus-w6-money-', ENV);
  let srv = await startServer(env.env);
  try {
    const admin = await login(srv.base, 'admin', '运营管理员');
    const seller = await login(srv.base, '2023601', '金额卖家');
    const buyer = await login(srv.base, '2023602', '金额买家');
    for (const who of [admin, seller, buyer]) assert.equal(who.res.status, 200, who.res.text);

    // 1) 发布 price:'19.90' → 201 priceCents=1990（整数分），DB 中为 INTEGER
    const created = await call(srv.base, 'POST', '/api/products', {
      token: seller.token,
      body: { title: '整数分教材', description: '金额口径测试', condition: 'good', price: '19.90', campus: '东校区', category: '教材', department: '计算机', stock: 10 },
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.product.priceCents, 1990);
    assertCentsFieldsInteger(created.body, 'publish');
    const productId = created.body.product.id;
    const dbProduct = withDb(env.dbPath, (db) => ({ ...db.prepare('SELECT price_cents, typeof(price_cents) AS t FROM products WHERE id = ?').get(productId) }));
    assert.deepEqual([dbProduct.price_cents, dbProduct.t], [1990, 'integer']);

    // 2) 非法价格一律 400 MONEY_INVALID_AMOUNT，且不新增商品行
    const beforeCount = withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n);
    const badPrices = [
      { price: '19.999' }, { price: '-1' }, { price: 'abc' }, { price: '1e3' }, { price: '1,000' },
      { priceCents: 19.9 }, { priceCents: -5 }, { priceCents: '1990' }, { price: 0.1 + 0.2 },
    ];
    for (const [index, priceFields] of badPrices.entries()) {
      const res = await call(srv.base, 'POST', '/api/products', {
        token: seller.token,
        body: { title: `非法金额商品${index}`, description: '非法价格', condition: 'good', campus: '东校区', ...priceFields },
      });
      assert.equal(res.status, 400, `价格 ${JSON.stringify(priceFields)} 应被拒绝: ${res.text}`);
      assert.equal(res.body.code, 'MONEY_INVALID_AMOUNT', res.text);
    }
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n), beforeCount, '非法价格不得写入商品行');

    // 3) 审核通过后下单数量 3 → totalCents=5970=1990×3，API 与 DB 均为整数分
    const approved = await call(srv.base, 'POST', `/api/admin/products/${productId}/approve`, { token: admin.token, body: { reason: '审核通过' } });
    assert.equal(approved.status, 200, approved.text);
    const order1Res = await call(srv.base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId, quantity: 3 }] } });
    assert.equal(order1Res.status, 201, order1Res.text);
    const order1 = order1Res.body.order ?? order1Res.body.orders[0];
    assert.deepEqual([order1.totalCents, order1.itemsTotalCents, order1.items[0].unitPriceCents, order1.items[0].quantity, order1.items[0].subtotalCents], [5970, 5970, 1990, 3, 5970]);
    assertCentsFieldsInteger(order1Res.body, 'order1');
    const order1Db = withDb(env.dbPath, (db) => ({
      order: { ...db.prepare('SELECT items_total_cents, total_cents, typeof(items_total_cents) AS ti, typeof(total_cents) AS tt FROM orders WHERE id = ?').get(order1.id) },
      items: db.prepare('SELECT unit_price_cents, quantity, subtotal_cents, typeof(unit_price_cents) AS tu, typeof(subtotal_cents) AS ts FROM order_items WHERE order_id = ?').all(order1.id).map((r) => ({ ...r })),
      payment: { ...db.prepare('SELECT amount_cents, status, typeof(amount_cents) AS ta FROM payments WHERE order_id = ?').get(order1.id) },
    }));
    assert.deepEqual([order1Db.order.items_total_cents, order1Db.order.total_cents, order1Db.order.ti, order1Db.order.tt], [5970, 5970, 'integer', 'integer']);
    assert.equal(order1Db.items.length, 1);
    assert.deepEqual([order1Db.items[0].unit_price_cents, order1Db.items[0].quantity, order1Db.items[0].subtotal_cents], [1990, 3, 5970]);
    assert.deepEqual([order1Db.items[0].tu, order1Db.items[0].ts], ['integer', 'integer']);
    assert.equal(order1Db.items[0].subtotal_cents, order1Db.items[0].unit_price_cents * order1Db.items[0].quantity);
    assert.equal(order1Db.order.total_cents, order1Db.order.items_total_cents);
    assert.deepEqual([order1Db.payment.amount_cents, order1Db.payment.ta, order1Db.payment.status], [5970, 'integer', 'pending']);

    // 4) 沙箱支付成功：payment.amountCents=5970（整数分），DB payments 为 succeeded / integer
    const paid1 = await call(srv.base, 'POST', `/api/orders/${order1.id}/pay`, { token: buyer.token });
    assert.equal(paid1.status, 200, paid1.text);
    assert.deepEqual([paid1.body.order.status, paid1.body.payment.status, paid1.body.payment.amountCents], ['paid', 'succeeded', 5970]);
    assertCentsFieldsInteger(paid1.body, 'paid1');
    const pay1Db = withDb(env.dbPath, (db) => ({ ...db.prepare('SELECT amount_cents, status, typeof(amount_cents) AS t FROM payments WHERE order_id = ?').get(order1.id) }));
    assert.deepEqual([pay1Db.amount_cents, pay1Db.status, pay1Db.t], [5970, 'succeeded', 'integer']);

    // 5) 签名回调 amountCents=5970：第二笔订单入账并落库整数分
    const order2Res = await call(srv.base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId, quantity: 3 }] } });
    assert.equal(order2Res.status, 201, order2Res.text);
    const order2 = order2Res.body.order ?? order2Res.body.orders[0];
    const pay2Row = withDb(env.dbPath, (db) => ({ ...db.prepare('SELECT callback_token, amount_cents FROM payments WHERE order_id = ?').get(order2.id) }));
    const raw = JSON.stringify({ callbackToken: pay2Row.callback_token, orderNo: order2.orderNo, amountCents: 5970, providerTransactionId: 'sbx_tx_money_0001', status: 'succeeded' });
    const cb = await call(srv.base, 'POST', '/api/payments/callback', {
      raw, headers: { 'content-type': 'application/json', 'x-payment-signature': sign(raw), 'x-payment-token': pay2Row.callback_token },
    });
    assert.equal(cb.status, 200, cb.text);
    assert.deepEqual([cb.body.result, cb.body.duplicate, cb.body.amountCents, cb.body.status], ['applied', false, 5970, 'paid']);
    assertCentsFieldsInteger(cb.body, 'callback');
    const pay2Db = withDb(env.dbPath, (db) => ({
      payment: { ...db.prepare('SELECT amount_cents, status, typeof(amount_cents) AS t FROM payments WHERE order_id = ?').get(order2.id) },
      callback: { ...db.prepare('SELECT amount_cents, result, typeof(amount_cents) AS t FROM payment_callbacks WHERE callback_token = ?').get(pay2Row.callback_token) },
    }));
    assert.deepEqual([pay2Db.payment.amount_cents, pay2Db.payment.status, pay2Db.payment.t], [5970, 'succeeded', 'integer']);
    assert.deepEqual([pay2Db.callback.amount_cents, pay2Db.callback.result, pay2Db.callback.t], [5970, 'applied', 'integer']);

    // 6) 已付款未发货退款：全额 5970、手续费 0
    const refund1 = await call(srv.base, 'POST', `/api/orders/${order1.id}/refunds`, { token: buyer.token, body: { reason: '不想要了' } });
    assert.equal(refund1.status, 200, refund1.text);
    assert.deepEqual(
      [refund1.body.refund.amountCents, refund1.body.refund.feeCents, refund1.body.refund.orderAmountCents, refund1.body.refund.shipped, refund1.body.order.status],
      [5970, 0, 5970, false, 'cancelled'],
    );
    assertCentsFieldsInteger(refund1.body, 'refund1');

    // 7) 已发货退款：90% = floor(5970×9000/10000) = 5373，手续费 597，合计 5970（全程整数分）
    const delivered = await call(srv.base, 'POST', `/api/orders/${order2.id}/actions`, { token: seller.token, body: { action: 'start_delivery' } });
    assert.equal(delivered.status, 200, delivered.text);
    const refund2 = await call(srv.base, 'POST', `/api/orders/${order2.id}/refunds`, { token: buyer.token, body: { reason: '已发货退款' } });
    assert.equal(refund2.status, 200, refund2.text);
    assert.deepEqual(
      [refund2.body.refund.amountCents, refund2.body.refund.feeCents, refund2.body.refund.orderAmountCents, refund2.body.refund.shipped, refund2.body.order.status],
      [5373, 597, 5970, true, 'cancelled'],
    );
    assert.equal(refund2.body.refund.amountCents + refund2.body.refund.feeCents, 5970);
    assertCentsFieldsInteger(refund2.body, 'refund2');
    const refundsDb = withDb(env.dbPath, (db) => db.prepare('SELECT order_id, amount_cents, fee_cents, order_amount_cents, typeof(amount_cents) AS ta, typeof(fee_cents) AS tf, typeof(order_amount_cents) AS toa FROM refunds WHERE order_id IN (?, ?) ORDER BY amount_cents').all(order1.id, order2.id).map((r) => ({ ...r })));
    assert.equal(refundsDb.length, 2);
    assert.deepEqual(refundsDb.map((r) => [r.order_id, r.amount_cents, r.fee_cents, r.order_amount_cents]), [[order2.id, 5373, 597, 5970], [order1.id, 5970, 0, 5970]]);
    for (const row of refundsDb) assert.deepEqual([row.ta, row.tf, row.toa], ['integer', 'integer', 'integer']);

    // 8) 全库 *_cents 列均声明为 INTEGER，且所有已存金额 typeof 均为 'integer'
    const schema = withDb(env.dbPath, (db) => {
      const cols = centsColumns(db);
      const badValues = cols.map(({ table, column }) => ({
        table, column,
        n: db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${column}" IS NOT NULL AND typeof("${column}") <> 'integer'`).get().n,
      })).filter((row) => row.n > 0);
      return { cols, badValues };
    });
    for (const required of ['products.price_cents', 'orders.total_cents', 'orders.items_total_cents', 'order_items.unit_price_cents', 'order_items.subtotal_cents', 'payments.amount_cents', 'payment_callbacks.amount_cents', 'refunds.amount_cents', 'refunds.fee_cents', 'refunds.order_amount_cents', 'refund_compensations.amount_cents']) {
      const [table, column] = required.split('.');
      assert.ok(schema.cols.some((c) => c.table === table && c.column === column), `缺少金额列 ${required}`);
    }
    assert.ok(schema.cols.length >= 10);
    for (const col of schema.cols) assert.equal(col.type, 'INTEGER', `${col.table}.${col.column} 必须声明为 INTEGER，实际 ${col.type}`);
    assert.deepEqual(schema.badValues, [], `存在非整数金额存储：${JSON.stringify(schema.badValues)}`);

    // 9) DB 层 CHECK 兜底：直接写入浮点分被拒绝（不产生脏行/不改原值）
    assert.throws(() => withDb(env.dbPath, (db) => {
      db.prepare(`INSERT INTO products (id, seller_id, title, description, condition, price_cents, campus, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'good', ?, ?, ?, ?)`).run('prd_float_probe', seller.user.id, '浮点价格', '应被拒绝', 19.9, '东校区', new Date().toISOString(), new Date().toISOString());
    }), /CHECK constraint failed|datatype mismatch/);
    assert.throws(() => withDb(env.dbPath, (db) => db.prepare('UPDATE products SET price_cents = ? WHERE id = ?').run(19.9, productId)), /CHECK constraint failed|datatype mismatch/);
    assert.equal(withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM products WHERE id = 'prd_float_probe'").get().n), 0);
    assert.equal(withDb(env.dbPath, (db) => db.prepare('SELECT price_cents FROM products WHERE id = ?').get(productId).price_cents), 1990);

    // 10) 订单详情 API 的全部 *Cents 字段仍为整数分
    const view1 = await call(srv.base, 'GET', `/api/orders/${order1.id}`, { token: buyer.token });
    assert.equal(view1.status, 200, view1.text);
    assertCentsFieldsInteger(view1.body, 'orderView1');
    assert.equal(view1.body.order.totalCents, 5970);
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
