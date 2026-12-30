// AC-01: FR-01 campus identity binding and refreshable/revocable session tokens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../src/web/server.mjs';
import { ERROR_CODES, signCampusTicket } from '../src/shared/index.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-auth-'));
  return { dir, dbPath: path.join(dir, 'app.db') };
}

async function launch(env) {
  const child = spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = ''; let stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const listening = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`start timeout\n${stdout}\n${stderr}`)), 10000);
    child.stdout.on('data', () => {
      for (const line of stdout.split('\n')) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === 'server.listening') { clearTimeout(timer); resolve(parsed); return; }
        } catch { /* partial line */ }
      }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`exited ${code}\n${stdout}\n${stderr}`)); });
  });
  let exited = false;
  child.once('exit', () => { exited = true; });
  return {
    base: `http://127.0.0.1:${listening.port}`,
    get stdout() { return stdout; }, get stderr() { return stderr; },
    async stop() {
      if (exited) return;
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill(); await done;
    },
  };
}

function cookiesFrom(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const map = {};
  for (const item of list) {
    const [pair] = item.split(';');
    const index = pair.indexOf('=');
    map[pair.slice(0, index)] = pair.slice(index + 1);
  }
  return map;
}
const toCookie = (map) => Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');

async function req(base, method, pathname, { cookie, body, form } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (form !== undefined) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(base + pathname, { method, redirect: 'manual', headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* html */ }
  return { res, status: res.status, location: res.headers.get('location'), text, json };
}
test('AC-01 form login issues cookies, masks student id, encrypts PII at rest', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath, PII_ENCRYPTION_KEY: 'pii-secret-auth', SESSION_SECRET: 'sess-secret-auth' });
  try {
    const profile = await req(server.base, 'GET', '/profile');
    assert.equal(profile.status, 200);
    assert.match(profile.text, /action="\/auth\/login"/);
    assert.match(profile.text, /name="studentId"/);
    assert.match(profile.text, /name="name"/);
    assert.match(profile.text, /<button type="submit">登录<\/button>/);
    assert.doesNotMatch(profile.text, /type="password"/);

    const login = await req(server.base, 'POST', '/auth/login', { form: { studentId: '2024001', name: '张三', next: '/profile' } });
    assert.equal(login.status, 303);
    assert.equal(login.location, '/profile');
    const setCookies = login.res.headers.getSetCookie();
    assert.ok(setCookies.some((c) => c.startsWith('cm_session=') && c.includes('HttpOnly')));
    assert.ok(setCookies.some((c) => c.startsWith('cm_refresh=') && c.includes('HttpOnly')));
    const cookieMap = cookiesFrom(login.res);
    const cookie = toCookie(cookieMap);
    const accessToken = decodeURIComponent(cookieMap.cm_session);

    const me = await req(server.base, 'GET', '/api/auth/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.data.user.name, '张三');
    assert.equal(me.json.data.user.studentIdMasked, '20****01');
    assert.equal(me.json.data.user.role, 'student');
    assert.equal(me.json.data.user.creditScore, 100);
    assert.ok(!me.text.includes('2024001'));

    const loggedInProfile = await req(server.base, 'GET', '/profile', { cookie });
    assert.equal(loggedInProfile.status, 200);
    assert.match(loggedInProfile.text, /20\*\*\*\*01/);
    assert.match(loggedInProfile.text, /action="\/auth\/logout"/);
    assert.ok(!loggedInProfile.text.includes('2024001'));
    assert.ok(!loggedInProfile.text.includes('action="/auth/login"'));

    const home = await req(server.base, 'GET', '/', { cookie });
    assert.equal(home.status, 200);
    assert.ok(!home.text.includes('2024001'));

    const db = new DatabaseSync(dbPath);
    const row = db.prepare("SELECT * FROM users WHERE name = '张三'").get();
    assert.ok(row);
    assert.notEqual(row.student_id_enc, '2024001');
    assert.ok(!row.student_id_enc.includes('2024001'));
    assert.match(row.student_id_hash, /^[a-f0-9]{64}$/);
    assert.equal(row.student_id_masked, '20****01');
    const columns = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    assert.ok(!columns.some((name) => name.toLowerCase().includes('password')));
    const session = db.prepare('SELECT * FROM sessions WHERE user_id = ?').get(row.id);
    assert.ok(session);
    assert.ok(!JSON.stringify(session).includes(accessToken));
    assert.ok(session.access_token_hash && session.refresh_token_hash);
    const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'auth.login' AND actor_id = ?").get(row.id);
    assert.ok(audit);
    db.close();

    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.ok(!server.stdout.includes('2024001'));
    assert.ok(!server.stdout.includes(accessToken));
    assert.ok(server.stdout.includes('"event":"auth.login"'));
  } finally {
    await server.stop();
  }
});
test('AC-01 same studentId reuses one binding; different name is rejected with 409', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath, ADMIN_STUDENT_IDS: 'admin001,2024002' });
  try {
    const first = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024002', name: 'Alice Wang' } });
    assert.equal(first.status, 200);
    assert.equal(first.json.data.created, true);
    assert.equal(first.json.data.user.role, 'admin'); // ADMIN_STUDENT_IDS is resolved on every login
    const second = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024002', name: 'alice wang' } });
    assert.equal(second.status, 200);
    assert.equal(second.json.data.created, false);
    assert.equal(second.json.data.user.id, first.json.data.user.id);

    const db = new DatabaseSync(dbPath);
    const sessionsBefore = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
    const usersBefore = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const mismatch = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024002', name: '冒名顶替者' } });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.json.error.code, ERROR_CODES.IDENTITY_MISMATCH);
    assert.equal(mismatch.res.headers.getSetCookie().length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, sessionsBefore);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, usersBefore);
    db.close();

    const student = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024100', name: '普通学生' } });
    assert.equal(student.status, 200);
    assert.equal(student.json.data.user.role, 'student');
    assert.equal(student.json.data.user.roleLabel, '学生');
  } finally {
    await server.stop();
  }
});

