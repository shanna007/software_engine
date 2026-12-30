/**
 * Deployment launcher & ops CLI (FR-16).
 *
 *   node src/ops/start.mjs                 preflight + supervised server (auto-restart)
 *   node src/ops/start.mjs --check         preflight only, prints the deployment plan JSON
 *   node src/ops/start.mjs --probe [url]   probes /healthz + /readyz of a running server
 *   node src/ops/start.mjs --backup [dir]  online VACUUM INTO snapshot of DB_PATH
 *
 * `npm start` still runs `src/web/server.mjs` directly; this launcher is the
 * optional process-manager layer for hosts without systemd/Windows Service.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AppError, ERROR_CODES, logEvent } from '../shared/index.mjs';
import { backupDatabase } from './backup.mjs';
import { HEALTH_PATHS, REQUIRED_TABLES } from './health.mjs';
import { runPreflight } from './preflight.mjs';
import { buildBaseUrl, probeHttp } from './probe.mjs';
import { DEFAULT_RESTART_POLICY, SERVER_ENTRY, createSupervisor } from './supervisor.mjs';

export const OPS_START_TIMEOUT_MS = 20_000;

/** Serializable description of how this deployment will run and be probed. */
export function buildDeploymentPlan({ env = process.env, preflight } = {}) {
  const checked = preflight ?? runPreflight({ env });
  return {
    ok: true,
    serverEntry: SERVER_ENTRY,
    startCommand: 'npm start',
    supervisorCommand: 'node src/ops/start.mjs',
    node: process.version,
    nodeEnv: checked.config.nodeEnv,
    ssoMode: checked.config.ssoMode,
    dbPath: checked.dbPath,
    dbDir: checked.dbDir,
    uploadDir: checked.uploadDir,
    freshDatabase: checked.freshDatabase,
    host: checked.config.host,
    port: checked.config.port,
    endpoints: { health: HEALTH_PATHS.LIVE, readiness: HEALTH_PATHS.READY },
    requiredTables: [...REQUIRED_TABLES],
    restartPolicy: { ...DEFAULT_RESTART_POLICY },
    warnings: [...checked.warnings],
  };
}

function writeJson(stream, payload) {
  try {
    stream.write(`${JSON.stringify(payload)}\n`);
  } catch {
    // stdout closed: nothing useful left to do
  }
}

/**
 * Run preflight and start the supervised server. Resolves once the first
 * generation passed `/healthz` + `/readyz`; rejects if the supervisor gives
 * up or the startup timeout elapses (after cleaning up the child process).
 */
export async function startDeployment({
  env = process.env,
  policy = {},
  log,
  stdout = process.stdout,
  stderr = process.stderr,
  preflight,
  startTimeoutMs = OPS_START_TIMEOUT_MS,
} = {}) {
  const checked = preflight ?? runPreflight({ env });
  const plan = buildDeploymentPlan({ env, preflight: checked });
  // Supervisor events and child output share the same stdout stream.
  const emitLog = log ?? ((event, fields) => logEvent(event, fields, { stream: stdout }));
  const supervisor = createSupervisor({
    entry: plan.serverEntry,
    env,
    cwd: process.cwd(),
    policy,
    log: emitLog,
    stdout,
    stderr,
  });
  const firstReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AppError(ERROR_CODES.CONFIG_ERROR, {
        message: `服务未在 ${startTimeoutMs}ms 内通过健康检查`,
      }));
    }, startTimeoutMs);
    const finish = (fn, value) => { clearTimeout(timer); fn(value); };
    supervisor.once('ready', (info) => finish(resolve, info));
    supervisor.once('failed', (info) => finish(reject, new AppError(ERROR_CODES.CONFIG_ERROR, {
      message: `服务连续异常退出（code=${info.code}, signal=${info.signal}）`,
    })));
  });
  emitLog('ops.deployment.starting', {
    dbPath: plan.dbPath, host: plan.host, port: plan.port, freshDatabase: plan.freshDatabase,
  });
  supervisor.start();
  try {
    const info = await firstReady;
    const status = supervisor.getStatus();
    emitLog('ops.deployment.ready', {
      host: info.host, port: info.port, schemaVersion: info.schemaVersion,
      totalStarts: status.totalStarts, totalRestarts: status.totalRestarts,
    });
    // `listening` is the first generation; `currentListening` / `baseUrl`
    // always follow the newest generation (important when PORT=0 is used).
    const currentListening = () => supervisor.getStatus().listening ?? info;
    return {
      plan,
      supervisor,
      listening: info,
      get currentListening() { return currentListening(); },
      get baseUrl() { return buildBaseUrl(currentListening()); },
      stop: (options) => supervisor.stop(options),
    };
  } catch (error) {
    try { await supervisor.stop({ signal: 'SIGKILL' }); } catch { /* best effort */ }
    throw error;
  }
}

function defaultProbeUrl(env) {
  const port = Number(env.PORT ?? 3000);
  return buildBaseUrl({ host: env.HOST ?? '127.0.0.1', port });
}

async function main(argv) {
  const [command, arg] = argv;
  const env = process.env;
  if (command === '--help' || command === '-h') {
    process.stdout.write('usage: node src/ops/start.mjs [--check | --probe [url] | --backup [dir] | --help]\n');
    return 0;
  }
  if (command === '--check') {
    try {
      const plan = buildDeploymentPlan({ env });
      writeJson(process.stdout, plan);
      return 0;
    } catch (error) {
      const errorCode = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL_ERROR;
      writeJson(process.stdout, { ok: false, errorCode, message: error?.message ?? 'preflight failed' });
      return 1;
    }
  }
  if (command === '--probe') {
    let url = arg;
    try {
      if (!url) url = defaultProbeUrl(env);
    } catch (error) {
      writeJson(process.stdout, { ok: false, error: error?.message ?? 'invalid url' });
      return 1;
    }
    const result = await probeHttp(url);
    writeJson(process.stdout, result);
    return result.ok ? 0 : 1;
  }
  if (command === '--backup') {
    try {
      const result = backupDatabase({ dbPath: env.DB_PATH, backupDir: arg });
      writeJson(process.stdout, result);
      return result.ok ? 0 : 1;
    } catch (error) {
      const errorCode = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL_ERROR;
      writeJson(process.stdout, { ok: false, errorCode, message: error?.message ?? 'backup failed' });
      return 1;
    }
  }
  if (command) {
    process.stderr.write(`unknown option: ${command} (try --help)\n`);
    return 2;
  }

  let deployment;
  try {
    deployment = await startDeployment({ env });
  } catch (error) {
    const errorCode = error instanceof AppError ? error.code : ERROR_CODES.INTERNAL_ERROR;
    logEvent('server.start.failed', { level: 'error', errorCode });
    console.error(error);
    return 1;
  }
  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    try {
      await deployment.stop({ signal: 'SIGTERM' });
    } finally {
      logEvent('ops.deployment.stopped', { signal, port: deployment.listening.port });
      process.exit(0);
    }
  };
  process.on('SIGINT', () => { shutdown('SIGINT'); });
  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
  return null; // keep supervising until a signal arrives
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).then((code) => {
    if (typeof code === 'number') process.exitCode = code;
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
