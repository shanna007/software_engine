/**
 * Out-of-process HTTP health probes (FR-16). The supervisor, deployment
 * launcher and `--probe` CLI all verify a running server through its real
 * `/healthz` and `/readyz` endpoints instead of trusting "the port is open".
 */
import { LATEST_SCHEMA_VERSION } from '../shared/index.mjs';
import { HEALTH_PATHS, HEALTH_STATUS } from './health.mjs';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Turn a listen host into an address that is reachable from this machine. */
export function resolveProbeHost(host) {
  const value = String(host ?? '').trim();
  if (!value || value === '0.0.0.0') return '127.0.0.1';
  if (value === '::' || value === '[::]') return '[::1]';
  if (value.includes(':') && !value.startsWith('[')) return `[${value}]`;
  return value;
}

/** Build `http://host:port` for a listening server (port must be bound). */
export function buildBaseUrl({ host = '127.0.0.1', port, protocol = 'http' } = {}) {
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort <= 0) {
    throw new RangeError('buildBaseUrl requires a bound, positive port');
  }
  return `${protocol}://${resolveProbeHost(host)}:${numericPort}`;
}

async function fetchJson(url, timeoutMs, fetchImpl, errors) {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      errors.push(`${url}: invalid JSON body`);
    }
    return { status: response.status, json };
  } catch (error) {
    errors.push(`${url}: ${error?.name ?? 'Error'}`);
    return { status: 0, json: null };
  }
}

/**
 * Probe a running deployment. Never throws.
 * @param {string} baseUrl e.g. "http://127.0.0.1:3000"
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch, expectedSchemaVersion?: number }} [options]
 */
export async function probeHttp(baseUrl, {
  timeoutMs = 1500,
  fetchImpl = fetch,
  expectedSchemaVersion = LATEST_SCHEMA_VERSION,
} = {}) {
  const root = String(baseUrl ?? '').replace(/\/+$/, '');
  const result = {
    baseUrl: root,
    ok: false,
    healthy: false,
    ready: false,
    healthStatus: 0,
    readyStatus: 0,
    schemaVersion: 0,
    expectedSchemaVersion,
    errors: [],
  };
  if (!root) {
    result.errors.push('baseUrl is required');
    return result;
  }
  const health = await fetchJson(`${root}${HEALTH_PATHS.LIVE}`, timeoutMs, fetchImpl, result.errors);
  result.healthStatus = health.status;
  result.healthy = health.status === 200
    && health.json?.ok === true
    && health.json?.status === HEALTH_STATUS.OK;

  const ready = await fetchJson(`${root}${HEALTH_PATHS.READY}`, timeoutMs, fetchImpl, result.errors);
  result.readyStatus = ready.status;
  result.schemaVersion = Number(ready.json?.schemaVersion ?? 0) || 0;
  result.ready = ready.status === 200
    && ready.json?.ok === true
    && ready.json?.status === HEALTH_STATUS.READY
    && result.schemaVersion >= expectedSchemaVersion;

  result.ok = result.healthy && result.ready;
  return result;
}

/** Probe a `{host, port}` listening record returned by `server.listening`. */
export async function probeRuntime(target, options = {}) {
  let baseUrl;
  try {
    baseUrl = buildBaseUrl({ host: target?.host, port: target?.port });
  } catch (error) {
    return {
      baseUrl: '', ok: false, healthy: false, ready: false, healthStatus: 0, readyStatus: 0,
      schemaVersion: 0, expectedSchemaVersion: options.expectedSchemaVersion ?? LATEST_SCHEMA_VERSION,
      errors: [error?.message ?? 'invalid target'],
    };
  }
  return probeHttp(baseUrl, options);
}

/**
 * Poll until the deployment is ready or the deadline passes.
 * @param {{host?: string, port: number}|string} target runtime record or base URL
 */
export async function waitForReady(target, {
  timeoutMs = 8000,
  intervalMs = 150,
  probeOptions = {},
  now = () => Date.now(),
  sleepImpl = sleep,
} = {}) {
  const baseUrl = typeof target === 'string'
    ? target
    : buildBaseUrl({ host: target?.host, port: target?.port });
  const deadline = now() + timeoutMs;
  let attempts = 0;
  let last;
  for (;;) {
    attempts += 1;
    last = await probeHttp(baseUrl, probeOptions);
    if (last.ok) return { ...last, attempts };
    if (now() >= deadline) return { ...last, attempts };
    await sleepImpl(intervalMs);
  }
}