test('AC-01 strict campus SSO mode requires a valid signed ticket', async () => {
  const { dbPath } = makeDb();
  const secret = 'sso-strict-secret-for-tests';
  const server = await launch({ DB_PATH: dbPath, CAMPUS_SSO_MODE: 'strict', CAMPUS_SSO_SECRET: secret });
  try {
    const missing = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024003', name: '王五' } });
    assert.equal(missing.status, 401);
    assert.equal(missing.json.error.code, ERROR_CODES.AUTH_SSO_REQUIRED);
    assert.equal(missing.res.headers.getSetCookie().length, 0);

    const bad = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024003', name: '王五', ssoTicket: 'bad.ticket' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.json.error.code, ERROR_CODES.AUTH_TICKET_INVALID);

    const ticket = signCampusTicket({ studentId: '2024003', name: '王五' }, secret);
    const ok = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024003', name: '王五', ssoTicket: ticket } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.user.name, '王五');
    assert.ok(ok.res.headers.getSetCookie().some((c) => c.startsWith('cm_session=')));

    const formTicket = signCampusTicket({ studentId: '2024004', name: '赵六' }, secret);
    const form = await req(server.base, 'POST', '/auth/login', { form: { studentId: '2024004', name: '赵六', ssoTicket: formTicket, next: '/cart' } });
    assert.equal(form.status, 303);
    assert.equal(form.location, '/cart');
  } finally {
    await server.stop();
  }
});

