/**
 * Process supervisor (FR-16): keeps `src/web/server.mjs` alive with no manual
 * intervention. An unexpectedly dead child is respawned with bounded
 * exponential backoff, and a new generation only counts as "ready" after its
 * real `/healthz` + `/readyz` probes pass. Every restart recovers accounts,
 * sessions, products, stock, carts, orders and payment idempotency from the
 * SQLite file at DB_PATH — the supervisor itself holds no business state.
 */
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { logEvent } from '../shared/index.mjs';
import { SUPERVISOR_EVENTS, computeRestartDelay, createLineSplitter, parseEventLine, safeWrite } from './events.mjs';
import { probeRuntime } from './probe.mjs';

export const SERVER_ENTRY = path.resolve(import.meta.dirname, '..', 'web', 'server.mjs');

export const DEFAULT_RESTART_POLICY = Object.freeze({
  maxRestarts: 5,        // maximum restarts inside one window before giving up
  windowMs: 60_000,      // sliding window for crash-loop protection
  baseDelayMs: 250,      // first restart delay, doubled per attempt
  maxDelayMs: 10_000,    // cap for the exponential backoff
  readyTimeoutMs: 8_000, // time allowed for /healthz + /readyz after listening
  probeIntervalMs: 150,  // delay between readiness probes
  probe: true,           // gate "ready" on real HTTP probes
  stopTimeoutMs: 5_000,  // grace period before SIGKILL on stop()
});

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Build a supervisor. Events: `listening`, `ready`, `restart`, `exit`,
 * `stopped`, `failed` (crash-loop gave up). `ready` / `failed` are terminal
 * signals for one deployment attempt.
 */
