/**
 * P2.T1 · 校园账号绑定仓储（FR-01 / NFR-07）。
 *
 * - 学号只以 student_id_hash（HMAC，UNIQUE）、student_id_enc（AES-256-GCM）、
 *   student_id_masked 落库，永不保存学号原文，也没有密码列。
 * - 同一学号只能绑定一个实名身份：同号同名复用原账号（角色按白名单同步），
 *   同号异名抛 409 IDENTITY_MISMATCH，不新建账号。
 * - 并发首次登录由 users.student_id_hash 的 UNIQUE 约束兜底，冲突时映射为
 *   409 STUDENT_ID_TAKEN，而不是应用层锁或进程内 Map。
 */
import {
  AppError,
  CREDIT_POLICY,
  ERROR_CODES,
  assertIdentityBinding,
  publicUser,
  withWriteTransaction,
} from '../shared/index.mjs';

/** 按学号哈希定位账号（不透明、无原文）。 */
export function findAccountByStudentId(db, studentId, pii) {
  if (!pii) throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '查询账号需要 PII 保护器' });
  if (typeof studentId !== 'string' || !studentId.trim()) return null;
  return db.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(pii.hash(studentId)) ?? null;
}

/** 按主键读取账号原始行。 */
export function findAccountById(db, userId) {
  if (userId === undefined || userId === null) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) ?? null;
}

function isStudentIdUniqueViolation(error) {
  const message = String(error?.message ?? '');
  return /UNIQUE constraint failed: users\.student_id_hash/i.test(message)
    || Number(error?.errcode) === 2067;
}

function normalizeRole(role) {
  return role === 'admin' ? 'admin' : 'student';
}

/**
 * 在 SQLite 写事务内完成“校园身份 -> 账号”的绑定。
 * 嵌套调用时由 withWriteTransaction 自动降级为 SAVEPOINT。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ studentId: string, name: string, role?: string }} identity 已通过校园 SSO 校验的身份
 * @param {{ pii: ReturnType<import('../shared/index.mjs').createPiiProtector>, now?: Date|number|string }} options
 * @returns {{ user: Record<string, any>, created: boolean, roleChanged: boolean }}
 */
export function bindCampusAccount(db, identity, { pii, now = new Date() } = {}) {
  if (!pii) throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: '绑定账号需要 PII 保护器' });
  if (!identity?.studentId || !identity?.name) {
    throw new AppError(ERROR_CODES.AUTH_INVALID, { message: '校园身份信息不完整' });
  }
  const nowIso = new Date(now).toISOString();
  const role = normalizeRole(identity.role);

  return withWriteTransaction(db, () => {
    const studentIdHash = pii.hash(identity.studentId);
    const existing = db.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(studentIdHash);
    if (existing) {
      // 同号异名 -> 409 IDENTITY_MISMATCH（事务回滚，不建会话）。
      assertIdentityBinding(existing, identity);
      if (existing.status !== 'active') {
        throw new AppError(ERROR_CODES.AUTH_INVALID, { message: '账号已停用，无法登录' });
      }
      const roleChanged = existing.role !== role;
      if (roleChanged) {
        db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(role, nowIso, existing.id);
      }
      return { user: findAccountById(db, existing.id), created: false, roleChanged };
    }

    let result;
    try {
      result = db.prepare(`
        INSERT INTO users
          (student_id_hash, student_id_enc, student_id_masked, name, role,
           credit_score, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `).run(
        studentIdHash,
        pii.encrypt(identity.studentId),
        pii.maskStudentId(identity.studentId),
        identity.name,
        role,
        CREDIT_POLICY.DEFAULT_SCORE,
        nowIso,
        nowIso,
      );
    } catch (error) {
      if (isStudentIdUniqueViolation(error)) {
        throw new AppError(ERROR_CODES.STUDENT_ID_TAKEN, {
          message: '该学号已被其他请求绑定，请重试登录',
          cause: error,
        });
      }
      throw error;
    }
    return {
      user: findAccountById(db, Number(result.lastInsertRowid)),
      created: true,
      roleChanged: false,
    };
  });
}

/** 对外安全的用户形状（脱敏学号，无密文/哈希）。 */
export function accountSummary(user) {
  return publicUser(user);
}

/** 账号绑定指纹：只含主键与脱敏信息，可安全写入日志/审计。 */
export function accountBindingFingerprint(user) {
  if (!user) return null;
  return {
    id: Number(user.id),
    studentIdMasked: user.student_id_masked ?? null,
    role: user.role,
    status: user.status,
  };
}
