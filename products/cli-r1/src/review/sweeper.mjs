/**
 * FR-10 投诉工单超时自动升级后台扫描器。
 *
 * 每 intervalMs 调用一次 sweepOverdueComplaints（SQLite 写事务内把超时工单升级为 escalated 并写审计），
 * 与 src/web/server.mjs 的 setInterval 扫描逻辑等价但可独立组合/启停，便于测试与多实例部署。
 * 单次扫描失败（如数据库繁忙）只记录日志，不影响下一次扫描。
 */
import { COMPLAINT, LOG_EVENTS } from '../shared/index.mjs';
import { sweepOverdueComplaints } from './service.mjs';

/** 归一扫描间隔：非法值回退到默认 60s，最小 100ms（与 COMPLAINT_SWEEP_INTERVAL_MS 契约一致）。 */
export function normalizeSweepIntervalMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return COMPLAINT.DEFAULT_SWEEP_INTERVAL_MS;
  return Math.max(100, Math.floor(n));
}

/**
 * @param {{ db: object, intervalMs?: number, logger?: object | null, ip?: string | null,
 *   now?: (() => string) | null }} options
 */
export function createComplaintSweeper({ db, intervalMs, logger = null, ip = null, now = null } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('createComplaintSweeper 需要已打开的 SQLite 数据库连接');
  }
  const everyMs = normalizeSweepIntervalMs(intervalMs);
  let timer = null;
  let lastRunAt = null;
  let totalEscalated = 0;
  let lastError = null;

  /** 执行一次扫描；手动调用时异常向上抛出，由调用方决定如何处理。 */
  function sweep() {
    const at = typeof now === 'function' ? now() : undefined;
    const escalated = sweepOverdueComplaints(db, { ip, logger, ...(at ? { now: at } : {}) });
    lastRunAt = at ?? new Date().toISOString();
    totalEscalated += escalated.length;
    lastError = null;
    return escalated;
  }

  function safeSweep() {
    try {
      return sweep();
    } catch (error) {
      lastError = String(error?.message ?? error);
      if (logger && typeof logger.warn === 'function') {
        logger.warn(LOG_EVENTS.COMPLAINT_ESCALATED, { sweepFailed: true, error: lastError });
      }
      return [];
    }
  }

  function start() {
    if (timer) return api;
    timer = setInterval(safeSweep, everyMs);
    timer.unref?.();
    return api;
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return api;
  }

  const api = {
    start,
    stop,
    sweep,
    get running() { return timer !== null; },
    get intervalMs() { return everyMs; },
    get lastRunAt() { return lastRunAt; },
    get lastError() { return lastError; },
    get totalEscalated() { return totalEscalated; },
  };
  return api;
}

export default createComplaintSweeper;
