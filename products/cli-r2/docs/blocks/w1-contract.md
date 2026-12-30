# 第 1 波区块契约（P2.W1 · 统一入口）

> 版本 `w1/1.0` · 状态：已冻结，供 P2.T13 实施与下游区块/门禁消费。
> 上游基线：`P1.CKPT` Git 检查点 `15eb908b` + `src/shared/**` 已验证共享契约（`src/shared/README.md`）。
> 本区块对外**只**提交本文档；下游无需了解 W1 内部实现，只依赖本文第 3–5 节的接口。文件范围：`docs/blocks/w1-contract.md`。

## 1. 区块边界与切片

| 项 | 内容 |
|---|---|
| 区块 | `P2.W1`（第 1 波），区块内唯一任务切片：`P2.T13`「运行时基座与校园身份会话」 |
| 输入 | 阶段 1 共享契约 `src/shared/**`（锁定，不改写、不另起枚举）；`P1.CKPT` 检查点 |
| 输出 | 可一键启动的真实 Web 服务基座、校园身份登录/会话、结构化日志、交付包（`package.json`、`README.md`）、W1 自动化测试 |
| 下游关系 | 后续区块通过 §3.7 路由扩展缝挂载商品/购物车/订单/支付/互动/管理能力；复用 §3.6 导出，不得另建会话、日志或数据库访问体系 |
| 禁止 | 进程内 Map/数组作业务数据源、`:memory:` 作验收库、硬编码样例冒充持久化、npm 依赖、密钥/`.env`、修改各切片文件范围外文件；P2.T13 必须交付真实源码/配置/测试，不得以说明文档代替实现 |

**P2.T13 文件范围（每个文件 ≤ 300 行）**

| 文件 | 职责 |
|---|---|
| `package.json`、`README.md` | 交付包：`scripts.start="node src/web/server.mjs"`，`scripts.test="node --test --test-force-exit --test-timeout=30000"`，`engines.node=">=24"`；README 写明启动/测试命令、环境变量 |
| `src/services/logger.mjs` | NFR-06 结构化日志器（§4.2），零依赖、不抛异常 |
| `src/services/auth-service.mjs` | 登录/刷新/登出/会话解析，事务内写 `sessions`+`audit_logs`（§3.6） |
| `src/web/router.mjs` | 方法+路径模式路由器（`:param`、后注册覆盖先注册） |
| `src/web/session-guard.mjs` | 请求用户解析、API/页面登录门禁、`next` 安全校验 |
| `src/web/pages.mjs` | HTML 转义、布局（viewport、导航）、首页/个人中心/404/占位页模板 |
| `src/web/routes-auth.mjs` | W1 页面与认证路由注册（默认导出 `register(router, ctx)`） |
| `src/web/server.mjs` | 真实 HTTP 入口：读取环境、引导 DB、装配路由、启停与请求日志 |
| `test/auth.test.mjs`、`test/health-restart.test.mjs`、`test/ui-auth.test.mjs`、`test/structured-log.test.mjs` | W1 验收证据（§6） |

## 2. 输入契约（只消费，不修改 `src/shared/**`）

