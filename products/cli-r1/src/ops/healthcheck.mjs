/**
 * 部署自检 CLI：探测运行中服务的 `/healthz` 与 `/readyz`。
 *
 * 用法：
 *   node src/ops/healthcheck.mjs --base http://127.0.0.1:3000
 *   node src/ops/healthcheck.mjs --base=http://127.0.0.1:3000 --timeout=2000
 *   HEALTH_URL=http://127.0.0.1:3000 node src/ops/healthcheck.mjs
 *   HOST=127.0.0.1 PORT=3000 node src/ops/healthcheck.mjs
 * 退出码：0 表示健康且就绪；1 表示任一检查失败。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../shared/config.mjs';
import { probeService } from './probe.mjs';

const DEFAULT_TIMEOUT_MS = 3000;

/** 解析 `--name value` 与 `--name=value` 两种形式；未提供返回 null。 */
function readOption(argv, name) {
  const prefix = `--${name}=`;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? '');
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
    if (arg === `--${name}` && i + 1 < argv.length) return String(argv[i + 1]);
  }
  return null;
}

function parseTimeoutMs(argv) {
  const raw = readOption(argv, 'timeout');
  if (raw === null || String(raw).trim() === '') return DEFAULT_TIMEOUT_MS;
  const value = Number(String(raw).trim());
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(1, Math.trunc(value));
}

function parseBaseUrl(argv, env) {
  const fromArg = readOption(argv, 'base');
  const explicit = (fromArg !== null && fromArg.trim() ? fromArg : null) || env.HEALTH_URL || env.SERVICE_URL;
  if (explicit) return String(explicit).trim().replace(/\/+$/, '');
  const config = loadConfig(env);
  const host = !config.host || config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  const formatted = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${formatted}:${config.port}`;
}

export async function runHealthcheck(argv = process.argv.slice(2), env = process.env) {
  const baseUrl = parseBaseUrl(argv, env);
  const result = await probeService(baseUrl, { timeoutMs: parseTimeoutMs(argv) });
  return { exitCode: result.ok ? 0 : 1, result };
}

/** 写出一行 JSON，并在数据真正刷出后再退出，避免 Windows 管道截断输出。 */
function writeLineAndExit(stream, line, exitCode) {
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    process.exit(exitCode);
  };
  try {
    stream.write(line, done);
  } catch {
    done();
  }
  // 极端情况下（流已关闭）回调可能不会触发，兜底确保进程退出。
  const timer = setTimeout(done, 2000);
  timer.unref?.();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runHealthcheck()
    .then(({ exitCode, result }) => {
      writeLineAndExit(process.stdout, `${JSON.stringify({ ts: new Date().toISOString(), ...result })}\n`, exitCode);
    })
    .catch((error) => {
      const line = `${JSON.stringify({ ts: new Date().toISOString(), ok: false, error: String(error?.message ?? error) })}\n`;
      writeLineAndExit(process.stderr, line, 1);
    });
}
