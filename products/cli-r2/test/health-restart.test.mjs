// AC-12: FR-16 delivery package, health checks, empty-DB seed and restart recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../src/web/server.mjs';
import { ERROR_CODES, LATEST_SCHEMA_VERSION } from '../src/shared/index.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const makeDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-health-'));
  return { dir, dbPath: path.join(dir, 'app.db') };
};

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
        } catch { /* partial */ }
      }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`exited ${code}\n${stdout}\n${stderr}`)); });
  });
  let exited = false;
  child.once('exit', () => { exited = true; });
  return {
    base: `http://127.0.0.1:${listening.port}`, listening,
    get stdout() { return stdout; }, get stderr() { return stderr; },
    async stop() {
      if (exited) return;
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill(); await done;
    },
  };
}

function runToExit(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['src/web/server.mjs'], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

test('AC-12 package.json scripts/engines and README startup command', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.start, 'node src/web/server.mjs');
  assert.equal(pkg.scripts.test, 'node --test --test-force-exit --test-timeout=30000');
  assert.match(pkg.engines.node, />=\s*24/);
  assert.equal(pkg.type, 'module');
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0);
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('npm start'));
  assert.ok(readme.includes('node src/web/server.mjs'));
  assert.ok(readme.includes('DB_PATH'));
});

test('AC-12 missing DB_PATH exits with code 1 and DB_PATH_REQUIRED log', async () => {
  const env = { ...process.env, PORT: '0', HOST: '127.0.0.1' };
  delete env.DB_PATH;
  const result = await runToExit(env);
  assert.equal(result.code, 1);
  assert.ok(result.stdout.includes('server.start.failed'), result.stdout);
  assert.ok(result.stdout.includes(ERROR_CODES.DB_PATH_REQUIRED), result.stdout);
});

test('AC-12 empty DB seeds published SQLite rows, healthz/readyz and real keyword search', async () => {
  const { dbPath } = makeDb();
  const server = await launch({ DB_PATH: dbPath, PORT: '0' });
  try {
    assert.ok(server.listening.port > 0);
    assert.equal(server.listening.schemaVersion, LATEST_SCHEMA_VERSION);
    assert.equal(server.listening.host, '127.0.0.1');

    const health = await fetch(`${server.base}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, status: 'ok' });
    const ready = await fetch(`${server.base}/readyz`);
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { ok: true, status: 'ready', schemaVersion: 3 });

    const db = new DatabaseSync(dbPath);
    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
    assert.deepEqual(migrations, [1, 2, 3]);
    const products = db.prepare('SELECT * FROM products ORDER BY id').all();
    assert.ok(products.length >= 3 && products.length <= 5, `expected 3-5 seed products, got ${products.length}`);
    assert.ok(products.every((p) => p.status === 'published' && p.stock > 0));
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'product_fts%'",
    ).all().map((r) => r.name);
    assert.ok(tables.length >= 3, `user tables: ${tables.join(',')}`);
    for (const required of ['users', 'sessions', 'products', 'cart_items', 'orders', 'payments', 'payment_callbacks', 'audit_logs']) {
      assert.ok(tables.includes(required), `missing table ${required}`);
    }
    // A freshly inserted SQLite row must be searchable: results are not hardcoded samples.
    const sellerId = products[0].seller_id;
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT INTO products (seller_id, title, description, condition_grade, price_cents, stock, category,
        department, campus, status, published_at, created_at, updated_at)
      VALUES (?, '独一无二量子计算导论', '动态写入 SQLite 的搜索验证商品', 'good', 12345, 3, 'textbooks',
        '物理学院', '主校区', 'published', ?, ?, ?)
    `).run(sellerId, nowIso, nowIso, nowIso);
    db.close();

    const list = await fetch(`${server.base}/products`);
    assert.equal(list.status, 200);
    const html = await list.text();
    assert.match(html, /<form[^>]+method="get"[^>]+action="\/products"/);
    assert.match(html, /name="keyword"/);
    assert.match(html, /高等数学/);
    assert.match(html, /action="\/cart\/items"/);
    const filtered = await (await fetch(`${server.base}/products?keyword=${encodeURIComponent('量子计算')}`)).text();
    assert.ok(filtered.includes('独一无二量子计算导论'));
    assert.ok(!filtered.includes('山地自行车'));
    const shortKeyword = await (await fetch(`${server.base}/products?keyword=${encodeURIComponent('数学')}`)).text();
    assert.ok(shortKeyword.includes('高等数学'));
    assert.ok(!shortKeyword.includes('独一无二量子计算导论'));
    const countBeforeRestart = products.length + 1;

    await server.stop();
    const restarted = await launch({ DB_PATH: dbPath, PORT: '0' });
    try {
      const db2 = new DatabaseSync(dbPath, { readOnly: true });
      assert.deepEqual(db2.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version), [1, 2, 3]);
      assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM products').get().n, countBeforeRestart);
      assert.equal(db2.prepare("SELECT COUNT(*) AS n FROM products WHERE title LIKE '%高等数学%'").get().n, 1);
      db2.close();
      assert.equal((await fetch(`${restarted.base}/readyz`)).status, 200);
    } finally {
      await restarted.stop();
    }
  } finally {
    await server.stop();
  }
});

test('AC-12 abrupt restart preserves accounts, sessions and audit; in-process close releases DB', async () => {
  const { dbPath } = makeDb();
  const first = await launch({ DB_PATH: dbPath, SESSION_SECRET: 'health-secret' });
  let cookie;
  let userId;
  try {
    const login = await fetch(`${first.base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ studentId: '2024501', name: '重启测试' }),
    });
    assert.equal(login.status, 200);
    cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    userId = (await login.json()).data.user.id;
  } finally {
    await first.stop(); // abrupt process termination, no graceful shutdown hook
  }
  const second = await launch({ DB_PATH: dbPath, PORT: '0', SESSION_SECRET: 'health-secret' });
  try {
    const me = await fetch(`${second.base}/api/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).data.user.id, userId);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM users').get().n >= 2);
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n >= 1);
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n >= 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 3);
    db.close();
    assert.equal((await fetch(`${second.base}/readyz`)).status, 200);
  } finally {
    await second.stop();
  }
  // Direct production startServer()/close() pair on the same DB file (graceful path).
  const handle = await startServer({ env: { ...process.env, DB_PATH: dbPath, PORT: '0', HOST: '127.0.0.1', SESSION_SECRET: 'health-secret' } });
  try {
    assert.equal((await fetch(`http://127.0.0.1:${handle.port}/healthz`)).status, 200);
    assert.equal(handle.db.prepare('SELECT 1 AS ok').get().ok, 1);
  } finally {
    await handle.close();
  }
  const verify = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(verify.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 3);
  verify.close();
});