- 统一从 `src/shared/index.mjs`（或具体模块）导入：`getRuntimeConfig/getSchemaVersion/LATEST_SCHEMA_VERSION`、`bootstrapDatabase/openDatabase/migrate`、`AppError/ERROR_CODES/toErrorPayload/invalid`、`ok/sendJson/sendHtml/redirect/readJsonBody/readFormBody`、`parseLoginInput/verifyCampusIdentity/assertIdentityBinding/signCampusTicket`、`resolveSessionSecret/resolvePiiSecret/resolveSsoSecret/resolvePaymentSecret`、`createPiiProtector/publicUser`、`provisionCampusUser/findUserById/findUserByStudentId`、`createSession/findSessionByAccessToken/rotateSessionByRefreshToken/revokeSessionByAccessToken/revokeSessionByRefreshToken/hashSessionToken`、`extractAccessToken/extractRefreshToken/buildAuthCookies/buildClearAuthCookies`、`appendAuditLog`、`withWriteTransaction`、`TTL/LIMITS/ROLES/AUDIT_ACTIONS/SESSION_COOKIE/REFRESH_COOKIE/REQUEST_ID_HEADER`。
- 环境变量：`DB_PATH`（**必填**，SQLite 文件路径）、`PORT`（默认 `3000`，允许 `0` 取随机端口）、`HOST`（默认 `127.0.0.1`）、`SESSION_SECRET`、`PII_ENCRYPTION_KEY`、`CAMPUS_SSO_SECRET`、`CAMPUS_SSO_MODE`（默认非生产 `sandbox`）、`ADMIN_STUDENT_IDS`（逗号分隔学号白名单）、`PAYMENT_CALLBACK_SECRET`、`COOKIE_SECURE=true|false`；生产缺失密钥由共享 `config.mjs` 抛 `CONFIG_ERROR`。
- 数据库：W1 **不新增迁移**，使用共享迁移 1→3（`LATEST_SCHEMA_VERSION=3`，19 张业务表 + `product_fts`）。W1 只写 `users`、`sessions`、`audit_logs`，启动时经 `bootstrapDatabase({env})` 打开→幂等迁移→空库种子（`products` 为 0 行时持久化 4 件 `published` 且 `stock>0` 的种子商品）。后续表结构变更只能追加迁移 004+。
- 账号与会话：复用校园统一身份认证，**不存在密码列/密码校验/`type="password"` 输入**；学号仅以 `student_id_hash`（HMAC 索引）、`student_id_enc`（AES-256-GCM）、`student_id_masked` 落库。会话仅存令牌 HMAC 哈希，进程重启后仍有效、可刷新、可撤销。

## 3. 对外接口

### 3.1 进程与交付契约

- `npm start` / `node src/web/server.mjs`：执行 `getRuntimeConfig(process.env)` → `bootstrapDatabase({env})` → `createApp` → `listen(port, host)`；`server.mjs` 被直接执行时自动启动，被 `import` 时只导出不监听（用 `import.meta.url` 与 `process.argv[1]` 判定）。
- 启动成功向 stdout 输出一行 JSON：`event:"server.listening"`，含 `host`、`port`（`PORT=0` 时为实际绑定端口）、`schemaVersion:3`；测试据此发现端口。
- 启动失败（`DB_PATH_REQUIRED`/`DB_OPEN_FAILED`/`DB_MIGRATION_FAILED`/`CONFIG_ERROR`）：输出 `event:"server.start.failed"`（含 `errorCode`）后以退出码 `1` 结束；不监听端口。
- `SIGINT`/`SIGTERM`：停止接收连接、`server.close()`、`db.close()`、输出 `server.stopped`、退出码 `0`。
- 日志只写 stdout 一行一条 JSON；错误与诊断写 stderr；不得打印 Cookie、令牌、密钥、学号原文。

### 3.2 页面路由（HTML，`text/html; charset=utf-8`，含 `<meta name="viewport">`、真实 `<a href>`/`<form>`/`<button>`）

| 方法 路径 | 登录态 | 行为 |
|---|---|---|
| `GET /` | 任意 | 200 真实首页：导航到 `/products`、`/cart`、`/orders`、`/profile`，显示当前登录状态 |
| `GET /profile` | 未登录 | 200，含 `<form method="post" action="/auth/login">`：`input[name="studentId"]`、`input[name="name"]`、隐藏 `input[name="next"]`、`<button type="submit">登录</button>`；`?notice=login_required` 显示「请先登录」提示 |
| `GET /profile` | 已登录 | 200，显示 `publicUser` 脱敏资料（`studentIdMasked`、`roleLabel`、`creditScore`），含 `POST /auth/logout` 退出表单；不出现登录表单 |
| `GET /cart` | 未登录 | `303` → `/profile?next=%2Fcart&notice=login_required` |
| `GET /orders` | 未登录 | `303` → `/profile?next=%2Forders&notice=login_required` |
| `GET /cart`、`GET /orders` | 已登录 | W1 占位页 200（说明由后续区块接入）；存在对应下游路由模块时由其覆盖（§3.7） |
| `GET /products`、`GET /products/:id` | 任意 | W1 阶段为 404 HTML；由 `routes-catalog.mjs` 接管（最终门禁要求：`/products` 含可提交 GET 搜索表单 `input[name="keyword"]` 等，真实过滤 SQLite） |
| 其他未匹配 | 任意 | 页面 404 HTML；`/api/*` 404 JSON `NOT_FOUND`；已知路径方法不符 405（API JSON `METHOD_NOT_ALLOWED`，页面 HTML） |