test('AC-01 refresh rotates tokens, logout revokes the session; anonymous me is 401', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath });
  try {
    const anon = await req(server.base, 'GET', '/api/auth/me');
    assert.equal(anon.status, 401);
    assert.equal(anon.json.error.code, ERROR_CODES.AUTH_REQUIRED);

    const login = await req(server.base, 'POST', '/api/auth/login', { body: { studentId: '2024005', name: '钱七' } });
    assert.equal(login.status, 200);
    const oldCookies = cookiesFrom(login.res);
    const oldCookie = toCookie(oldCookies);

    const refreshed = await req(server.base, 'POST', '/api/auth/refresh', { cookie: oldCookie });
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.equal(refreshed.json.data.user.studentIdMasked, '20****05');
    const newCookies = cookiesFrom(refreshed.res);
    assert.notEqual(newCookies.cm_session, oldCookies.cm_session);
    assert.notEqual(newCookies.cm_refresh, oldCookies.cm_refresh);
    const newCookie = toCookie(newCookies);

    const oldAccess = await req(server.base, 'GET', '/api/auth/me', { cookie: `cm_session=${oldCookies.cm_session}` });
    assert.equal(oldAccess.status, 401);
    assert.equal(oldAccess.json.error.code, ERROR_CODES.AUTH_REQUIRED);
    const oldRefresh = await req(server.base, 'POST', '/api/auth/refresh', { cookie: `cm_refresh=${oldCookies.cm_refresh}` });
    assert.equal(oldRefresh.status, 401);
    assert.equal(oldRefresh.json.error.code, ERROR_CODES.AUTH_REFRESH_INVALID);
    const newMe = await req(server.base, 'GET', '/api/auth/me', { cookie: newCookie });
    assert.equal(newMe.status, 200);

    const logout = await req(server.base, 'POST', '/api/auth/logout', { cookie: newCookie });
    assert.equal(logout.status, 200);
    assert.equal(logout.json.data.revoked, true);
    assert.ok(logout.res.headers.getSetCookie().some((c) => c.startsWith('cm_session=;') && c.includes('Max-Age=0')));

    const afterLogout = await req(server.base, 'GET', '/api/auth/me', { cookie: newCookie });
    assert.equal(afterLogout.status, 401);
    const refreshAfterLogout = await req(server.base, 'POST', '/api/auth/refresh', { cookie: `cm_refresh=${newCookies.cm_refresh}` });
    assert.equal(refreshAfterLogout.status, 401);
    const anonLogout = await req(server.base, 'POST', '/api/auth/logout');
    assert.equal(anonLogout.status, 200);
    assert.equal(anonLogout.json.data.revoked, false);

    const db = new DatabaseSync(dbPath);
    const rows = db.prepare('SELECT revoked_at FROM sessions').all();
    assert.ok(rows.length >= 1);
    assert.ok(rows.every((row) => row.revoked_at));
    const actions = db.prepare("SELECT action FROM audit_logs WHERE action LIKE 'auth.%'").all().map((r) => r.action);
    assert.ok(actions.includes('auth.login') && actions.includes('auth.refresh') && actions.includes('auth.logout'));
    db.close();
  } finally {
    await server.stop();
  }
});

test('AC-01 sessions survive an abrupt process restart (SQLite-backed)', async () => {
  const { dbPath } = makeDb();
  const first = await launch({ DB_PATH: dbPath, SESSION_SECRET: 'restart-secret' });
  let cookie;
  let userId;
  try {
    const login = await req(first.base, 'POST', '/api/auth/login', { body: { studentId: '2024006', name: '孙八' } });
    assert.equal(login.status, 200);
    cookie = toCookie(cookiesFrom(login.res));
    userId = login.json.data.user.id;
  } finally {
    await first.stop();
  }
  const second = await launch({ DB_PATH: dbPath, SESSION_SECRET: 'restart-secret' });
  try {
    const me = await req(second.base, 'GET', '/api/auth/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.data.user.id, userId);
    assert.equal(me.json.data.user.name, '孙八');
    const again = await req(second.base, 'POST', '/api/auth/login', { body: { studentId: '2024006', name: '孙八' } });
    assert.equal(again.json.data.created, false);
    assert.equal(again.json.data.user.id, userId);
  } finally {
    await second.stop();
  }
  // startServer() imported directly from the production module also works on the same DB.
  const handle = await startServer({ env: { ...process.env, DB_PATH: dbPath, PORT: '0', HOST: '127.0.0.1', SESSION_SECRET: 'restart-secret' } });
  try {
    const me = await req(`http://127.0.0.1:${handle.port}`, 'GET', '/api/auth/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.data.user.id, userId);
  } finally {
    await handle.close();
  }
});
