# src/auth — 账号与校园身份认证模块（P2.T1 / FR-01 / NFR-07）

真实可运行的领域模块：**不新建独立密码体系**，复用校园统一身份认证（`src/shared/auth.mjs`），
会话只以 HMAC 哈希存放于 SQLite `sessions` 表（`node:sqlite`），不持有任何进程内会话状态。
本目录只组合 `src/shared/**` 已锁定的原语（`verifyCampusIdentity`、`createSession`、
`findSessionByAccessToken`、`rotateSessionByRefreshToken`、`appendAuditLog`、`withWriteTransaction` 等），
不新增表、迁移、令牌格式或日志体系。

## 文件

| 文件 | 职责 |
|---|---|
| `index.mjs` | 统一出口 + `createAuthModule({db, env})` 绑定门面 |
| `campus-identity.mjs` | 校园 SSO 校验适配（sandbox / strict 票据）、角色白名单解析、测试票据签发 |
| `account-repository.mjs` | 学号唯一绑定（HMAC 哈希 + AES-GCM 密文 + 掩码），同号异名 409 `IDENTITY_MISMATCH`，并发冲突 409 `STUDENT_ID_TAKEN` |
| `session-repository.mjs` | 会话签发 / 解析 / 轮换 / 整行撤销 / 活跃会话列表 / 全量撤销 / 过期清理 |
| `auth-service.mjs` | `login` / `refresh` / `logout` / `authenticate` / `currentUser` 用例，事务内写会话 + `auth.*` 审计 + 结构化日志 |
| `access-control.mjs` | 角色与归属鉴权：越权 403 `FORBIDDEN` 前先向只追加的 `audit_logs` 写 `permission.denied` |

## 用法

```js
import { createAuthModule } from '../auth/index.mjs';

const auth = createAuthModule({ db, env });
const { publicUser, session } = auth.login({ studentId: '2024001', name: '张三' });
const headers = auth.cookieHeadersFor(session, { secure: false }); // { 'set-cookie': [cm_session, cm_refresh] }
const me = auth.me({ cookie: 'cm_session=...' });                  // 401 AUTH_REQUIRED 或脱敏用户
const rotated = auth.refresh(session.refreshToken);                 // 旧 access/refresh 立即失效
auth.logout({ authorization: `Bearer ${rotated.session.accessToken}` }); // 整行写 revoked_at
auth.authorizeAdmin(user, { path: '/api/admin/dashboard', method: 'GET', requestId, ip });
```

## 关键保证

- 学号不落原文：`users` 仅存 `student_id_hash`（UNIQUE）、`student_id_enc`、`student_id_masked`；无密码列。
- 同号只能绑定同一实名身份；`ADMIN_STUDENT_IDS` 每次登录重新解析。
- 会话跨重启可校验、可刷新、可撤销；只带 `cm_session` 或只带 `cm_refresh` 登出都会撤销同一会话行。
- 审计 `auth.login` / `auth.refresh` / `auth.logout` / `permission.denied` 与业务变更同事务提交，不含令牌或学号原文。
- 原始令牌只出现在 `session` 返回值和 `Set-Cookie` 中，日志字段经共享脱敏器过滤。