### 3.3 表单动作（`application/x-www-form-urlencoded`）

| 方法 路径 | 请求字段 | 成功 | 失败 |
|---|---|---|---|
| `POST /auth/login` | `studentId`、`name`、可选 `ssoTicket`、`next` | `303` → `safeNextPath(next, "/profile")`，`Set-Cookie` 下发 `cm_session`+`cm_refresh` | 不建会话、不下发 Cookie；重渲染 `/profile` 登录页：`400`（`VALIDATION_ERROR`/`AUTH_INVALID`/`AUTH_SSO_REQUIRED`/`AUTH_TICKET_INVALID`）、`409`（`IDENTITY_MISMATCH`）或 `413`（`PAYLOAD_TOO_LARGE`），页面含错误文案与登录表单 |
| `POST /auth/logout` | 无 | `303` → `/profile`，清除两个 Cookie | 幂等：匿名同样 `303` → `/profile` |

### 3.4 JSON API（成功 `{ok:true,data}`；失败 `{ok:false,error:{code,message,details?,requestId}}`）

| 方法 路径 | 请求 | 成功 200 `data` | 失败（HTTP/code） |
|---|---|---|---|
| `POST /api/auth/login`（别名 `/api/login`） | JSON `{studentId, name, ssoTicket?}` | `{user: publicUser, created: boolean, accessExpiresAt, refreshExpiresAt}` + `Set-Cookie` 两个令牌；响应体与日志不含令牌 | 400 `INVALID_JSON`/`VALIDATION_ERROR`；401 `AUTH_SSO_REQUIRED`/`AUTH_TICKET_INVALID`/`AUTH_INVALID`；409 `IDENTITY_MISMATCH`；413 `PAYLOAD_TOO_LARGE` |
| `POST /api/auth/refresh` | 仅 `cm_refresh` Cookie（无 body） | `{user: publicUser, accessExpiresAt, refreshExpiresAt}` + 轮换后的两个 Cookie；旧 access/refresh 立即失效 | 401 `AUTH_REFRESH_INVALID` |
| `POST /api/auth/logout` | Cookie / `Authorization: Bearer` 均可 | `{revoked: boolean}` + 清除 Cookie（幂等） | 无（恒 200） |
| `GET /api/auth/me` | Cookie 或 `Authorization: Bearer <accessToken>` | `{user: publicUser}` | 401 `AUTH_REQUIRED`（缺失/未知/过期/已撤销访问令牌统一此码） |

### 3.5 通用 HTTP 约定

- Cookie：`cm_session`（access，2h，`HttpOnly; SameSite=Lax; Path=/`）、`cm_refresh`（refresh，30d，同属性）；`COOKIE_SECURE=true` 时追加 `Secure`。令牌只出现在 `Set-Cookie`，不写入 JSON、HTML、日志、审计。
- 请求号：读取入站 `x-request-id`（匹配 `^[A-Za-z0-9._-]{1,64}$` 才接受），否则生成 UUID；所有响应回写 `x-request-id` 头，JSON 错误体带 `error.requestId`，日志带同一 `requestId`。
- JSON 响应 `cache-control: no-store`；HTML 经 `sendHtml` 附加共享安全头；请求体上限 JSON 1 MiB / 表单 256 KiB（超限 `413 PAYLOAD_TOO_LARGE`）。
- `next` 安全规则（`safeNextPath(raw, fallback="/profile")`）：仅接受以单个 `/` 开头、长度 ≤512、不含 `//` 前缀、反斜杠、控制字符、且不以 `/auth/` 开头的站内路径；否则回落 `fallback`。
- 错误统一由 `AppError` 抛出，HTTP 层用 `toErrorPayload(error,{requestId})` 输出；未知异常脱敏为 `500 INTERNAL_ERROR`：`/api/*` 返回 JSON 错误包络，页面请求返回 500 精简 HTML 错误页，日志记 `error` 事件（`errorCode:"INTERNAL_ERROR"`），堆栈只允许出现在 stderr 诊断中、不得返回客户端。

### 3.6 W1 模块导出（下游可复用，稳定签名）

