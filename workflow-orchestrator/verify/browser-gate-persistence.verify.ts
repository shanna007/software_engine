/**
 * 浏览器门禁的 SQLite 持久化通过用例：
 * - DB_PATH 指向真实 SQLite 数据库；
 * - 登录、加购和下单写入数据库；
 * - 服务重启（换端口）后会话与订单仍在；
 * - 浏览器本地存储不参与持久化。
 */

import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  findBrowserExecutable,
  runBrowserGate,
} from '../src/engines/browser-gate.ts';

if (!findBrowserExecutable()) {
  console.log('[SKIP] browser-gate-persistence: 当前环境未找到 Edge/Chrome');
  process.exit(0);
}

const SERVER_SOURCE = `
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';

const port = Number(process.env.PORT);
const dbPath = process.env.DB_PATH;
if (!dbPath) throw new Error('DB_PATH is required');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL');
db.exec(\`
  CREATE TABLE IF NOT EXISTS users (
    studentId TEXT PRIMARY KEY,
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    studentId TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cart (
    studentId TEXT NOT NULL,
    productId TEXT NOT NULL,
    PRIMARY KEY (studentId, productId)
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    studentId TEXT NOT NULL,
    productId TEXT NOT NULL
  );
\`);
db.prepare('INSERT OR IGNORE INTO products (id, title) VALUES (?, ?)').run('p1', '测试商品');

function sessionStudent(request) {
  const parts = String(request.headers.cookie || '').split(';');
  const pair = parts.map((part) => part.trim()).find((part) => part.startsWith('sid='));
  if (!pair) return null;
  const row = db.prepare('SELECT studentId FROM sessions WHERE sid = ?').get(pair.slice(4));
  return row ? String(row.studentId) : null;
}
function userName(studentId) {
  const row = db.prepare('SELECT name FROM users WHERE studentId = ?').get(studentId);
  return row ? String(row.name) : '';
}
function readBody(request) {
  return new Promise((resolve) => {
    let data = '';
    request.on('data', (chunk) => { data += chunk; });
    request.on('end', () => resolve(data));
  });
}
function page(response, body) {
  response.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
  response.end('<!doctype html><html><body>' + body + '</body></html>');
}
function redirect(response, location, extraHeaders) {
  response.writeHead(302, {Location: location, ...(extraHeaders || {})});
  response.end();
}

http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  const student = sessionStudent(request);

  if (request.method === 'POST' && path === '/login') {
    const params = new URLSearchParams(await readBody(request));
    const studentId = String(params.get('studentId') || '').trim();
    const name = String(params.get('name') || '').trim();
    if (!studentId || !name) {
      page(response, '<h1>个人中心</h1><p>请填写学号和姓名。</p><form method="POST" action="/login"><input name="studentId"><input name="name"><button type="submit">登录</button></form>');
      return;
    }
    db.prepare('INSERT OR IGNORE INTO users (studentId, name) VALUES (?, ?)').run(studentId, name);
    const sid = 'sid' + Math.random().toString(36).slice(2);
    db.prepare('INSERT INTO sessions (sid, studentId) VALUES (?, ?)').run(sid, studentId);
    redirect(response, '/profile', {'Set-Cookie': 'sid=' + sid + '; Path=/; HttpOnly'});
    return;
  }

  if (request.method === 'POST' && path === '/cart/add') {
    if (!student) {
      redirect(response, '/profile');
      return;
    }
    const params = new URLSearchParams(await readBody(request));
    const productId = String(params.get('productId') || 'p1');
    db.prepare('INSERT OR IGNORE INTO cart (studentId, productId) VALUES (?, ?)').run(student, productId);
    redirect(response, '/cart');
    return;
  }

  if (request.method === 'POST' && path === '/orders/place') {
    if (!student) {
      redirect(response, '/profile');
      return;
    }
    const item = db.prepare('SELECT productId FROM cart WHERE studentId = ? LIMIT 1').get(student);
    if (item) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO orders (id, studentId, productId) VALUES (?, ?, ?)').run(
          'order-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          student,
          String(item.productId),
        );
        db.prepare('DELETE FROM cart WHERE studentId = ?').run(student);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    redirect(response, '/orders');
    return;
  }

  if (path === '/') {
    page(response, '<h1>校园二手商品</h1><a href="/products">商品列表</a>');
    return;
  }

  if (path === '/products') {
    const keyword = (url.searchParams.get('keyword') || '').trim();
    const rows = keyword
      ? db.prepare('SELECT id, title FROM products WHERE title LIKE ?').all('%' + keyword + '%')
      : db.prepare('SELECT id, title FROM products ORDER BY id').all();
    const cards = rows.map((row) =>
      '<div class="card"><h3>' + String(row.title) + '</h3><form method="POST" action="/cart/add"><input type="hidden" name="productId" value="' + String(row.id) + '"><button type="submit">加入购物车</button></form></div>',
    ).join('');
    page(response, '<h1>商品列表</h1><form method="GET" action="/products"><input type="text" name="keyword"><button type="submit">搜索</button></form>' + (cards || '<p class="muted">没有匹配商品</p>'));
    return;
  }

  if (path === '/profile') {
    if (!student) {
      page(response, '<h1>个人中心</h1><form id="login-form" method="POST" action="/login"><input name="studentId"><input name="name"><button type="submit">登录</button></form>');
      return;
    }
    page(response, '<h1>个人中心</h1><p>姓名：' + userName(student) + '</p><form method="POST" action="/logout"><button type="submit">退出登录</button></form>');
    return;
  }

  if (path === '/cart') {
    if (!student) {
      page(response, '<h1>购物车</h1><p>请先登录后查看购物车。</p>');
      return;
    }
    const rows = db.prepare('SELECT c.productId AS productId, p.title AS title FROM cart c JOIN products p ON p.id = c.productId WHERE c.studentId = ?').all(student);
    const items = rows.map((row) => '<div class="card"><h3>' + String(row.title) + '</h3></div>').join('');
    const orderForm = rows.length > 0
      ? '<form method="POST" action="/orders/place"><button type="submit">立即下单</button></form>'
      : '';
    page(response, '<h1>购物车</h1>' + (items || '<p class="muted">购物车为空</p>') + orderForm);
    return;
  }

  if (path === '/orders') {
    if (!student) {
      page(response, '<h1>我的订单</h1><p>请先登录后查看订单。</p>');
      return;
    }
    const rows = db.prepare('SELECT o.id AS id, p.title AS title FROM orders o JOIN products p ON p.id = o.productId WHERE o.studentId = ? ORDER BY o.id').all(student);
    const items = rows.map((row) => '<div class="card"><h3>' + String(row.title) + '</h3><div class="muted">订单号：' + String(row.id) + '</div></div>').join('');
    page(response, '<h1>我的订单</h1>' + (items || '<p class="muted">暂无订单</p>'));
    return;
  }

  page(response, '<h1>404</h1>');
}).listen(port, '127.0.0.1');
`;

