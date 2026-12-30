/**
 * 敏感数据脱敏（NFR-04）：手机号、学号等个人敏感字段加密存储，接口响应/log 中不得原样出现。
 *  - maskStudentId / maskPhone：展示层脱敏；
 *  - toPublicUser：把 users 表数据行（camelCase 或 snake_case）转换为安全的公开用户对象；
 *  - redactSensitive：日志与错误 details 深拷贝脱敏（键名命中敏感模式的值替换为 [REDACTED]）。
 */
import { nowIso } from './time.mjs';

export const REDACTED = '[REDACTED]';

/** 日志/详情脱敏的键名模式（大小写不敏感）。 */
const SENSITIVE_KEY_PATTERN = /(student_?id|phone|mobile|password|passwd|secret|token|authorization|cookie|id_?card|bank_?card)/i;

/** 接口响应中绝不允许原样返回的字段名（DB 列名或 API 字段名）。 */
export const SENSITIVE_RESPONSE_FIELDS = Object.freeze([
  'studentId', 'student_id', 'studentIdEnc', 'student_id_enc',
  'phone', 'phoneEnc', 'phone_enc', 'phonePlain', 'phone_plain',
  'password', 'passwordHash', 'password_hash',
  'token', 'tokenHash', 'token_hash', 'callbackToken', 'callback_token',
]);

export function isSensitiveKey(key) {
  return SENSITIVE_KEY_PATTERN.test(String(key));
}

function maskMiddle(text, head, tail) {
  const chars = Array.from(text);
  if (chars.length <= head + tail) return '*'.repeat(chars.length);
  return `${chars.slice(0, head).join('')}${'*'.repeat(chars.length - head - tail)}${chars.slice(-tail).join('')}`;
}

/** 学号脱敏："2023001" → "20***01"；长学号保留首尾 2 位，短学号保留首尾 1 位。 */
export function maskStudentId(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (!text) return '';
  if (text.length >= 6) return maskMiddle(text, 2, 2);
  return maskMiddle(text, 1, 1);
}

/** 手机号脱敏："13800138000" → "138****8000"。 */
export function maskPhone(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (!text) return '';
  if (text.length >= 8) return `${text.slice(0, 3)}****${text.slice(-4)}`;
  return maskMiddle(text, 1, 1);
}

/** 姓名脱敏（可选，用于公开评价列表等场景）："张三" → "张*"，"欧阳娜娜" → "欧**娜"。 */
export function maskName(value) {
  const text = value === null || value === undefined ? '' : String(value).trim();
  if (!text) return '';
  const chars = Array.from(text);
  if (chars.length === 1) return chars[0];
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${'*'.repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

/**
 * 深拷贝并脱敏：键名命中敏感模式 → [REDACTED]；支持数组、Date、Error、BigInt，防循环引用，限制深度。
 */
export function redactSensitive(value, { maxDepth = 6 } = {}) {
  const seen = new WeakSet();
  const walk = (input, depth) => {
    if (input === null || input === undefined) return input;
    const type = typeof input;
    if (type === 'string' || type === 'number' || type === 'boolean') return input;
    if (type === 'bigint') return input.toString();
    if (type === 'function' || type === 'symbol') return undefined;
    if (input instanceof Date) return input.toISOString();
    if (input instanceof Error) {
      return { name: input.name, message: input.message, ...(input.code ? { code: input.code } : {}) };
    }
    if (depth >= maxDepth) return '[TRUNCATED]';
    if (seen.has(input)) return '[CIRCULAR]';
    seen.add(input);
    if (Array.isArray(input)) return input.map((item) => walk(item, depth + 1));
    const out = {};
    for (const [key, val] of Object.entries(input)) {
      out[key] = isSensitiveKey(key) ? REDACTED : walk(val, depth + 1);
    }
    return out;
  };
  return walk(value, 0);
}

/**
 * users 表行 → 公开用户对象（永不包含原始学号/手机号/密文/令牌）。
 * 调用方若已解密手机号，可放在 row.phonePlain 或 row.phone 传入；未解密时 phoneMasked 为 null。
 */
export function toPublicUser(row) {
  if (!row || typeof row !== 'object') return null;
  const studentId = row.studentId ?? row.student_id ?? '';
  const phoneSource = row.phonePlain ?? row.phone_plain ?? row.phone ?? null;
  const phoneIsPlain = typeof phoneSource === 'string' && /^1[3-9]\d{9}$/.test(phoneSource);
  const createdAt = row.createdAt ?? row.created_at ?? null;
  return {
    id: row.id ?? null,
    role: row.role ?? 'student',
    name: row.name ?? '',
    studentIdMasked: maskStudentId(studentId),
    phoneMasked: phoneIsPlain ? maskPhone(phoneSource) : null,
    creditScore: row.creditScore ?? row.credit_score ?? null,
    createdAt: createdAt === null ? null : (typeof createdAt === 'number' ? nowIso(createdAt) : createdAt),
  };
}
