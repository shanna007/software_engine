/**
 * 守护进程（FR-16）：异常退出的 Web 服务子进程无需人工干预自动重启。
 *
 * 契约（docs/blocks/w2-contract.md §3）：
 *   - 以 `process.execPath` 子进程启动 `<repo>/src/web/server.mjs`（继承 env 与 stdio）；
 *   - 子进程 PID 写入 `<dirname(DB_PATH)>/server.pid`（每次重启覆盖，正常退出删除）；
 *   - 子进程在未主动停止时退出（任意非零码/信号，含强杀）→ 延迟 200ms 起、退避至 ≤2s 自动重启；
 *   - 收到 SIGINT/SIGTERM/SIGBREAK 后转发给子进程、等待退出、清理 PID 文件并以 0 退出（不再重启）。
 *
 * 不依赖任何进程内全局状态：每个 supervisor 实例各自持有子进程句柄与定时器。
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../shared/config.mjs';
import { isProcessAlive, readPidFile, removePidFile, resolvePidFilePath, writePidFile } from './pid-file.mjs';

/** `<repo>/src/web/server.mjs`（相对 src/ops/supervisor.mjs 解析）。 */
export const DEFAULT_SERVER_ENTRY = fileURLToPath(new URL('../web/server.mjs', import.meta.url));

export const SUPERVISOR_DEFAULTS = Object.freeze({
  initialDelayMs: 200,
  maxDelayMs: 2000,
  backoffFactor: 2,
  stableRunMs: 1000,
  stopGraceMs: 3000,
  forceKillGraceMs: 1000,
});

const STOP_SIGNALS = Object.freeze(['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']);

/**
 * 创建守护进程控制器（不直接注册进程信号，便于测试/嵌入）。
 * @param {object} [options]
 */