const worktree = mkdtempSync(join(tmpdir(), 'browser-gate-persist-'));
try {
  mkdirSync(join(worktree, 'src', 'web'), {recursive: true});
  writeFileSync(join(worktree, 'src', 'web', 'server.mjs'), SERVER_SOURCE);
  const result = await runBrowserGate(worktree, {
    requirePersistentSqlite: true,
  });
  assert.equal(result?.passed, true, 'SQLite 持久化实现应通过浏览器门禁');
  assert.match(
    result?.output ?? '',
    /sqlite PASS/u,
    '浏览器门禁必须验证 SQLite 数据落库',
  );
  assert.match(
    result?.output ?? '',
    /restart-session PASS/u,
    '浏览器门禁必须验证服务重启后会话持久化',
  );
  assert.match(
    result?.output ?? '',
    /restart-order PASS/u,
    '浏览器门禁必须验证服务重启后订单持久化',
  );
  assert.deepEqual(result?.findings, [], '持久化实现不应产生门禁 findings');
  console.log(
    '[PASS] browser-gate-persistence: SQLite 落库、会话/订单跨重启持久化与搜索流程通过',
  );
} finally {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(worktree, {recursive: true, force: true});
      break;
    } catch {
      await new Promise<void>(resolveWait => setTimeout(resolveWait, 200));
    }
  }
}
