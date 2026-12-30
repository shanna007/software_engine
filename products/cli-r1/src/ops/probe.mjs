/**
 * 部署/测试用探测工具：解析 `server.started` 就绪日志、探测健康端点、等待就绪。
 * 仅使用 Node.js 内置能力（全局 fetch、AbortSignal.timeout、node:timers/promises）。
 */
import { setTimeout as delay } from 'node:timers/promises';

/** 解析单行 `server.started` 就绪日志；不匹配返回 null。 */
export function parseServerStartedLine(line) {
  if (typeof line !== 'string') return null;
  const text = line.trim();
  if (!text.startsWith('{')) return null;
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return null;
  }
  if (!record || record.event !== 'server.started') return null;
  const port = record.port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) return null;
  return record;
}

/** 从多行文本中提取最后一条 `server.started` 记录。 */
export function parseServerStartedText(text) {
  let found = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const record = parseServerStartedLine(line);
    if (record) found = record;
  }
  return found;
}

/** 由 `server.started` 记录构造可访问 base URL（IPv6 地址自动加方括号）。 */
export function baseUrlFromStarted(record) {
  const host = !record?.host || record.host === '0.0.0.0' || record.host === '::' ? '127.0.0.1' : record.host;
  const formatted = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${formatted}:${record.port}`;
}

function resolveFetch(fetchImpl) {
  const impl = fetchImpl ?? globalThis.fetch;
  if (typeof impl !== 'function') throw new TypeError('当前运行环境缺少 fetch 实现');
  return impl;
}

/**
 * 探测单个健康端点。
 * @returns {Promise<{ ok: boolean, status: number, body: any, url: string, error?: string }>}
 */
export async function probeEndpoint(baseUrl, pathname, { fetchImpl, timeoutMs = 3000 } = {}) {
  const url = new URL(pathname, baseUrl).toString();
  try {
    const response = await resolveFetch(fetchImpl)(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(Math.max(1, Math.trunc(Number(timeoutMs) || 3000))),
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body, url };
  } catch (error) {
    return { ok: false, status: 0, body: null, url, error: String(error?.message ?? error) };
  }
}

/** 同时探测 /healthz 与 /readyz。 */
export async function probeService(baseUrl, options = {}) {
  const [health, ready] = await Promise.all([
    probeEndpoint(baseUrl, '/healthz', options),
    probeEndpoint(baseUrl, '/readyz', options),
  ]);
  const healthy = health.status === 200 && health.body?.status === 'ok';
  const readyOk = ready.status === 200 && ready.body?.status === 'ready' && ready.body?.db === 'ok';
  return { baseUrl, healthy, ready: readyOk, ok: healthy && readyOk, health, readyz: ready };
}

/**
 * 轮询 /readyz 直到 200 ready 或超时；超时抛错并附带最后一次探测结果。
 */
export async function waitForReady(baseUrl, { timeoutMs = 15000, intervalMs = 100, fetchImpl } = {}) {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  let last = null;
  for (;;) {
    last = await probeEndpoint(baseUrl, '/readyz', { fetchImpl, timeoutMs: Math.min(2000, Math.max(250, timeoutMs)) });
    if (last.status === 200 && last.body?.status === 'ready') return last;
    if (Date.now() >= deadline) {
      const error = new Error(`等待服务就绪超时（${baseUrl}，最后状态 ${last.status}）`);
      error.lastResult = last;
      throw error;
    }
    await delay(Math.max(10, Math.trunc(Number(intervalMs) || 100)));
  }
}
