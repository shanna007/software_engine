/**
 * Campus account provisioning contract (FR-01 / NFR-04).
 * There is no password column or password verifier: an account is created on
 * first successful campus identity assertion, and the same studentId can never
 * be bound to a second identity/account (student_id_hash is UNIQUE).
 */
import { assertIdentityBinding } from './auth.mjs';
import { CREDIT_POLICY } from './constants.mjs';
import { AppError, ERROR_CODES } from './errors.mjs';
import { withWriteTransaction } from './transaction.mjs';

/** @returns {Record<string, any> | undefined} raw users row (use publicUser before responding) */
export function findUserByStudentId(db, studentId, pii) {
  return db.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(pii.hash(studentId));
}

export function findUserById(db, userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
}

/**
 * Find or create the account bound to a verified campus identity.
 * - Existing studentId + matching name: returns the existing row.
 * - Existing studentId + different name: throws IDENTITY_MISMATCH (409).
 * - Role follows the server-side ADMIN_STUDENT_IDS allowlist on every login.
 * @returns {{ user: Record<string, any>, created: boolean }}
 */
export function provisionCampusUser(db, identity, { pii, now = new Date() } = {}) {
  if (!pii) throw new AppError(ERROR_CODES.CONFIG_ERROR, { message: 'provisionCampusUser 需要 pii protector' });
  if (!identity?.studentId || !identity?.name) {
    throw new AppError(ERROR_CODES.AUTH_INVALID, { message: '校园身份信息不完整' });
  }
  const nowIso = new Date(now).toISOString();
  return withWriteTransaction(db, () => {
    const studentIdHash = pii.hash(identity.studentId);
    const existing = db.prepare('SELECT * FROM users WHERE student_id_hash = ?').get(studentIdHash);
    if (existing) {
      assertIdentityBinding(existing, identity);
      if (existing.role !== identity.role) {
        db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(identity.role, nowIso, existing.id);
        return { user: findUserById(db, existing.id), created: false };
      }
      return { user: existing, created: false };
    }
    const result = db.prepare(`
      INSERT INTO users
        (student_id_hash, student_id_enc, student_id_masked, name, role,
         credit_score, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      studentIdHash,
      pii.encrypt(identity.studentId),
      pii.maskStudentId(identity.studentId),
      identity.name,
      identity.role,
      CREDIT_POLICY.DEFAULT_SCORE,
      nowIso,
      nowIso,
    );
    return { user: findUserById(db, Number(result.lastInsertRowid)), created: true };
  });
}
