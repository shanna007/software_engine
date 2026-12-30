/**
 * 时间工具：全局约定时间戳统一使用 ISO-8601 UTC 字符串存储与传输（可字典序比较、可被 SQLite date()/substr() 处理）。
 * 兼容读取 epoch 毫秒数字、Date 实例或 ISO 字符串。
 */

/** 任意时间表示 → epoch 毫秒（无法解析返回 NaN）。 */
export function toEpochMs(value) {
  if (value === null || value === undefined) return NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return Date.parse(String(value));
}

/** epoch 毫秒 / Date / 可解析字符串 / 缺省 → ISO-8601 UTC 字符串。 */
export function nowIso(value = Date.now()) {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : toEpochMs(value);
  const safe = Number.isFinite(ms) ? ms : Date.now();
  return new Date(safe).toISOString();
}

/** 当前 UTC 日期 YYYY-MM-DD（看板按 UTC 自然日聚合）。 */
export function utcDateOf(value = Date.now()) {
  return nowIso(value).slice(0, 10);
}

/** a → b 的毫秒时长（b 早于 a 时返回 0）。 */
export function durationMs(from, to) {
  const start = toEpochMs(from);
  const end = toEpochMs(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, end - start);
}
