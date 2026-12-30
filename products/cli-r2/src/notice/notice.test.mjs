// P2.T7 FR-08 站内消息与通知模块：真实 HTTP（registerNoticeRoutes + createApp）、
// 真实 SQLite 文件（临时 DB_PATH）、重启持久化、并发写入与数据库约束。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapDatabase } from '../shared/index.mjs';
import { checkDataModel } from '../data/database.mjs';
import { createApp } from '../web/server.mjs';
import registerNoticeRoutes, {
  NOTICE_TABLES,
  NOTICE_TYPES,
  createNoticeService,
  describeNoticeSchema,
  ensureNoticeSchema,
  listOrderMessages,
  listUserNotifications,
  markNotificationRead,
  notifyUser,
} from './index.mjs';

const ENV_BASE = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '0',
  ADMIN_STUDENT_IDS: 'admin001',
  SESSION_SECRET: 'notice-test-session-secret',
  PII_ENCRYPTION_KEY: 'notice-test-pii-key',
  PAYMENT_CALLBACK_SECRET: 'notice-test-pay-secret',
};

function tempDbPath(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cm-${tag}-`));
  return path.join(dir, 'app.db');
}

async function startNoticeServer(env) {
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

async function seedActors(base) {
  return {
    seller: await login(base, '2024701', '通知卖家'),
    buyer: await login(base, '2024702', '通知买家'),
    other: await login(base, '2024703', '通知路人'),
    admin: await login(base, 'admin001', '通知运营'),
  };
}

let productSeq = 0;
async function createOrder(base, { seller, buyer, admin, title }) {
  productSeq += 1;
  const created = await request(base, 'POST', '/api/products', {
    cookie: seller.cookie,
    body: {
      title: title ?? `通知模块测试商品${productSeq}`, description: '用于站内消息与通知模块测试',
      conditionGrade: 'good', priceCents: 1200 + productSeq, stock: 3,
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

function openRaw(dbPath) {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  return db;
}

function noticeCounts(db) {
  const count = (table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  return { messages: count('messages'), notifications: count('notice_notifications'), reads: count('notice_order_reads') };
}

const post = (base, order, actor, body) => request(base, 'POST', `/api/orders/${order.id}/messages`, { cookie: actor.cookie, body: { body } });
const list = (base, order, actor) => request(base, 'GET', `/api/orders/${typeof order === 'string' ? order : order.id}/messages`, { cookie: actor.cookie });

test('FR-08 schema 幂等 + 消息按订单隔离 + 越权 403 审计 + 通知已读', async () => {
  const dbPath = tempDbPath('notice-iso');
  const server = await startNoticeServer({ ...ENV_BASE, DB_PATH: dbPath });
  try {
    const { base, db } = server;
    assert.equal(ensureNoticeSchema(db).created, false);
    const schema = describeNoticeSchema(db);
    assert.equal(schema.ready, true);
    assert.deepEqual([...schema.tables].sort(), [...NOTICE_TABLES].sort());
    assert.equal(checkDataModel(db).ok, true);

    const { seller, buyer, other, admin } = await seedActors(base);
    const order1 = await createOrder(base, { seller, buyer, admin });
    const order2 = await createOrder(base, { seller, buyer: other, admin });
    const order3 = await createOrder(base, { seller: other, buyer, admin });

    const guestPaths = [
      ['GET', `/api/orders/${order1.id}/messages`], ['GET', '/api/notifications'],
      ['GET', '/api/notice/summary'], ['GET', '/api/notice/conversations'],
      ['POST', '/api/notifications/1/read'], ['POST', '/api/notifications/read-all'],
      ['POST', `/api/orders/${order1.id}/messages/read`],
    ];
    for (const [method, pathname] of guestPaths) {
      const r = await request(base, method, pathname, method === 'POST' ? { body: {} } : {});
      assert.equal(r.status, 401, `${method} ${pathname}: ${r.text}`);
      assert.equal(r.json.error.code, 'AUTH_REQUIRED');
    }

    for (const bad of [{ body: '   ' }, { body: 'x'.repeat(1001) }, { body: 123 }, {}]) {
      const r = await post(base, order1, buyer, bad.body === undefined ? undefined : bad.body);
      assert.equal(r.status, 400, r.text);
      assert.equal(r.json.ok, false);
    }
    assert.equal(noticeCounts(db).messages, 0);

    const m1 = await post(base, order1, buyer, '  请帮忙留货  ');
    assert.equal(m1.status, 201, m1.text);
    assert.equal(m1.json.data.message.body, '请帮忙留货');
    assert.equal(m1.json.data.message.senderId, buyer.user.id);
    assert.equal(m1.json.data.message.orderId, order1.id);
    assert.equal(m1.json.data.notifiedUserId, seller.user.id);
    const msg1Id = m1.json.data.message.id;

    const sellerView = await list(base, order1.orderNo, seller);
    assert.equal(sellerView.status, 200, sellerView.text);
    assert.equal(sellerView.json.data.role, 'seller');
    assert.equal(sellerView.json.data.unreadCount, 1);

    const sellerNotes = await request(base, 'GET', '/api/notifications', { cookie: seller.cookie });
    assert.equal(sellerNotes.json.data.unreadCount, 1);
    const noteForSeller = sellerNotes.json.data.items[0];
    assert.equal(noteForSeller.type, NOTICE_TYPES.ORDER_MESSAGE);
    assert.equal(noteForSeller.orderId, order1.id);
    assert.equal(noteForSeller.messageId, msg1Id);
    assert.equal(noteForSeller.actorId, buyer.user.id);
    assert.equal(noteForSeller.read, false);
    assert.ok(noteForSeller.title.includes(order1.orderNo));

    const m2 = await post(base, order1, seller, '好的，中午见');
    assert.equal(m2.status, 201, m2.text);
    const msg2Id = m2.json.data.message.id;
    assert.equal((await list(base, order1, seller)).json.data.unreadCount, 0);
    const buyerAfter = await list(base, order1, buyer);
    assert.equal(buyerAfter.json.data.unreadCount, 1);
    assert.deepEqual(buyerAfter.json.data.items.map((m) => m.body), ['请帮忙留货', '好的，中午见']);

    const buyerNotes = await request(base, 'GET', '/api/notifications?unread=1', { cookie: buyer.cookie });
    assert.equal(buyerNotes.json.data.items.length, 1);
    const noteForBuyer = buyerNotes.json.data.items[0];
    assert.equal(noteForBuyer.messageId, msg2Id);
    assert.equal(noteForBuyer.actorId, seller.user.id);
    assert.equal(noteForBuyer.orderId, order1.id);

    const readNote = await request(base, 'POST', `/api/notifications/${noteForBuyer.id}/read`, { cookie: buyer.cookie });
    assert.equal(readNote.status, 200, readNote.text);
    assert.equal(readNote.json.data.notification.read, true);
    assert.equal(readNote.json.data.unreadCount, 0);
    const firstReadAt = readNote.json.data.notification.readAt;
    const readAgain = await request(base, 'POST', `/api/notifications/${noteForBuyer.id}/read`, { cookie: buyer.cookie });
    assert.equal(readAgain.status, 200, readAgain.text);
    assert.equal(readAgain.json.data.notification.readAt, firstReadAt);

    const deniedCount = () => Number(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'permission.denied'").get().n);
    const auditBefore = deniedCount();
    const steal = await request(base, 'POST', `/api/notifications/${noteForBuyer.id}/read`, { cookie: seller.cookie });
    assert.equal(steal.status, 403, steal.text);
    assert.equal(steal.json.error.code, 'FORBIDDEN');
    // HTTP 403 由 server.mjs 统一写恰好一条 endpoint 级 permission.denied 审计
    const noteAudit = db.prepare("SELECT * FROM audit_logs WHERE action = 'permission.denied' AND object_type = 'endpoint' AND actor_id = ? AND object_id = ?")
      .all(seller.user.id, `POST /api/notifications/${noteForBuyer.id}/read`);
    assert.equal(noteAudit.length, 1);
    assert.equal(noteAudit[0].actor_role, 'student');
    assert.deepEqual(JSON.parse(noteAudit[0].after_state).requiredRoles, ['owner']);
    assert.equal(deniedCount(), auditBefore + 1);
    assert.equal(db.prepare('SELECT read_at FROM notice_notifications WHERE id = ?').get(noteForBuyer.id).read_at, firstReadAt);
    assert.equal((await request(base, 'POST', '/api/notifications/999999/read', { cookie: buyer.cookie })).status, 404);
    assert.equal((await request(base, 'POST', '/api/notifications/abc/read', { cookie: buyer.cookie })).json.error.code, 'VALIDATION_ERROR');

    assert.equal((await post(base, order2, other, '订单2专属消息')).status, 201);
    assert.equal((await post(base, order3, other, '订单3专属消息')).status, 201);
    const beforeOrderDenied = deniedCount();
    for (const [actor, order] of [[other, order1], [buyer, order2], [seller, order3], [admin, order1]]) {
      const r = await list(base, order, actor);
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.error.code, 'MESSAGE_FORBIDDEN');
      assert.deepEqual(r.json.error.details.requiredRoles, ['buyer', 'seller']);
      assert.equal(r.json.error.details.orderId, order.id);
      const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'permission.denied' AND object_type = 'endpoint' AND actor_id = ? AND object_id = ?")
        .all(actor.user.id, `GET /api/orders/${order.id}/messages`);
      assert.equal(audit.length, 1);
      assert.equal(audit[0].actor_role, actor.user.role);
      assert.deepEqual(JSON.parse(audit[0].after_state).requiredRoles, ['buyer', 'seller']);
    }
    const deniedPost = await post(base, order2, buyer, '越权写入');
    assert.equal(deniedPost.status, 403);
    assert.equal(deniedPost.json.error.code, 'MESSAGE_FORBIDDEN');
    assert.equal(deniedCount(), beforeOrderDenied + 5);
    const postAudit = db.prepare("SELECT * FROM audit_logs WHERE action = 'permission.denied' AND object_type = 'endpoint' AND actor_id = ? AND object_id = ?")
      .all(buyer.user.id, `POST /api/orders/${order2.id}/messages`);
    assert.equal(postAudit.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE body = '越权写入'").get().n, 0);

    assert.deepEqual((await list(base, order1, buyer)).json.data.items.map((m) => m.body), ['请帮忙留货', '好的，中午见']);
    assert.deepEqual((await list(base, order2, other)).json.data.items.map((m) => m.body), ['订单2专属消息']);
    assert.deepEqual((await list(base, order3, buyer)).json.data.items.map((m) => m.body), ['订单3专属消息']);

    const raw = openRaw(dbPath);
    assert.deepEqual(raw.prepare('SELECT order_id, sender_id, body FROM messages ORDER BY id').all().map((r) => [r.order_id, r.sender_id, r.body]), [
      [order1.id, buyer.user.id, '请帮忙留货'], [order1.id, seller.user.id, '好的，中午见'],
      [order2.id, other.user.id, '订单2专属消息'], [order3.id, other.user.id, '订单3专属消息'],
    ]);
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM notice_notifications WHERE order_id = ?').get(order1.id).n, 2);
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM notice_notifications').get().n, 4);
    raw.close();

    const unknown = await list(base, '999999', buyer);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error.code, 'ORDER_NOT_FOUND');
  } finally {
    await server.close();
  }
});
