/**
 * NFR-06 replay helpers.
 *
 * Critical-path logs (order.created / payment.callback / refund.*) share the
 * correlation keys requestId, orderNo, checkoutGroupNo, refundNo and
 * callbackToken with audit_logs / order_events / payment_callbacks / refunds.
 * These pure helpers parse the structured stdout stream and rebuild an ordered
 * "下单 → 支付 → 退款" timeline for one correlation key.
 */

export const REPLAY_CORRELATION_KEYS = Object.freeze([
  'requestId',
  'orderNo',
  'checkoutGroupNo',
  'refundNo',
  'callbackToken',
]);

export const REPLAY_STAGES = Object.freeze(['order', 'payment', 'refund', 'auth', 'http', 'server', 'other']);

/** Map an event name to its business stage for replay presentation. */
export function eventStage(event) {
  if (typeof event !== 'string') return 'other';
  if (event.startsWith('order.')) return 'order';
  if (event.startsWith('payment.')) return 'payment';
  if (event.startsWith('refund.')) return 'refund';
  if (event.startsWith('auth.')) return 'auth';
  if (event === 'http.request') return 'http';
  if (event.startsWith('server.')) return 'server';
  return 'other';
}

/**
 * Parse one stdout line into a log record. Returns null for blank lines,
 * non-JSON text and JSON values that are not structured log envelopes.
 * @param {string} line
 * @returns {Record<string, any> | null}
 */
export function parseLogLine(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed || trimmed[0] !== '{') return null;
  let value;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.event !== 'string' || !value.event) return null;
  if (typeof value.ts !== 'string' || !value.ts) return null;
  return value;
}

/**
 * Parse a full stdout capture (string with newlines) or an array of lines.
 * Invalid lines are skipped rather than throwing.
 * @param {string | string[]} source
 * @returns {Record<string, any>[]}
 */
export function parseLogLines(source) {
  const lines = Array.isArray(source)
    ? source
    : typeof source === 'string'
      ? source.split(/\r?\n/)
      : [];
  const records = [];
  for (const line of lines) {
    const record = parseLogLine(line);
    if (record) records.push(record);
  }
  return records;
}

function normalizeSelector(selector) {
  const normalized = {};
  if (!selector || typeof selector !== 'object') return normalized;
  for (const key of REPLAY_CORRELATION_KEYS) {
    const value = selector[key];
    if ((typeof value === 'string' && value.trim()) || typeof value === 'number') {
      normalized[key] = String(value);
    }
  }
  return normalized;
}

/**
 * True when `record` carries at least one selector key with an equal value.
 * An empty selector never matches (prevents accidental full-log dumps).
 */
export function matchesReplaySelector(record, selector = {}) {
  if (!record || typeof record !== 'object') return false;
  const wanted = normalizeSelector(selector);
  const keys = Object.keys(wanted);
  if (keys.length === 0) return false;
  return keys.some((key) => record[key] !== undefined && record[key] !== null && String(record[key]) === wanted[key]);
}

function recordTime(record) {
  const ms = Date.parse(record?.ts ?? '');
  return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
}

/**
 * Select and chronologically order the records belonging to a request, order,
 * checkout group, refund or payment callback. Ties keep their original order.
 * @param {Record<string, any>[]} records
 * @param {{ requestId?: string, orderNo?: string, checkoutGroupNo?: string, refundNo?: string, callbackToken?: string }} selector
 */
export function selectReplayRecords(records, selector = {}) {
  if (!Array.isArray(records)) return [];
  return records
    .map((record, index) => ({ record, index }))
    .filter(({ record }) => matchesReplaySelector(record, selector))
    .sort((left, right) => (recordTime(left.record) - recordTime(right.record)) || (left.index - right.index))
    .map(({ record }) => record);
}

/**
 * Compact, UI/test friendly projection of a replay: one entry per log record
 * with its stage and the correlation identifiers needed to cross-reference
 * audit_logs / order_events / payment_callbacks / refunds.
 */
export function toReplayTimeline(records, selector = {}) {
  return selectReplayRecords(records, selector).map((record) => {
    const entry = {
      ts: record.ts,
      stage: eventStage(record.event),
      event: record.event,
    };
    for (const key of ['requestId', 'orderNo', 'checkoutGroupNo', 'refundNo', 'callbackToken']) {
      if (record[key] !== undefined && record[key] !== null) entry[key] = record[key];
    }
    for (const key of ['result', 'status', 'actorId', 'actorRole', 'errorCode', 'reasonCode']) {
      if (record[key] !== undefined && record[key] !== null) entry[key] = record[key];
    }
    return entry;
  });
}
