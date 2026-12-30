// P2.T7 FR-08 会话摘要、已读游标（单调/钳制）、通知批量已读与领域服务工厂。
// 真实 HTTP（registerNoticeRoutes + createApp） + 真实 SQLite 文件（临时 DB_PATH）。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bootstrapDatabase } from '../shared/index.mjs';
import { createApp } from '../web/server.mjs';
import registerNoticeRoutes, {
  createNoticeService,
  listOrderMessages,
  listUserNotifications,
  markNotificationRead,
} from './index.mjs';

const ENV = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '0',
  ADMIN_STUDENT_IDS: 'admin001',
  SESSION_SECRET: 'notice-flow-session-secret',
  PII_ENCRYPTION_KEY: 'notice-flow-pii-key',
  PAYMENT_CALLBACK_SECRET: 'notice-flow-pay-secret',
};

async function boot(dbPath) {
  const env = { ...ENV, DB_PATH: dbPath };
  const { db } = bootstrapDatabase({ env });
  const app = createApp({ db, env });
  registerNoticeRoutes(app.router, app.ctx);
  const server = http.createServer(app.handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    db,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
      try { db.close(); } catch { /* already closed */ }
    },
  };
}

async function request(base, method, pathname, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + pathname, { method, redirect: 'manual', headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { res, status: res.status, text, json };
}

async function login(base, studentId, name) {
  const r = await request(base, 'POST', '/api/auth/login', { body: { studentId, name } });
  assert.equal(r.status, 200, r.text);
  return {
    cookie: r.res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '),
    user: r.json.data.user,
  };
}

async function makeOrder(base, seller, buyer, admin, title) {
  const created = await request(base, 'POST', '/api/products', {
    cookie: seller.cookie,
    body: {
      title, description: '会话摘要测试商品', conditionGrade: 'good', priceCents: 1500, stock: 3,
      category: 'textbooks', department: '计算机学院', campus: '主校区',
    },
  });
  assert.equal(created.status, 201, created.text);
  const productId = created.json.data.product.id;
  const approved = await request(base, 'POST', `/api/admin/products/${productId}/approve`, { cookie: admin.cookie, body: {} });
  assert.equal(approved.status, 200, approved.text);
  const ordered = await request(base, 'POST', '/api/orders', {
    cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
  });
  assert.equal(ordered.status, 201, ordered.text);
  return ordered.json.data.order;
}

test('FR-08 会话列表仅含本人订单、游标单调/钳制、通知按订单或全部已读、服务工厂可用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-notice-flow-'));
  const server = await boot(path.join(dir, 'app.db'));
  try {
    const { base, db } = server;
    const seller = await login(base, '2025701', '流程卖家');
    const buyer = await login(base, '2025702', '流程买家');
    const other = await login(base, '2025703', '流程路人');
    const admin = await login(base, 'admin001', '流程运营');
    const order1 = await makeOrder(base, seller, buyer, admin, '会话摘要商品A');
    const order2 = await makeOrder(base, seller, other, admin, '会话摘要商品B');

    const send = (order, actor, body) => request(base, 'POST', `/api/orders/${order.id}/messages`, { cookie: actor.cookie, body: { body } });
    const p1 = await send(order1, buyer, 'm1');
    const p2 = await send(order1, seller, 'm2');
    const p3 = await send(order1, buyer, 'm3');
    const p4 = await send(order2, other, 'o1');
    for (const r of [p1, p2, p3, p4]) assert.equal(r.status, 201, r.text);

    // 买家只看到 order1；最后一条是自己发的 m3，所以未读 0
    const buyerConvs = await request(base, 'GET', '/api/notice/conversations', { cookie: buyer.cookie });
    assert.equal(buyerConvs.status, 200, buyerConvs.text);
    assert.equal(buyerConvs.json.data.total, 1);
    assert.equal(buyerConvs.json.data.items.length, 1);
    const c1 = buyerConvs.json.data.items[0];
    assert.equal(c1.orderId, order1.id);
    assert.equal(c1.orderNo, order1.orderNo);
    assert.equal(c1.role, 'buyer');
    assert.equal(c1.counterpartId, seller.user.id);
    assert.equal(c1.counterpartName, seller.user.name);
    assert.equal(c1.messageCount, 3);
    assert.equal(c1.unreadCount, 0);
    assert.equal(c1.lastMessage.body, 'm3');
    assert.equal(c1.lastMessage.senderId, buyer.user.id);
    assert.equal(c1.lastMessage.id, p3.json.data.message.id);

    // 卖家看到 order2（最新）与 order1，各 1 条未读
    const sellerConvs = await request(base, 'GET', '/api/notice/conversations', { cookie: seller.cookie });
    assert.equal(sellerConvs.json.data.total, 2);
    assert.deepEqual(sellerConvs.json.data.items.map((c) => c.orderId), [order2.id, order1.id]);
    assert.equal(sellerConvs.json.data.items[0].unreadCount, 1);
    assert.equal(sellerConvs.json.data.items[0].role, 'seller');
    assert.equal(sellerConvs.json.data.items[0].counterpartId, other.user.id);
    assert.equal(sellerConvs.json.data.items[1].unreadCount, 1);
    assert.equal(sellerConvs.json.data.unreadConversations, 2);

    const otherConvs = await request(base, 'GET', '/api/notice/conversations', { cookie: other.cookie });
    assert.deepEqual(otherConvs.json.data.items.map((c) => c.orderId), [order2.id]);

    // 买家按 orderNo 标记已读 → 游标 = m3
    const mark1 = await request(base, 'POST', `/api/orders/${order1.orderNo}/messages/read`, { cookie: buyer.cookie, body: {} });
    assert.equal(mark1.status, 200, mark1.text);
    assert.equal(mark1.json.data.lastReadMessageId, p3.json.data.message.id);
    assert.equal(mark1.json.data.unreadCount, 0);

    const m4 = await send(order1, seller, 'm4');
    assert.equal(m4.status, 201, m4.text);
    assert.equal((await request(base, 'GET', `/api/orders/${order1.id}/messages`, { cookie: buyer.cookie })).json.data.unreadCount, 1);

    // 过期游标不会让已读位置倒退
    const stale = await request(base, 'POST', `/api/orders/${order1.id}/messages/read`, { cookie: buyer.cookie, body: { lastReadMessageId: 1 } });
    assert.equal(stale.status, 200, stale.text);
    assert.equal(stale.json.data.lastReadMessageId, p3.json.data.message.id);
    assert.equal(stale.json.data.unreadCount, 1);

    // 超过最新消息的游标被钳制到最新消息，不能预先吞掉未来消息
    const clamp = await request(base, 'POST', `/api/orders/${order1.id}/messages/read`, { cookie: buyer.cookie, body: { lastReadMessageId: 999999 } });
    assert.equal(clamp.status, 200, clamp.text);
    assert.equal(clamp.json.data.lastReadMessageId, m4.json.data.message.id);
    assert.equal(clamp.json.data.unreadCount, 0);

    const badCursor = await request(base, 'POST', `/api/orders/${order1.id}/messages/read`, { cookie: buyer.cookie, body: { lastReadMessageId: -5 } });
    assert.equal(badCursor.status, 400);
    assert.equal(badCursor.json.error.code, 'VALIDATION_ERROR');
    const otherRead = await request(base, 'POST', `/api/orders/${order1.id}/messages/read`, { cookie: other.cookie, body: {} });
    assert.equal(otherRead.status, 403);
    assert.equal(otherRead.json.error.code, 'MESSAGE_FORBIDDEN');
    assert.equal((await request(base, 'GET', '/api/notifications?limit=0', { cookie: buyer.cookie })).status, 400);
    assert.equal((await request(base, 'GET', '/api/notifications?unread=maybe', { cookie: buyer.cookie })).status, 400);

    // 卖家未读通知：m1、m3（买家发）+ o1（路人发）= 3
    const sBefore = await request(base, 'GET', '/api/notifications', { cookie: seller.cookie });
    assert.equal(sBefore.json.data.unreadCount, 3);
    assert.equal(sBefore.json.data.total, 3);

    // 按订单批量已读只影响该订单的 1 条
    const scoped = await request(base, 'POST', '/api/notifications/read-all', { cookie: seller.cookie, body: { orderId: order2.id } });
    assert.equal(scoped.status, 200, scoped.text);
    assert.equal(scoped.json.data.updated, 1);
    assert.equal(scoped.json.data.orderId, order2.id);
    assert.equal(scoped.json.data.unreadCount, 2);

    const allRead = await request(base, 'POST', '/api/notifications/read-all', { cookie: seller.cookie, body: {} });
    assert.equal(allRead.status, 200, allRead.text);
    assert.equal(allRead.json.data.updated, 2);
    assert.equal(allRead.json.data.unreadCount, 0);
    const sUnread = await request(base, 'GET', '/api/notifications?unread=1', { cookie: seller.cookie });
    assert.equal(sUnread.json.data.items.length, 0);
    assert.equal(sUnread.json.data.total, 0);

    // 非参与方不能借 read-all 操作别人订单的通知
    const otherScope = await request(base, 'POST', '/api/notifications/read-all', { cookie: other.cookie, body: { orderId: order1.id } });
    assert.equal(otherScope.status, 403);
    assert.equal(otherScope.json.error.code, 'MESSAGE_FORBIDDEN');
    assert.equal((await request(base, 'GET', '/api/notifications?unread=1', { cookie: seller.cookie })).json.data.unreadCount, 0);

    // 卖家读掉 order2 会话后，未读汇总归零
    const markSeller = await request(base, 'POST', `/api/orders/${order2.id}/messages/read`, { cookie: seller.cookie, body: {} });
    assert.equal(markSeller.status, 200, markSeller.text);
    assert.equal(markSeller.json.data.unreadCount, 0);
    const summary = await request(base, 'GET', '/api/notice/summary', { cookie: seller.cookie });
    assert.deepEqual(summary.json.data, { unreadNotifications: 0, unreadMessages: 0, unreadConversations: 0 });

    // 服务工厂与直接函数读取同一 SQLite 状态；越权审计不随 403 回滚
    const svc = createNoticeService(db);
    const listRes = svc.listOrderMessages({ user: buyer.user, idOrOrderNo: order1.id });
    assert.deepEqual(listRes.items.map((m) => m.body), ['m1', 'm2', 'm3', 'm4']);
    assert.equal(listRes.unreadCount, 0);
    const direct = listOrderMessages(db, { user: buyer.user, idOrOrderNo: order1.orderNo });
    assert.equal(direct.items.length, 4);
    const notes = listUserNotifications(db, { user: buyer.user });
    assert.equal(notes.unreadCount, 2); // m2、m4（卖家发给买家的消息）
    assert.equal(notes.items.length, 2);

    const auditCount = () => Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied' AND object_type = 'notification'",
    ).get().n);
    const beforeAudit = auditCount();
    assert.throws(
      () => markNotificationRead(db, { user: seller.user, id: notes.items[0].id }),
      (error) => error.status === 403 && error.code === 'FORBIDDEN',
    );
    assert.equal(auditCount(), beforeAudit + 1);
    assert.equal(listUserNotifications(db, { user: buyer.user }).unreadCount, 2);

    const marked = markNotificationRead(db, { user: buyer.user, id: notes.items[0].id });
    assert.equal(marked.notification.read, true);
    assert.equal(marked.unreadCount, 1);
    assert.equal(svc.getNoticeSummary({ user: buyer.user }).unreadNotifications, 1);
    assert.equal(svc.getNoticeSummary({ user: buyer.user }).unreadMessages, 0);

    // 服务层直接越权：写领域级 order_message 审计（含 order_no/requiredRoles）后再抛 403
    const domainAuditCount = () => Number(db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied' AND object_type = 'order_message'",
    ).get().n);
    const domainBefore = domainAuditCount();
    assert.throws(
      () => listOrderMessages(db, { user: other.user, idOrOrderNo: order1.id }),
      (error) => error.status === 403 && error.code === 'MESSAGE_FORBIDDEN',
    );
    assert.equal(domainAuditCount(), domainBefore + 1);
    const domainAudit = db.prepare(
      "SELECT * FROM audit_logs WHERE action = 'permission.denied' AND object_type = 'order_message' ORDER BY id DESC LIMIT 1",
    ).get();
    assert.equal(domainAudit.order_no, order1.orderNo);
    assert.equal(domainAudit.actor_id, other.user.id);
    assert.deepEqual(JSON.parse(domainAudit.after_state).requiredRoles, ['buyer', 'seller']);
  } finally {
    await server.close();
  }
});
