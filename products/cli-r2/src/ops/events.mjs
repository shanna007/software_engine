/**
 * Small stream/event helpers shared by the FR-16 supervisor: line framing for
 * child stdout/stderr, structured-event parsing, restart backoff arithmetic and
 * the canonical `ops.*` event names.
 */
export const SUPERVISOR_EVENTS = Object.freeze({
  SPAWNED: 'ops.child.spawned',
  LISTENING: 'ops.child.listening',
  READY: 'ops.child.ready',
  UNHEALTHY: 'ops.child.unhealthy',
  RESTART_SCHEDULED: 'ops.child.restart_scheduled',
  STOPPED: 'ops.child.stopped',
  EXITED_CLEAN: 'ops.child.exited_clean',
  GAVE_UP: 'ops.supervisor.gave_up',
});

/** Split a text stream into complete lines (keeps partial chunks buffered). */
export function createLineSplitter(onLine) {
  let buffered = '';
  const emit = (raw) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.length > 0) onLine(line);
  };
  return {
    push(chunk) {
      buffered += chunk;
      let index = buffered.indexOf('\n');
      while (index !== -1) {
        emit(buffered.slice(0, index));
        buffered = buffered.slice(index + 1);
        index = buffered.indexOf('\n');
      }
    },
    flush() {
      if (buffered.length > 0) emit(buffered);
      buffered = '';
    },
  };
}

/** Parse one structured log line; anything that is not an event object is null. */
export function parseEventLine(line) {
  try {
    const parsed = JSON.parse(line);
    return parsed && typeof parsed === 'object' && typeof parsed.event === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/** Write to a stream without ever throwing into the supervision loop. */
export function safeWrite(stream, text) {
  try {
    if (stream && typeof stream.write === 'function') stream.write(text);
  } catch {
    // A closed parent pipe must never crash the supervisor.
  }
}

/** Exponential backoff: base * 2^(attempt-1), capped at maxDelayMs. */
export function computeRestartDelay(attempt, { baseDelayMs, maxDelayMs }) {
  const exponent = Math.max(0, Number(attempt) - 1);
  return Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);
}
