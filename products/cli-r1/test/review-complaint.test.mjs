// AC-07（FR-09 / FR-10）：交易完成后双向互评、信用分变化、每人每单一次（含并发与重启持久化）；
// 投诉工单创建、超时自动升级到运营管理员、管理员处理与审计（真实 src/web/server.mjs 进程 + 临时 DB_PATH）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeTempEnv, startServer, call, login, publishAndApprove, withDb, sleep,
} from '../test-support/harness.mjs';

const ADMIN_ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' };

const one = (db, sql, ...args) => db.prepare(sql).get(...args);
const all = (db, sql, ...args) => db.prepare(sql).all(...args);
const dbOne = (dbPath, sql, ...args) => withDb(dbPath, (db) => one(db, sql, ...args));

async function waitFor(fn, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() >= deadline) return value;
    await sleep(40);
  }
}

test('AC-07 FR-09 双向评价：完成后可评、信用分增减、每人每单一次（并发/重启后仍生效）', async () => {
  const env = makeTempEnv('campus-w4-review-', ADMIN_ENV);
  let srv = await startServer(env.env);
  const base = srv.base;
  try {
    const admin = await login(base, 'admin', '任意');
    const seller = await login(base, '2024101', '评价卖家');
    const buyer = await login(base, '2024102', '评价买家');
    const stranger = await login(base, '2024103', '评价路人');
    assert.equal(buyer.res.status, 200, buyer.res.text);
    assert.equal(buyer.user.creditScore, 100, '初始信用分 100');

    const product = await publishAndApprove(base, seller.token, admin.token, {
      title: '互评测试教材', description: '完成交易后用于双向评价', condition: 'good',
      price: '12.50', campus: '东校区', category: '教材', department: '计算机', stock: 3,
    });
    const placeOrder = async () => {
      const res = await call(base, 'POST', '/api/orders', {
        token: buyer.token, body: { items: [{ productId: product.id, quantity: 1 }] },
      });
      assert.equal(res.status, 201, res.text);
      return res.body.orders[0].id;
    };
    const payAction = (orderId, token, action) => call(base, 'POST', action ? `/api/orders/${orderId}/actions` : `/api/orders/${orderId}/pay`, {
      token, body: action ? { action } : undefined,
    });

    // 1) 未完成订单不可评价；未登录 401；不存在订单 404
    const pendingOrderId = await placeOrder();
    const early = await call(base, 'POST', `/api/orders/${pendingOrderId}/reviews`, {
      token: buyer.token, body: { rating: 5, comment: '还没完成就评价' },
    });
    assert.equal(early.status, 409, early.text);
    assert.equal(early.body.code, 'REVIEW_NOT_ALLOWED');
    assert.equal((await call(base, 'POST', `/api/orders/${pendingOrderId}/reviews`, { body: { rating: 5 } })).status, 401);
    assert.equal((await call(base, 'POST', '/api/orders/ord_missing/reviews', { token: buyer.token, body: { rating: 5 } })).status, 404);
    assert.equal(dbOne(env.dbPath, 'SELECT COUNT(*) AS n FROM reviews').n, 0);

    // 2) 完成订单：下单 → 买家支付 → 卖家备货 → 买家确认自提 → completed
    const completedOrderId = await placeOrder();
    assert.equal((await payAction(completedOrderId, buyer.token)).status, 200);
    assert.equal((await payAction(completedOrderId, seller.token, 'start_delivery')).status, 200);
    const done = await payAction(completedOrderId, buyer.token, 'confirm_receipt');
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.order.status, 'completed');

    // 3) 非参与者评价 → 403 + 恰好 1 条 authz.forbidden 审计
    const forbidBefore = dbOne(env.dbPath, "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'authz.forbidden'").n;
    const forbidden = await call(base, 'POST', `/api/orders/${completedOrderId}/reviews`, {
      token: stranger.token, body: { rating: 1, comment: '路人差评' },
    });
    assert.equal(forbidden.status, 403, forbidden.text);
    assert.equal(forbidden.body.code, 'FORBIDDEN');
    assert.equal(dbOne(env.dbPath, "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'authz.forbidden'").n, forbidBefore + 1);

    // 4) 买家评价卖家：评分校验、信用分 +5、重复评价 409 且不重复加分
    for (const rating of [0, 6, 2.5, 'abc']) {
      const bad = await call(base, 'POST', `/api/orders/${completedOrderId}/reviews`, {
        token: buyer.token, body: { rating, comment: '非法评分' },
      });
      assert.equal(bad.status, 400, `${rating} -> ${bad.text}`);
      assert.equal(bad.body.code, 'REVIEW_INVALID_RATING');
    }
    const buyerReview = await call(base, 'POST', `/api/orders/${completedOrderId}/reviews`, {
      token: buyer.token, body: { rating: 5, comment: '教材与描述一致，自提顺利' },
    });
    assert.equal(buyerReview.status, 201, buyerReview.text);
    assert.equal(buyerReview.body.review.reviewerRole, 'buyer');
    assert.equal(buyerReview.body.review.reviewerId, buyer.user.id);
    assert.equal(buyerReview.body.review.revieweeId, seller.user.id);
    assert.equal(buyerReview.body.review.rating, 5);
    assert.equal(buyerReview.body.review.creditDelta, 5);
    assert.equal(buyerReview.body.revieweeCreditScore, 105);
    const dup = await call(base, 'POST', `/api/orders/${completedOrderId}/reviews`, {
      token: buyer.token, body: { rating: 5, comment: '重复评价' },
    });
    assert.equal(dup.status, 409, dup.text);
    assert.equal(dup.body.code, 'REVIEW_ALREADY_EXISTS');
    assert.equal(dbOne(env.dbPath, 'SELECT credit_score FROM users WHERE id = ?', seller.user.id).credit_score, 105);
    assert.equal(dbOne(env.dbPath, 'SELECT COUNT(*) AS n FROM reviews WHERE order_id = ? AND reviewer_id = ?', completedOrderId, buyer.user.id).n, 1);
    // 5) 卖家并发评价买家（5 个并发请求）：恰好 1 个 201、4 个 409；买家信用分只扣一次（rating=2 → -2）
    const sellerBurst = await Promise.all(Array.from({ length: 5 }, () => call(base, 'POST', `/api/orders/${completedOrderId}/reviews`, {
      token: seller.token, body: { rating: 2, comment: '买家自提迟到' },
    })));
    const okBurst = sellerBurst.filter((r) => r.status === 201);
    const conflictBurst = sellerBurst.filter((r) => r.status === 409);
    assert.equal(okBurst.length, 1, sellerBurst.map((r) => `${r.status}:${r.text}`).join('\n'));
    assert.equal(conflictBurst.length, 4);
    for (const r of conflictBurst) assert.equal(r.body.code, 'REVIEW_ALREADY_EXISTS');
    assert.equal(okBurst[0].body.review.reviewerRole, 'seller');
    assert.equal(okBurst[0].body.review.creditDelta, -2);
    assert.equal(okBurst[0].body.revieweeCreditScore, 98);
    assert.equal(dbOne(env.dbPath, 'SELECT credit_score FROM users WHERE id = ?', buyer.user.id).credit_score, 98);

    const listed = await call(base, 'GET', `/api/orders/${completedOrderId}/reviews`, { token: buyer.token });
    assert.equal(listed.status, 200, listed.text);
    assert.equal(listed.body.reviews.length, 2);
    assert.deepEqual(listed.body.reviews.map((r) => [r.reviewerRole, r.rating, r.creditDelta]), [['buyer', 5, 5], ['seller', 2, -2]]);
    assert.equal(dbOne(env.dbPath, 'SELECT COUNT(*) AS n FROM reviews').n, 2);

    // 6) 重启后评价、信用分与会话保留，重复评价仍被唯一约束/业务规则拒绝
    await srv.stop();
    srv = await startServer(env.env);
    const base2 = srv.base;
    const afterRestart = await call(base2, 'GET', `/api/orders/${completedOrderId}/reviews`, { token: buyer.token });
    assert.equal(afterRestart.status, 200, afterRestart.text);
    assert.equal(afterRestart.body.reviews.length, 2);
    assert.deepEqual(afterRestart.body.reviews.map((r) => r.comment), ['教材与描述一致，自提顺利', '买家自提迟到']);
    const replay = await call(base2, 'POST', `/api/orders/${completedOrderId}/reviews`, {
      token: buyer.token, body: { rating: 1, comment: '重启后重复评价' },
    });
    assert.equal(replay.status, 409, replay.text);
    assert.equal(replay.body.code, 'REVIEW_ALREADY_EXISTS');
    const me = await call(base2, 'GET', '/api/auth/me', { token: seller.token });
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.user.creditScore, 105);
    assert.equal(dbOne(env.dbPath, 'SELECT credit_score FROM users WHERE id = ?', buyer.user.id).credit_score, 98);
    assert.equal(dbOne(env.dbPath, 'SELECT COUNT(*) AS n FROM reviews').n, 2);
  } finally {
    await srv.stop();
    env.cleanup();
  }
});

