// AC-12（FR-16 / NFR-07）：健康检查 /healthz /readyz、数据库不可用 503、守护进程异常退出自动重启并恢复会话与业务数据、停止信号后以 0 退出不再重启。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, makeTempEnv, startServer, call, login, publishAndApprove, sleep } from '../test-support/harness.mjs';
import { startServer as startInProcess } from '../src/web/server.mjs';

const START_ENTRY = path.join(ROOT, 'src', 'ops', 'start.mjs');
const HEALTHCHECK_ENTRY = path.join(ROOT, 'src', 'ops', 'healthcheck.mjs');
const ENV = { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员', PAYMENT_WEBHOOK_SECRET: 'health-restart-test-secret' };

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
};

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function until(check, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await sleep(50);
  }
}

async function probe(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* 非 JSON 保留 null */ }
    return { status: res.status, headers: res.headers, body };
  } catch {
    return { status: 0, headers: new Headers(), body: null };
  }
}

/** 启动真实守护入口 src/ops/start.mjs（Windows 下经 IPC 触发其已注册的信号处理器，POSIX 可直接发信号）。 */
function spawnDaemon(env) {
  const code = [
    `import ${JSON.stringify(pathToFileURL(START_ENTRY).href)};`,
    "process.on('message', (msg) => { if (msg === 'stop') process.emit('SIGTERM', 'SIGTERM'); });",
    "if (typeof process.send === 'function') process.send('wrapper-ready');",
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
    cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  const state = { child, out: '', err: '', started: [], ready: false, exited: null };
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    state.out += chunk.toString('utf8');
    buffer += chunk.toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const record = JSON.parse(line);
        if (record?.event === 'server.started') state.started.push(record);
      } catch { /* 忽略非 JSON 行 */ }
    }
  });
  child.stderr.on('data', (chunk) => { state.err += chunk.toString('utf8'); });
  child.on('message', (msg) => { if (msg === 'wrapper-ready') state.ready = true; });
  child.once('exit', (code2, signal) => { state.exited = { code: code2, signal }; });
  state.logs = () => `stdout:\n${state.out}\nstderr:\n${state.err}`;
  return state;
}

/** 异步运行 CLI（避免 spawnSync 阻塞同进程内的被测 HTTP 服务事件循环）。 */
function runCli(args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } reject(new Error(`CLI 超时: ${args.join(' ')}`)); }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

function readPid(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return /^\d+$/.test(text) ? Number(text) : null;
  } catch {
    return null;
  }
}

async function stopDaemon(daemon, pidFile) {
  if (daemon.exited) return daemon.exited;
  if (process.platform === 'win32') {
    try { daemon.child.send('stop'); } catch { /* IPC 已关闭 */ }
  } else {
    try { daemon.child.kill('SIGTERM'); } catch { /* 已退出 */ }
  }
  const timer = setTimeout(() => {
    try { daemon.child.kill('SIGKILL'); } catch { /* 已退出 */ }
    const pid = readPid(pidFile);
    if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ } }
  }, 8000);
  await until(() => Boolean(daemon.exited), '守护进程退出', 12000);
  clearTimeout(timer);
  return daemon.exited;
}