export function createSupervisor(options = {}) {
  const env = options.env ?? process.env;
  const config = loadConfig(env);
  const cwd = options.cwd ?? process.cwd();
  const serverEntry = options.serverEntry ?? DEFAULT_SERVER_ENTRY;
  const spawnImpl = options.spawnImpl ?? nodeSpawn;
  const execPath = options.execPath ?? process.execPath;
  const pidFilePath = options.pidFilePath ?? resolvePidFilePath(config);
  const initialDelayMs = Math.max(0, Number(options.initialDelayMs ?? SUPERVISOR_DEFAULTS.initialDelayMs));
  const maxDelayMs = Math.max(initialDelayMs, Number(options.maxDelayMs ?? SUPERVISOR_DEFAULTS.maxDelayMs));
  const backoffFactor = Number(options.backoffFactor ?? SUPERVISOR_DEFAULTS.backoffFactor) > 1
    ? Number(options.backoffFactor ?? SUPERVISOR_DEFAULTS.backoffFactor)
    : SUPERVISOR_DEFAULTS.backoffFactor;
  const stableRunMs = Math.max(0, Number(options.stableRunMs ?? SUPERVISOR_DEFAULTS.stableRunMs));
  const stopGraceMs = Math.max(0, Number(options.stopGraceMs ?? SUPERVISOR_DEFAULTS.stopGraceMs));
  const forceKillGraceMs = Math.max(0, Number(options.forceKillGraceMs ?? SUPERVISOR_DEFAULTS.forceKillGraceMs));
  const onLog = typeof options.log === 'function' ? options.log : null;
  const events = new EventEmitter();

  let child = null;
  let childPid = null;
  let childStartedAt = 0;
  let stopping = false;
  let stopped = false;
  let stopPromise = null;
  let resolveStop = null;
  let restartTimer = null;
  let stopGraceTimer = null;
  let forceKillTimer = null;
  let currentDelayMs = initialDelayMs;
  let restarts = 0;

  function log(event, fields = {}) {
    if (!onLog) return;
    try {
      onLog(event, fields);
    } catch {
      /* 日志回调失败不影响守护流程 */
    }
  }

  function clearStopTimers() {
    if (stopGraceTimer) { clearTimeout(stopGraceTimer); stopGraceTimer = null; }
    if (forceKillTimer) { clearTimeout(forceKillTimer); forceKillTimer = null; }
  }

  function finalizeStop() {
    if (stopped) return;
    stopped = true;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    clearStopTimers();
    try { removePidFile(pidFilePath); } catch { /* ignore */ }
    log('supervisor.stopped', { restarts });
    events.emit('stopped', { code: 0, restarts });
    const resolve = resolveStop;
    resolveStop = null;
    if (resolve) resolve(0);
  }

  function handleChildGone(pid, info) {
    if (childPid !== null && pid !== null && childPid !== pid) return; // 过期子进程事件
    if (childPid !== null) {
      try { removePidFile(pidFilePath, childPid); } catch { /* ignore */ }
    }
    childPid = null;
    const ranMs = childStartedAt ? Date.now() - childStartedAt : 0;
    childStartedAt = 0;
    events.emit('exit', { ...info, willRestart: !stopping });
    if (stopping) {
      finalizeStop();
      return;
    }
    const stable = ranMs >= stableRunMs;
    const delayMs = stable ? initialDelayMs : Math.min(maxDelayMs, currentDelayMs);
    currentDelayMs = stable
      ? Math.min(maxDelayMs, Math.round(initialDelayMs * backoffFactor))
      : Math.min(maxDelayMs, Math.round(currentDelayMs * backoffFactor));
    restarts += 1;
    log('supervisor.restart_scheduled', { delayMs, restarts, code: info.code, signal: info.signal });
    restartTimer = setTimeout(() => {
      restartTimer = null;
      spawnChild();
    }, delayMs);
  }

  function spawnChild() {
    if (stopping) return;
    let proc;
    try {
      proc = spawnImpl(execPath, [serverEntry], { cwd, env, stdio: 'inherit', windowsHide: true });
    } catch (error) {
      handleChildGone(null, { code: null, signal: null, error: String(error?.message ?? error) });
      return;
    }
    const pid = Number.isInteger(proc.pid) && proc.pid > 0 ? proc.pid : null;
    child = proc;
    childPid = pid;
    childStartedAt = Date.now();
    if (pid !== null) {
      try {
        writePidFile(pidFilePath, pid);
      } catch (error) {
        log('supervisor.pid.write_failed', { message: String(error?.message ?? error) });
      }
    }
    events.emit('child', { pid, restarts });

    let settled = false;
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      if (child === proc) child = null;
      handleChildGone(pid, { code: code ?? null, signal: signal ?? null, error: error ? String(error?.message ?? error) : null });
    };
    proc.once('exit', (code, signal) => finish(code, signal, null));
    proc.once('error', (error) => {
      // spawn 失败时可能只触发 error（pid 为空），也可能随后再触发 exit；settled 去重。
      if (pid === null || proc.exitCode !== null || proc.signalCode !== null) finish(null, null, error);
      else log('supervisor.child.error', { message: String(error?.message ?? error) });
    });
  }

  const api = {
    events,
    pidFilePath,
    serverEntry,
    start() {
      if (stopping) throw new Error('supervisor 已停止，不能再次启动');
      if (child || restartTimer) return api;
      const stalePid = readPidFile(pidFilePath);
      if (stalePid !== null && !isProcessAlive(stalePid)) {
        try { removePidFile(pidFilePath, stalePid); } catch { /* ignore */ }
      }
      spawnChild();
      return api;
    },
    /**
     * 主动停止：转发信号给子进程，等待其退出（超时强制结束），清理 PID 文件后以 0 完成。
     * 再次调用等于升级为强杀；返回同一 Promise。
     */
    stop(signal = 'SIGTERM') {
      if (stopPromise) {
        if (child && typeof child.kill === 'function') {
          try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
        }
        return stopPromise;
      }
      stopping = true;
      stopPromise = new Promise((resolve) => { resolveStop = resolve; });
      if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
      const proc = child;
      if (!proc) {
        finalizeStop();
        return stopPromise;
      }
      const forwardSignal = process.platform === 'win32' && signal === 'SIGBREAK' ? 'SIGTERM' : signal;
      try {
        proc.kill(forwardSignal);
      } catch (error) {
        log('supervisor.signal.forward_failed', { message: String(error?.message ?? error) });
      }
      stopGraceTimer = setTimeout(() => {
        stopGraceTimer = null;
        if (!child) return;
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        forceKillTimer = setTimeout(() => {
          forceKillTimer = null;
          if (child && childPid !== null) {
            try { process.kill(childPid, 'SIGKILL'); } catch { /* 已退出 */ }
          }
          finalizeStop();
        }, forceKillGraceMs);
      }, stopGraceMs);
      return stopPromise;
    },
    getState() {
      return {
        childPid,
        restarts,
        stopping,
        running: Boolean(child),
        pendingRestart: Boolean(restartTimer),
        currentDelayMs,
        pidFilePath,
        serverEntry,
      };
    },
  };
  return api;
}

/**
 * CLI 入口：解析环境变量、注册停止信号、启动守护循环。
 * 收到 SIGINT/SIGTERM/SIGBREAK（及 SIGHUP）后转发子进程、等待退出并以 0 退出。
 */
export function runSupervisorCli(options = {}) {
  const env = options.env ?? process.env;
  const exit = typeof options.exit === 'function' ? options.exit : (code) => process.exit(code);
  const supervisor = createSupervisor({
    env,
    cwd: options.cwd,
    serverEntry: options.serverEntry,
    log: options.log,
  });
  let shuttingDown = false;
  const handleSignal = (signal) => {
    if (shuttingDown) {
      void supervisor.stop(signal); // 第二次信号：升级为强杀子进程
      return;
    }
    shuttingDown = true;
    supervisor.stop(signal).then((code) => exit(code));
  };
  for (const signal of STOP_SIGNALS) {
    try {
      process.on(signal, () => handleSignal(signal));
    } catch {
      /* 平台不支持该信号（如非 Windows 的 SIGBREAK） */
    }
  }
  process.on('uncaughtException', (error) => {
    try { process.stderr.write(`supervisor uncaught exception: ${error?.message ?? error}\n`); } catch { /* ignore */ }
  });
  process.on('unhandledRejection', (reason) => {
    try { process.stderr.write(`supervisor unhandled rejection: ${reason?.message ?? reason}\n`); } catch { /* ignore */ }
  });
  supervisor.start();
  return supervisor;
}
