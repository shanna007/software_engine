/**
 * 独立浏览器门禁回归：
 * 真实 Edge/Chrome 渲染页面、提交登录、加入购物车、下单；缺少登录表单时必须失败。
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
  console.log('[SKIP] browser-gate: 当前环境未找到 Edge/Chrome');
  process.exit(0);
}

const SERVER_SOURCE = `
import http from 'node:http';
const port = Number(process.env.PORT);
const showLoginForm = process.env.PROFILE_FORM !== '0';
const sessions = new Map();
function sessionFor(request) {
  const parts = String(request.headers.cookie || '').split(';');
  const pair = parts.map((part) => part.trim()).find((part) => part.startsWith('sid='));
  return pair ? sessions.get(pair.slice(4)) : null;
}
function readBody(request) {
  return new Promise((resolve) => {
    let data = '';
    request.on('data', (chunk) => { data += chunk; });
    request.on('end', () => resolve(data));
  });
}
function page(response, body, status) {
  response.writeHead(status || 200, {'content-type': 'text/html; charset=utf-8'});
  response.end('<!doctype html><html><body>' + body + '</body></html>');
}
http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  const session = sessionFor(request);
  if (request.method === 'POST' && path === '/login') {
    const params = new URLSearchParams(await readBody(request));
    const sid = 'sid' + Math.random().toString(36).slice(2);
    sessions.set(sid, {name: params.get('name') || '', cart: [], orders: []});
    response.writeHead(302, {Location: '/profile', 'Set-Cookie': 'sid=' + sid + '; Path=/'});
    response.end();
    return;
  }
  if (request.method === 'POST' && path === '/cart/add') {
    const params = new URLSearchParams(await readBody(request));
    if (!session) {
      response.writeHead(302, {Location: '/profile'});
      response.end();
      return;
    }
    session.cart.push(params.get('productId') || 'p1');
    response.writeHead(302, {Location: '/cart'});
    response.end();
    return;
  }
  if (request.method === 'POST' && path === '/orders/place') {
    if (!session) {
      response.writeHead(302, {Location: '/profile'});
      response.end();
      return;
    }
    if (session.cart.length > 0) {
      session.orders.push({id: 'order-1'});
      session.cart = [];
    }
    response.writeHead(302, {Location: '/orders'});
    response.end();
    return;
  }
  if (path === '/') {
    return page(response, '<h1>校园二手商品</h1><a href="/products">商品列表</a>');
  }
  if (path === '/products') {
    const keyword = (url.searchParams.get('keyword') || '').trim();
    const product = keyword === '' || keyword.includes('测试商品')
      ? '<div class="card"><h3><a href="/products/p1">测试商品</a></h3><form method="POST" action="/cart/add"><input type="hidden" name="productId" value="p1"><button type="submit">加入购物车</button></form></div>'
      : '<p class="muted">没有匹配商品</p>';
    return page(response, '<h1>商品列表</h1><form method="GET" action="/products"><input type="text" name="keyword"><button type="submit">搜索</button></form>' + product);
  }
  if (path === '/profile') {
    if (!session) {
      if (!showLoginForm) return page(response, '<h1>个人中心</h1><p>登录入口缺失</p>');
      return page(response, '<h1>个人中心</h1><form id="login-form" method="POST" action="/login"><input name="studentId"><input name="name"><button type="submit">登录</button></form>');
    }
    return page(response, '<h1>个人中心</h1><p>姓名：' + session.name + '</p><form method="POST" action="/logout"><button>退出登录</button></form>');
  }
  if (path === '/cart') {
    if (!session) return page(response, '<h1>购物车</h1><p>请先登录</p>');
    const items = session.cart.length > 0
      ? '<div class="card"><h3>测试商品</h3></div><form method="POST" action="/orders/place"><button>立即下单</button></form>'
      : '<p>购物车为空</p>';
    return page(response, '<h1>购物车</h1>' + items);
  }
  if (path === '/orders') {
    if (!session) return page(response, '<h1>我的订单</h1><p>请先登录</p>');
    const rows = session.orders.length > 0
      ? '<div class="card"><h3>测试商品</h3><div>订单号：order-1</div></div>'
      : '<p>暂无订单</p>';
    return page(response, '<h1>我的订单</h1>' + rows);
  }
  page(response, '<h1>404</h1>', 404);
}).listen(port, '127.0.0.1');
`;

const worktree = mkdtempSync(join(tmpdir(), 'browser-gate-verify-'));
try {
  mkdirSync(join(worktree, 'src', 'web'), {recursive: true});
  writeFileSync(join(worktree, 'src', 'web', 'server.mjs'), SERVER_SOURCE);
  process.env.PROFILE_FORM = '1';
  const passed = await runBrowserGate(worktree);
  assert.equal(passed?.passed, true, '真实浏览器渲染与登录表单存在时应通过');
  assert.match(
    passed?.output ?? '',
    /login PASS.*add-to-cart PASS.*order PASS/u,
    '浏览器门禁必须真实走通登录、加购与下单流程',
  );
  assert.match(
    passed?.output ?? '',
    /search PASS/u,
    '浏览器门禁必须验证 keyword 搜索确实过滤了商品列表',
  );
  assert.equal(
    passed?.output.includes('[browser-gate] PASS'),
    true,
    '浏览器门禁输出应包含证据摘要',
  );

  const rejected = await runBrowserGate(worktree, {
    requirePersistentSqlite: true,
  });
  assert.equal(
    rejected?.passed,
    false,
    '要求 SQLite 持久化时，内存 Map 夹具必须被浏览器门禁拒绝',
  );
  assert.ok(
    rejected?.findings.some(
      finding => finding.includes('DB_PATH') && finding.includes('SQLite'),
    ),
    '浏览器门禁必须指出 DB_PATH/SQLite 持久化缺失',
  );

  process.env.PROFILE_FORM = '0';
  const failed = await runBrowserGate(worktree);
  assert.equal(failed?.passed, false, '浏览器中缺少登录表单时必须失败');
  assert.ok(
    failed?.findings.some(finding =>
      finding.includes('/profile 缺少浏览器登录表单'),
    ),
    '浏览器门禁必须明确指出登录表单缺失',
  );
  console.log(
    '[PASS] browser-gate: 真实浏览器页面渲染、搜索/登录/加购/下单与登录表单缺失拦截通过',
  );
} finally {
  delete process.env.PROFILE_FORM;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(worktree, {recursive: true, force: true});
      break;
    } catch {
      await new Promise<void>(resolveWait => setTimeout(resolveWait, 200));
    }
  }
}
