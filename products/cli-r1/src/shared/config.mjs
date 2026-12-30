/**
 * 运行配置契约（NFR-07 / FR-16 / 测试真实性）。
 * 所有模块必须通过 loadConfig(process.env) 获取配置，不得在模块内散落读取 process.env 或硬编码路径。
 *
 * 环境变量（均有安全默认值，测试只需设置 DB_PATH 与 PORT）：
 *   DB_PATH                     SQLite 文件路径（默认 <cwd>/data/campus-market.sqlite）
 *   PORT / HOST                 监听端口与地址（默认 3000 / 127.0.0.1；PORT=0 表示随机端口）
 *   UPLOAD_DIR                  图片存储目录（默认 <DB_PATH 所在目录>/uploads）
 *   PAYMENT_WEBHOOK_SECRET      支付回调 HMAC 密钥（默认使用非生产沙箱默认值，生产必须覆盖）
 *   PII_ENCRYPTION_KEY          学号/手机号加密密钥（默认使用非生产本地默认值，生产必须覆盖）
 *   SESSION_TTL_MS              会话有效期毫秒（默认 24h）
 *   COMPLAINT_SLA_HOURS         投诉处理时限小时（默认 24）
 *   COMPLAINT_SWEEP_INTERVAL_MS 投诉超时扫描间隔毫秒（默认 60000）
 *   ADMIN_STUDENT_IDS           逗号分隔的运营管理员学号（默认 "admin"）
 *   ADMIN_NAME                  默认管理员姓名（默认 "运营管理员"）
 *   LOG_LEVEL                   debug | info | warn | error | silent（默认 info）
 *   NODE_ENV                    development | test | production
 */
import path from 'node:path';
import { COMPLAINT, ENV_KEYS, IMAGE_LIMITS, SESSION } from './constants.mjs';

/** 非生产沙箱默认值（仅用于本地/自动化测试，生产环境必须通过环境变量覆盖）。 */
export const SANDBOX_DEFAULT_WEBHOOK_SECRET = 'campus-market-sandbox-webhook-key';
export const LOCAL_DEFAULT_PII_KEY = 'campus-market-local-pii-key';

const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error', 'silent']);

function parseInteger(env, key, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const text = String(raw).trim();
  if (!/^-?\d+$/.test(text)) throw new Error(`环境变量 ${key} 必须为整数，当前值：${raw}`);
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`环境变量 ${key} 必须在 ${min}-${max} 之间，当前值：${raw}`);
  }
  return value;
}

function parseNumber(env, key, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const value = Number(String(raw).trim());
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`环境变量 ${key} 必须在 ${min}-${max} 之间，当前值：${raw}`);
  }
  return value;
}

/**
 * 从 env 解析配置（纯函数，每次返回新对象，不做全局缓存）。
 * @param {Record<string, string | undefined>} [env]
 */
export function loadConfig(env = process.env) {
  const source = env && typeof env === 'object' ? env : {};
  const port = parseInteger(source, ENV_KEYS.PORT, 3000, { min: 0, max: 65535 });
  const hostRaw = String(source[ENV_KEYS.HOST] ?? '').trim();
  const host = hostRaw || '127.0.0.1';
  const dbPath = path.resolve(String(source[ENV_KEYS.DB_PATH] ?? '').trim() || path.join(process.cwd(), 'data', 'campus-market.sqlite'));
  const uploadDirRaw = String(source[ENV_KEYS.UPLOAD_DIR] ?? '').trim();
  const uploadDir = path.resolve(uploadDirRaw || path.join(path.dirname(dbPath), 'uploads'));
  const paymentWebhookSecret = String(source[ENV_KEYS.PAYMENT_WEBHOOK_SECRET] ?? '').trim() || SANDBOX_DEFAULT_WEBHOOK_SECRET;
  const piiEncryptionKey = String(source[ENV_KEYS.PII_ENCRYPTION_KEY] ?? '').trim() || LOCAL_DEFAULT_PII_KEY;
  const sessionTtlMs = parseInteger(source, ENV_KEYS.SESSION_TTL_MS, SESSION.TTL_MS, { min: 1000, max: 365 * 24 * 3600 * 1000 });
  const complaintSlaHours = parseNumber(source, ENV_KEYS.COMPLAINT_SLA_HOURS, COMPLAINT.DEFAULT_SLA_HOURS, { min: 0.0001, max: 8760 });
  const complaintSweepIntervalMs = parseInteger(source, ENV_KEYS.COMPLAINT_SWEEP_INTERVAL_MS, COMPLAINT.DEFAULT_SWEEP_INTERVAL_MS, { min: 100, max: 24 * 3600 * 1000 });
  const adminStudentIds = Object.freeze(
    String(source[ENV_KEYS.ADMIN_STUDENT_IDS] ?? 'admin')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );
  const adminName = String(source[ENV_KEYS.ADMIN_NAME] ?? '').trim() || '运营管理员';
  const logLevelRaw = String(source[ENV_KEYS.LOG_LEVEL] ?? '').trim().toLowerCase();
  const logLevel = LOG_LEVELS.includes(logLevelRaw) ? logLevelRaw : 'info';
  const nodeEnv = String(source[ENV_KEYS.NODE_ENV] ?? '').trim() || 'development';

  return Object.freeze({
    port,
    host,
    dbPath,
    uploadDir,
    paymentWebhookSecret,
    piiEncryptionKey,
    sessionTtlMs,
    complaintSlaHours,
    complaintSlaMs: Math.round(complaintSlaHours * 3_600_000),
    complaintSweepIntervalMs,
    adminStudentIds,
    adminName,
    logLevel,
    nodeEnv,
    isProduction: nodeEnv === 'production',
    maxImageBytes: IMAGE_LIMITS.MAX_BYTES_PER_FILE,
    maxImagesPerProduct: IMAGE_LIMITS.MAX_FILES,
  });
}

/** 管理员学号判定（校园统一身份认证沙箱：命中 ADMIN_STUDENT_IDS 的学号登录后角色为 admin）。 */
export function isAdminStudentId(config, studentId) {
  return Boolean(config && Array.isArray(config.adminStudentIds) && config.adminStudentIds.includes(String(studentId)));
}
