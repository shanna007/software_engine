/**
 * 账号与会话领域服务（FR-01 / NFR-07）：校园统一身份认证登录、持久化会话签发/校验/刷新/撤销。
 * 契约（docs/blocks/w2-contract.md §2）：login / authenticate / refreshSession / logoutSession。
 * 会话状态只保存在 SQLite sessions 表（仅存 sha256(token)），重启/多连接下校验与撤销结果一致。
 */
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { AUDIT_ACTIONS, CREDIT, ROLES, SESSION } from '../shared/constants.mjs';
import { loadConfig } from '../shared/config.mjs';
import { newId } from '../shared/ids.mjs';
import { createLogger, LOG_EVENTS } from '../shared/logging.mjs';
import { maskPhone, maskStudentId } from '../shared/redaction.mjs';
import {
  computeSessionExpiry, extractSessionToken, generateSessionToken, hashSessionToken, isSessionActive,
} from '../shared/session.mjs';
import { nowIso } from '../shared/time.mjs';
import { resolveIdentityAccount, verifyCampusIdentity } from './identity.mjs';
import { encryptPii, hashPii } from './pii.mjs';
import {
  findSessionByTokenHash, findUserById, findUserByStudentHash, insertAudit, insertSession, insertUser,
  revokeSession, toPublicSession, toPublicUserFromRow, updateUserAccount,
} from './repo.mjs';
import { withImmediateTransaction } from './tx.mjs';

function sessionTtlOf(config) {
  const ttl = config?.sessionTtlMs;
  return Number.isSafeInteger(ttl) && ttl > 0 ? ttl : SESSION.TTL_MS;
}

/** 统一配置入口：未显式传入时按契约从 process.env 经 loadConfig 解析（含 PII 密钥/TTL）。 */
function resolveConfig(config) {
  return config ?? loadConfig(process.env);
}

/** 会话类 401 错误：统一带 details.loginUrl='/profile'。 */
function sessionError(code) {
  return new AppError(code, { details: { loginUrl: '/profile' } });
}

/** 把 Node req.headers（普通对象/数组值）或 fetch Headers 归一化为小写键对象。 */
function normalizeHeaders(headers) {
  if (!headers || typeof headers !== 'object') return {};
  if (typeof headers.get === 'function') {
    const out = {};
    for (const name of ['authorization', 'cookie']) {
      const value = headers.get(name);
      if (value !== null && value !== undefined) out[name] = value;
    }
    return out;
  }
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) out[String(key).toLowerCase()] = value;
  }
  return out;
}

function ipOf(meta) {
  return meta?.ip ?? meta?.clientIp ?? meta?.client_ip ?? null;
}

function userAgentOf(meta) {
  return meta?.userAgent ?? meta?.user_agent ?? null;
}

/** 写结构化认证日志（事务提交之后调用）；meta.logger 存在时复用请求日志器。 */
function logAuthEvent(config, meta, event, fields) {
  try {
    const base = meta?.logger ?? createLogger({ level: config?.logLevel ?? 'info', base: { service: 'auth' } });
    const logger = meta?.requestId && typeof base.child === 'function' ? base.child({ requestId: meta.requestId }) : base;
    logger.info(event, fields);
  } catch {
    /* 日志失败不影响已提交的认证结果 */
  }
}

/**
 * 解析并校验当前请求的会话；失败抛带具体错误码的 AppError：
 * 缺失 → AUTH_SESSION_REQUIRED；不存在 → AUTH_SESSION_INVALID；已撤销 → AUTH_SESSION_REVOKED；已过期 → AUTH_SESSION_EXPIRED。
 */
export function resolveSessionRow(db, headers) {
  const token = extractSessionToken(normalizeHeaders(headers));
  if (!token) throw sessionError(ERROR_CODES.AUTH_SESSION_REQUIRED);
  const tokenHash = hashSessionToken(token);
  const sessionRow = findSessionByTokenHash(db, tokenHash);
  if (!sessionRow) throw sessionError(ERROR_CODES.AUTH_SESSION_INVALID);
  if (sessionRow.revoked_at) throw sessionError(ERROR_CODES.AUTH_SESSION_REVOKED);
  if (!isSessionActive(sessionRow)) throw sessionError(ERROR_CODES.AUTH_SESSION_EXPIRED);
  const userRow = findUserById(db, sessionRow.user_id);
  if (!userRow) throw sessionError(ERROR_CODES.AUTH_SESSION_INVALID);
  return { token, tokenHash, sessionRow, userRow };
}