test('AC-12 健康检查：/healthz、/readyz、healthcheck CLI，数据库不可用时 /readyz 返回 503', async () => {
  const env = makeTempEnv('campus-w6-health-', ENV);
  const inst = await startInProcess({ env: { ...env.env, HOST: '127.0.0.1', PORT: '0', LOG_LEVEL: 'info' } });
  const base = `http://127.0.0.1:${inst.port}`;
  try {
    const health = await probe(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.match(String(health.headers.get('content-type')), /application\/json/);
    assert.equal(health.body?.status, 'ok');
    assert.ok(Number.isInteger(health.body?.uptimeSeconds) && health.body.uptimeSeconds >= 0, `uptimeSeconds 必须为整数 ≥0: ${JSON.stringify(health.body)}`);

    const ready = await probe(`${base}/readyz`);
    assert.equal(ready.status, 200);
    assert.equal(ready.body?.status, 'ready');
    assert.equal(ready.body?.db, 'ok');
    assert.ok(Number.isInteger(ready.body?.migrations) && ready.body.migrations >= 1, `migrations 必须为整数 ≥1: ${JSON.stringify(ready.body)}`);

    assert.ok(fs.existsSync(env.dbPath) && fs.statSync(env.dbPath).size > 0, 'DB_PATH 指向的真实 SQLite 文件必须存在且非空');

    const cli = await runCli([HEALTHCHECK_ENTRY, '--base', base]);
    assert.equal(cli.code, 0, `healthcheck CLI 退出码应为 0: ${cli.stdout}\n${cli.stderr}`);
    const report = JSON.parse(cli.stdout.trim().split(/\r?\n/).pop());
    assert.deepEqual([report.ok, report.healthy, report.ready], [true, true, true]);
    assert.deepEqual([report.health?.status, report.health?.body?.status, report.readyz?.status, report.readyz?.body?.status], [200, 'ok', 200, 'ready']);

    // 数据库连接关闭/不可查询（真实 SQLite 连接失效）→ /readyz 503 not_ready，/healthz 仍 200（存活检查不查库）
    inst.db.close();
    const notReady = await probe(`${base}/readyz`);
    assert.equal(notReady.status, 503, JSON.stringify(notReady.body));
    assert.deepEqual(notReady.body, { status: 'not_ready', db: 'error' });
    const stillAlive = await probe(`${base}/healthz`);
    assert.equal(stillAlive.status, 200);
    assert.equal(stillAlive.body?.status, 'ok');
  } finally {
    await inst.close();
    env.cleanup();
  }
});

test('AC-12 守护进程强杀后自动重启：同一 DB_PATH 恢复会话与业务数据，停止信号后以 0 退出不再重启', async () => {
  const env = makeTempEnv('campus-w6-daemon-', { ...ENV, LOG_LEVEL: 'info' });
  const port = await getFreePort();
  const daemonEnv = { ...env.env, HOST: '127.0.0.1', PORT: String(port) };
  const pidFile = path.join(env.dir, 'server.pid');
  const base = `http://127.0.0.1:${port}`;
  let daemon = spawnDaemon(daemonEnv);
  let childPid = null;
  try {
    await until(() => daemon.ready && daemon.started.length >= 1 && readPid(pidFile), '守护进程首次启动（server.started + server.pid）', 20000);
    childPid = readPid(pidFile);
    assert.ok(Number.isInteger(childPid) && childPid > 0);
    assert.notEqual(childPid, daemon.child.pid, 'server.pid 必须是守护进程拉起的 Web 服务子进程 PID');
    assert.equal(daemon.started[0].port, port);
    assert.equal(daemon.started[0].host, '127.0.0.1');
    assert.ok(alive(childPid));
    assert.ok(fs.existsSync(env.dbPath) && fs.statSync(env.dbPath).size > 0);

    const health = await probe(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(health.body?.status, 'ok');
    const ready = await probe(`${base}/readyz`);
    assert.equal(ready.status, 200);
    assert.deepEqual([ready.body?.status, ready.body?.db], ['ready', 'ok']);
    assert.ok(Number.isInteger(ready.body?.migrations) && ready.body.migrations >= 1);

    // 写入会话与业务数据（登录、商品审核上架、购物车）
    const admin = await login(base, 'admin', '任意');
    const seller = await login(base, '2023721', '重启卖家');
    const buyer = await login(base, '2023722', '重启买家');
    for (const who of [admin, seller, buyer]) assert.equal(who.res.status, 200, who.res.text);
    const product = await publishAndApprove(base, seller.token, admin.token, {
      title: '重启恢复教材', description: '守护进程重启验证', condition: 'good', price: '12.50', campus: '东校区', stock: 4,
    });
    assert.equal(product.priceCents, 1250);
    const cartAdd = await call(base, 'POST', '/api/cart/items', { token: buyer.token, body: { productId: product.id, quantity: 2 } });
    assert.ok(cartAdd.status >= 200 && cartAdd.status < 300, cartAdd.text);
    const dbBefore = readDbSummary(env.dbPath);
    assert.deepEqual([dbBefore.users, dbBefore.sessions, dbBefore.products, dbBefore.cartItems], [3, 3, 1, 1]);

    // 强杀 Web 服务子进程 → 守护进程无人工干预自动拉起新 PID
    try { process.kill(childPid, 'SIGKILL'); } catch { spawnSync('taskkill', ['/PID', String(childPid), '/T', '/F'], { stdio: 'ignore' }); }
    const newPid = await until(() => {
      const current = readPid(pidFile);
      return current && current !== childPid && alive(current) ? current : null;
    }, '强杀后自动拉起新 PID', 20000);
    await until(async () => (await probe(`${base}/readyz`)).status === 200, '重启后 /readyz 200', 15000);
    await until(() => daemon.started.length >= 2, '重启后新的 server.started 行', 10000);
    assert.notEqual(newPid, childPid);
    assert.equal(alive(childPid), false, '旧子进程应已退出');
    const latest = daemon.started[daemon.started.length - 1];
    assert.deepEqual([latest.port, latest.host], [port, '127.0.0.1']);
    assert.equal(readPid(pidFile), newPid);

    // 重启恢复：原会话 token 仍有效，业务数据（商品、购物车）可读且与重启前一致
    const me = await call(base, 'GET', '/api/auth/me', { token: buyer.token });
    assert.equal(me.status, 200, `${me.text}\n${daemon.logs()}`);
    assert.equal(me.body.user.id, buyer.user.id);
    const cart = await call(base, 'GET', '/api/cart', { token: buyer.token });
    assert.equal(cart.status, 200, cart.text);
    assert.equal(cart.body.items.length, 1);
    assert.deepEqual([cart.body.items[0].productId, cart.body.items[0].quantity, cart.body.items[0].subtotalCents, cart.body.totalCents], [product.id, 2, 2500, 2500]);
    const view = await call(base, 'GET', `/api/products/${product.id}`);
    assert.equal(view.status, 200, view.text);
    assert.deepEqual([view.body.product.priceCents, view.body.product.stock, view.body.product.status], [1250, 4, 'on_sale']);
    const dbAfter = readDbSummary(env.dbPath);
    assert.deepEqual(dbAfter, dbBefore, '重启不得丢失或重复账号/会话/商品/购物车数据');
    assert.equal(childPid && alive(childPid), false);

    // 停止信号：守护进程转发信号给子进程、清理 PID 文件、以 0 退出且不再重启
    const startedBeforeStop = daemon.started.length;
    const exit = await stopDaemon(daemon, pidFile);
    assert.equal(exit.code, 0, `停止信号后守护进程应以 0 退出，实际 code=${exit.code} signal=${exit.signal}\n${daemon.logs()}`);
    assert.equal(exit.signal, null);
    assert.equal(fs.existsSync(pidFile), false, '正常停止后应删除 server.pid');
    assert.equal(alive(newPid), false, '停止后子进程不应存活');
    await sleep(1200);
    assert.equal(daemon.started.length, startedBeforeStop, '收到停止信号后不得再次拉起服务');
    const afterStop = await probe(`${base}/healthz`);
    assert.equal(afterStop.status, 0, '停止后端口不应继续提供服务');
  } finally {
    if (!daemon.exited) {
      try { daemon.child.send('stop'); } catch { /* ignore */ }
      await until(() => Boolean(daemon.exited), '清理守护进程', 5000).catch(() => {
        try { daemon.child.kill('SIGKILL'); } catch { /* ignore */ }
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(daemon.child.pid), '/T', '/F'], { stdio: 'ignore' });
      });
    }
    const leftover = readPid(pidFile);
    if (leftover && alive(leftover)) { try { process.kill(leftover, 'SIGKILL'); } catch { /* ignore */ } }
    await sleep(100);
    env.cleanup();
  }
});

function readDbSummary(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    return {
      users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
      sessions: db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL").get().n,
      products: db.prepare('SELECT COUNT(*) AS n FROM products').get().n,
      cartItems: db.prepare('SELECT COUNT(*) AS n FROM cart_items').get().n,
    };
  } finally {
    db.close();
  }
}
