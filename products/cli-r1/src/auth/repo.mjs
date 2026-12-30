/**
 * 认证领域的数据访问（users / sessions / audit_logs）。
 * 只使用绑定参数的预编译语句；表结构见 src/data/schema.mjs（启动时由 src/data/migrate.mjs 幂等迁移）。
 */
import { AUDIT_ACTIONS, ROLES } from '../shared/constants.mjs';
import { maskPhone } from '../shared/redaction.mjs';
import { nowIso } from '../shared/time.mjs';
import { decryptPii } from './pii.mjs';

/* --------------------------------- users --------------------------------- */

export function findUserByStudentHash(db, studentIdHash) {
  return db.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(studentIdHash) ?? null;
}

export function findUserById(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
}

/** users 表是否包含可选的 phone_masked 列（不同迁移版本兼容）。 */
function hasPhoneMaskedColumn(db) {
  try {
    return db.prepare('PRAGMA table_info(users)').all().some((col) => col.name === 'phone_masked');
  } catch {
    return false;
  }
}

export function insertUser(db, user) {
  if (hasPhoneMaskedColumn(db)) {
    db.prepare(
      `INSERT INTO users
        (id, student_id_enc, student_id_hash, student_id_masked, name, phone_enc, phone_hash, phone_masked, role, credit_score, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      user.id,
      user.studentIdEnc,
      user.studentIdHash,
      user.studentIdMasked,
      user.name,
      user.phoneEnc ?? null,
      user.phoneHash ?? null,
      user.phoneMasked ?? null,
      user.role,
      user.creditScore,
      user.createdAt,
      user.updatedAt,
    );
    return;
  }
  db.prepare(
    `INSERT INTO users
      (id, student_id_enc, student_id_hash, student_id_masked, name, phone_enc, phone_hash, role, credit_score, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    user.id,
    user.studentIdEnc,
    user.studentIdHash,
    user.studentIdMasked,
    user.name,
    user.phoneEnc ?? null,
    user.phoneHash ?? null,
    user.role,
    user.creditScore,
    user.createdAt,
    user.updatedAt,
  );
}

/** 更新账号可变字段（姓名/角色/手机号密文、哈希、掩码/更新时间），未提供的字段保持不变。 */
export function updateUserAccount(db, id, patch) {
  const sets = [];
  const params = [];
  if (patch.name !== undefined) { sets.push('name = ?'); params.push(patch.name); }
  if (patch.role !== undefined) { sets.push('role = ?'); params.push(patch.role); }
  if (patch.phoneEnc !== undefined) { sets.push('phone_enc = ?'); params.push(patch.phoneEnc); }
  if (patch.phoneHash !== undefined) { sets.push('phone_hash = ?'); params.push(patch.phoneHash); }
  if (patch.phoneMasked !== undefined && hasPhoneMaskedColumn(db)) { sets.push('phone_masked = ?'); params.push(patch.phoneMasked); }
  if (sets.length === 0) return;
  sets.push('updated_at = ?');
  params.push(patch.updatedAt ?? nowIso());
  params.push(id);
  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
}

/**
 * users 行 → 公开用户对象（与 shared toPublicUser 形状一致，绝不含原样学号/手机号/密文/令牌）。
 * phoneMasked 由 phone_enc 解密后掩码；无法解密时降级为 null（绝不返回密文）。
 */
export function toPublicUserFromRow(row, config = {}) {
  if (!row) return null;
  let phoneMasked = null;
  if (typeof row.phone_masked === 'string' && row.phone_masked) {
    phoneMasked = row.phone_masked;
  } else if (typeof row.phone_enc === 'string' && row.phone_enc) {
    try {
      const plain = decryptPii(row.phone_enc, config?.piiEncryptionKey);
      phoneMasked = plain ? maskPhone(plain) : null;
    } catch {
      phoneMasked = null;
    }
  }
  const createdAt = row.created_at ?? null;
  return {
    id: row.id ?? null,
    role: row.role ?? ROLES.STUDENT,
    name: row.name ?? '',
    studentIdMasked: row.student_id_masked ?? '',
    phoneMasked,
    creditScore: row.credit_score ?? null,
    createdAt: createdAt === null ? null : (typeof createdAt === 'number' ? nowIso(createdAt) : createdAt),
  };
}

/* -------------------------------- sessions -------------------------------- */

export function insertSession(db, session) {
  db.prepare(
    `INSERT INTO sessions
      (id, user_id, token_hash, created_at, expires_at, last_seen_at, revoked_at, rotated_to, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(
    session.id,
    session.userId,
    session.tokenHash,
    session.createdAt,
    session.expiresAt,
    session.lastSeenAt ?? session.createdAt,
    session.userAgent ?? null,
  );
}

export function findSessionByTokenHash(db, tokenHash) {
  return db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash) ?? null;
}

/** 撤销会话（仅当尚未撤销时生效）；刷新时同时写 rotated_to = 新会话 id。 */
export function revokeSession(db, id, { revokedAt, rotatedTo = null }) {
  return db.prepare('UPDATE sessions SET revoked_at = ?, rotated_to = ? WHERE id = ? AND revoked_at IS NULL')
    .run(revokedAt, rotatedTo, id);
}

/** sessions 行 → 不含 token_hash 的会话视图。 */
export function toPublicSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastSeenAt: row.last_seen_at ?? null,
    revokedAt: row.revoked_at ?? null,
    rotatedTo: row.rotated_to ?? null,
    userAgent: row.user_agent ?? null,
  };
}

/* ------------------------------- audit_logs ------------------------------- */

function toJsonText(value) {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** 只追加审计行（audit_logs 上 UPDATE/DELETE 触发器会拒绝修改）。 */
export function insertAudit(db, entry) {
  return db.prepare(
    `INSERT INTO audit_logs
      (actor_id, actor_role, action, object_type, object_id, order_no, before_state, after_state, reason, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.actorId ?? null,
    entry.actorRole ?? null,
    entry.action ?? AUDIT_ACTIONS.AUTH_LOGIN,
    entry.objectType ?? null,
    entry.objectId ?? null,
    entry.orderNo ?? null,
    toJsonText(entry.beforeState),
    toJsonText(entry.afterState),
    entry.reason ?? null,
    entry.ip ?? null,
    entry.createdAt ?? nowIso(),
  );
}
