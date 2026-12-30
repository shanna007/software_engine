# src/security — 权限与审计模块（FR-13 / FR-14 / NFR-04）

真实 SQLite（`node:sqlite`）上的权限守卫、只追加审计与个人敏感字段加密切片。
既可由 `src/security/server.mjs` 独立启动（AC-09 证据服务），也可被主应用复用其导出。

## 启动

```bash
DB_PATH=./data/security.sqlite PORT=3000 PII_ENCRYPTION_KEY=<secret> node src/security/server.mjs
```

环境变量：`DB_PATH`、`PORT`、`HOST`、`PII_ENCRYPTION_KEY`、`SESSION_TTL_MS`、
`ADMIN_STUDENT_IDS`、`ADMIN_NAME`、`LOG_LEVEL`（全部经 `src/shared/config.mjs` 的 `loadConfig` 读取）。
启动时创建真实 SQLite 文件（WAL / 外键 / `busy_timeout=5000`），执行幂等迁移并补齐审计守卫，
就绪后输出 `server.started` 结构化日志。

## 文件

| 文件 | 职责 |
| --- | --- |
| `db.mjs` | 打开 SQLite 文件、幂等迁移（`users/sessions/orders/audit_logs/schema_migrations`）、`withWriteTransaction`、`ensureAuditGuards` |
| `pii.mjs` | AES-256-GCM 加密（`v1:` 前缀，随机 IV）、HKDF 派生、作用域分离 HMAC 哈希、掩码 |
| `auth.mjs` | 校园统一身份认证沙箱登录（学号 + 姓名，首登即注册）、会话解析/撤销、公开用户白名单 |
| `permissions.mjs` | 路径规范化、运营端点 → 权限点映射、角色权限判定、`forbiddenError` |
| `guard.mjs` | 403 唯一审计（`authz.forbidden`）、`authz.forbidden` 结构化日志、统一错误处理 |
| `audit.mjs` | `writeAudit`（只 INSERT，BUSY 有限重试）与 `listAuditLogs`（倒序、默认 50 / 最大 200、`orderNo`/`action` 精确过滤） |
| `orders.mjs` | 订单参与者隔离（买家/卖家/管理员只读）、系统专属动作 403、状态动作写事务 + 审计 |
| `app.mjs` / `server.mjs` | 请求路由与独立 HTTP 服务入口 |

## 不变量

- **鉴权顺序**：运营路径（`/api/admin`、`/api/admin/*`、`/admin` 及其路径变形）先鉴权；
  未登录 → 401（不写 403 审计）；已登录但越权 → 403 `FORBIDDEN`、`details.audit=true`，
  在响应前向 `audit_logs` 追加**恰好 1 条** `authz.forbidden`（`object_id='<METHOD> <path>'`，
  `after_state.requiredPermission` 与响应 `details.permission` 一致），并输出同名字段的结构化 warn 日志；
  403 请求不产生任何业务表写入。
- **只追加**：`audit_logs` 由触发器拒绝 `UPDATE` / `DELETE` / 复用既有 id 的 `INSERT OR REPLACE`；
  `ensureAuditGuards` 在启动时幂等补齐缺失的审计索引与触发器（不新增迁移行，且不触碰非本模块自有的库）。
- **检索**：`GET /api/admin/audit-logs?orderNo=&action=&limit=` 按 `created_at DESC, id DESC` 返回，
  `orderNo` 精确匹配并命中 `(order_no, created_at)` 索引。
- **PII**：`users` 只存 `v1:` 密文、HMAC 哈希与掩码；接口只返回白名单字段（`studentIdMasked`/`phoneMasked`）；
  `sessions` 只存 `sha256(token)`；审计状态对象写入前统一脱敏。
- **会话**：每次请求按 token 哈希查 SQLite，支持 Bearer 与 `sid` Cookie；重启后仍有效，登出即撤销。

## 验证

```bash
node --test test/permission-403.test.mjs
```
