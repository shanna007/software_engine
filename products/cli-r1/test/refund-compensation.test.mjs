// FR-07（NFR-02 / NFR-03 / NFR-07）：退款按订单金额与已发货状态试算；退款失败进入补偿队列并 error 告警；重启后补偿任务仍可重试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTempEnv, startServer, call, login, publishAndApprove, withDb, sleep } from '../test-support/harness.mjs';

const ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员', PAYMENT_WEBHOOK_SECRET: 'refund-compensation-test-secret' };

async function waitRecords(srv, predicate, expected, label, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const hits = srv.records().filter(predicate);
    if (hits.length >= expected) return hits;
    if (Date.now() > deadline) throw new Error(`等待日志超时(${hits.length}/${expected})：${label}\n${srv.logs().slice(-1500)}`);
    await sleep(25);
  }
}

test('FR-07 退款试算（未发货 100% / 已发货 90%）、失败入补偿队列并告警、重启后管理员重试', async () => {
  const env = makeTempEnv('campus-w5-refund-', ENV);
  let srv = await startServer(env.env);
  try {
    const admin = await login(srv.base, 'admin', '任意');
    const seller = await login(srv.base, '2023521', '退款卖家');
    const buyer = await login(srv.base, '2023522', '退款买家');
    const stranger = await login(srv.base, '2023523', '无关用户');
    const productA = await publishAndApprove(srv.base, seller.token, admin.token, {
      title: '退款教材甲', description: '退款规则测试', condition: 'good', price: '19.90', campus: '东校区', stock: 10,
    });
    const productB = await publishAndApprove(srv.base, seller.token, admin.token, {
      title: '补偿教材乙', description: '失败补偿测试', condition: 'good', price: '8.00', campus: '东校区', stock: 10,
    });
    const mkPaidOrder = async (productId) => {
      const created = await call(srv.base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId, quantity: 1 }] } });
      assert.equal(created.status, 201, created.text);
      const order = created.body.order;
      const paid = await call(srv.base, 'POST', `/api/orders/${order.id}/pay`, { token: buyer.token });
      assert.equal(paid.status, 200, paid.text);
      assert.deepEqual([paid.body.order.status, paid.body.payment.status], ['paid', 'succeeded']);
      return order;
    };
    const refundsOf = (orderId) => withDb(env.dbPath, (db) => db.prepare('SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at, id').all(orderId).map((r) => ({ ...r })));
    const statusOf = (orderId) => withDb(env.dbPath, (db) => db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId).status);
    const auditCount = (where = '1=1', ...args) => withDb(env.dbPath, (db) => db.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE ${where}`).get(...args).n);

    // 1) 待付款订单不可退款：409 REFUND_NOT_ALLOWED，无退款行
    const unpaid = await call(srv.base, 'POST', '/api/orders', { token: buyer.token, body: { items: [{ productId: productA.id, quantity: 1 }] } });
    assert.equal(unpaid.status, 201, unpaid.text);
    const notAllowed = await call(srv.base, 'POST', `/api/orders/${unpaid.body.order.id}/refunds`, { token: buyer.token, body: { reason: '未付款' } });
    assert.deepEqual([notAllowed.status, notAllowed.body.code], [409, 'REFUND_NOT_ALLOWED'], notAllowed.text);
    assert.equal(refundsOf(unpaid.body.order.id).length, 0);
    assert.equal(statusOf(unpaid.body.order.id), 'pending_payment');

    // 2) 已付款未发货：全额退款 1990 分、手续费 0、shipped=false，订单 after_sale → cancelled，写 refund.succeeded 审计
    const orderA = await mkPaidOrder(productA.id);
    const refundA = await call(srv.base, 'POST', `/api/orders/${orderA.id}/refunds`, { token: buyer.token, body: { reason: '不想要了' } });
    assert.equal(refundA.status, 200, refundA.text);
    assert.deepEqual(
      [refundA.body.refund.status, refundA.body.refund.amountCents, refundA.body.refund.orderAmountCents, refundA.body.refund.feeCents, refundA.body.refund.shipped, refundA.body.order.status],
      ['succeeded', 1990, 1990, 0, false, 'cancelled'],
    );
    assert.ok(refundA.body.refund.completedAt);
    const rowsA = refundsOf(orderA.id);
    assert.equal(rowsA.length, 1);
    assert.deepEqual([rowsA[0].status, rowsA[0].amount_cents, rowsA[0].fee_cents, rowsA[0].shipped, rowsA[0].order_amount_cents], ['succeeded', 1990, 0, 0, 1990]);
    assert.equal(auditCount("action = 'refund.succeeded' AND order_no = ?", orderA.orderNo), 1);
    assert.equal(statusOf(orderA.id), 'cancelled');
    // 已退款（终态 cancelled）再次申请 → 409 REFUND_NOT_ALLOWED，不新增退款行/退款成功审计
    const againA = await call(srv.base, 'POST', `/api/orders/${orderA.id}/refunds`, { token: buyer.token, body: {} });
    assert.deepEqual([againA.status, againA.body.code], [409, 'REFUND_NOT_ALLOWED'], againA.text);
    assert.equal(refundsOf(orderA.id).length, 1);
    assert.equal(auditCount("action = 'refund.succeeded' AND order_no = ?", orderA.orderNo), 1);

    // 3) 已发货（卖家 start_delivery → pending_delivery）：可退 90% = 1791 分，履约手续费 199 分，合计 1990 分
    const orderB = await mkPaidOrder(productA.id);
    const shipped = await call(srv.base, 'POST', `/api/orders/${orderB.id}/actions`, { token: seller.token, body: { action: 'start_delivery' } });
    assert.equal(shipped.status, 200, shipped.text);
    assert.equal(shipped.body.order.status, 'pending_delivery');
    const refundB = await call(srv.base, 'POST', `/api/orders/${orderB.id}/refunds`, { token: buyer.token, body: { reason: '已发货退款' } });
    assert.equal(refundB.status, 200, refundB.text);
    assert.deepEqual(
      [refundB.body.refund.status, refundB.body.refund.shipped, refundB.body.refund.amountCents, refundB.body.refund.feeCents, refundB.body.refund.orderAmountCents, refundB.body.order.status],
      ['succeeded', true, 1791, 199, 1990, 'cancelled'],
    );
    assert.equal(refundB.body.refund.amountCents + refundB.body.refund.feeCents, 1990);
    const rowsB = refundsOf(orderB.id);
    assert.equal(rowsB.length, 1);
    assert.deepEqual([rowsB[0].amount_cents, rowsB[0].fee_cents, rowsB[0].shipped, rowsB[0].status], [1791, 199, 1, 'succeeded']);

    // 4) 退款通道失败：202 → refunds(compensating) + refund_compensations(queued)，订单保持 after_sale，写 refund.failed 审计
    const orderC = await mkPaidOrder(productB.id);
    const auditsBefore = auditCount();
    const failed = await call(srv.base, 'POST', `/api/orders/${orderC.id}/refunds`, { token: buyer.token, body: { reason: '沙箱失败', simulateFailure: true } });
    assert.equal(failed.status, 202, failed.text);
    assert.deepEqual(
      [failed.body.refund.status, failed.body.refund.amountCents, failed.body.refund.feeCents, failed.body.refund.shipped, failed.body.refund.failureReason],
      ['compensating', 800, 0, false, 'REFUND_PROVIDER_FAILED'],
    );
    assert.deepEqual(
      [failed.body.compensation.status, failed.body.compensation.amountCents, failed.body.compensation.attempts, failed.body.compensation.lastError, failed.body.order.status],
      ['queued', 800, 0, 'REFUND_PROVIDER_FAILED', 'after_sale'],
    );
    const compId = failed.body.compensation.id;
    const refundCId = failed.body.refund.id;
    assert.equal(statusOf(orderC.id), 'after_sale');
    assert.equal(auditCount(), auditsBefore + 2, 'open_after_sale(order.status_changed) + refund.failed 各 1 条审计');
    const failedAudit = withDb(env.dbPath, (db) => db.prepare("SELECT * FROM audit_logs WHERE action = 'refund.failed' AND order_no = ?").get(orderC.orderNo));
    assert.ok(failedAudit);
    assert.deepEqual([JSON.parse(failedAudit.after_state).compensationId, failedAudit.reason], [compId, 'REFUND_PROVIDER_FAILED']);
    const compRow = withDb(env.dbPath, (db) => db.prepare('SELECT * FROM refund_compensations WHERE id = ?').get(compId));
    assert.deepEqual([compRow.status, compRow.amount_cents, compRow.refund_id, compRow.order_id, compRow.attempts, compRow.last_error], ['queued', 800, refundCId, orderC.id, 0, 'REFUND_PROVIDER_FAILED']);

    // 处理中退款未结清时再次申请 → 409 REFUND_ALREADY_EXISTS；非买家/学生越权 → 403；未登录 → 401
    const dupRefund = await call(srv.base, 'POST', `/api/orders/${orderC.id}/refunds`, { token: buyer.token, body: { reason: '重复申请' } });
    assert.deepEqual([dupRefund.status, dupRefund.body.code], [409, 'REFUND_ALREADY_EXISTS'], dupRefund.text);
    assert.equal(refundsOf(orderC.id).length, 1);
    const forbiddenBefore = auditCount("action = 'authz.forbidden'");
    const sellerRefund = await call(srv.base, 'POST', `/api/orders/${orderC.id}/refunds`, { token: seller.token, body: {} });
    assert.deepEqual([sellerRefund.status, sellerRefund.body.code, sellerRefund.body.details.audit], [403, 'FORBIDDEN', true], sellerRefund.text);
    const studentList = await call(srv.base, 'GET', '/api/admin/compensations', { token: buyer.token });
    assert.deepEqual([studentList.status, studentList.body.code, studentList.body.details.audit], [403, 'FORBIDDEN', true], studentList.text);
    const studentRetry = await call(srv.base, 'POST', `/api/admin/compensations/${compId}/retry`, { token: buyer.token });
    assert.deepEqual([studentRetry.status, studentRetry.body.code], [403, 'FORBIDDEN'], studentRetry.text);
    assert.equal(auditCount("action = 'authz.forbidden'"), forbiddenBefore + 3, '每次 403 恰好 1 条审计');
    const anonList = await call(srv.base, 'GET', '/api/admin/compensations');
    assert.equal(anonList.status, 401);
    const anonRefund = await call(srv.base, 'POST', `/api/orders/${orderC.id}/refunds`, { body: {} });
    assert.equal(anonRefund.status, 401);
    const strangerRefund = await call(srv.base, 'POST', `/api/orders/${orderA.id}/refunds`, { token: stranger.token, body: {} });
    assert.equal(strangerRefund.status, 403);

    // 5) 告警日志：refund.failed / refund.compensation.enqueued 必须为 error 级别并携带补偿任务与原因
    const failedLogs = await waitRecords(srv, (r) => r.event === 'refund.failed' && r.orderNo === orderC.orderNo, 1, 'refund.failed 告警');
    assert.equal(failedLogs[0].level, 'error');
    assert.deepEqual([failedLogs[0].refundId, failedLogs[0].compensationId, failedLogs[0].amountCents, failedLogs[0].reason], [refundCId, compId, 800, 'REFUND_PROVIDER_FAILED']);
    const enqLogs = await waitRecords(srv, (r) => r.event === 'refund.compensation.enqueued' && r.orderNo === orderC.orderNo, 1, 'refund.compensation.enqueued 告警');
    assert.equal(enqLogs[0].level, 'error');
    assert.deepEqual([enqLogs[0].refundId, enqLogs[0].compensationId], [refundCId, compId]);
    await waitRecords(srv, (r) => r.event === 'refund.succeeded' && r.orderNo === orderB.orderNo, 1, 'refund.succeeded 日志');
    await sleep(120);
    const recs = srv.records();
    const reqB = recs.find((r) => r.event === 'refund.requested' && r.orderNo === orderB.orderNo);
    assert.deepEqual([reqB.level, reqB.refundableCents, reqB.shipped, reqB.feeCents], ['info', 1791, true, 199]);
    const sucB = recs.find((r) => r.event === 'refund.succeeded' && r.orderNo === orderB.orderNo);
    assert.deepEqual([sucB.from, sucB.to, sucB.amountCents, sucB.refundId], ['after_sale', 'cancelled', 1791, refundB.body.refund.id]);
    // 失败路径同样输出 refund.requested(info) → refund.failed(error) → enqueued(error)，且无 refund.succeeded
    assert.equal(recs.filter((r) => r.event === 'refund.succeeded' && r.orderNo === orderC.orderNo).length, 0);
    assert.equal(recs.filter((r) => r.event === 'refund.requested' && r.orderNo === orderC.orderNo).length, 1);
    assert.equal(recs.filter((r) => r.event === 'refund.failed').every((r) => r.level === 'error'), true);

    // 6) 重启（同一 DB_PATH）：补偿队列/退款状态保留；管理员重试 → resolved/compensated/cancelled；再次重试 409
    await srv.stop();
    srv = await startServer(env.env);
    assert.equal(statusOf(orderC.id), 'after_sale');
    const runningRows = refundsOf(orderC.id);
    assert.deepEqual([runningRows.length, runningRows[0].status, runningRows[0].amount_cents], [1, 'compensating', 800]);
    const queued = await call(srv.base, 'GET', '/api/admin/compensations?status=queued', { token: admin.token });
    assert.equal(queued.status, 200, queued.text);
    const queuedItem = queued.body.compensations.find((c) => c.id === compId);
    assert.ok(queuedItem, '重启后 queued 补偿任务必须仍在队列中');
    assert.deepEqual([queuedItem.status, queuedItem.amountCents, queuedItem.refundId, queuedItem.orderNo], ['queued', 800, refundCId, orderC.orderNo]);
    const retried = await call(srv.base, 'POST', `/api/admin/compensations/${compId}/retry`, { token: admin.token });
    assert.equal(retried.status, 200, retried.text);
    assert.deepEqual([retried.body.compensation.status, retried.body.compensation.attempts, retried.body.refund.status, retried.body.order.status], ['resolved', 1, 'compensated', 'cancelled']);
    assert.ok(retried.body.compensation.resolvedAt && retried.body.refund.completedAt);
    const afterRetry = withDb(env.dbPath, (db) => ({
      comp: { ...db.prepare('SELECT * FROM refund_compensations WHERE id = ?').get(compId) },
      refund: { ...db.prepare('SELECT * FROM refunds WHERE id = ?').get(refundCId) },
      succeededAudits: db.prepare("SELECT * FROM audit_logs WHERE order_no = ? AND action = 'refund.succeeded'").all(orderC.orderNo).map((r) => ({ ...r })),
    }));
    assert.deepEqual([afterRetry.comp.status, afterRetry.comp.attempts, afterRetry.comp.last_error, afterRetry.refund.status, afterRetry.refund.amount_cents, afterRetry.refund.fee_cents], ['resolved', 1, null, 'compensated', 800, 0]);
    assert.ok(afterRetry.comp.resolved_at && afterRetry.refund.completed_at);
    assert.equal(afterRetry.succeededAudits.length, 1);
    assert.deepEqual([afterRetry.succeededAudits[0].actor_role, JSON.parse(afterRetry.succeededAudits[0].after_state).compensated], ['admin', true]);
    const compLogs = await waitRecords(srv, (r) => r.event === 'refund.compensated' && r.orderNo === orderC.orderNo, 1, 'refund.compensated 日志');
    assert.deepEqual([compLogs[0].level, compLogs[0].refundId, compLogs[0].compensationId, compLogs[0].amountCents], ['info', refundCId, compId, 800]);
    // 重复重试 → 409 COMPENSATION_NOT_RETRYABLE，状态/审计/attempts 不回退；不存在的补偿 → 404
    const retryAgain = await call(srv.base, 'POST', `/api/admin/compensations/${compId}/retry`, { token: admin.token });
    assert.deepEqual([retryAgain.status, retryAgain.body.code], [409, 'COMPENSATION_NOT_RETRYABLE'], retryAgain.text);
    assert.deepEqual([statusOf(orderC.id), refundsOf(orderC.id)[0].status, withDb(env.dbPath, (db) => db.prepare('SELECT attempts FROM refund_compensations WHERE id = ?').get(compId).attempts)], ['cancelled', 'compensated', 1]);
    assert.equal(auditCount("action = 'refund.succeeded' AND order_no = ?", orderC.orderNo), 1);
    const missingComp = await call(srv.base, 'POST', '/api/admin/compensations/cmp_not_exists/retry', { token: admin.token });
    assert.deepEqual([missingComp.status, missingComp.body.code], [404, 'COMPENSATION_NOT_FOUND'], missingComp.text);

    // 7) SQLite 部分唯一索引兜底：同一订单并发/重复插入两笔进行中退款被数据库拒绝（回滚后无残留）
    assert.throws(() => withDb(env.dbPath, (db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const ins = db.prepare(`INSERT INTO refunds (id, order_id, order_no, requested_by, amount_cents, order_amount_cents, shipped, fee_cents, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, 100, 100, 0, 0, 'pending', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
        ins.run('rfd_guard_1', orderC.id, orderC.orderNo, buyer.user.id);
        ins.run('rfd_guard_2', orderC.id, orderC.orderNo, buyer.user.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }), /UNIQUE constraint failed/);
    assert.equal(withDb(env.dbPath, (db) => db.prepare("SELECT COUNT(*) AS n FROM refunds WHERE id LIKE 'rfd_guard_%'").get().n), 0);
  } finally {
    await srv.stop();
    env.cleanup();
  }
});
