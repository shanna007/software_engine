# `src/auth/**` 账号与校园身份认证模块（FR-01 / NFR-07）

本目录实现校园统一身份认证沙箱登录（学号 + 姓名 + 可选手机号，不新建密码体系）、学号唯一绑定、
可刷新/可撤销的持久化会话（SQLite `users` / `sessions` / `audit_logs`），以及学号/手机号加密存储。
所有状态均落在 `DB_PATH` 指向的 SQLite 文件中，进程内不保存任何会话或账号缓存。

## 文件

| 文件 | 职责 |
| --- | --- |
| `service.mjs` | 领域服务：`login` / `authenticate` / `refreshSession` / `logoutSession` / `requireSession` / `resolveSessionRow` |
| `identity.mjs` | 校园统一身份认证沙箱校验（`validateStudentId` / `validateName` / `validatePhone`）与管理员角色判定 |
| `repo.mjs` | `users` / `sessions` / `audit_logs` 的参数化 SQL；`toPublicUserFromRow` / `toPublicSession` |
| `pii.mjs` | AES-256-GCM（`v1:` 前缀，随机 IV）加密与 HMAC-SHA256 检索哈希（密钥由 `PII_ENCRYPTION_KEY` 经 HKDF 派生） |
| `cookies.mjs` | `Set-Cookie` 生成（`HttpOnly; SameSite=Lax; Path=/; Max-Age=…`）与清除 |
| `tx.mjs` | `BEGIN IMMEDIATE` 写事务（嵌套自动降级为 `SAVEPOINT`）+ `SQLITE_BUSY` 有限指数退避重试（耗尽 → `DB_BUSY` 503） |
| `index.mjs` | 统一出口 |

## 集成导出（契约，`docs/blocks/w2-contract.md §2`）

```js
import { loadConfig } from '../shared/config.mjs';
import { login, authenticate, refreshSession, logoutSession } from '../auth/service.mjs';

const config = loadConfig(process.env);
const { user, token, expiresAt } = login(db, config, { studentId, name, phone }, { ip, userAgent, logger });
const current = authenticate(db, headers);          // { user, session } | null
const rotated = refreshSession(db, config, headers); // { user, token, expiresAt }（旧 token 立即失效）
const out = logoutSession(db, headers);              // { ok: true }
```

- `login(db, config, { studentId, name, phone? }, meta?)` → `{ user, token, expiresAt }`（`config` 缺省时经 `loadConfig(process.env)` 解析）：
  首次登录即注册；同学号同姓名复用账号并新建会话；同学号异名 → `409 AUTH_STUDENT_ALREADY_BOUND`；
  学号命中 `ADMIN_STUDENT_IDS` → `role='admin'` 且姓名取 `ADMIN_NAME`；写 `auth.login` 审计与结构化日志。
- `authenticate(db, headers, config?)` → `{ user, session } | null`：支持 `Authorization: Bearer <token>` 与 Cookie `sid`。
  无令牌返回 `null`；携带令牌但无效/过期/已撤销时抛出对应 401 AppError（`AUTH_SESSION_INVALID` /
  `AUTH_SESSION_EXPIRED` / `AUTH_SESSION_REVOKED`，均带 `details.loginUrl='/profile'`）；需要显式要求登录时用
  `requireSession(db, headers, config)`（无令牌抛 `AUTH_SESSION_REQUIRED`）。
- `refreshSession(db, config, headers)`：任何有效会话均可刷新；旧行写 `revoked_at` 与 `rotated_to`，新建会话行。
- `logoutSession(db, headers)`：撤销当前会话并写 `auth.logout` 审计与日志。

## 安全与持久化要点

- `users` 不存学号/手机号明文：`student_id_enc` / `phone_enc` 为 `v1:` 前缀 AES-256-GCM 密文，`student_id_hash` 为
  HMAC-SHA256（`UNIQUE` 约束保证同一学号只绑定一个账号）；`student_id_masked` 用于展示。
- `sessions` 只存 `sha256(token)`（`UNIQUE`），不存明文令牌；每次鉴权查库并用 `isSessionActive` 判定。
- 响应只输出 `toPublicUserFromRow()` 的公开字段（`id, role, name, studentIdMasked, phoneMasked, creditScore, createdAt`）。
- 登录/刷新/登出在 `BEGIN IMMEDIATE` 事务内完成（会话轮换与撤销的并发请求由 SQLite 写锁串行化）。
- 审计只 `INSERT` 到 `audit_logs`（`auth.login` / `auth.logout`），不写任何明文敏感值。
- 表结构由 `src/data/schema.mjs` 创建、`src/data/connection.mjs` 在启动时幂等迁移；`src/auth` 不持有连接或内存缓存。

## 验证

```bash
node --test test/auth.test.mjs
node --test test/persistence.test.mjs
```
