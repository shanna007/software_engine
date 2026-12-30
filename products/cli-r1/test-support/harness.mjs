// 测试支撑工具（位于 test/ 之外，避免被 `node --test` 当作测试文件执行）。
// 启动真实 src/web/server.mjs 进程（临时 DB_PATH / UPLOAD_DIR），提供 HTTP 调用与独立 SQLite 连接辅助。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const ROOT = process.cwd();
export const SERVER = path.join(ROOT, 'src', 'web', 'server.mjs');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 创建临时目录与 DB_PATH/UPLOAD_DIR 环境（测试结束调用 cleanup 删除）。 */
export function makeTempEnv(prefix = 'campus-w3-', extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbPath = path.join(dir, 'campus.sqlite');
  const uploadDir = path.join(dir, 'uploads');
  return {
    dir, dbPath, uploadDir,
    env: { DB_PATH: dbPath, UPLOAD_DIR: uploadDir, ...extraEnv },
    cleanup() {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 文件句柄延迟释放 */ }
    },
  };
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    const timer = setTimeout(() => {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
  });
}

/** 启动真实服务进程，解析 server.started 行拿到端口。 */
export function startServer(env) {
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
        resolve({
          child, port: record.port, base: `http://127.0.0.1:${record.port}`,
          stop: () => stopChild(child),
          logs: () => `${out}\n${err}`,
          records: () => `${out}\n${err}`.split(/\r?\n/).filter((l) => l.startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean),
        });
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

async function parseResponse(res) {
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* 非 JSON 保留 text */ }
  return { status: res.status, headers: res.headers, body, text };
}

/** 通用 HTTP 调用（JSON / 原始体 / 自定义头）；默认不跟随重定向以便断言 303。 */
export async function call(base, method, pathname, { token, cookie, body, raw, headers, redirect = 'manual' } = {}) {
  const finalHeaders = { ...(headers ?? {}) };
  if (token) finalHeaders.authorization = `Bearer ${token}`;
  if (cookie) finalHeaders.cookie = cookie;
  let payload = raw;
  if (raw === undefined && body !== undefined) {
    finalHeaders['content-type'] = finalHeaders['content-type'] ?? 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${base}${pathname}`, { method, headers: finalHeaders, body: payload, redirect });
  return parseResponse(res);
}

/** 提交 application/x-www-form-urlencoded 表单（浏览器表单动作）。 */
export async function postForm(base, pathname, fields = {}, { token, cookie, redirect = 'manual' } = {}) {
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${pathname}`, { method: 'POST', headers, body: new URLSearchParams(fields).toString(), redirect });
  return parseResponse(res);
}

/** 提交 multipart/form-data（使用 Node 内置 FormData/Blob；文件字段默认名为 images）。 */
export async function postMultipart(base, pathname, { fields = {}, files = [], token, cookie, redirect = 'manual' } = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  for (const file of files) {
    form.append(file.field ?? 'images', new Blob([file.buffer], { type: file.mimeType ?? 'image/png' }), file.fileName ?? 'image.png');
  }
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${base}${pathname}`, { method: 'POST', headers, body: form, redirect });
  return parseResponse(res);
}

/** 登录并返回 { token, user, res, cookie }。 */
export async function login(base, studentId, name, extra = {}) {
  const res = await call(base, 'POST', '/api/auth/login', { body: { studentId, name, ...extra } });
  const raw = res.headers.get('set-cookie') ?? '';
  return { res, token: res.body?.token, user: res.body?.user, cookie: raw.split(';')[0] };
}

/** 独立 SQLite 连接执行 fn(db)，结束后关闭（用于核对落库结果/直接造数）。 */
export function withDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return fn(db);
  } finally {
    db.close();
  }
}

/** 卖家发布 + 管理员审核通过，返回已上架商品。 */
export async function publishAndApprove(base, sellerToken, adminToken, product) {
  const created = await call(base, 'POST', '/api/products', { token: sellerToken, body: product });
  if (created.status !== 201) throw new Error(`发布商品失败 ${created.status}: ${created.text}`);
  const approved = await call(base, 'POST', `/api/admin/products/${created.body.product.id}/approve`, {
    token: adminToken, body: { reason: '审核通过' },
  });
  if (approved.status !== 200) throw new Error(`审核商品失败 ${approved.status}: ${approved.text}`);
  return approved.body.product;
}

/** 生成 RGBA 像素（由回调函数按 (x, y) 填写）。 */
export function makeRgba(width, height, paint) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = r & 255; data[i + 1] = g & 255; data[i + 2] = b & 255; data[i + 3] = a & 255;
    }
  }
  return { width, height, data };
}

/** 确定性伪随机数生成器（mulberry32），用于生成可复现的噪声像素。 */
export function prng(seed = 123456789) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
