// P2.T7 FR-08 写事务原子回滚、并发发送不重复通知、SQLite 约束与跨重启持久化。
// 真实 HTTP + 真实 SQLite 文件（临时 DB_PATH）+ 独立 DatabaseSync 连接校验。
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
  NOTICE_TYPES,
  createNoticeService,
  describeNoticeSchema,
  ensureNoticeSchema,
  listOrderMessages,
  listUserNotifications,
  markNotificationRead,
  notifyUser,
} from './index.mjs';

const ENV = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '0',
  ADMIN_STUDENT_IDS: 'admin001',
  SESSION_SECRET: 'notice-persist-session-secret',
  PII_ENCRYPTION_KEY: 'notice-persist-pii-key',
  PAYMENT_CALLBACK_SECRET: 'notice-persist-pay-secret',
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

function openRaw(dbPath) {
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  return db;
}

function noticeCounts(db) {
  const count = (table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  return {
    messages: count('messages'),
    notifications: count('notice_notifications'),
    reads: count('notice_order_reads'),
  };
}

test('FR-08 事务原子回滚、并发不重复通知、DB 约束、重启后消息/通知/游标仍在', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-notice-persist-'));
  const dbPath = path.join(dir, 'app.db');
  const env = { ...ENV, DB_PATH: dbPath };
  const server = await boot(dbPath);
  let seller;
  let buyer;
  let order1;
  let msg9Id;
  try {
    const { base, db } = server;
    seller = await login(base, '2026701', '持久卖家');
    buyer = await login(base, '2026702', '持久买家');
    const other = await login(base, '2026703', '持久路人');
    const admin = await login(base, 'admin001', '持久运营');

    const created = await request(base, 'POST', '/api/products', {
      cookie: seller.cookie,
      body: {
        title: '持久化通知商品', description: '用于通知持久化测试', conditionGrade: 'like_new',
        priceCents: 2600, stock: 3, category: 'electronics', department: '计算机学院', campus: '主校区',
      },
    });
    assert.equal(created.status, 201, created.text);
    const productId = created.json.data.product.id;
    assert.equal((await request(base, 'POST', `/api/admin/products/${productId}/approve`, { cookie: admin.cookie, body: {} })).status, 200);
    const ordered = await request(base, 'POST', '/api/orders', {
      cookie: buyer.cookie, body: { items: [{ productId, quantity: 1 }], pickupCampus: '主校区' },
    });
    assert.equal(ordered.status, 201, ordered.text);
    order1 = ordered.json.data.order;
    assert.equal(other.user.id > 0, true);

    // 1) 写事务原子性：通知插入失败 → 消息、通知、已读游标全部回滚
    const beforeAtomic = noticeCounts(db);
    assert.deepEqual(beforeAtomic, { messages: 0, notifications: 0, reads: 0 });
    db.exec(`CREATE TRIGGER trg_test_fail_notice BEFORE INSERT ON notice_notifications
      WHEN NEW.body = '触发回滚' BEGIN SELECT RAISE(ABORT, 'simulated notification failure'); END`);
    const failed = await request(base, 'POST', `/api/orders/${order1.id}/messages`, {
      cookie: buyer.cookie, body: { body: '触发回滚' },
    });
    assert.equal(failed.status, 500, failed.text);
    assert.equal(failed.json.error.code, 'INTERNAL_ERROR');
    assert.deepEqual(noticeCounts(db), beforeAtomic);
    db.exec('DROP TRIGGER trg_test_fail_notice');
    const retried = await request(base, 'POST', `/api/orders/${order1.id}/messages`, {
      cookie: buyer.cookie, body: { body: '触发回滚' },
    });
    assert.equal(retried.status, 201, retried.text);
    assert.equal(noticeCounts(db).reads, 1);

    // 2) 8 个并发 HTTP 发送（买卖双方交替）→ 8 条消息、8 条通知、无重复
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => request(
      base, 'POST', `/api/orders/${order1.id}/messages`,
      { cookie: i % 2 === 0 ? buyer.cookie : seller.cookie, body: { body: `并发消息-${i + 1}` } },
    )));
    for (const r of results) assert.equal(r.status, 201, r.text);
    const ids = results.map((r) => r.json.data.message.id);
    assert.equal(new Set(ids).size, 8);
    assert.ok(ids.every((id) => Number.isSafeInteger(id) && id > retried.json.data.message.id));

    const check = openRaw(dbPath);
    assert.equal(check.prepare('SELECT COUNT(*) AS n FROM messages WHERE order_id = ?').get(order1.id).n, 9);
    assert.equal(check.prepare('SELECT COUNT(*) AS n FROM notice_notifications WHERE order_id = ?').get(order1.id).n, 9);
    assert.equal(check.prepare(`SELECT COUNT(*) AS n FROM (
      SELECT message_id, user_id FROM notice_notifications WHERE order_id = ?
      GROUP BY message_id, user_id HAVING COUNT(*) > 1)`).get(order1.id).n, 0);
    check.close();

    // 未读：最后一条并发消息来自卖家 → 买家 1 条未读，卖家 0 条未读
    const bView = await request(base, 'GET', `/api/orders/${order1.id}/messages`, { cookie: buyer.cookie });
    assert.equal(bView.json.data.items.length, 9);
    assert.equal(bView.json.data.unreadCount, 1);
    const sView = await request(base, 'GET', `/api/orders/${order1.id}/messages`, { cookie: seller.cookie });
    assert.equal(sView.json.data.unreadCount, 0);

    // 3) notifyUser 对 (message_id, user_id) 幂等：返回既有通知，不新增行
    const firstMessageId = results[0].json.data.message.id; // 由买家发送 → 通知属于卖家
    const existing = db.prepare('SELECT * FROM notice_notifications WHERE message_id = ? AND user_id = ?')
      .get(firstMessageId, seller.user.id);
    assert.ok(existing);
    const again = notifyUser(db, {
      userId: seller.user.id, type: NOTICE_TYPES.ORDER_MESSAGE, title: '重复通知', body: '不应新增',
      orderId: order1.id, messageId: firstMessageId, actorId: buyer.user.id,
    });
    assert.equal(again.id, Number(existing.id));
    assert.equal(again.title, existing.title);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notice_notifications WHERE message_id = ? AND user_id = ?')
      .get(firstMessageId, seller.user.id).n, 1);

    // 4) 独立第二连接：数据库约束直接拒绝重复通知与悬空外键
    const raw = openRaw(dbPath);
    assert.throws(() => raw.prepare(`
      INSERT INTO notice_notifications (user_id, type, title, body, order_id, message_id, actor_id, created_at)
      VALUES (?, 'order.message', 'dup', 'dup', ?, ?, ?, ?)
    `).run(seller.user.id, order1.id, firstMessageId, buyer.user.id, new Date().toISOString()), /UNIQUE constraint failed/);
    assert.throws(() => raw.prepare(`
      INSERT INTO notice_notifications (user_id, type, title, body, created_at)
      VALUES (999999, 'system', 'ghost', '', ?)
    `).run(new Date().toISOString()), /FOREIGN KEY constraint failed/);
    assert.equal(raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    raw.close();

    // 5) 买家读掉会话与全部通知，随后卖家再发一条 → 买家 1 条未读消息 + 1 条未读通知
    const bRead = await request(base, 'POST', `/api/orders/${order1.id}/messages/read`, { cookie: buyer.cookie, body: {} });
    assert.equal(bRead.json.data.unreadCount, 0);
    const bReadAll = await request(base, 'POST', '/api/notifications/read-all', { cookie: buyer.cookie, body: {} });
    assert.equal(bReadAll.json.data.unreadCount, 0);
    assert.equal(bReadAll.json.data.updated, 4);
    const m9 = await request(base, 'POST', `/api/orders/${order1.id}/messages`, {
      cookie: seller.cookie, body: { body: '重启前最后一条' },
    });
    assert.equal(m9.status, 201, m9.text);
    msg9Id = m9.json.data.message.id;

    const beforeEmpty = noticeCounts(db);
    const empty = await request(base, 'POST', `/api/orders/${order1.id}/messages`, {
      cookie: buyer.cookie, body: { body: '   ' },
    });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.error.code, 'MESSAGE_EMPTY');
    assert.deepEqual(noticeCounts(db), beforeEmpty);
  } finally {
    await server.close();
  }

  // 6) 重启：全新 SQLite 连接读取同一 DB_PATH 文件
  const reopened = bootstrapDatabase({ env });
  const db2 = reopened.db;
  try {
    assert.equal(describeNoticeSchema(db2).ready, true);
    assert.equal(ensureNoticeSchema(db2).created, false);
    assert.equal(checkDataModel(db2).ok, true);

    const buyerUser = { id: buyer.user.id, role: buyer.user.role };
    const sellerUser = { id: seller.user.id, role: seller.user.role };
    const persisted = listOrderMessages(db2, { user: buyerUser, idOrOrderNo: order1.orderNo });
    assert.equal(persisted.items.length, 10);
    assert.equal(persisted.items[9].id, msg9Id);
    assert.equal(persisted.items[9].body, '重启前最后一条');
    assert.equal(persisted.unreadCount, 1);
    assert.equal(persisted.lastReadMessageId, persisted.items[8].id);

    const bNotes = listUserNotifications(db2, { user: buyerUser });
    assert.equal(bNotes.items.length, 5);
    assert.equal(bNotes.unreadCount, 1);
    assert.equal(bNotes.items[0].messageId, msg9Id);
    assert.equal(bNotes.items[0].read, false);
    const sNotes = listUserNotifications(db2, { user: sellerUser });
    assert.equal(sNotes.items.length, 5);
    assert.equal(sNotes.unreadCount, 5);
    assert.equal(listOrderMessages(db2, { user: sellerUser, idOrOrderNo: order1.id }).unreadCount, 0);

    const marked = markNotificationRead(db2, { user: buyerUser, id: bNotes.items[0].id });
    assert.equal(marked.notification.read, true);
    assert.equal(marked.unreadCount, 0);
    assert.equal(listOrderMessages(db2, { user: buyerUser, idOrOrderNo: order1.id }).unreadCount, 1);

    const svc = createNoticeService(db2);
    const readRes = svc.markOrderMessagesRead({ user: buyerUser, idOrOrderNo: order1.id });
    assert.equal(readRes.unreadCount, 0);
    assert.deepEqual(svc.getNoticeSummary({ user: buyerUser }), {
      unreadNotifications: 0, unreadMessages: 0, unreadConversations: 0,
    });
    assert.deepEqual(svc.getNoticeSummary({ user: sellerUser }), {
      unreadNotifications: 5, unreadMessages: 0, unreadConversations: 0,
    });
    assert.throws(
      () => svc.postOrderMessage({ user: buyerUser, idOrOrderNo: order1.id, input: { body: '  ' } }),
      (error) => error.status === 400 && error.code === 'MESSAGE_EMPTY',
    );

    const raw = openRaw(dbPath);
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM messages WHERE order_id = ?').get(order1.id).n, 10);
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM notice_notifications WHERE order_id = ?').get(order1.id).n, 10);
    const cursors = Object.fromEntries(
      raw.prepare('SELECT user_id, last_read_message_id FROM notice_order_reads WHERE order_id = ?').all(order1.id)
        .map((row) => [row.user_id, row.last_read_message_id]),
    );
    assert.deepEqual(cursors, { [buyer.user.id]: msg9Id, [seller.user.id]: msg9Id });
    assert.equal(raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    raw.close();
  } finally {
    db2.close();
  }
});