export function createSupervisor({
  entry = SERVER_ENTRY, env = process.env, cwd = process.cwd(), policy = {},
  log = logEvent, stdout = process.stdout, stderr = process.stderr,
  spawnImpl = spawn, probe = probeRuntime, now = () => Date.now(),
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
} = {}) {
  const rules = { ...DEFAULT_RESTART_POLICY, ...policy };
  const emitter = new EventEmitter();
  const state = {
    phase: 'idle', // idle | starting | ready | restarting | stopping | stopped | failed
    child: null, generation: 0, restarts: [], listening: null, ready: false,
    lastExit: null, stopRequested: false, totalStarts: 0, totalRestarts: 0,
  };
  let restartTimer = null;
  let stopPromise = null;
  const emit = (event, payload) => { emitter.emit(event, payload); };

  function killChild(signal) {
    const child = state.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return false;
    try { return child.kill(signal); } catch { return false; }
  }

  function spawnChild() {
    const generation = state.generation + 1;
    state.generation = generation;
    state.phase = 'starting';
    state.ready = false;
    state.listening = null;
    state.totalStarts += 1;
    let child;
    try {
      child = spawnImpl(process.execPath, [entry], {
        cwd, env: { ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
    } catch (error) {
      handleChildExit(generation, null, null, error);
      return;
    }
    state.child = child;
    let settled = false;
    const settle = (code, signal, error) => {
      if (settled) return;
      settled = true;
      handleChildExit(generation, code, signal, error);
    };
    log(SUPERVISOR_EVENTS.SPAWNED, {
      pid: child.pid ?? null, generation, totalStarts: state.totalStarts, entry: path.basename(entry),
    });
    const makeSplitter = (stream) => createLineSplitter((line) => {
      safeWrite(stream, `${line}\n`);
      if (stream !== stdout) return;
      const parsed = parseEventLine(line);
      if (parsed?.event === 'server.listening') onListening(generation, parsed);
    });
    const outSplitter = makeSplitter(stdout);
    const errSplitter = makeSplitter(stderr);
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { outSplitter.push(chunk); });
    }
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { errSplitter.push(chunk); });
    }
    child.once('error', (error) => { outSplitter.flush(); errSplitter.flush(); settle(null, null, error); });
    child.once('exit', (code, signal) => { outSplitter.flush(); errSplitter.flush(); settle(code, signal, null); });
  }

  function markReady(generation, schemaVersion) {
    if (generation !== state.generation || state.stopRequested) return;
    state.ready = true;
    state.phase = 'ready';
    const payload = { ...state.listening, schemaVersion };
    log(SUPERVISOR_EVENTS.READY, { generation, host: payload.host, port: payload.port, schemaVersion });
    emit('ready', payload);
  }

  async function readinessGate(generation) {
    const deadline = now() + rules.readyTimeoutMs;
    let attempts = 0;
    let lastReason = 'no_probe';
    try {
      while (generation === state.generation && !state.stopRequested) {
        attempts += 1;
        const result = await probe(state.listening, { timeoutMs: Math.min(1500, rules.readyTimeoutMs) });
        if (generation !== state.generation || state.stopRequested) return;
        if (result?.ok) {
          markReady(generation, Number(result.schemaVersion) || state.listening.schemaVersion);
          return;
        }
        lastReason = result?.errors?.[0] ?? `readyStatus=${result?.readyStatus ?? 0}`;
        if (now() >= deadline) break;
        await sleep(rules.probeIntervalMs);
      }
      if (generation === state.generation && !state.stopRequested) {
        log(SUPERVISOR_EVENTS.UNHEALTHY, {
          level: 'error', generation, attempts, reason: lastReason,
          host: state.listening?.host ?? null, port: state.listening?.port ?? null,
        });
        killChild('SIGKILL'); // the exit handler schedules a fresh generation
      }
    } catch (error) {
      log(SUPERVISOR_EVENTS.UNHEALTHY, { level: 'error', generation, reason: error?.name ?? 'probe_failed' });
      killChild('SIGKILL');
    }
  }

  function onListening(generation, info) {
    if (generation !== state.generation || state.stopRequested) return;
    const port = Number(info.port);
    if (!Number.isInteger(port) || port <= 0) return;
    state.listening = {
      host: typeof info.host === 'string' && info.host ? info.host : '127.0.0.1',
      port,
      schemaVersion: Number(info.schemaVersion) || 0,
    };
    log(SUPERVISOR_EVENTS.LISTENING, { generation, pid: state.child?.pid ?? null, ...state.listening });
    emit('listening', state.listening);
    if (!rules.probe) {
      markReady(generation, state.listening.schemaVersion);
      return;
    }
    readinessGate(generation);
  }

  function scheduleRestart(exitInfo) {
    const timestamp = now();
    state.restarts = state.restarts.filter((at) => timestamp - at < rules.windowMs);
    if (state.restarts.length >= rules.maxRestarts) {
      state.phase = 'failed';
      log(SUPERVISOR_EVENTS.GAVE_UP, {
        level: 'error', restarts: state.restarts.length, windowMs: rules.windowMs,
        lastCode: exitInfo.code, lastSignal: exitInfo.signal,
      });
      emit('failed', { ...exitInfo, restarts: state.restarts.length });
      return;
    }
    const attempt = state.restarts.length + 1;
    const delayMs = computeRestartDelay(attempt, rules);
    state.restarts.push(timestamp);
    state.totalRestarts += 1;
    state.phase = 'restarting';
    log(SUPERVISOR_EVENTS.RESTART_SCHEDULED, {
      level: 'warn', attempt, delayMs, totalRestarts: state.totalRestarts,
      lastCode: exitInfo.code, lastSignal: exitInfo.signal,
    });
    emit('restart', { attempt, delayMs, exit: exitInfo });
    restartTimer = setTimeoutImpl(() => {
      restartTimer = null;
      if (state.stopRequested || state.phase === 'stopped' || state.phase === 'failed') return;
      spawnChild();
    }, delayMs);
  }

  function handleChildExit(generation, code, signal, error) {
    if (generation !== state.generation) return;
    state.child = null;
    state.ready = false;
    state.listening = null;
    const expected = state.stopRequested;
    const exitInfo = {
      generation, code: code ?? null, signal: signal ?? null, expected,
      error: error ? String(error.code ?? error.name ?? 'spawn_error') : null,
      at: new Date(now()).toISOString(),
    };
    state.lastExit = exitInfo;
    emit('exit', exitInfo);
    if (expected) {
      state.phase = 'stopped';
      log(SUPERVISOR_EVENTS.STOPPED, { generation, code: exitInfo.code, signal: exitInfo.signal });
      emit('stopped', exitInfo);
      return;
    }
    if (code === 0 && !error) {
      // Graceful self-shutdown requested by the child: do not fight it.
      state.phase = 'stopped';
      log(SUPERVISOR_EVENTS.EXITED_CLEAN, { generation, code: 0 });
      emit('stopped', exitInfo);
      return;
    }
    scheduleRestart(exitInfo);
  }

  function start() {
    if (state.stopRequested) throw new Error('supervisor has already been stopped');
    if (state.phase !== 'idle') throw new Error('supervisor has already been started');
    spawnChild();
    return api;
  }

  function stop({ signal = 'SIGTERM', timeoutMs = rules.stopTimeoutMs } = {}) {
    if (stopPromise) return stopPromise;
    state.stopRequested = true;
    if (restartTimer) {
      clearTimeoutImpl(restartTimer);
      restartTimer = null;
    }
    stopPromise = (async () => {
      const child = state.child;
      if (!child || state.phase === 'stopped' || state.phase === 'failed' || state.phase === 'idle') {
        if (state.phase !== 'failed') state.phase = 'stopped';
        return state.lastExit;
      }
      state.phase = 'stopping';
      const stopped = new Promise((resolve) => { emitter.once('stopped', resolve); });
      killChild(signal);
      const timer = setTimeoutImpl(() => { killChild('SIGKILL'); }, timeoutMs);
      try {
        await stopped;
      } finally {
        clearTimeoutImpl(timer);
      }
      return state.lastExit;
    })();
    return stopPromise;
  }

  function getStatus() {
    return {
      phase: state.phase, pid: state.child?.pid ?? null, generation: state.generation,
      listening: state.listening ? { ...state.listening } : null, ready: state.ready,
      totalStarts: state.totalStarts, totalRestarts: state.totalRestarts,
      stopRequested: state.stopRequested, lastExit: state.lastExit ? { ...state.lastExit } : null,
    };
  }

  const api = {
    start, stop, getStatus,
    on: (event, listener) => { emitter.on(event, listener); return api; },
    once: (event, listener) => { emitter.once(event, listener); return api; },
    off: (event, listener) => { emitter.off(event, listener); return api; },
  };
  return api;
}
