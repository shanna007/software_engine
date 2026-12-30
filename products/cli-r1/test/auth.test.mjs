// AC-01（FR-01 / NFR-07）：学号绑定与令牌签发、会话刷新/撤销/重启恢复（真实服务 + 临时 SQLite）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const SERVER = path.join(ROOT, 'src', 'web', 'server.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], {
      cwd: ROOT,
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', LOG_LEVEL: 'info', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`服务启动超时\nstdout:\n${out}\nstderr:\n${err}`));
    }, 20000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      for (const line of out.split(/\r?\n/)) {
        if (!line.startsWith('{')) continue;
        let record;
        try { record = JSON.parse(line); } catch { continue; }
        if (settled || record.event !== 'server.started' || !Number.isInteger(record.port)) continue;
        settled = true;
        clearTimeout(timer);
        const base = `http://127.0.0.1:${record.port}`;
        resolve({ child, base, stop: () => stopServer(child), logs: () => `${out}\n${err}` });
      }
    });
    child.stderr.on('data', (chunk) => { err += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`服务提前退出 code=${code}\nstdout:\n${out}\nstderr:\n${err}`));
    });
  });
}

async function call(base, method, pathname, { token, cookie, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}${pathname}`, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应保留 text */ }
  return { status: res.status, headers: res.headers, body: json, text };
}

function sidCookie(res) {
  const raw = res.headers.get('set-cookie') ?? '';
  return { raw, pair: raw.split(';')[0] };
}

function withDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try { db.exec('PRAGMA busy_timeout = 5000'); return fn(db); } finally { db.close(); }
}

test('AC-01 学号绑定、令牌签发、刷新撤销与重启恢复', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-auth-'));
  const dbPath = path.join(dir, 'auth.sqlite');
  const env = { DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员', SESSION_TTL_MS: '86400000' };
  let server = null;
  try {
    server = await startServer(env);
    const { base } = server;

    /* 1. 首次登录即注册：200 + Cookie + token + 公开 user（不含原样学号/手机号） */
    const first = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023001', name: '张三', phone: '13800138000' } });
    assert.equal(first.status, 200, first.text);
    const { user: u1, token: t1, expiresAt: exp1 } = first.body;
    assert.ok(u1.id && typeof u1.id === 'string');
    assert.equal(u1.role, 'student');
    assert.equal(u1.name, '张三');
    assert.equal(u1.studentIdMasked, '20***01');
    assert.equal(u1.phoneMasked, '138****8000');
    assert.equal(u1.creditScore, 100);
    assert.ok(Number.isFinite(Date.parse(exp1)));
    assert.deepEqual(Object.keys(u1).sort(), ['createdAt', 'creditScore', 'id', 'name', 'phoneMasked', 'role', 'studentIdMasked']);
    for (const secret of ['2023001', '13800138000', 'studentIdEnc', 'student_id_enc', 'phone_enc', 'token_hash']) {
      assert.equal(JSON.stringify(first.body).includes(secret), false, `登录响应不得包含 ${secret}`);
    }
    const c1 = sidCookie(first);
    assert.match(c1.raw, /^sid=/);
    assert.match(c1.raw, /HttpOnly/i);
    assert.match(c1.raw, /SameSite=Lax/i);
    assert.match(c1.raw, /Path=\//);
    assert.match(c1.raw, /Max-Age=86400/);
    assert.equal(c1.pair, `sid=${encodeURIComponent(t1)}`);

    /* 2. DB：学号/手机号密文 v1:、只存 token 哈希；DB 文件与 WAL 无明文字节 */
    const snap = withDb(dbPath, (db) => ({
      users: db.prepare('SELECT * FROM users').all(),
      sessions: db.prepare('SELECT * FROM sessions').all(),
      audits: db.prepare('SELECT * FROM audit_logs ORDER BY id').all(),
    }));
    assert.equal(snap.users.length, 1);
    assert.ok(snap.users[0].student_id_enc.startsWith('v1:'));
    assert.ok(snap.users[0].phone_enc.startsWith('v1:'));
    assert.match(snap.users[0].student_id_hash, /^[0-9a-f]{64}$/);
    assert.equal(snap.users[0].student_id_masked, '20***01');
    assert.equal(JSON.stringify(snap.users[0]).includes('2023001'), false);
    assert.equal(JSON.stringify(snap.users[0]).includes('13800138000'), false);
    assert.equal(snap.sessions.length, 1);
    assert.equal(snap.sessions[0].token_hash, sha256(t1));
    assert.equal(JSON.stringify(snap.sessions[0]).includes(t1), false);
    assert.equal(snap.sessions[0].revoked_at, null);
    assert.equal(snap.audits.at(-1).action, 'auth.login');
    assert.equal(snap.audits.at(-1).actor_id, u1.id);
    assert.equal(JSON.stringify(snap.audits).includes('2023001'), false);
    for (const file of [dbPath, `${dbPath}-wal`]) {
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.includes(Buffer.from('2023001')), false, `${path.basename(file)} 不得包含学号明文`);
      assert.equal(bytes.includes(Buffer.from('13800138000')), false, `${path.basename(file)} 不得包含手机号明文`);
    }

    /* 3. 同学号同名复登录复用账号；异名 → 409 且不新建用户/会话 */
    const again = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023001', name: '张三' } });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.user.id, u1.id);
    assert.equal(again.body.user.phoneMasked, '138****8000');
    assert.notEqual(again.body.token, t1);
    const conflict = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023001', name: '李四' } });
    assert.equal(conflict.status, 409, conflict.text);
    assert.equal(conflict.body.code, 'AUTH_STUDENT_ALREADY_BOUND');
    const counts = withDb(dbPath, (db) => ({
      users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
      sessions: db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,
    }));
    assert.equal(counts.users, 1);
    assert.equal(counts.sessions, 2);

    /* 4. 非法输入 400 且无写入；沙箱身份校验失败 401 AUTH_IDENTITY_INVALID */
    const badId = await call(base, 'POST', '/api/auth/login', { body: { studentId: 'ab', name: '张三' } });
    assert.equal(badId.status, 400, badId.text);
    assert.equal(badId.body.code, 'VALIDATION_ERROR');
    const badName = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023009', name: '' } });
    assert.equal(badName.status, 400, badName.text);
    assert.equal(badName.body.code, 'VALIDATION_ERROR');
    const badPhone = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023009', name: '王五', phone: '12345' } });
    assert.equal(badPhone.status, 400, badPhone.text);
    const denied = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023009', name: '王五', identityVerified: false } });
    assert.equal(denied.status, 401, denied.text);
    assert.equal(denied.body.code, 'AUTH_IDENTITY_INVALID');
    assert.equal(withDb(dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM users').get().n), 1);

    /* 5. Bearer 与 Cookie 等价访问 /api/auth/me；未登录/伪造 token → 401 且 loginUrl=/profile */
    const meBearer = await call(base, 'GET', '/api/auth/me', { token: t1 });
    assert.equal(meBearer.status, 200, meBearer.text);
    assert.equal(meBearer.body.user.id, u1.id);
    assert.equal(JSON.stringify(meBearer.body).includes('2023001'), false);
    const meCookie = await call(base, 'GET', '/api/auth/me', { cookie: c1.pair });
    assert.equal(meCookie.status, 200, meCookie.text);
    assert.equal(meCookie.body.user.id, u1.id);
    const anon = await call(base, 'GET', '/api/auth/me');
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'AUTH_SESSION_REQUIRED');
    assert.equal(anon.body.details.loginUrl, '/profile');
    assert.equal(anon.body.error.details.loginUrl, '/profile');
    const bogus = await call(base, 'GET', '/api/auth/me', { token: 'not-a-real-token' });
    assert.equal(bogus.status, 401);
    assert.equal(bogus.body.code, 'AUTH_SESSION_INVALID');
    assert.equal(bogus.body.details.loginUrl, '/profile');

    /* 6. refresh 轮换：新 token 可用、旧 token 立即 401、旧行 revoked_at + rotated_to */
    const refreshed = await call(base, 'POST', '/api/auth/refresh', { token: t1 });
    assert.equal(refreshed.status, 200, refreshed.text);
    const t2 = refreshed.body.token;
    assert.ok(t2 && t2 !== t1);
    assert.equal(refreshed.body.user.id, u1.id);
    assert.equal(sidCookie(refreshed).pair, `sid=${encodeURIComponent(t2)}`);
    const oldAfterRefresh = await call(base, 'GET', '/api/auth/me', { token: t1 });
    assert.equal(oldAfterRefresh.status, 401);
    assert.equal(oldAfterRefresh.body.code, 'AUTH_SESSION_REVOKED');
    const oldRefreshAgain = await call(base, 'POST', '/api/auth/refresh', { token: t1 });
    assert.equal(oldRefreshAgain.status, 401);
    assert.equal(oldRefreshAgain.body.code, 'AUTH_SESSION_REVOKED');
    const rotation = withDb(dbPath, (db) => {
      const oldRow = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(t1));
      const newRow = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(t2));
      return { oldRow, newRow };
    });
    assert.ok(rotation.oldRow.revoked_at);
    assert.equal(rotation.oldRow.rotated_to, rotation.newRow.id);
    assert.equal(rotation.newRow.revoked_at, null);
    assert.equal(rotation.newRow.user_id, u1.id);
    assert.equal((await call(base, 'GET', '/api/auth/me', { token: t2 })).status, 200);

    /* 7. logout 撤销当前会话、清 Cookie、写审计；旧 token 401 */
    const logout = await call(base, 'POST', '/api/auth/logout', { token: t2 });
    assert.equal(logout.status, 200, logout.text);
    assert.equal(logout.body.ok, true);
    assert.match(sidCookie(logout).raw, /Max-Age=0/);
    const afterLogout = await call(base, 'GET', '/api/auth/me', { token: t2 });
    assert.equal(afterLogout.status, 401);
    assert.equal(afterLogout.body.code, 'AUTH_SESSION_REVOKED');
    assert.equal((await call(base, 'POST', '/api/auth/logout', { token: t2 })).status, 401);
    const logoutAudit = withDb(dbPath, (db) => db.prepare("SELECT * FROM audit_logs WHERE action = 'auth.logout' ORDER BY id DESC").get());
    assert.ok(logoutAudit);
    assert.equal(logoutAudit.actor_id, u1.id);
    assert.equal(logoutAudit.actor_role, 'student');
    assert.equal(withDb(dbPath, (db) => db.prepare('SELECT revoked_at FROM sessions WHERE token_hash = ?').get(sha256(t2)).revoked_at) !== null, true);

    /* 8. 重启服务：原 token 仍可 /me、可 refresh、可 logout */
    const beforeRestart = await call(base, 'POST', '/api/auth/login', { body: { studentId: '2023001', name: '张三' } });
    assert.equal(beforeRestart.status, 200, beforeRestart.text);
    const t3 = beforeRestart.body.token;
    await server.stop();
    server = await startServer(env);
    const restarted = server.base;
    const meAfterRestart = await call(restarted, 'GET', '/api/auth/me', { token: t3 });
    assert.equal(meAfterRestart.status, 200, meAfterRestart.text);
    assert.equal(meAfterRestart.body.user.id, u1.id);
    const refreshAfterRestart = await call(restarted, 'POST', '/api/auth/refresh', { token: t3 });
    assert.equal(refreshAfterRestart.status, 200, refreshAfterRestart.text);
    const t4 = refreshAfterRestart.body.token;
    assert.equal((await call(restarted, 'GET', '/api/auth/me', { token: t3 })).body.code, 'AUTH_SESSION_REVOKED');
    assert.equal((await call(restarted, 'GET', '/api/auth/me', { token: t4 })).status, 200);
    const logoutAfterRestart = await call(restarted, 'POST', '/api/auth/logout', { token: t4 });
    assert.equal(logoutAfterRestart.status, 200, logoutAfterRestart.text);
    assert.equal((await call(restarted, 'GET', '/api/auth/me', { token: t4 })).status, 401);

    /* 9. ADMIN_STUDENT_IDS 学号登录 → role=admin、姓名取 ADMIN_NAME */
    const admin = await call(restarted, 'POST', '/api/auth/login', { body: { studentId: 'admin', name: '任意填写' } });
    assert.equal(admin.status, 200, admin.text);
    assert.equal(admin.body.user.role, 'admin');
    assert.equal(admin.body.user.name, '运营管理员');
    assert.equal(admin.body.user.studentIdMasked, 'a***n');
    const adminMe = await call(restarted, 'GET', '/api/auth/me', { token: admin.body.token });
    assert.equal(adminMe.status, 200);
    assert.equal(adminMe.body.user.role, 'admin');
    const adminRow = withDb(dbPath, (db) => db.prepare('SELECT role, name FROM users WHERE id = ?').get(admin.body.user.id));
    assert.deepEqual({ role: adminRow.role, name: adminRow.name }, { role: 'admin', name: '运营管理员' });
  } finally {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AC-01 会话过期返回 AUTH_SESSION_EXPIRED 且不可刷新', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-auth-exp-'));
  const env = { DB_PATH: path.join(dir, 'auth.sqlite'), SESSION_TTL_MS: '1000' };
  let server = null;
  try {
    server = await startServer(env);
    const login = await call(server.base, 'POST', '/api/auth/login', { body: { studentId: '2023002', name: '王五' } });
    assert.equal(login.status, 200, login.text);
    const token = login.body.token;
    assert.equal((await call(server.base, 'GET', '/api/auth/me', { token })).status, 200);
    await sleep(1300);
    const expired = await call(server.base, 'GET', '/api/auth/me', { token });
    assert.equal(expired.status, 401, expired.text);
    assert.equal(expired.body.code, 'AUTH_SESSION_EXPIRED');
    assert.equal(expired.body.details.loginUrl, '/profile');
    const refresh = await call(server.base, 'POST', '/api/auth/refresh', { token });
    assert.equal(refresh.status, 401, refresh.text);
    assert.equal(refresh.body.code, 'AUTH_SESSION_EXPIRED');
    assert.equal((await call(server.base, 'POST', '/api/auth/logout', { token })).status, 401);
  } finally {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