- `src/services/auth-service.mjs`：
  - `loginWithCampusIdentity(db, {env, input, now=new Date(), requestId=null, ip=null})` → `{user, publicUser, created, session}`（`session` 为共享 `createSession` 返回值，含原始令牌，仅供 HTTP 层写 Cookie）。同一 `withWriteTransaction` 内完成账号 provision、会话写入与 `auth.login` 审计；事务提交后输出 `auth.login` 日志，失败输出 `auth.login.failed`（`reasonCode`，不含输入值）。
  - `refreshSession(db, {env, refreshToken, now=new Date(), requestId=null, ip=null})` → `{user, publicUser, session}`；事务内轮换并写 `auth.refresh` 审计，成功后输出 `auth.refresh` 日志；无效抛 `AUTH_REFRESH_INVALID` 并输出 `auth.refresh.failed`。
  - `logoutSession(db, {env, headers, now=new Date(), requestId=null, ip=null})` → `{revoked:boolean}`；事务内撤销 access+refresh 令牌并写 `auth.logout` 审计/日志（无法解析用户时跳过审计）。
  - `resolveSession(db, {headers, env, now=new Date()})` → `{user, sessionId} | null`（`extractAccessToken` + `findSessionByAccessToken`，不抛异常）。
- `src/services/logger.mjs`：`logEvent(event, fields={}, {stream=process.stdout}={})` → 写一行 JSON 并返回该记录（永不抛异常）；`newRequestId()`；`LOG_EVENTS`（§4.2 事件名常量）；`sanitizeLogFields(fields)`。
- `src/web/session-guard.mjs`：`safeNextPath(raw, fallback)`；`requireApiUser(rc)` → 返回 `rc.user` 或抛 `AppError(AUTH_REQUIRED)`；`requirePageUser(rc, res, nextPath)` → 返回 `rc.user`，未登录时发送 `303 /profile?next=<encodeURIComponent(safeNextPath(nextPath))>&notice=login_required` 并返回 `null`。
- `src/web/pages.mjs`：`escapeHtml(value)`；`renderLayout({title, user, body, notice})`（含 viewport、`.nav` 链接 `/products` `/cart` `/orders` `/profile`）；`renderHomePage({user})`；`renderProfilePage({user, next, notice, error})`；`renderReservedPage({title, user, message})`；`renderNotFoundPage({user, path})`。所有插入 HTML 的动态文本必须经 `escapeHtml`。
- `src/web/server.mjs`：`startServer({env=process.env}={})` → `Promise<{server, host, port, db, config, ctx, close()}>`；`createApp({db, env, config, pii, secrets, log}={})` → `{handler, router, ctx}`；`ROUTE_MODULES`（§3.7 顺序）。
- `src/web/router.mjs`：`createRouter()` → `{get, post, patch, delete, match(method, pathname), routes()}`；模式段 `:name` 提取到 `rc.params`；同一 `METHOD+pattern` 后注册者生效（LIFO）。

### 3.7 路由扩展缝（后续区块唯一接入方式）

- `server.mjs` 启动时按顺序装配：`routes-auth.mjs`（W1）→ W1 占位页（`/cart`、`/orders`）→ 依次动态加载存在的 `routes-catalog.mjs`、`routes-orders.mjs`、`routes-interaction.mjs`、`routes-admin.mjs`（均位于 `src/web/`）。缺失模块仅在错误码 `ERR_MODULE_NOT_FOUND` 且指向该模块本身时忽略；已存在模块的语法/导入错误必须启动失败。后注册路由自动覆盖同 `METHOD+pattern` 的占位路由，后续区块**不需要修改 W1 文件**。
- 每个扩展模块默认导出同步函数 `register(router, ctx)`。`ctx = {db, env, config, pii, secrets:{session, pii, sso, payment}, log}`（`log` 即 `logEvent`；`pii` 为 `createPiiProtector(resolvePiiSecret(env))`）。
- 处理器签名 `async (req, res, rc) => void`；`rc = {params, query, url, requestId, user, sessionId, ctx}`（`user` 为经 `findSessionByAccessToken` 解析的 `users` 行或 `null`；公开页自行允许匿名，受保护页面用 `requirePageUser`，受保护 API 用 `requireApiUser`）。
- 下游页面必须保持 §3.2 的登录表单/跳转契约：登录入口固定为 `POST /auth/login`，未登录访问加购/下单/购物车/订单统一经 `requirePageUser` 引导到 `/profile?next=...&notice=login_required`；不得新建会话表、Cookie 或密码体系。
- 最终五页面验收所需的业务路由归属：`routes-catalog.mjs`（`/products`、`/products/:id`、`/api/products*`、加购表单）、`routes-orders.mjs`（`/cart`、`/orders`、`/cart/items`、`/orders/checkout`、`/api/cart*`、`/api/orders*`、支付回调/退款）、`routes-interaction.mjs`（消息/评价/投诉）、`routes-admin.mjs`（`/api/admin/*`）。均可拆分为同目录辅助模块，但每个文件 ≤300 行。

