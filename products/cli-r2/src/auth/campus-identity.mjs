/**
 * P2.T1 · 校园统一身份认证适配层（FR-01）。
 *
 * 复用校园统一身份认证（shared/auth.mjs 的 verifyCampusIdentity / signCampusTicket），
 * 不新建任何独立密码体系：sandbox 模式接受学号+姓名的校园断言，strict 模式必须携带
 * 校园签发的 HMAC 票据（ssoTicket）。管理员角色只由服务端 ADMIN_STUDENT_IDS 白名单
 * 在每次认证时解析，绝不信任客户端提交的角色字段。
 */
import {
  AppError,
  ERROR_CODES,
  TTL,
  parseLoginInput,
  resolveRole,
  resolveSsoMode,
  resolveSsoSecret,
  signCampusTicket,
  verifyCampusIdentity,
} from '../shared/index.mjs';

const CAMPUS_PROVIDER = 'campus-sso';

function toMillis(value) {
  const ms = value instanceof Date
    ? value.getTime()
    : (typeof value === 'number' ? value : new Date(value).getTime());
  if (!Number.isFinite(ms)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, {
      message: '无效的时间戳',
      details: { field: 'now' },
    });
  }
  return ms;
}

/** 当前部署的校园 SSO 策略描述（只读，供启动日志/诊断使用，不含密钥）。 */
export function describeCampusSso(env = process.env) {
  return Object.freeze({
    provider: CAMPUS_PROVIDER,
    mode: resolveSsoMode(env),
    adminAllowlistSize: String(env?.ADMIN_STUDENT_IDS ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean).length,
  });
}

/**
 * 校验登录输入并完成校园统一身份认证。
 * 返回的 identity 已规范化，绝不回显 ssoTicket。
 * @returns {Readonly<{studentId:string,name:string,role:string,provider:string,mode:string,verifiedAt:string}>}
 */
export function authenticateCampusIdentity(input, { env = process.env, now = new Date() } = {}) {
  const nowMs = toMillis(now);
  const parsed = parseLoginInput(input ?? {});
  const verified = verifyCampusIdentity(
    { studentId: parsed.studentId, name: parsed.name, ssoTicket: parsed.ssoTicket },
    env,
    { now: nowMs },
  );
  return Object.freeze({
    studentId: verified.studentId,
    name: verified.name,
    role: resolveRole(verified.studentId, env),
    provider: verified.provider ?? CAMPUS_PROVIDER,
    mode: verified.mode,
    verifiedAt: new Date(nowMs).toISOString(),
  });
}

/**
 * 由本服务签发一张校园 SSO 票据（用于严格模式下的校内系统联调/自动化测试）。
 * 生产环境应以校园统一身份认证平台签发的票据为准。
 */
export function issueCampusTicket(identity, {
  env = process.env,
  now = Date.now(),
  ttlMs = TTL.SANDBOX_TICKET_MS,
} = {}) {
  const { studentId, name } = parseLoginInput({ studentId: identity?.studentId, name: identity?.name });
  return signCampusTicket({ studentId, name }, resolveSsoSecret(env), {
    now: toMillis(now),
    ttlMs,
  });
}

/** 按服务端白名单解析该学号在本次登录中的角色。 */
export function campusRoleFor(studentId, env = process.env) {
  return resolveRole(studentId, env);
}
