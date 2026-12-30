/**
 * NFR-06 structured logger (w1 contract §3.6). Thin re-export of the locked
 * shared logging contract so every service emits one-line JSON records.
 */
export {
  LOG_EVENTS,
  LOG_LEVEL,
  LOG_LEVELS,
  REDACTED_KEYS,
  REDACTED_VALUE,
  REQUEST_ID_PATTERN,
  createLogRecord,
  formatLogRecord,
  isSensitiveLogKey,
  isValidRequestId,
  logEvent,
  newRequestId,
  resolveRequestId,
  sanitizeLogFields,
} from '../shared/logging.mjs';