## 4. 行为细节

### 4.1 登录与会话

- 身份核验严格走共享 `verifyCampusIdentity`：`sandbox` 模式（非生产默认）接受 `studentId`+`name` 作为校园断言；`strict` 模式或携带 `ssoTicket` 时必须验签有效票据（`signCampusTicket` 可生成测试票据），缺失票据为 `AUTH_SSO_REQUIRED`（401），无效/过期为 `AUTH_TICKET_INVALID`（401）。`studentId` 规则 `^[A-Za-z0-9_.-]{2,32}$`，`name` 1–60 字符。
- 首次登录经 `provisionCampusUser` 建号（`credit_score=100`、`status='active'`）；同学号同名复用原账号；同学号不同姓名（大小写不敏感比较）→ `409 IDENTITY_MISMATCH`，不得建新账号/会话；`admin` 角色只由服务端 `ADMIN_STUDENT_IDS` 白名单每次登录解析。
- 每次成功登录新建一行 `sessions`；刷新通过 `rotateSessionByRefreshToken` 就地换哈希（旧令牌立即失效）；登出写 `revoked_at`；服务重启后 `users`/`sessions` 仍在，原 Cookie 继续可用。
- 审计：`audit_logs` 动作 `auth.login`/`auth.refresh`/`auth.logout`（`AUDIT_ACTIONS`），含 `actorId/actorRole/objectType='user'/objectId=user.id/requestId/ip`，不写学号原文；与业务变更同事务提交。

### 4.2 NFR-06 可回放结构化日志（W1 定义包络，关键路径由业务区块产出）

- 每行一条 JSON：`{ts: ISO-8601, level: "info"|"warn"|"error", event: string, ...fields}`；`logEvent(event, fields)` 自动补齐 `ts/level`，`fields` 中命中禁用键（大小写不敏感）一律替换为 `"[REDACTED]"`：`studentId`、`student_id`、`student_id_enc`、`student_id_hash`、`phone`、`phone_enc`、`phone_hash`、`password`、`accessToken`、`refreshToken`、`cookie`、`authorization`、`ssoTicket`、`secret`、`signature`、`rawBody`、`headers`（值为对象时递归清理，循环安全）。不得记录原始令牌、密钥、学号/手机号原文。
- W1 产出事件：`server.listening`、`server.stopped`、`server.start.failed`、`http.request`（每个请求一行：`requestId, method, path, status, durationMs, actorId?, actorRole?`）、`auth.login`（`actorId, role, created, mode, requestId`）、`auth.login.failed`（`reasonCode, requestId`，不含输入值）、`auth.refresh`、`auth.refresh.failed`、`auth.logout`、`error`（`requestId, errorCode`）。
- 下游关键路径必须调用 `logEvent` 并至少产出：`order.created`/`order.cancelled`（`orderNo, checkoutGroupNo, buyerId, sellerId, totalAmountCents, itemCount, requestId, actorId, actorRole`）、`payment.callback`（`orderNo, provider, callbackToken, amountCents, status, result:"applied"|"duplicate"|"rejected", requestId`）、`refund.requested`/`refund.succeeded`/`refund.failed`（`refundNo, orderNo, amountCents, result, errorCode?, requestId`）。日志与 `audit_logs`（`request_id`）、`order_events`、`payment_callbacks`、`refunds` 通过 `requestId`/`orderNo`/`refundNo` 关联，支持按请求号或订单号回放重建「下单→支付→退款」时序；禁止记录签名原文与回调原始密钥。

## 5. 错误码（W1 范围；均取自 `src/shared/errors.mjs` 的 `ERROR_CODES`）