/**
 * 受保护接口守卫：成功返回 { user, session }，失败抛出对应 401 AppError（details.loginUrl='/profile'）。
 */
export function requireSession(db, headers, config = null) {
  const effectiveConfig = config ?? loadConfig(process.env);
  const { sessionRow, userRow } = resolveSessionRow(db, headers);
  return { user: toPublicUserFromRow(userRow, effectiveConfig), session: toPublicSession(sessionRow) };
}

/**
 * 鉴权：无令牌返回 null；携带令牌时返回 { user, session }，不存在/已过期/已撤销分别抛出
 * AUTH_SESSION_INVALID / AUTH_SESSION_EXPIRED / AUTH_SESSION_REVOKED（均带 details.loginUrl='/profile'）。
 */
export function authenticate(db, headers, config = null) {
  const normalized = normalizeHeaders(headers);
  if (!extractSessionToken(normalized)) return null;
  const effectiveConfig = config ?? loadConfig(process.env);
  const { sessionRow, userRow } = resolveSessionRow(db, normalized);
  return { user: toPublicUserFromRow(userRow, effectiveConfig), session: toPublicSession(sessionRow) };
}

/**
 * 校园统一身份认证登录（首次即注册）：同学号同名复用账号并新建会话，异名 → 409 AUTH_STUDENT_ALREADY_BOUND；
 * 学号在 ADMIN_STUDENT_IDS → role=admin、姓名取 ADMIN_NAME；学号/手机号仅以密文 + HMAC 哈希 + 掩码入库。
 */
export function login(db, config, input, meta = {}) {
  const effectiveConfig = resolveConfig(config);
  const identity = verifyCampusIdentity(input);
  const account = resolveIdentityAccount(effectiveConfig, identity);
  const nowMs = Date.now();
  const now = nowIso(nowMs);
  const expiresAt = computeSessionExpiry(nowMs, sessionTtlOf(effectiveConfig));
  const studentIdHash = hashPii(account.studentId, effectiveConfig.piiEncryptionKey);
  const studentIdEnc = encryptPii(account.studentId, effectiveConfig.piiEncryptionKey);
  const studentIdMasked = maskStudentId(account.studentId);
  const phoneEnc = account.phone ? encryptPii(account.phone, effectiveConfig.piiEncryptionKey) : null;
  const phoneHash = account.phone ? hashPii(account.phone, effectiveConfig.piiEncryptionKey) : null;
  const phoneMasked = account.phone ? maskPhone(account.phone) : null;
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const sessionId = newId('ses');

  const result = withImmediateTransaction(db, () => {
    let userRow = findUserByStudentHash(db, studentIdHash);
    if (userRow) {
      if (userRow.name !== account.name) {
        if (account.role !== ROLES.ADMIN) throw new AppError(ERROR_CODES.AUTH_STUDENT_ALREADY_BOUND);
        updateUserAccount(db, userRow.id, {
          name: account.name,
          role: ROLES.ADMIN,
          phoneEnc: phoneEnc ?? undefined,
          phoneHash: phoneHash ?? undefined,
          phoneMasked: phoneMasked ?? undefined,
          updatedAt: now,
        });
        userRow = findUserById(db, userRow.id);
      } else {
        const patch = {};
        if (account.role === ROLES.ADMIN && userRow.role !== ROLES.ADMIN) patch.role = ROLES.ADMIN;
        if (phoneEnc && phoneHash && phoneHash !== userRow.phone_hash) {
          patch.phoneEnc = phoneEnc;
          patch.phoneHash = phoneHash;
          patch.phoneMasked = phoneMasked;
        }
        if (Object.keys(patch).length > 0) {
          updateUserAccount(db, userRow.id, { ...patch, updatedAt: now });
          userRow = findUserById(db, userRow.id);
        }
      }
    } else {
      const userId = newId('usr');
      insertUser(db, {
        id: userId,
        studentIdEnc,
        studentIdHash,
        studentIdMasked,
        name: account.name,
        phoneEnc,
        phoneHash,
        phoneMasked,
        role: account.role,
        creditScore: CREDIT.INITIAL_SCORE,
        createdAt: now,
        updatedAt: now,
      });
      userRow = findUserById(db, userId);
    }

    insertSession(db, {
      id: sessionId,
      userId: userRow.id,
      tokenHash,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
      userAgent: userAgentOf(meta),
    });

    insertAudit(db, {
      actorId: userRow.id,
      actorRole: userRow.role,
      action: AUDIT_ACTIONS.AUTH_LOGIN,
      objectType: 'user',
      objectId: userRow.id,
      beforeState: null,
      afterState: {
        role: userRow.role,
        name: userRow.name,
        studentIdMasked: userRow.student_id_masked,
        sessionId,
        expiresAt,
      },
      reason: 'campus_sso',
      ip: ipOf(meta),
      createdAt: now,
    });

    return {
      user: toPublicUserFromRow(userRow, effectiveConfig),
      userId: userRow.id,
      role: userRow.role,
    };
  });

  logAuthEvent(effectiveConfig, meta, LOG_EVENTS.AUTH_LOGIN, {
    userId: result.userId, role: result.role, sessionId,
  });
  return { user: result.user, token, expiresAt };
}

