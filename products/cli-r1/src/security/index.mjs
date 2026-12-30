/**
 * 权限与审计模块（src/security）统一出口。
 *
 * 导出：
 *  - pii.mjs         NFR-04：AES-256-GCM 加密、HKDF 派生、HMAC 检索哈希与掩码；
 *  - db.mjs          真实 SQLite 文件（WAL/外键/busy_timeout）、幂等迁移、写事务；
 *  - audit.mjs       FR-14：只追加审计写入与倒序检索（默认 50 / 最大 200 / orderNo 精确）；
 *  - permissions.mjs FR-13：角色权限矩阵与运营端点所需权限映射；
 *  - guard.mjs       FR-13：403 唯一审计 + authz.forbidden 结构化日志；
 *  - auth.mjs        FR-01/NFR-04：校园统一身份认证沙箱登录、持久化会话、公开用户对象；
 *  - orders.mjs      订单资源参与者隔离与状态动作的写事务/审计；
 *  - app.mjs / server.mjs 可运行的 HTTP 服务处理器与入口。
 */
export * from './pii.mjs';
export * from './db.mjs';
export {
  AUDIT_LIMIT_DEFAULT, AUDIT_LIMIT_MAX, AUDIT_ACTIONS_REF,
  listAuditLogs, serializeAuditState, writeAudit,
} from './audit.mjs';
export * from './permissions.mjs';
export { handleRequestError, raiseForbidden, recordForbidden } from './guard.mjs';
export {
  authenticate, login, logout, resolveSession, sessionRequiredError, toSafeUser,
} from './auth.mjs';
export { applyOrderAction, assertOrderReadAccess, findOrder, orderView } from './orders.mjs';
export { createRequestHandler } from './app.mjs';
