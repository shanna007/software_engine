/** 配置合并、校验与脱敏。 */
export function parseEnv(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index > 0) out[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return out;
}
export function loadConfig({defaults = {}, env = {}, required = []}) {
  const merged = {...defaults};
  for (const [key, value] of Object.entries(env)) if (value !== undefined && value !== '') merged[key] = value;
  const missing = required.filter(key => merged[key] === undefined || merged[key] === '');
  if (missing.length) throw new Error('missing required config: ' + missing.join(', '));
  return merged;
}
export function redact(config) {
  const out = {};
  for (const [key, value] of Object.entries(config)) out[key] = /secret|token|password|key/i.test(key) ? '***' : value;
  return out;
}
