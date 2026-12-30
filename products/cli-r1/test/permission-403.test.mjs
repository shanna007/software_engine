// AC-09?FR-13/FR-14/NFR-04???????? + ?? DB_PATH + ?? SQLite ???????????PII ????????
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decryptPii, hashStudentId } from '../src/security/pii.mjs';
import { hashSessionToken } from '../src/shared/session.mjs';
const PII_KEY = 'unit-test-pii-key-permission-403';
const STU_A = '20230001';
const PHONE_A = '13800138000';
const ORDER_ID = `ord_${'a'.repeat(32)}`;
const ORDER_NO = 'O20261228ABCDEF123456';
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function startServer(env) {
  const child = spawn(process.execPath, ['src/security/server.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env, LOG_LEVEL: 'info', HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test',
      ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员', PII_ENCRYPTION_KEY: PII_KEY, ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let started = false;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const timer = setTimeout(() => rejectReady(new Error(`server start timeout\n${stdout}\n${stderr}`)), 15000);
  const attach = (stream, isErr) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (isErr) stderr += text; else stdout += text;
      buffer += text;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line.startsWith('{')) continue;
        try {
          const record = JSON.parse(line);
          if (!started && record.event === 'server.started' && Number.isInteger(record.port)) {
            started = true;
            clearTimeout(timer);
            resolveReady(record.port);
          }
        } catch { /* 忽略非 JSON 行 */ }
      }
    });
  };
  attach(child.stdout, false);
  attach(child.stderr, true);
  child.on('exit', () => {
    clearTimeout(timer);
    if (!started) rejectReady(new Error(`server exited before ready\n${stdout}\n${stderr}`));
  });
  const lines = () => `${stdout}\n${stderr}`.split(/\r?\n/).filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
  return { child, ready, lines, allLogs: () => stdout + stderr };
}
async function stopServer(srv) {
  if (!srv || srv.child.exitCode !== null) return;
  const exited = new Promise((resolve) => {
    srv.child.once('exit', resolve);
    setTimeout(resolve, 2000);
  });
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(srv.child.pid), '/T', '/F'], { stdio: 'ignore' });
  else srv.child.kill('SIGTERM');
  await exited;
}
async function api(baseUrl, method, pathname, { token, body, cookie } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json, text, headers: res.headers };
}
function assertNoPlaintext(dbPath, secrets) {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (!existsSync(file)) continue;
    const bytes = readFileSync(file);
    for (const secret of secrets) {
      assert.equal(bytes.includes(Buffer.from(secret, 'utf8')), false, `${path.basename(file)} 不得含明文 ${secret}`);
    }
  }
}
test('AC-09 权限与审计：403 审计、只追加、按订单检索、PII 加密与重启保留', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'campus-sec-'));
  const dbPath = path.join(tmp, 'campus.sqlite');
  const env = { DB_PATH: dbPath };
  let srv = null;
  let db = null;
  try {
    srv = startServer(env);
    let baseUrl = `http://127.0.0.1:${await srv.ready}`;
    const loginUser = async (studentId, name, phone) => {
      const r = await api(baseUrl, 'POST', '/api/auth/login', { body: { studentId, name, ...(phone ? { phone } : {}) } });
      assert.equal(r.status, 200, r.text);
      return r;
    };
    const la = await loginUser(STU_A, '张三', PHONE_A);
    const lb = await loginUser('20230002', '李四');
    const lc = await loginUser('20230003', '王五');
    const ladmin = await loginUser('admin', '任意提交姓名');
    const tokenA = la.json.token; const userA = la.json.user; const tokenB = lb.json.token; const userB = lb.json.user;
    const tokenC = lc.json.token; const userC = lc.json.user; const tokenAdmin = ladmin.json.token;
    // 登录响应：Cookie 属性、公开用户字段白名单、绝无原样学号/手机号/token 字段
    const setCookie = la.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.startsWith(`sid=${tokenA};`), setCookie);
    assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Lax/); assert.match(setCookie, /Path=\//); assert.match(setCookie, /Max-Age=\d+/);
    assert.deepEqual(Object.keys(userA).sort(), ['createdAt', 'creditScore', 'id', 'name', 'phoneMasked', 'role', 'studentIdMasked']);
    assert.equal(userA.studentIdMasked, '20****01'); assert.equal(userA.phoneMasked, '138****8000');
    assert.ok(!la.text.includes(STU_A) && !la.text.includes(PHONE_A));
    assert.equal(ladmin.json.user.role, 'admin'); assert.equal(ladmin.json.user.name, '运营管理员');
    const meCookie = await api(baseUrl, 'GET', '/api/auth/me', { cookie: `sid=${tokenA}` });
    assert.equal(meCookie.status, 200); assert.equal(meCookie.json.user.id, userA.id);
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 5000');
    const countAudit = () => db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n;
    const countOrders = () => db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    const countUsers = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const lastAudit = () => db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 1').get();
    // 非法登录 400：无新用户
    const usersBeforeBad = countUsers();
    const bad = await api(baseUrl, 'POST', '/api/auth/login', { body: { studentId: 'ab', name: '' } });
    assert.equal(bad.status, 400); assert.equal(bad.json.code, 'VALIDATION_ERROR'); assert.equal(countUsers(), usersBeforeBad);
    // NFR-04：users 只存密文/哈希/掩码，sessions 只存 token 哈希
    const rowA = db.prepare('SELECT * FROM users WHERE id = ?').get(userA.id);
    assert.ok(rowA.student_id_enc.startsWith('v1:') && !rowA.student_id_enc.includes(STU_A));
    assert.equal(decryptPii(rowA.student_id_enc, PII_KEY), STU_A);
    assert.equal(rowA.student_id_hash, hashStudentId(STU_A, PII_KEY)); assert.equal(rowA.student_id_masked, '20****01');
    assert.ok(rowA.phone_enc.startsWith('v1:') && !rowA.phone_enc.includes(PHONE_A));
    assert.equal(decryptPii(rowA.phone_enc, PII_KEY), PHONE_A); assert.equal(rowA.phone_masked, '138****8000');
    const sessionA = db.prepare('SELECT * FROM sessions WHERE user_id = ?').get(userA.id);
    assert.equal(sessionA.token_hash, hashSessionToken(tokenA)); assert.notEqual(sessionA.token_hash, tokenA);
    assertNoPlaintext(dbPath, [STU_A, PHONE_A, tokenA]);
    // 独立连接写入真实订单行（买家 A / 卖家 B）
    db.prepare('INSERT INTO orders (id, order_no, buyer_id, seller_id, items_total_cents, total_cents, item_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ORDER_ID, ORDER_NO, userA.id, userB.id, 5980, 5980, 2, new Date().toISOString(), new Date().toISOString());
    // 学生访问运营接口：403 FORBIDDEN + details.audit + 每次恰好 1 条审计 + 结构化日志 + 无业务写入
    const cases = [
      { method: 'GET', path: '/api/admin/audit-logs', perm: 'audit:read' },
      { method: 'GET', path: '/api/admin/dashboard', perm: 'dashboard:read' },
      { method: 'POST', path: '/api/admin/products/prd_demo/approve', body: { reason: 'x' }, perm: 'product:review' },
      { method: 'DELETE', path: '/api/admin/not-a-real-route', perm: 'admin:console' },
    ];
    for (const c of cases) {
      const beforeAudit = countAudit();
      const beforeOrders = countOrders();
      const beforeUsers = countUsers();
      const r = await api(baseUrl, c.method, c.path, { token: tokenA, body: c.body });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.code, 'FORBIDDEN');
      assert.equal(r.json.details.audit, true);
      assert.equal(r.json.details.permission, c.perm);
      assert.equal(r.json.details.role, 'student');
      assert.ok(!r.text.includes(STU_A) && !r.text.includes(PHONE_A));
      assert.equal(countAudit(), beforeAudit + 1);
      assert.equal(countOrders(), beforeOrders);
      assert.equal(countUsers(), beforeUsers);
      const row = lastAudit();
      assert.equal(row.action, 'authz.forbidden');
      assert.equal(row.actor_id, userA.id);
      assert.equal(row.actor_role, 'student');
      assert.equal(row.object_type, 'endpoint');
      assert.equal(row.object_id, `${c.method} ${c.path}`);
      assert.equal(row.order_no, null);
      assert.equal(row.before_state, null);
      assert.equal(JSON.parse(row.after_state).requiredPermission, c.perm);
      assert.match(row.created_at, ISO_RE);
      assert.ok(row.ip && row.ip.length > 0);
      const log = srv.lines().filter((l) => l.event === 'authz.forbidden' && l.method === c.method && l.path === c.path && l.requiredPermission === c.perm).at(-1);
      assert.ok(log, `缺少 authz.forbidden 日志 ${c.method} ${c.path}`);
      assert.equal(log.actorId, userA.id);
      assert.equal(log.role, 'student');
    }
    // 未登录/无效令牌 → 401 且不写 403 审计
    let before = countAudit();
    let r = await api(baseUrl, 'GET', '/api/admin/audit-logs');
    assert.equal(r.status, 401);
    assert.equal(r.json.code, 'AUTH_SESSION_REQUIRED');
    assert.equal(r.json.details.loginUrl, '/profile');
    r = await api(baseUrl, 'GET', '/api/auth/me');
    assert.equal(r.status, 401);
    assert.equal(r.json.code, 'AUTH_SESSION_REQUIRED');
    r = await api(baseUrl, 'GET', '/api/admin/audit-logs', { token: 'bogus-token' });
    assert.equal(r.status, 401);
    assert.equal(r.json.code, 'AUTH_SESSION_INVALID');
    assert.equal(countAudit(), before);
    // 资源级 403：非参与者查看/操作订单；HTTP 调用系统专属动作
    const expectForbiddenWithAudit = async ({ method, path: p, token, body, perm, orderNo, actorId }) => {
      const b = countAudit();
      const res = await api(baseUrl, method, p, { token, body });
      assert.equal(res.status, 403, res.text);
      assert.equal(res.json.code, 'FORBIDDEN');
      assert.equal(res.json.details.audit, true);
      assert.equal(res.json.details.permission, perm);
      assert.equal(countAudit(), b + 1);
      const row = lastAudit();
      assert.equal(row.action, 'authz.forbidden');
      assert.equal(row.actor_id, actorId);
      assert.equal(row.object_type, 'endpoint');
      assert.equal(row.object_id, `${method} ${p}`);
      assert.equal(row.order_no, orderNo);
      assert.equal(JSON.parse(row.after_state).requiredPermission, perm);
      assert.match(row.created_at, ISO_RE);
      return res;
    };
    await expectForbiddenWithAudit({ method: 'GET', path: `/api/orders/${ORDER_ID}`, token: tokenC, perm: 'order:participant', orderNo: ORDER_NO, actorId: userC.id });
    await expectForbiddenWithAudit({ method: 'POST', path: `/api/orders/${ORDER_ID}/actions`, token: tokenC, body: { action: 'cancel' }, perm: 'order:participant', orderNo: ORDER_NO, actorId: userC.id });
    await expectForbiddenWithAudit({ method: 'POST', path: `/api/orders/${ORDER_ID}/actions`, token: tokenA, body: { action: 'pay_success' }, perm: 'order:action:pay_success', orderNo: ORDER_NO, actorId: userA.id });
    await expectForbiddenWithAudit({ method: 'POST', path: `/api/orders/${ORDER_ID}/actions`, token: tokenA, body: { action: 'refund_closed' }, perm: 'order:action:refund_closed', orderNo: ORDER_NO, actorId: userA.id });
    const orderRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(ORDER_ID);
    assert.equal(orderRow.status, 'pending_payment');
    assert.equal(orderRow.cancelled_at, null);
    // 参与者与管理员可读订单详情
    for (const token of [tokenA, tokenB, tokenAdmin]) {
      const ok = await api(baseUrl, 'GET', `/api/orders/${ORDER_ID}`, { token });
      assert.equal(ok.status, 200, ok.text);
      assert.equal(ok.json.order.id, ORDER_ID);
      assert.equal(ok.json.order.orderNo, ORDER_NO);
      assert.equal(ok.json.order.status, 'pending_payment');
    }
    // 生成足够多审计行以验证默认 50 / 最大 200（每次 403 恰好 +1）
    const beforeBulk = countAudit();
    for (let i = 0; i < 205; i += 1) {
      const bulk = await api(baseUrl, 'GET', `/api/admin/dashboard?i=${i}`, { token: tokenA });
      assert.equal(bulk.status, 403);
    }
    assert.equal(countAudit(), beforeBulk + 205);
    assert.ok(countAudit() > 200);
    // 管理员查询：倒序、默认 50、最大 200、action/orderNo 精确过滤
    const all = await api(baseUrl, 'GET', '/api/admin/audit-logs', { token: tokenAdmin });
    assert.equal(all.status, 200);
    assert.equal(all.json.logs.length, 50);
    for (let i = 1; i < all.json.logs.length; i += 1) {
      assert.ok(all.json.logs[i - 1].createdAt >= all.json.logs[i].createdAt);
    }
    const capped = await api(baseUrl, 'GET', '/api/admin/audit-logs?limit=999', { token: tokenAdmin });
    assert.equal(capped.json.logs.length, 200);
    const badLimit = await api(baseUrl, 'GET', '/api/admin/audit-logs?limit=abc', { token: tokenAdmin });
    assert.equal(badLimit.json.logs.length, 50);
    const byOrder = await api(baseUrl, 'GET', `/api/admin/audit-logs?orderNo=${ORDER_NO}`, { token: tokenAdmin });
    assert.equal(byOrder.status, 200);
    assert.equal(byOrder.json.logs.length, 4);
    for (const log of byOrder.json.logs) {
      assert.equal(log.orderNo, ORDER_NO);
      assert.equal(log.action, 'authz.forbidden');
      assert.ok(String(log.afterState).includes('requiredPermission'));
    }
    const exactMiss = await api(baseUrl, 'GET', `/api/admin/audit-logs?orderNo=${ORDER_NO}F`, { token: tokenAdmin });
    assert.equal(exactMiss.json.logs.length, 0);
    const byAction = await api(baseUrl, 'GET', '/api/admin/audit-logs?action=authz.forbidden&limit=2', { token: tokenAdmin });
    assert.equal(byAction.json.logs.length, 2);
    for (const log of byAction.json.logs) assert.equal(log.action, 'authz.forbidden');
    // 只追加：独立连接 UPDATE/DELETE 被触发器拒绝且行不变
    const victim = db.prepare("SELECT * FROM audit_logs WHERE action = 'authz.forbidden' ORDER BY id LIMIT 1").get();
    const totalBefore = countAudit();
    assert.throws(() => db.prepare('UPDATE audit_logs SET reason = ? WHERE id = ?').run('tampered', victim.id), /append-only/i);
    assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id = ?').run(victim.id), /append-only/i);
    const unchanged = db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(victim.id);
    assert.equal(unchanged.reason, victim.reason);
    assert.equal(unchanged.after_state, victim.after_state);
    assert.equal(unchanged.action, 'authz.forbidden');
    assert.equal(countAudit(), totalBefore);
    // 全量文件/日志不得含敏感明文
    assertNoPlaintext(dbPath, [STU_A, PHONE_A, tokenA, tokenAdmin]);
    const rawLogs = srv.allLogs();
    assert.ok(!rawLogs.includes(STU_A) && !rawLogs.includes(PHONE_A) && !rawLogs.includes(tokenA) && !rawLogs.includes(tokenAdmin));
    // 重启服务（同一 DB_PATH）：会话、审计、触发器全部保留
    db.close();
    db = null;
    await stopServer(srv);
    srv = null;
    srv = startServer(env);
    baseUrl = `http://127.0.0.1:${await srv.ready}`;
    const readyz = await api(baseUrl, 'GET', '/readyz');
    assert.equal(readyz.status, 200);
    assert.equal(readyz.json.status, 'ready');
    assert.ok(readyz.json.migrations >= 1);
    const meAfter = await api(baseUrl, 'GET', '/api/auth/me', { token: tokenA });
    assert.equal(meAfter.status, 200);
    assert.equal(meAfter.json.user.id, userA.id);
    const auditAfter = await api(baseUrl, 'GET', `/api/admin/audit-logs?orderNo=${ORDER_NO}`, { token: tokenAdmin });
    assert.equal(auditAfter.status, 200);
    assert.equal(auditAfter.json.logs.length, 4);
  } finally {
    await stopServer(srv);
    if (db) { try { db.close(); } catch { /* 已关闭 */ } }
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 临时目录清理失败不掩盖断言 */ }
  }
});