test('AC-07 FR-10 投诉工单：买家对商品/卖家发起、超时自动升级运营管理员、处理与审计、重启保留', async () => {
  const env = makeTempEnv('campus-w4-complaint-', {
    ...ADMIN_ENV, COMPLAINT_SLA_HOURS: '1', COMPLAINT_SWEEP_INTERVAL_MS: '100',
  });
  let srv = await startServer(env.env);
  let base = srv.base;
  try {
    const admin = await login(base, 'admin', '任意');
    const seller = await login(base, '2024111', '被投诉卖家');
    const buyer = await login(base, '2024112', '投诉买家');
    const other = await login(base, '2024113', '其他学生');
    const product = await publishAndApprove(base, seller.token, admin.token, {
      title: '投诉测试耳机', description: '用于投诉工单测试', condition: 'good',
      price: '30.00', campus: '东校区', category: '数码', department: '电子', stock: 2,
    });
    const createComplaint = (token, body) => call(base, 'POST', '/api/complaints', { token, body });
    const complaintRow = (id) => withDb(env.dbPath, (db) => one(db, 'SELECT * FROM complaints WHERE id = ?', id));
    const escalationAudits = (id) => withDb(env.dbPath, (db) => all(db, "SELECT * FROM audit_logs WHERE action = 'complaint.escalated' AND object_id = ?", id));
    const overdue = () => new Date(Date.now() - 60_000).toISOString();

    // 1) 未登录 401；对象/原因校验
    assert.equal((await createComplaint(undefined, { targetType: 'product', productId: product.id, reason: 'x' })).status, 401);
    const badTarget = await createComplaint(buyer.token, { targetType: 'order', reason: '非法对象类型' });
    assert.equal(badTarget.status, 400, badTarget.text);
    assert.equal(badTarget.body.code, 'COMPLAINT_INVALID_TARGET');
    const badProduct = await createComplaint(buyer.token, { targetType: 'product', productId: 'prd_missing', reason: '商品不存在' });
    assert.equal(badProduct.status, 400);
    assert.equal(badProduct.body.code, 'COMPLAINT_INVALID_TARGET');
    const emptyReason = await createComplaint(buyer.token, { targetType: 'product', productId: product.id, reason: '   ' });
    assert.equal(emptyReason.status, 400);
    assert.equal(emptyReason.body.code, 'VALIDATION_ERROR');
    assert.equal(withDb(env.dbPath, (db) => one(db, 'SELECT COUNT(*) AS n FROM complaints').n), 0);

    // 2) 买家对商品发起投诉；另一买家对卖家发起投诉
    const before = Date.now();
    const c1Res = await createComplaint(buyer.token, { targetType: 'product', productId: product.id, reason: '收到的耳机与描述不符' });
    assert.equal(c1Res.status, 201, c1Res.text);
    const c1 = c1Res.body.complaint;
    assert.equal(c1.status, 'open');
    assert.equal(c1.targetType, 'product');
    assert.equal(c1.targetProductId, product.id);
    assert.equal(c1.complainantId, buyer.user.id);
    assert.equal(c1.escalatedAt, null);
    const slaMs = Date.parse(c1.slaDueAt) - Date.parse(c1.createdAt);
    assert.ok(Math.abs(slaMs - 3_600_000) < 2000, `SLA 应为 1 小时，实际差 ${slaMs}ms`);
    assert.ok(Date.parse(c1.createdAt) >= before - 1000);
    const c2Res = await createComplaint(other.token, { targetType: 'seller', sellerId: seller.user.id, reason: '卖家沟通态度恶劣' });
    assert.equal(c2Res.status, 201, c2Res.text);
    const c2 = c2Res.body.complaint;
    assert.equal(c2.status, 'open');
    assert.equal(c2.targetSellerId, seller.user.id);
    assert.equal(c2.complainantId, other.user.id);

    // 3) 工单列表按本人隔离；学生无权查看/处理运营工单（403 + 审计）
    const mine = await call(base, 'GET', '/api/complaints', { token: buyer.token });
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.body.complaints.map((c) => c.id), [c1.id]);
    assert.equal((await call(base, 'GET', '/api/complaints', { token: other.token })).body.complaints.length, 1);
    assert.equal((await call(base, 'GET', '/api/complaints', { token: seller.token })).body.complaints.length, 0);
    const forbidBefore = withDb(env.dbPath, (db) => one(db, "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'authz.forbidden'").n);
    assert.equal((await call(base, 'GET', '/api/admin/complaints', { token: buyer.token })).status, 403);
    assert.equal((await call(base, 'POST', `/api/admin/complaints/${c1.id}/resolve`, { token: buyer.token, body: { resolution: '越权处理' } })).status, 403);
    assert.equal(withDb(env.dbPath, (db) => one(db, "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'authz.forbidden'").n), forbidBefore + 2);
    assert.equal(complaintRow(c1.id).status, 'open');

    // 4) 定时扫描自动升级：把 c1 的处理时限改到过去，等待后台 sweeper 自动升级并写审计（只升一次）
    withDb(env.dbPath, (db) => db.prepare('UPDATE complaints SET sla_due_at = ? WHERE id = ?').run(overdue(), c1.id));
    const escalatedRow = await waitFor(() => {
      const row = complaintRow(c1.id);
      return row.status === 'escalated' ? row : null;
    });
    assert.ok(escalatedRow, '超时工单必须自动升级为 escalated');
    assert.ok(escalatedRow.escalated_at, '升级必须记录 escalated_at');
    const adminList = await call(base, 'GET', '/api/admin/complaints', { token: admin.token });
    assert.equal(adminList.status, 200, adminList.text);
    const c1View = adminList.body.complaints.find((c) => c.id === c1.id);
    assert.equal(c1View.status, 'escalated');
    assert.ok(c1View.escalatedAt);
    assert.equal(adminList.body.complaints.find((c) => c.id === c2.id).status, 'open', '未超时工单不得升级');
    await sleep(250);
    const escAudits = escalationAudits(c1.id);
    assert.equal(escAudits.length, 1, '同一工单只能升级并审计一次');
    assert.equal(escAudits[0].actor_role, 'system');
    assert.equal(escAudits[0].reason, 'SLA_TIMEOUT');
    assert.equal(JSON.parse(escAudits[0].after_state).status, 'escalated');

    // 5) 管理员处理：缺处理结果 400；非法目标状态 400；成功后记录处理人/时长/审计；重复处理 409
    const noResolution = await call(base, 'POST', `/api/admin/complaints/${c1.id}/resolve`, { token: admin.token, body: {} });
    assert.equal(noResolution.status, 400, noResolution.text);
    assert.equal(noResolution.body.code, 'COMPLAINT_RESOLUTION_REQUIRED');
    const badStatus = await call(base, 'POST', `/api/admin/complaints/${c1.id}/resolve`, { token: admin.token, body: { resolution: '已处理', status: 'open' } });
    assert.equal(badStatus.status, 400, badStatus.text);
    assert.equal(badStatus.body.code, 'VALIDATION_ERROR');
    assert.equal(complaintRow(c1.id).status, 'escalated');
    const resolved = await call(base, 'POST', `/api/admin/complaints/${c1.id}/resolve`, {
      token: admin.token, body: { resolution: '已核实，全额退款并警告卖家' },
    });
    assert.equal(resolved.status, 200, resolved.text);
    assert.equal(resolved.body.from, 'escalated');
    assert.equal(resolved.body.to, 'resolved');
    assert.equal(resolved.body.complaint.status, 'resolved');
    assert.equal(resolved.body.complaint.handledBy, admin.user.id);
    assert.equal(resolved.body.complaint.resolution, '已核实，全额退款并警告卖家');
    assert.ok(resolved.body.complaint.resolvedAt);
    assert.ok(Number.isInteger(resolved.body.complaint.handlingDurationMs) && resolved.body.complaint.handlingDurationMs >= 0);
    const again = await call(base, 'POST', `/api/admin/complaints/${c1.id}/resolve`, { token: admin.token, body: { resolution: '重复处理' } });
    assert.equal(again.status, 409, again.text);
    assert.equal(again.body.code, 'COMPLAINT_INVALID_TRANSITION');
    const resolvedAudit = withDb(env.dbPath, (db) => one(db, "SELECT * FROM audit_logs WHERE action = 'complaint.resolved' AND object_id = ?", c1.id));
    assert.ok(resolvedAudit);
    assert.equal(resolvedAudit.actor_id, admin.user.id);
    assert.equal(resolvedAudit.actor_role, 'admin');
    assert.equal(JSON.parse(resolvedAudit.after_state).resolution, '已核实，全额退款并警告卖家');
    const missingResolve = await call(base, 'POST', '/api/admin/complaints/cmp_missing/resolve', { token: admin.token, body: { resolution: 'x' } });
    assert.equal(missingResolve.status, 404);
    assert.equal(missingResolve.body.code, 'COMPLAINT_NOT_FOUND');

    // 6) 惰性升级：管理员列表/处理前也会扫描超时工单（c2 超时后立即生效）
    withDb(env.dbPath, (db) => db.prepare('UPDATE complaints SET sla_due_at = ? WHERE id = ?').run(overdue(), c2.id));
    const lazyList = await call(base, 'GET', '/api/admin/complaints', { token: admin.token });
    assert.equal(lazyList.status, 200, lazyList.text);
    assert.equal(lazyList.body.complaints.find((c) => c.id === c2.id).status, 'escalated');
    await sleep(250);
    assert.equal(escalationAudits(c2.id).length, 1);
    const buyerView = await call(base, 'GET', '/api/complaints', { token: buyer.token });
    assert.equal(buyerView.body.complaints.find((c) => c.id === c1.id).status, 'resolved');
    assert.equal(buyerView.body.complaints.find((c) => c.id === c1.id).resolution, '已核实，全额退款并警告卖家');

    // 7) 重启后投诉、升级、处理结果、审计与会话全部保留；超时扫描在重启后继续工作
    await srv.stop();
    srv = await startServer(env.env);
    base = srv.base;
    const afterRestart = await call(base, 'GET', '/api/admin/complaints', { token: admin.token });
    assert.equal(afterRestart.status, 200, afterRestart.text);
    const statusAfter = Object.fromEntries(afterRestart.body.complaints.map((c) => [c.id, c.status]));
    assert.deepEqual([statusAfter[c1.id], statusAfter[c2.id]], ['resolved', 'escalated']);
    const c3Res = await createComplaint(buyer.token, { targetType: 'seller', sellerId: seller.user.id, reason: '重启后的新投诉' });
    assert.equal(c3Res.status, 201, c3Res.text);
    withDb(env.dbPath, (db) => db.prepare('UPDATE complaints SET sla_due_at = ? WHERE id = ?').run(overdue(), c3Res.body.complaint.id));
    const c3Escalated = await waitFor(() => {
      const row = complaintRow(c3Res.body.complaint.id);
      return row.status === 'escalated' ? row : null;
    });
    assert.ok(c3Escalated, '重启后定时扫描必须继续自动升级超时工单');
    assert.equal(escalationAudits(c3Res.body.complaint.id).length, 1);
    assert.equal(withDb(env.dbPath, (db) => one(db, 'SELECT COUNT(*) AS n FROM complaints').n), 3);
    assert.equal(withDb(env.dbPath, (db) => one(db, "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'complaint.created'").n), 3);
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
