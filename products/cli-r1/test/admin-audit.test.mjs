// AC-08（FR-11 / FR-12）：商品审核/下架（原因+操作人审计、越权 403+审计、审计只追加）与运营看板/CSV 报表（SQLite 聚合、投诉处理、补偿）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeTempEnv, startServer, call, login, publishAndApprove, withDb,
} from '../test-support/harness.mjs';

const ADMIN_ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' };

test('AC-08 商品审核/下架：原因必填、操作人/前后状态审计、越权 403+审计、审计只追加', async () => {
  const env = makeTempEnv('campus-w3-admin-', ADMIN_ENV);
  const srv = await startServer(env.env);
  try {
    const admin = await login(srv.base, 'admin', '任意');
    const seller = await login(srv.base, '2023061', '审核卖家');
    const student = await login(srv.base, '2023062', '普通学生');
    const publish = async (title, price) => {
      const res = await call(srv.base, 'POST', '/api/products', { token: seller.token, body: { title, description: '审核测试商品', condition: 'good', price, campus: '东校区', category: '教材', department: '计算机', stock: 3 } });
      assert.equal(res.status, 201, res.text);
      return res.body.product;
    };
    const p1 = await publish('审核商品一', '10.00');
    const p2 = await publish('审核商品二', '20.50');
    const p4 = await publish('审核商品四', '3.00');
    const auditRows = (where, ...args) => withDb(env.dbPath, (db) => db.prepare(`SELECT * FROM audit_logs WHERE ${where} ORDER BY id`).all(...args));
    const auditCount = () => withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n);
    const productRow = (id) => withDb(env.dbPath, (db) => db.prepare('SELECT * FROM products WHERE id = ?').get(id));

    // 卖家发布即写 product.submitted 审计（每条含操作人、对象、状态）
    const submitted = auditRows("action = 'product.submitted'");
    assert.equal(submitted.length, 3);
    assert.equal(submitted[0].actor_id, seller.user.id);
    assert.equal(submitted[0].actor_role, 'student');
    assert.equal(submitted[0].object_type, 'product');
    assert.equal(submitted[0].object_id, p1.id);
    assert.equal(JSON.parse(submitted[0].after_state).status, 'pending_review');

    // 学生访问运营审核接口 → 403 FORBIDDEN + details.audit + 每次恰好 1 条 authz.forbidden 审计，商品状态不变
    for (const [action, permission] of [['approve', 'product:review'], ['reject', 'product:review'], ['delist', 'product:delist']]) {
      const before = auditCount();
      const res = await call(srv.base, 'POST', `/api/admin/products/${p1.id}/${action}`, { token: student.token, body: { reason: '越权尝试' } });
      assert.equal(res.status, 403, res.text);
      assert.equal(res.body.code, 'FORBIDDEN');
      assert.equal(res.body.details.audit, true);
      assert.equal(res.body.details.permission, permission);
      assert.equal(auditCount(), before + 1);
      const row = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 1').get());
      assert.equal(row.action, 'authz.forbidden');
      assert.equal(row.actor_id, student.user.id);
      assert.equal(row.object_type, 'endpoint');
      assert.equal(row.object_id, `POST /api/admin/products/${p1.id}/${action}`);
      assert.equal(JSON.parse(row.after_state).requiredPermission, permission);
    }
    assert.equal(productRow(p1.id).status, 'pending_review');
    const anonBefore = auditCount();
    const anon = await call(srv.base, 'POST', `/api/admin/products/${p1.id}/approve`, { body: {} });
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'AUTH_SESSION_REQUIRED');
    assert.equal(auditCount(), anonBefore, '未登录 401 不写 403 审计');

    // 管理员审核：approve（可带原因）；reject/delist 缺原因 → 400 ADMIN_REASON_REQUIRED
    const approved1 = await call(srv.base, 'POST', `/api/admin/products/${p1.id}/approve`, { token: admin.token, body: { reason: '资料齐全' } });
    assert.equal(approved1.status, 200, approved1.text);
    assert.equal(approved1.body.product.status, 'on_sale');
    assert.ok(approved1.body.product.publishedAt);
    assert.equal((await call(srv.base, 'POST', `/api/admin/products/${p2.id}/approve`, { token: admin.token, body: {} })).status, 200);
    const noReasonReject = await call(srv.base, 'POST', `/api/admin/products/${p4.id}/reject`, { token: admin.token, body: {} });
    assert.equal(noReasonReject.status, 400, noReasonReject.text);
    assert.equal(noReasonReject.body.code, 'ADMIN_REASON_REQUIRED');
    assert.equal(productRow(p4.id).status, 'pending_review');
    const rejected = await call(srv.base, 'POST', `/api/admin/products/${p4.id}/reject`, { token: admin.token, body: { reason: '图片与描述不符' } });
    assert.equal(rejected.status, 200, rejected.text);
    assert.equal(rejected.body.product.status, 'rejected');
    assert.equal(productRow(p4.id).review_reason, '图片与描述不符');
    assert.equal(productRow(p4.id).reviewed_by, admin.user.id);
    // 非法状态迁移与不存在商品
    const approveAgain = await call(srv.base, 'POST', `/api/admin/products/${p4.id}/approve`, { token: admin.token });
    assert.equal(approveAgain.status, 409);
    assert.equal(approveAgain.body.code, 'PRODUCT_INVALID_STATUS');
    const missing = await call(srv.base, 'POST', '/api/admin/products/prd_missing/approve', { token: admin.token });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'PRODUCT_NOT_FOUND');
    // delist：缺原因 400；带原因成功下架，商品从公开搜索消失
    const noReasonDelist = await call(srv.base, 'POST', `/api/admin/products/${p1.id}/delist`, { token: admin.token, body: { reason: '  ' } });
    assert.equal(noReasonDelist.status, 400);
    assert.equal(noReasonDelist.body.code, 'ADMIN_REASON_REQUIRED');
    assert.equal(productRow(p1.id).status, 'on_sale');
    const delisted = await call(srv.base, 'POST', `/api/admin/products/${p1.id}/delist`, { token: admin.token, body: { reason: '违规描述' } });
    assert.equal(delisted.status, 200, delisted.text);
    assert.equal(delisted.body.product.status, 'delisted');
    assert.equal((await call(srv.base, 'POST', `/api/admin/products/${p1.id}/delist`, { token: admin.token, body: { reason: '重复' } })).status, 409);
    const publicList = await call(srv.base, 'GET', '/api/products');
    assert.deepEqual(publicList.body.items.map((p) => p.id), [p2.id], '仅 on_sale 商品对公众可见');

    // 审计内容：操作人、动作、对象、前后状态、原因
    const approvedAudit = auditRows("action = 'product.approved' AND object_id = ?", p1.id)[0];
    assert.equal(approvedAudit.actor_id, admin.user.id);
    assert.equal(approvedAudit.actor_role, 'admin');
    assert.equal(approvedAudit.object_type, 'product');
    assert.equal(approvedAudit.reason, '资料齐全');
    assert.deepEqual(JSON.parse(approvedAudit.before_state), { status: 'pending_review' });
    assert.equal(JSON.parse(approvedAudit.after_state).status, 'on_sale');
    const rejectedAudit = auditRows("action = 'product.rejected' AND object_id = ?", p4.id)[0];
    assert.equal(rejectedAudit.reason, '图片与描述不符');
    assert.deepEqual(JSON.parse(rejectedAudit.before_state), { status: 'pending_review' });
    assert.equal(JSON.parse(rejectedAudit.after_state).status, 'rejected');
    const delistedAudit = auditRows("action = 'product.delisted' AND object_id = ?", p1.id)[0];
    assert.equal(delistedAudit.reason, '违规描述');
    assert.deepEqual(JSON.parse(delistedAudit.before_state), { status: 'on_sale' });
    assert.equal(JSON.parse(delistedAudit.after_state).status, 'delisted');

    // 审计查询：action 过滤、倒序、limit；学生 403
    const byAction = await call(srv.base, 'GET', '/api/admin/audit-logs?action=product.delisted', { token: admin.token });
    assert.equal(byAction.status, 200, byAction.text);
    assert.ok(byAction.body.logs.length >= 1);
    for (const log of byAction.body.logs) {
      assert.equal(log.action, 'product.delisted');
      assert.equal(log.orderNo, null);
    }
    const latest = await call(srv.base, 'GET', '/api/admin/audit-logs?limit=3', { token: admin.token });
    assert.equal(latest.body.logs.length, 3);
    for (let i = 1; i < latest.body.logs.length; i += 1) assert.ok(latest.body.logs[i - 1].createdAt >= latest.body.logs[i].createdAt);
    assert.equal((await call(srv.base, 'GET', '/api/admin/audit-logs', { token: student.token })).status, 403);
    // 审计只追加：独立连接 UPDATE / DELETE 均被触发器拒绝
    assert.throws(() => withDb(env.dbPath, (db) => db.prepare('UPDATE audit_logs SET reason = ? WHERE id = ?').run('篡改', approvedAudit.id)), /append-only|ABORT/i);
    assert.throws(() => withDb(env.dbPath, (db) => db.prepare('DELETE FROM audit_logs WHERE id = ?').run(approvedAudit.id)), /append-only|ABORT/i);
    assert.equal(auditRows('id = ?', approvedAudit.id)[0].reason, '资料齐全');
    // 商品状态 CHECK 约束兜底
    assert.throws(() => withDb(env.dbPath, (db) => db.prepare("UPDATE products SET status = 'bogus' WHERE id = ?").run(p2.id)), /CHECK constraint failed/i);
  } finally {
    await srv.stop();
    env.cleanup();
  }
});