/** 刷新会话（令牌轮换）：旧会话行写 revoked_at + rotated_to=新会话 id，新建会话行并返回新 token；旧 token 立即失效。 */
export function refreshSession(db, config, headers, meta = {}) {
  const effectiveConfig = resolveConfig(config);
  const { tokenHash } = resolveSessionRow(db, headers);
  const nowMs = Date.now();
  const now = nowIso(nowMs);
  const expiresAt = computeSessionExpiry(nowMs, sessionTtlOf(effectiveConfig));
  const newToken = generateSessionToken();
  const newTokenHash = hashSessionToken(newToken);
  const newSessionId = newId('ses');

  const result = withImmediateTransaction(db, () => {
    const current = findSessionByTokenHash(db, tokenHash);
    if (!current) throw sessionError(ERROR_CODES.AUTH_SESSION_INVALID);
    if (current.revoked_at) throw sessionError(ERROR_CODES.AUTH_SESSION_REVOKED);
    if (!isSessionActive(current)) throw sessionError(ERROR_CODES.AUTH_SESSION_EXPIRED);
    const userRow = findUserById(db, current.user_id);
    if (!userRow) throw sessionError(ERROR_CODES.AUTH_SESSION_INVALID);

    revokeSession(db, current.id, { revokedAt: now, rotatedTo: newSessionId });
    insertSession(db, {
      id: newSessionId,
      userId: userRow.id,
      tokenHash: newTokenHash,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
      userAgent: userAgentOf(meta) ?? current.user_agent ?? null,
    });
    return { user: toPublicUserFromRow(userRow, effectiveConfig) };
  });

  return { user: result.user, token: newToken, expiresAt };
}

/** 登出：撤销当前会话（revoked_at=now），写 auth.logout 审计与日志；旧 token 立即 401。 */
export function logoutSession(db, headers, meta = {}) {
  const { tokenHash } = resolveSessionRow(db, headers);
  const now = nowIso();

  const result = withImmediateTransaction(db, () => {
    const current = findSessionByTokenHash(db, tokenHash);
    if (!current) throw sessionError(ERROR_CODES.AUTH_SESSION_INVALID);
    if (current.revoked_at) throw sessionError(ERROR_CODES.AUTH_SESSION_REVOKED);
    if (!isSessionActive(current)) throw sessionError(ERROR_CODES.AUTH_SESSION_EXPIRED);
    const userRow = findUserById(db, current.user_id);
    if (!userRow) throw sessionError(ERROR_CODES.AUTH_SESSION_INVALID);

    revokeSession(db, current.id, { revokedAt: now, rotatedTo: null });
    insertAudit(db, {
      actorId: userRow.id,
      actorRole: userRow.role,
      action: AUDIT_ACTIONS.AUTH_LOGOUT,
      objectType: 'user',
      objectId: userRow.id,
      beforeState: { sessionId: current.id, active: true },
      afterState: { sessionId: current.id, active: false, revokedAt: now },
      reason: 'logout',
      ip: ipOf(meta),
      createdAt: now,
    });
    return { userId: userRow.id, role: userRow.role, sessionId: current.id };
  });

  logAuthEvent(null, meta, LOG_EVENTS.AUTH_LOGOUT, {
    userId: result.userId, role: result.role, sessionId: result.sessionId,
  });
  return { ok: true };
}
