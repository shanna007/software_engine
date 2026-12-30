/**
 * 校园统一身份认证沙箱 + 服务端持久化会话（FR-01 / FR-13 / NFR-04）。
 *
 *  - 不新建密码体系：学号 + 姓名（可选手机号）首登即注册，学号在 ADMIN_STUDENT_IDS 中即管理员；
 *  - users 不存学号/手机号明文：只存带 v1: 前缀的 AES-256-GCM 密文、HMAC 哈希与掩码；
 *  - sessions 只存 sha256(token)，每次鉴权查 SQLite；响应只输出公开用户字段（绝无明文/密文/token）。
 */
import { isAdminStudentId } from '../shared/config.mjs';
import { validateName, validatePhone, validateStudentId } from '../shared/validation.mjs';
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { newId } from '../shared/ids.mjs';
import {
  extractSessionToken, generateSessionToken, hashSessionToken, isSessionActive,
} from '../shared/session.mjs';
import { maskPhone, maskStudentId } from '../shared/redaction.mjs';
import { nowIso } from '../shared/time.mjs';
import { AUDIT_ACTIONS } from '../shared/constants.mjs';
import { LOG_EVENTS } from '../shared/logging.mjs';
import { withWriteTransaction } from './db.mjs';
import { encryptPii, hashPhone, hashStudentId } from './pii.mjs';
import { writeAudit } from './audit.mjs';

const SESSION_REQUIRED_DETAILS = Object.freeze({ loginUrl: '/profile' });

function authRequiredError(code, message) {
  return new AppError(code, message, { details: { ...SESSION_REQUIRED_DETAILS } });
}

/** users 行 → 公开用户对象（白名单字段；无原样学号/手机号/密文/令牌）。 */
export function toSafeUser(row) {
  if (!row) return null;
  const studentIdMasked = row.student_id_masked ?? row.studentIdMasked
    ?? (row.student_id ? maskStudentId(row.student_id) : '');
  return {
    id: row.id,
    role: row.role ?? 'student',
    name: row.name ?? '',
    studentIdMasked,
    phoneMasked: row.phone_masked ?? row.phoneMasked ?? null,
    creditScore: row.credit_score ?? row.creditScore ?? null,
    createdAt: row.created_at ?? row.createdAt ?? null,
  };
}

function boundError() {
  return new AppError(ERROR_CODES.AUTH_STUDENT_ALREADY_BOUND, '该学号已绑定其他账号');
}

/**
 * 登录（首登即注册）：写 users（如不存在）与 sessions，写 auth.login 审计。
 * @returns {{ user: object, token: string, expiresAt: string }}
 */
export function login(db, config, input, meta = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '请求体必须为 JSON 对象');
  }
  const studentId = validateStudentId(input.studentId);
  const submittedName = validateName(input.name);
  const phone = validatePhone(input.phone);
  const admin = isAdminStudentId(config, studentId);
  const effectiveName = admin ? config.adminName : submittedName;
  const secret = config.piiEncryptionKey;
  const studentIdHash = hashStudentId(studentId, secret);
  const nowMs = Date.now();
  const now = nowIso(nowMs);
  const expiresAt = nowIso(nowMs + config.sessionTtlMs);

  const outcome = withWriteTransaction(db, (tx) => {
    let row = tx.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(studentIdHash);
    if (row && row.name !== effectiveName) throw boundError();
    let created = false;
    if (!row) {
      const id = newId('usr');
      try {
        tx.prepare(`
          INSERT INTO users
            (id, student_id_enc, student_id_hash, student_id_masked, name,
             phone_enc, phone_hash, phone_masked, role, credit_score, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id, encryptPii(studentId, secret), studentIdHash, maskStudentId(studentId), effectiveName,
          phone ? encryptPii(phone, secret) : null, phone ? hashPhone(phone, secret) : null,
          phone ? maskPhone(phone) : null, admin ? 'admin' : 'student', 100, now, now,
        );
        created = true;
      } catch (error) {
        row = tx.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(studentIdHash);
        if (!row) throw error;
        if (row.name !== effectiveName) throw boundError();
      }
      if (created) row = tx.prepare('SELECT * FROM users WHERE id = ?').get(id);
    } else if (phone && !row.phone_enc) {
      tx.prepare('UPDATE users SET phone_enc = ?, phone_hash = ?, phone_masked = ?, updated_at = ? WHERE id = ?')
        .run(encryptPii(phone, secret), hashPhone(phone, secret), maskPhone(phone), now, row.id);
      row = tx.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
    }

    const token = generateSessionToken();
    tx.prepare(`
      INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(newId('ses'), row.id, hashSessionToken(token), now, expiresAt, now, meta.userAgent ?? null);

    writeAudit(tx, {
      actorId: row.id,
      actorRole: row.role,
      action: AUDIT_ACTIONS.AUTH_LOGIN,
      objectType: 'user',
      objectId: row.id,
      afterState: { role: row.role, newUser: created },
      reason: 'campus-sso',
      ip: meta.ip ?? null,
      createdAt: now,
    });

    return {
      result: { user: toSafeUser(row), token, expiresAt },
      log: { userId: row.id, role: row.role, newUser: created },
    };
  });

  if (meta.logger) meta.logger.info(LOG_EVENTS.AUTH_LOGIN, outcome.log);
  return outcome.result;
}

/**
 * 从请求头（Bearer 或 Cookie sid）解析有效会话。
 * 无令牌返回 null；令牌不存在/已撤销/已过期分别抛 401（details.loginUrl）。
 */
export function resolveSession(db, headers) {
  const token = extractSessionToken(headers);
  if (!token) return null;
  const session = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hashSessionToken(token));
  if (!session) throw authRequiredError(ERROR_CODES.AUTH_SESSION_INVALID, '会话无效');
  if (session.revoked_at) throw authRequiredError(ERROR_CODES.AUTH_SESSION_REVOKED, '会话已失效，请重新登录');
  if (!isSessionActive(session)) throw authRequiredError(ERROR_CODES.AUTH_SESSION_EXPIRED, '会话已过期，请刷新或重新登录');
  const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id);
  if (!userRow) throw authRequiredError(ERROR_CODES.AUTH_SESSION_INVALID, '会话无效');
  return { token, session, user: toSafeUser(userRow) };
}

/** 便捷鉴权：无令牌 → null；有令牌 → { user, session }；无效令牌抛 401。 */
export function authenticate(db, headers) {
  const resolved = resolveSession(db, headers);
  if (!resolved) return null;
  return { user: resolved.user, session: resolved.session };
}

/** 登出：撤销当前会话（写 revoked_at），写 auth.logout 审计；旧 token 立即失效。 */
export function logout(db, config, session, user, meta = {}) {
  if (!session || !user) throw authRequiredError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作');
  const now = nowIso();
  withWriteTransaction(db, (tx) => {
    tx.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, session.id);
    writeAudit(tx, {
      actorId: user.id,
      actorRole: user.role,
      action: AUDIT_ACTIONS.AUTH_LOGOUT,
      objectType: 'session',
      objectId: session.id,
      beforeState: { revoked: false },
      afterState: { revoked: true },
      reason: 'logout',
      ip: meta.ip ?? null,
      createdAt: now,
    });
  });
  if (meta.logger) meta.logger.info(LOG_EVENTS.AUTH_LOGOUT, { userId: user.id });
  return { ok: true };
}

/** 供 HTTP 层复用的 401 错误工厂（details.loginUrl='/profile'）。 */
export function sessionRequiredError() {
  return authRequiredError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作');
}