| code | HTTP | 场景 / W1 处理 |
|---|---|---|
| `DB_PATH_REQUIRED` | 500 | 启动缺 `DB_PATH` → 日志 `server.start.failed`，退出码 1 |
| `DB_OPEN_FAILED` / `DB_MIGRATION_FAILED` | 500 | 打开/迁移失败 → 启动失败退出码 1；`/readyz` 503 |
| `CONFIG_ERROR` | 500 | 生产缺密钥或非法 `PORT` → 启动失败退出码 1 |
| `VALIDATION_ERROR` | 400 | 登录字段缺失/格式非法（`details:{field,reason}`）；HTML 重渲染登录页 |
| `INVALID_JSON` | 400 | JSON API 请求体为空/非 JSON；HTML 表单解析失败 |
| `PAYLOAD_TOO_LARGE` | 413 | 请求体超限（JSON 1 MiB / 表单 256 KiB） |
| `AUTH_INVALID` | 401 | 校园身份不完整（上游 `provisionCampusUser` 守卫） |
| `AUTH_SSO_REQUIRED` | 401 | `strict` 模式未带 `ssoTicket` |
| `AUTH_TICKET_INVALID` | 401 | `ssoTicket` 签名/过期校验失败 |
| `AUTH_REQUIRED` | 401 | API 未登录或访问令牌未知/过期/已撤销；`GET /api/auth/me` 等 |
| `AUTH_REFRESH_INVALID` | 401 | 刷新令牌缺失/未知/已撤销/过期 |
| `IDENTITY_MISMATCH` | 409 | 同学号已绑定其他姓名 |
| `STUDENT_ID_TAKEN` | 409 | 共享保留码（`users.student_id_hash` 唯一约束兜底），W1 正常路径不触发 |
| `NOT_FOUND` | 404 | JSON API 未匹配路由或资源不存在 |
| `METHOD_NOT_ALLOWED` | 405 | 路径存在但方法不符（JSON API） |
| `INTERNAL_ERROR` | 500 | 未知异常脱敏；`error.requestId` 可供日志检索 |
| `TRANSACTION_ASYNC_UNSUPPORTED` | 500 | 共享事务守卫：异步回调被拒绝（W1 不触发，下游须用同步事务回调） |

## 6. 验收归属（AC 与证据测试）

| AC | 验收要点（W1 范围） | 归属 | W1 证据测试（`test/*.test.mjs`，顶部直接 import 生产模块） |
|---|---|---|---|
| AC-01 | 校园身份登录（无密码）、学号绑定/冲突、Cookie 会话、刷新轮换、登出撤销、重启后账号与会话保留、PII 加密脱敏 | **P2.T13 全量** | `test/auth.test.mjs` |
| AC-12 | `package.json` 脚本/`engines`、`node src/web/server.mjs`、`PORT`/`HOST`/`DB_PATH`、`/healthz`、`/readyz`、空库迁移+4 件种子、优雅退出、重启幂等 | **P2.T13 全量** | `test/health-restart.test.mjs` |
| AC-11（登录/门禁部分） | `/`、`/profile` 登录表单（`studentId`、`name`、登录按钮）、未登录 `/cart` `/orders` 303 引导、登录后个人中心/退出、导航与 viewport | **P2.T13 部分**；五页面完整浏览/搜索/加购/下单流程归下游商品+订单区块 | `test/ui-auth.test.mjs` |
| AC-13（账号/会话部分） | 账号、会话跨重启保留可撤销；其余数据类（商品/库存/购物车/订单/评价/投诉/支付幂等）归对应业务区块 | **P2.T13 部分** | `test/auth.test.mjs`、`test/health-restart.test.mjs` |
| NFR-06（基座部分） | JSON 日志包络、`requestId` 贯穿响应/错误/日志/审计、认证事件、敏感字段脱敏；下单/支付/退款可回放事件由业务区块按 §4.2 产出 | **P2.T13 定义+HTTP/认证**；关键路径事件归订单/支付区块 | `test/structured-log.test.mjs` |
| AC-02–AC-10、AC-14、AC-15 | 商品发布/图片约束、组合搜索、购物车/批量下单/不超卖、六态状态机、支付回调幂等、评价/投诉、管理审核/看板/审计、权限 403、整数金额、并发、万级搜索性能、全量持久化 | **下游区块**（不在 W1 文件范围；按 `src/shared/README.md` §7–8 与各自区块契约） | 下游各自测试文件 |

