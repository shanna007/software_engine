// AC-05（FR-05 / FR-13）：订单六态状态机（待付款/已付款/待交付/已完成/售后中/已取消）、合法迁移、非法迁移 409 与越权 403 审计（真实服务 + 临时 SQLite）。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeTempEnv, startServer, call, login, publishAndApprove, withDb,
} from '../test-support/harness.mjs';

const t = makeTempEnv('campus-w3-orderstate-', { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' });
let srv; let admin; let seller; let buyer; let stranger; let product;
const STATUSES = ['pending_payment', 'paid', 'pending_delivery', 'completed', 'after_sale', 'cancelled'];

const stockOf = () => withDb(t.dbPath, (db) => db.prepare('SELECT stock FROM products WHERE id = ?').get(product.id).stock);
const dbOrder = (id) => withDb(t.dbPath, (db) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
const auditCount = (action, orderNo) => withDb(t.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ? AND order_no = ?').get(action, orderNo).n);
const lastAudit = () => withDb(t.dbPath, (db) => db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 1').get());

async function makeOrder(token = buyer.token) {
  const res = await call(srv.base, 'POST', '/api/orders', { token, body: { items: [{ productId: product.id, quantity: 1 }] } });
  assert.equal(res.status, 201, res.text);
  return res.body.order;
}
const act = (id, token, action, reason) => call(srv.base, 'POST', `/api/orders/${id}/actions`, {
  token, body: { action, ...(reason !== undefined ? { reason } : {}) },
});
const pay = (id, token = buyer.token) => call(srv.base, 'POST', `/api/orders/${id}/pay`, { token });
const view = async (id, token = buyer.token) => (await call(srv.base, 'GET', `/api/orders/${id}`, { token })).body.order;
const expectOk = async (id, token, action, to, reason) => {
  const res = await act(id, token, action, reason);
  assert.equal(res.status, 200, `${action} → ${res.text}`);
  assert.equal(res.body.order.status, to);
  assert.equal((await view(id)).status, to);
  return res.body.order;
};
const expectTransition = async (id, token, action, expected = 'ORDER_INVALID_TRANSITION') => {
  const before = dbOrder(id).status;
  const res = await act(id, token, action);
  assert.equal(res.status, 409, `${action} from ${before} → ${res.text}`);
  assert.equal(res.body.code, expected);
  assert.equal(dbOrder(id).status, before, '非法迁移不得改变订单状态');
};

before(async () => {
  srv = await startServer(t.env);
  admin = await login(srv.base, 'admin', '任意');
  seller = await login(srv.base, '2023051', '状态卖家');
  buyer = await login(srv.base, '2023052', '状态买家');
  stranger = await login(srv.base, '2023053', '旁观学生');
  product = await publishAndApprove(srv.base, seller.token, admin.token, {
    title: '状态机测试教材', description: '六态流转测试', condition: 'good', price: '10.00', campus: '东校区', category: '教材', department: '计算机', stock: 50,
  });
});

after(async () => {
  if (srv) await srv.stop();
  t.cleanup();
});

test('AC-05 六态合法流转：待付款→已付款→待交付→已完成→售后中→已完成（含时间戳与逐次审计）', async () => {
  const order = await makeOrder();
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.statusLabel, '待付款');
  assert.deepEqual(order.actions, ['pay_success', 'cancel']);
  // 待付款状态下只能支付或取消：其余动作均为非法迁移 409
  await expectTransition(order.id, buyer.token, 'start_delivery');
  await expectTransition(order.id, buyer.token, 'confirm_receipt');
  await expectTransition(order.id, buyer.token, 'open_after_sale');
  await expectTransition(order.id, buyer.token, 'close_after_sale');
  // 未付款订单不可退款
  const earlyRefund = await call(srv.base, 'POST', `/api/orders/${order.id}/refunds`, { token: buyer.token, body: { reason: '未付款' } });
  assert.equal(earlyRefund.status, 409);
  assert.equal(earlyRefund.body.code, 'REFUND_NOT_ALLOWED');

  // 支付（沙箱回调同一处理函数）→ paid
  const paid = await pay(order.id);
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.body.order.status, 'paid');
  assert.ok(paid.body.order.paidAt);
  assert.deepEqual(paid.body.order.actions, ['start_delivery', 'open_after_sale']);
  assert.equal(dbOrder(order.id).status, 'paid');
  // 重复支付 / 已付款不可再支付
  const payAgain = await pay(order.id);
  assert.equal(payAgain.status, 409);
  assert.equal(payAgain.body.code, 'ORDER_ALREADY_PAID');
  // 已付款：不允许直接取消/确认收货/关闭售后
  await expectTransition(order.id, buyer.token, 'cancel');
  await expectTransition(order.id, buyer.token, 'confirm_receipt');
  await expectTransition(order.id, buyer.token, 'close_after_sale');
  // 买家不能确认备货（403 并写审计）
  const wrongActor = await act(order.id, buyer.token, 'start_delivery');
  assert.equal(wrongActor.status, 403, wrongActor.text);
  assert.equal(wrongActor.body.code, 'FORBIDDEN');
  assert.equal(wrongActor.body.details.audit, true);
  assert.equal(wrongActor.body.details.permission, 'order:action:start_delivery');
  assert.equal(lastAudit().action, 'authz.forbidden');
  assert.equal(lastAudit().order_no, order.orderNo);

  // 卖家确认备货 → pending_delivery
  const delivering = await expectOk(order.id, seller.token, 'start_delivery', 'pending_delivery', '已备货');
  assert.ok(delivering.deliveryStartedAt);
  assert.deepEqual(delivering.actions, ['confirm_receipt', 'open_after_sale']);
  assert.equal((await pay(order.id)).body.code, 'ORDER_NOT_PAYABLE');
  await expectTransition(order.id, seller.token, 'start_delivery');
  await expectTransition(order.id, buyer.token, 'cancel');

  // 买家确认自提完成 → completed
  const completed = await expectOk(order.id, buyer.token, 'confirm_receipt', 'completed');
  assert.ok(completed.completedAt);
  assert.deepEqual(completed.actions, ['open_after_sale']);
  await expectTransition(order.id, buyer.token, 'confirm_receipt');

  // 买家发起售后 → after_sale
  const afterSale = await expectOk(order.id, buyer.token, 'open_after_sale', 'after_sale', '商品有瑕疵');
  assert.ok(afterSale.afterSaleAt);
  assert.deepEqual(afterSale.actions, ['close_after_sale', 'refund_closed']);
  await expectTransition(order.id, buyer.token, 'open_after_sale');
  await expectTransition(order.id, buyer.token, 'confirm_receipt');

  // 卖家关闭售后 → completed
  const closed = await expectOk(order.id, seller.token, 'close_after_sale', 'completed', '协商一致关闭售后');
  assert.ok(closed.completedAt);
  assert.equal(dbOrder(order.id).status, 'completed');

  // 审计：每次迁移记录前后状态与操作人（买家 buyer / 卖家 seller）
  const audits = withDb(t.dbPath, (db) => db.prepare("SELECT * FROM audit_logs WHERE order_no = ? AND action = 'order.status_changed' ORDER BY id").all(order.orderNo));
  const pairs = audits.map((a) => [JSON.parse(a.before_state).status, JSON.parse(a.after_state).status]);
  assert.deepEqual(pairs, [
    ['paid', 'pending_delivery'], ['pending_delivery', 'completed'],
    ['completed', 'after_sale'], ['after_sale', 'completed'],
  ]);
  assert.equal(audits[0].actor_id, seller.user.id);
  assert.equal(audits[1].actor_id, buyer.user.id);
  assert.equal(auditCount('payment.succeeded', order.orderNo), 1);
  // 六态枚举与 DB CHECK 约束一致（直接写非法状态被 SQLite 拒绝）
  assert.equal(STATUSES.length, 6);
  assert.throws(() => withDb(t.dbPath, (db) => db.prepare("UPDATE orders SET status = 'bogus' WHERE id = ?").run(order.id)), /CHECK constraint failed/i);
  assert.equal(dbOrder(order.id).status, 'completed');
});

test('AC-05 售后退款→已取消（终态）与待付款取消回补库存', async () => {
  // 售后中 → 退款成功 → cancelled（终态）
  const order = await makeOrder();
  assert.equal((await pay(order.id)).status, 200);
  await expectOk(order.id, buyer.token, 'open_after_sale', 'after_sale', '退款');
  const refund = await call(srv.base, 'POST', `/api/orders/${order.id}/refunds`, { token: buyer.token, body: { reason: '不想要了' } });
  assert.equal(refund.status, 200, refund.text);
  assert.equal(refund.body.refund.status, 'succeeded');
  assert.equal(refund.body.refund.amountCents, 1000);
  assert.equal(refund.body.order.status, 'cancelled');
  assert.ok(refund.body.order.cancelledAt);
  assert.equal(dbOrder(order.id).status, 'cancelled');
  // cancelled 为终态：任何动作/支付/退款都被拒绝
  await expectTransition(order.id, buyer.token, 'cancel');
  await expectTransition(order.id, buyer.token, 'open_after_sale');
  await expectTransition(order.id, seller.token, 'start_delivery');
  await expectTransition(order.id, admin.token, 'close_after_sale');
  assert.equal((await pay(order.id)).body.code, 'ORDER_NOT_PAYABLE');
  const again = await call(srv.base, 'POST', `/api/orders/${order.id}/refunds`, { token: buyer.token, body: {} });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'REFUND_NOT_ALLOWED');

  // 待付款 → 取消：同事务回补库存，写 order.cancelled 审计
  const stockBefore = stockOf();
  const order2 = await makeOrder();
  assert.equal(stockOf(), stockBefore - 1);
  const cancelled = await expectOk(order2.id, buyer.token, 'cancel', 'cancelled', '误下单');
  assert.ok(cancelled.cancelledAt);
  assert.equal(stockOf(), stockBefore, '取消待付款订单必须回补库存');
  assert.equal(dbOrder(order2.id).status, 'cancelled');
  assert.equal(auditCount('order.cancelled', order2.orderNo), 1);
  await expectTransition(order2.id, buyer.token, 'cancel');
  assert.equal((await pay(order2.id)).status, 409);

  // 卖家/管理员/旁观者不能取消待付款订单
  const order3 = await makeOrder();
  for (const token of [seller.token, admin.token]) {
    const denied = await act(order3.id, token, 'cancel');
    assert.equal(denied.status, 403, denied.text);
    assert.equal(denied.body.code, 'FORBIDDEN');
  }
  assert.equal(dbOrder(order3.id).status, 'pending_payment');
  assert.equal(stockOf(), stockBefore - 1, '被拒绝的取消不得回补库存');
});

test('AC-05 越权 403+审计、系统专属动作、未知动作 409 与不存在订单 404', async () => {
  const order = await makeOrder();
  const countAudit = () => withDb(t.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n);

  // 非参与者：查看/操作/消息/评价均 403 + 每次恰好 1 条 authz.forbidden 审计（含 order_no）
  const forbiddenCases = [
    ['GET', `/api/orders/${order.id}`, undefined, 'order:participant'],
    ['POST', `/api/orders/${order.id}/actions`, { action: 'cancel' }, 'order:participant'],
    ['GET', `/api/orders/${order.id}/messages`, undefined, 'order:participant'],
    ['POST', `/api/orders/${order.id}/messages`, { body: '偷看' }, 'order:participant'],
    ['GET', `/api/orders/${order.id}/reviews`, undefined, 'order:participant'],
    ['POST', `/api/orders/${order.id}/reviews`, { rating: 5 }, 'order:participant'],
    ['POST', `/api/orders/${order.id}/pay`, undefined, 'order.buyer'],
    ['POST', `/api/orders/${order.id}/refunds`, { reason: 'x' }, 'order.buyer'],
  ];
  for (const [method, pathname, body, permission] of forbiddenCases) {
    const before = countAudit();
    const res = await call(srv.base, method, pathname, { token: stranger.token, body });
    assert.equal(res.status, 403, `${method} ${pathname} → ${res.text}`);
    assert.equal(res.body.code, 'FORBIDDEN');
    assert.equal(res.body.details.audit, true);
    assert.equal(res.body.details.permission, permission);
    assert.equal(countAudit(), before + 1, `每次 403 必须恰好追加 1 条审计：${method} ${pathname}`);
    const row = lastAudit();
    assert.equal(row.action, 'authz.forbidden');
    assert.equal(row.actor_id, stranger.user.id);
    assert.equal(row.object_type, 'endpoint');
    assert.equal(row.object_id, `${method} ${pathname}`);
    assert.equal(row.order_no, order.orderNo);
    assert.equal(JSON.parse(row.after_state).requiredPermission, permission);
  }
  // 管理员也不能访问订单消息（FR-08 订单隔离）
  const adminMsg = await call(srv.base, 'GET', `/api/orders/${order.id}/messages`, { token: admin.token });
  assert.equal(adminMsg.status, 403);
  assert.equal(adminMsg.body.details.permission, 'order:participant');

  // 系统专属动作经 HTTP 一律 403 + 审计，订单状态不变
  for (const [token, action] of [[buyer.token, 'pay_success'], [buyer.token, 'refund_closed'], [admin.token, 'pay_success'], [seller.token, 'refund_closed']]) {
    const before = countAudit();
    const res = await act(order.id, token, action);
    assert.equal(res.status, 403, `${action} → ${res.text}`);
    assert.equal(res.body.code, 'FORBIDDEN');
    assert.equal(res.body.details.permission, `order:action:${action}`);
    assert.equal(countAudit(), before + 1);
    assert.equal(lastAudit().order_no, order.orderNo);
    assert.equal(dbOrder(order.id).status, 'pending_payment');
  }

  // 身份不匹配：卖家取消（买家专属）→ 403；旁观者取消 → 403
  assert.equal((await act(order.id, seller.token, 'cancel')).body.details.permission, 'order:action:cancel');
  assert.equal((await act(order.id, stranger.token, 'cancel')).body.details.permission, 'order:participant');
  // 未知/缺失动作 → 409 ORDER_INVALID_TRANSITION
  await expectTransition(order.id, buyer.token, 'teleport');
  await expectTransition(order.id, buyer.token, undefined);

  // 不存在订单 → 404；未登录 → 401
  const missing = await call(srv.base, 'GET', '/api/orders/ord_does_not_exist', { token: buyer.token });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'ORDER_NOT_FOUND');
  assert.equal((await call(srv.base, 'POST', '/api/orders/ord_does_not_exist/actions', { token: buyer.token, body: { action: 'cancel' } })).status, 404);
  assert.equal((await call(srv.base, 'POST', `/api/orders/${order.id}/actions`, { body: { action: 'cancel' } })).status, 401);
  assert.equal(dbOrder(order.id).status, 'pending_payment');
});