test('AC-08 运营看板/报表导出/投诉处理/补偿：指标全部来自 SQLite 聚合', async () => {
  const env = makeTempEnv('campus-w3-admin2-', ADMIN_ENV);
  const srv = await startServer(env.env);
  try {
    const admin = await login(srv.base, 'admin', '任意');
    const seller = await login(srv.base, '2023071', '看板卖家');
    const buyerA = await login(srv.base, '2023072', '看板买家A');
    const buyerB = await login(srv.base, '2023073', '看板买家B');
    const student = await login(srv.base, '2023074', '普通学生');
    const q1 = await publishAndApprove(srv.base, seller.token, admin.token, { title: '看板商品A', description: '看板', condition: 'good', price: '20.50', campus: '东校区', stock: 5 });
    const q2 = await publishAndApprove(srv.base, seller.token, admin.token, { title: '看板商品B', description: '看板', condition: 'good', price: '7.50', campus: '东校区', stock: 4 });
    const q3 = await publishAndApprove(srv.base, seller.token, admin.token, { title: '看板商品C', description: '看板', condition: 'good', price: '3.00', campus: '东校区', stock: 3 });
    const order = async (token, productId, quantity = 1) => {
      const res = await call(srv.base, 'POST', '/api/orders', { token, body: { items: [{ productId, quantity }] } });
      assert.equal(res.status, 201, res.text);
      return res.body.order;
    };
    const pay = async (o, token) => {
      const res = await call(srv.base, 'POST', `/api/orders/${o.id}/pay`, { token });
      assert.equal(res.status, 200, res.text);
      return res.body.order;
    };
    const act = async (o, token, action) => {
      const res = await call(srv.base, 'POST', `/api/orders/${o.id}/actions`, { token, body: { action } });
      assert.equal(res.status, 200, res.text);
      return res.body.order;
    };

    // 订单：A 买 2 件 q1 并支付（4100）；B 买 1 件 q2 并支付（750）；A 买 q3 后取消（不计入）；
    // B 买 1 件 q1（2050）支付→备货→确认收货（completed，仍计入）
    const o1 = await order(buyerA.token, q1.id, 2); await pay(o1, buyerA.token);
    const o2 = await order(buyerB.token, q2.id, 1); await pay(o2, buyerB.token);
    const o3 = await order(buyerA.token, q3.id, 1); await act(o3, buyerA.token, 'cancel');
    const o4 = await order(buyerB.token, q1.id, 1); await pay(o4, buyerB.token);
    await act(o4, seller.token, 'start_delivery');
    const o4Done = await act(o4, buyerB.token, 'confirm_receipt');
    assert.equal(o4Done.status, 'completed');

    // 投诉：buyerA 投诉卖家 → 管理员处理；buyerB 的投诉因缺少处理结果被拒绝
    const c1 = await call(srv.base, 'POST', '/api/complaints', { token: buyerA.token, body: { targetType: 'seller', sellerId: seller.user.id, reason: '沟通不顺畅' } });
    assert.equal(c1.status, 201, c1.text);
    assert.equal(c1.body.complaint.status, 'open');
    assert.ok(c1.body.complaint.slaDueAt);
    assert.equal((await call(srv.base, 'GET', '/api/complaints', { token: buyerA.token })).body.complaints.length, 1);
    assert.equal((await call(srv.base, 'GET', '/api/complaints', { token: buyerB.token })).body.complaints.length, 0);
    const c2 = await call(srv.base, 'POST', '/api/complaints', { token: buyerB.token, body: { targetType: 'product', productId: q2.id, reason: '描述不一致' } });
    assert.equal(c2.status, 201, c2.text);
    const noResolution = await call(srv.base, 'POST', `/api/admin/complaints/${c2.body.complaint.id}/resolve`, { token: admin.token, body: {} });
    assert.equal(noResolution.status, 400);
    assert.equal(noResolution.body.code, 'COMPLAINT_RESOLUTION_REQUIRED');
    const resolved = await call(srv.base, 'POST', `/api/admin/complaints/${c1.body.complaint.id}/resolve`, { token: admin.token, body: { resolution: '已协调解决' } });
    assert.equal(resolved.status, 200, resolved.text);
    assert.equal(resolved.body.complaint.status, 'resolved');
    assert.equal(resolved.body.complaint.handledBy, admin.user.id);
    assert.ok(resolved.body.complaint.resolvedAt);
    assert.ok(Number.isInteger(resolved.body.complaint.handlingDurationMs) && resolved.body.complaint.handlingDurationMs >= 0);
    const complaints = await call(srv.base, 'GET', '/api/admin/complaints', { token: admin.token });
    assert.equal(complaints.status, 200);
    assert.equal(complaints.body.complaints.length, 2);
    assert.equal((await call(srv.base, 'GET', '/api/admin/complaints?status=resolved', { token: admin.token })).body.complaints.length, 1);

    // 独立 SQLite 聚合核对看板口径
    const today = new Date().toISOString().slice(0, 10);
    const sql = (db) => ({
      orderCount: db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total_cents), 0) AS gmv FROM orders WHERE paid_at IS NOT NULL AND status IN ('paid','pending_delivery','completed','after_sale') AND substr(paid_at, 1, 10) = ?").get(today),
      activeUsers: db.prepare("SELECT COUNT(*) AS n FROM (SELECT buyer_id AS uid FROM orders WHERE substr(created_at, 1, 10) = ? UNION SELECT seller_id AS uid FROM orders WHERE substr(created_at, 1, 10) = ?)").get(today, today).n,
      resolved: db.prepare("SELECT COUNT(*) AS n, AVG(handling_duration_ms) AS avgMs FROM complaints WHERE resolved_at IS NOT NULL AND substr(resolved_at, 1, 10) = ?").get(today),
    });
    const expected = withDb(env.dbPath, sql);
    assert.equal(expected.orderCount.n, 3);
    assert.equal(expected.orderCount.gmv, 6900);
    assert.equal(expected.activeUsers, 3);
    assert.equal(expected.resolved.n, 1);
    const expectedAvg = Math.round(Number(expected.resolved.avgMs));

    const dash = await call(srv.base, 'GET', `/api/admin/dashboard?from=${today}&to=${today}`, { token: admin.token });
    assert.equal(dash.status, 200, dash.text);
    assert.deepEqual(dash.body.range, { from: today, to: today });
    assert.equal(dash.body.days.length, 1);
    assert.deepEqual(dash.body.days[0], {
      date: today, orderCount: 3, activeUsers: 3, gmvCents: 6900, avgComplaintHandlingMs: expectedAvg, resolvedComplaints: 1,
    });
    assert.deepEqual(dash.body.totals, {
      orderCount: 3, gmvCents: 6900, avgComplaintHandlingMs: expectedAvg, resolvedComplaints: 1, peakActiveUsers: 3,
    });
    // 默认最近 30 天；空区间全 0；非法范围 400
    const def = await call(srv.base, 'GET', '/api/admin/dashboard', { token: admin.token });
    assert.equal(def.status, 200);
    assert.equal(def.body.days.length, 30);
    assert.equal(def.body.days.at(-1).date, today);
    assert.equal(def.body.days.at(-1).gmvCents, 6900);
    const empty = await call(srv.base, 'GET', '/api/admin/dashboard?from=2020-01-01&to=2020-01-02', { token: admin.token });
    assert.equal(empty.status, 200);
    assert.equal(empty.body.days.length, 2);
    assert.deepEqual(empty.body.days.map((d) => [d.orderCount, d.gmvCents, d.avgComplaintHandlingMs]), [[0, 0, null], [0, 0, null]]);
    assert.deepEqual(empty.body.totals, { orderCount: 0, gmvCents: 0, avgComplaintHandlingMs: null, resolvedComplaints: 0, peakActiveUsers: 0 });
    for (const query of ['from=2026-02-02&to=2026-01-01', 'from=2026-13-40&to=2026-12-31', 'from=2024-01-01&to=2026-12-31']) {
      const bad = await call(srv.base, 'GET', `/api/admin/dashboard?${query}`, { token: admin.token });
      assert.equal(bad.status, 400, `${query} → ${bad.text}`);
      assert.equal(bad.body.code, 'VALIDATION_ERROR');
    }

    // CSV 导出：表头固定、数值与看板一致、写 report.exported 审计
    const csv = await call(srv.base, 'GET', `/api/admin/reports/daily.csv?from=${today}&to=${today}`, { token: admin.token });
    assert.equal(csv.status, 200, csv.text);
    assert.match(csv.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    const lines = csv.text.trimEnd().split('\n');
    assert.equal(lines[0], 'date,orderCount,activeUsers,gmvCents,gmvYuan,resolvedComplaints,avgComplaintHandlingMs');
    assert.equal(lines[1], `${today},3,3,6900,69.00,1,${expectedAvg}`);
    assert.ok(csv.text.endsWith('\n'));
    const exportAudit = withDb(env.dbPath, (db) => db.prepare("SELECT * FROM audit_logs WHERE action = 'report.exported' ORDER BY id DESC").get());
    assert.equal(exportAudit.actor_id, admin.user.id);
    assert.equal(exportAudit.actor_role, 'admin');
    assert.equal(exportAudit.object_type, 'report');
    assert.equal(exportAudit.object_id, 'daily.csv');
    assert.deepEqual(JSON.parse(exportAudit.after_state), { from: today, to: today, rows: 1, format: 'csv' });
    // 运营接口权限：学生 403 + 审计；未登录 401 不写审计
    const auditCount = () => withDb(env.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n);
    for (const [pathname, permission] of [['/api/admin/dashboard', 'dashboard:read'], ['/api/admin/reports/daily.csv', 'report:export'], ['/api/admin/compensations', 'compensation:manage']]) {
      const before = auditCount();
      const denied = await call(srv.base, 'GET', pathname, { token: student.token });
      assert.equal(denied.status, 403, denied.text);
      assert.equal(denied.body.details.audit, true);
      assert.equal(denied.body.details.permission, permission);
      assert.equal(auditCount(), before + 1);
    }
    const anonBefore = auditCount();
    assert.equal((await call(srv.base, 'GET', '/api/admin/dashboard')).status, 401);
    assert.equal(auditCount(), anonBefore);

    // 沙箱退款失败 → 补偿队列 → 管理员重试（SQLite 写事务）；退款取消后 GMV 实时下降
    const o5 = await order(buyerA.token, q3.id, 1);
    await pay(o5, buyerA.token);
    const failed = await call(srv.base, 'POST', `/api/orders/${o5.id}/refunds`, { token: buyerA.token, body: { reason: '沙箱退款失败测试', simulateFailure: true } });
    assert.equal(failed.status, 202, failed.text);
    assert.equal(failed.body.refund.status, 'compensating');
    assert.equal(failed.body.compensation.status, 'queued');
    assert.equal(failed.body.order.status, 'after_sale');
    const queued = await call(srv.base, 'GET', '/api/admin/compensations', { token: admin.token });
    assert.equal(queued.status, 200);
    assert.ok(queued.body.compensations.some((c) => c.id === failed.body.compensation.id && c.status === 'queued'));
    const retried = await call(srv.base, 'POST', `/api/admin/compensations/${failed.body.compensation.id}/retry`, { token: admin.token });
    assert.equal(retried.status, 200, retried.text);
    assert.equal(retried.body.compensation.status, 'resolved');
    assert.equal(retried.body.refund.status, 'compensated');
    assert.equal(retried.body.order.status, 'cancelled');
    const retryAgain = await call(srv.base, 'POST', `/api/admin/compensations/${failed.body.compensation.id}/retry`, { token: admin.token });
    assert.equal(retryAgain.status, 409);
    assert.equal(retryAgain.body.code, 'COMPENSATION_NOT_RETRYABLE');
    const dashAfter = await call(srv.base, 'GET', `/api/admin/dashboard?from=${today}&to=${today}`, { token: admin.token });
    assert.equal(dashAfter.body.totals.orderCount, 3);
    assert.equal(dashAfter.body.totals.gmvCents, 6900, '退款取消的订单不得计入成交额');
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