**W1 测试硬性要求**

1. 使用 `node:test` + `node:assert/strict`，仅 Node 内置模块；每个文件顶部直接 `import` 至少一个 W1 生产模块（如 `../src/web/server.mjs`、`../src/services/auth-service.mjs`、`../src/services/logger.mjs`、`../src/web/pages.mjs`），不得依赖 `test/` 下 stub/fake/mock。
2. 每个用例使用 `fs.mkdtempSync` 创建的临时目录内 `DB_PATH`（禁止 `:memory:`）；用 `child_process.spawn(process.execPath, ["src/web/server.mjs"])` 启动**真实服务**，`fetch` 发真实 HTTP 请求（含 Cookie、表单、`redirect:"manual"`），必要时用 `node:sqlite` 的 `DatabaseSync` 直接核对同一 DB 文件。
3. `health-restart.test.mjs` 必须覆盖：`package.json` 的 `start`/`test`/`engines` 字面值；缺 `DB_PATH` 启动退出码 1 且 stdout 含 `DB_PATH_REQUIRED`；`PORT=0` 启动后从 `server.listening` 行取端口；`/healthz`=200；`/readyz`=200 且 `schemaVersion:3`；空库 `products` 为 4 行 `status='published'` 且 `stock>0`；`sqlite_master` 中用户表 ≥3；进程退出后以同一 `DB_PATH` 重启：`schema_migrations` 不重复、种子不重复、账号/会话/审计行仍在且旧 Cookie 仍可访问 `/api/auth/me`。
4. `auth.test.mjs` 必须覆盖：表单登录成功 303+Cookie；API 登录成功 200；响应/HTML/`users` 行/日志中无学号原文（`student_id_enc` 非明文、`student_id_hash` 存在）；同学号异名 409 `IDENTITY_MISMATCH`；同号同名复用同一 `user.id`；`ADMIN_STUDENT_IDS` 授予 `admin`；`CAMPUS_SSO_MODE=strict` 无票据 401 `AUTH_SSO_REQUIRED`、带 `signCampusTicket` 票据成功；`/api/auth/me` 未登录 401 `AUTH_REQUIRED`；刷新后旧 access/refresh 失效且新令牌可用；登出后 `revoked_at` 非空且旧令牌 401；上述“重启后旧 Cookie 仍有效”。
5. `ui-auth.test.mjs` 必须覆盖：`GET /` 导航链接与 viewport；`GET /profile` 未登录 HTML 含 `action="/auth/login"`、`name="studentId"`、`name="name"`、提交按钮、无 `type="password"`；未登录 `GET /cart` → 303 `Location:/profile?next=%2Fcart&notice=login_required`，`GET /orders` 同理；提交表单登录后 `GET /profile` 显示脱敏学号与退出表单，`GET /cart` 200；恶意 `next`（`//evil.example`、`https://evil.example`、`/\\evil`）被回落为 `/profile`；`/auth/login` 失败重渲染 400/409 且无 `Set-Cookie`。
6. `structured-log.test.mjs` 必须覆盖：`logEvent` 输出单行合法 JSON、自动 `ts/level`、敏感键被 `[REDACTED]`；真实服务 stdout 中每个 `http.request` 行含 `requestId/method/path/status/durationMs` 且与响应 `x-request-id`、错误体 `error.requestId` 一致；`auth.login` 行含 `actorId/role` 且不含学号/令牌；传入非法 `x-request-id` 时被重新生成；经真实 `createApp({db, env, config, pii, secrets, log})` 在 `app.router` 上临时注册抛错路由 `/api/__boom` 并启动真实 `http.createServer(app.handler)` 验证 500 `INTERNAL_ERROR`、不泄露异常消息/堆栈且带 `requestId`。
7. 不得删除、跳过、改写为恒真测试；全部用例在 `npm test`（`scripts.test` 精确为 `node --test --test-force-exit --test-timeout=30000`）下一次通过。P3.GATE 将复核：交付包脚本字面值、空库种子、真实 SQLite 文件、真实 HTTP 浏览器契约、测试直接 import 生产模块、无占位/跳过测试。
