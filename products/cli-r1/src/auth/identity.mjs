/**
 * 校园统一身份认证沙箱（FR-01）：不新建独立密码体系。
 *
 * 沙箱凭证 = 学号 + 姓名（可选手机号）；命中 ADMIN_STUDENT_IDS 的学号登录后角色为 admin 且姓名取 ADMIN_NAME。
 *  - 入参格式非法 → VALIDATION_ERROR(400)，不写库；
 *  - 沙箱显式校验未通过（如 identityVerified=false）→ AUTH_IDENTITY_INVALID(401)，不建号。
 */
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { ROLES } from '../shared/constants.mjs';
import { isAdminStudentId } from '../shared/config.mjs';
import { isPlainObject, validateName, validatePhone, validateStudentId } from '../shared/validation.mjs';

const DEFAULT_ADMIN_NAME = '运营管理员';

/** 校验并归一化校园统一身份认证凭证（纯函数，不访问数据库）。 */
export function verifyCampusIdentity(input) {
  if (!isPlainObject(input)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '登录请求体必须为 JSON 对象', { details: { field: 'body' } });
  }
  const denied = input.identityVerified === false
    || input.campusVerified === false
    || input.sandboxPass === false
    || input.verified === false;
  if (denied) {
    throw new AppError(ERROR_CODES.AUTH_IDENTITY_INVALID, '校园统一身份认证沙箱校验未通过');
  }
  const studentId = validateStudentId(input.studentId);
  const name = validateName(input.name, 'name');
  const phone = validatePhone(input.phone, { required: false, field: 'phone' });
  return { studentId, name, phone };
}

/**
 * 根据配置确定账号角色与生效姓名：
 *  - 管理员学号：role=admin，姓名固定为 config.adminName（忽略客户端姓名）；
 *  - 普通学生：role=student，姓名使用认证返回的姓名。
 */
export function resolveIdentityAccount(config, identity) {
  const adminName = String(config?.adminName ?? '').trim() || DEFAULT_ADMIN_NAME;
  if (isAdminStudentId(config, identity.studentId)) {
    return { studentId: identity.studentId, name: adminName, phone: identity.phone, role: ROLES.ADMIN };
  }
  return { studentId: identity.studentId, name: identity.name, phone: identity.phone, role: ROLES.STUDENT };
}
