# 共享契约与接口边界（P1.T1，`src/shared/**`）

运行基线：Node.js 24+（`node:sqlite` 同步 API），仅使用 Node 内置模块。本目录是后续所有模块的**唯一共享事实来源**：常量、错误码、金额、订单状态机、退款规则、鉴权/会话、支付签名、SQLite schema/迁移/种子、搜索 SQL、序列化与 HTTP 辅助。实现方不得在业务模块另起一套枚举或绕过这些工具。

## 1. 快速接入

```js
import { bootstrapDatabase, getRuntimeConfig, publicUser } from '../shared/index.mjs';

const config = getRuntimeConfig(process.env); // DB_PATH 必填，缺失抛 DB_PATH_REQUIRED
const { db, migration, seed } = bootstrapDatabase({ env: process.env });
// 首次启动：迁移 1→2→3，空库预置 4 件已发布种子商品；重启幂等，不重复迁移/插种子
// 进程退出时 db.close()
```

- `package.json` 合同（由交付方创建）：`scripts.start = "node src/web/server.mjs"`，`scripts.test = "node --test --test-force-exit --test-timeout=30000"`，`engines.node = ">=24"`。
- 测试只能使用临时 `DB_PATH`；禁止 `:memory:` 作为验收持久化证明、禁止进程内 Map/数组作为业务数据源。
- 错误统一 `AppError(code, { message, details })`；`toErrorPayload(error,{requestId})` 生成 `{ok:false,error:{code,message,details?,requestId?}}`，未知错误一律脱敏为 `INTERNAL_ERROR`。

## 2. 环境变量（`config.mjs`）

| 变量 | 说明 |
|---|---|
| `DB_PATH` | **必填**，SQLite 文件路径（可相对/绝对）；`openDatabase` 强制校验 |
| `PORT` / `HOST` | Web 监听端口/地址；默认 `3000` / `127.0.0.1` |
| `SESSION_SECRET` | 会话令牌 HMAC；生产必填 |
| `PII_ENCRYPTION_KEY` | 学号/手机号 AES-256-GCM 密钥；未设时回退 `SESSION_SECRET`，生产必须有其一 |
| `CAMPUS_SSO_SECRET` | 校园统一身份票据 HMAC；未设回退 `SESSION_SECRET` |
| `CAMPUS_SSO_MODE` | `sandbox`（默认非生产，学号+姓名即校园断言，无密码）或 `strict`（必须带签名 `ssoTicket`） |
| `ADMIN_STUDENT_IDS` | 逗号分隔学号白名单，登录时授予 `admin` 角色（如 `admin001,ops002`） |
| `PAYMENT_CALLBACK_SECRET` | 支付沙箱回调 HMAC 密钥 |
| `COOKIE_SECURE` | `true` 时 Cookie 加 `Secure` |

`NODE_ENV=production` 时未设置密钥直接 `CONFIG_ERROR`；开发/测试使用带 `dev-only-` 前缀的沙箱回退值。禁止提交真实密钥或 `.env`。

## 3. 模块清单（全部实现在 `src/shared/`）

| 文件 | 职责 |
|---|---|
| `constants.mjs` | 角色、六态订单、商品状态/成色/分类/排序、支付/退款/投诉状态、上限、TTL、退款与信用常量、审计动作 |
| `errors.mjs` | `ERROR_CODES`、`ERROR_DEFINITIONS`、`isKnownErrorCode/listErrorCodes/errorCodesByStatus`、`AppError`、HTTP 状态映射、`toErrorPayload` |
| `logging.mjs` | NFR-06 结构化日志契约：`LOG_EVENTS`、`sanitizeLogFields`、`createLogRecord`、`formatLogRecord`、`logEvent`、`newRequestId/isValidRequestId/resolveRequestId`；`src/services/logger.mjs` 直接复用/转出即可 |
| `replay.mjs` | NFR-06 可回放工具：`parseLogLine/parseLogLines`、`selectReplayRecords`、`toReplayTimeline`、`eventStage`（按 `requestId/orderNo/checkoutGroupNo/refundNo/callbackToken` 重建「下单→支付→退款」时序） |
| `config.mjs` | 环境变量解析与生产密钥校验 |
| `crypto.mjs` | AES-256-GCM PII 加解密、HMAC 索引哈希、掩码、随机令牌、HS256 风格签名令牌 |
| `validation.mjs` / `parsers.mjs` | 通用校验与登录、商品、图片（≤9 张/≤5 MB/MIME）、搜索、购物车、下单、消息、评价、投诉、退款入参解析 |
| `money.mjs` | 整数分校验/运算；元字符串→分用 `BigInt`，拒绝浮点、科学计数、>2 位小数 |
| `credit.mjs` | 评分校验；5→+2、4→+1、3→0、2→-1、1→-2；信用分钳制 0..1000 |
| `refunds.mjs` | 可退金额计算（见 §5） |
| `order-state.mjs` | 六态迁移表、动作、角色、迁移校验与 409 错误 |
| `complaints.mjs` | 投诉 SLA 到期时间与超时判断 |
| `search.mjs` | 参数化 SQLite 搜索（FTS5 trigram + 复合索引）、计数、分页、`EXPLAIN QUERY PLAN` |
| `auth.mjs` / `sessions.mjs` / `accounts.mjs` / `access.mjs` | 校园身份核验、Cookie/令牌、SQLite 会话增删旋转、账号绑定、角色/订单参与者守卫 |
| `payment.mjs` | 回调原始字节 HMAC 签名/验签、载荷解析与校验、沙箱回调构造 |
| `api.mjs` | `ok()`, `sendJson/sendHtml/sendText/redirect`, 请求体读取（大小上限） |
| `serializers.mjs` | `publicUser/publicProduct/publicOrder/...`，确保响应不含学号/手机号原文、密文、哈希 |
| `audit.mjs` | 追加审计、按订单号/动作检索、403 审计辅助 |
| `reports.mjs` | 日维度看板 SQLite 聚合与 CSV 导出 |
| `schema/001..003.mjs` + `schema/index.mjs` | 不可变迁移；`LATEST_SCHEMA_VERSION = 3` |
| `migrate.mjs` / `transaction.mjs` / `seed.mjs` / `bootstrap.mjs` | 打开 DB、幂等迁移、`BEGIN IMMEDIATE` 写事务、空库种子、一键引导 |
| `index.mjs` | 统一 barrel 导出 |

## 4. SQLite 持久化契约（`DB_PATH`，NFR-07 / NFR-03）

- 连接：`openDatabase(path)` 开启 `foreign_keys=ON`、`busy_timeout=5000`、WAL + `synchronous=NORMAL`；`migrate()` 在 `BEGIN IMMEDIATE` 内逐版本执行并写入 `schema_migrations`，并发启动安全、重启幂等。
- 表（19 张业务/元数据表 + FTS5 虚表）：`schema_migrations`、`users`、`sessions`、`products`、`product_images`、`product_fts`、`cart_items`、`orders`、`order_items`、`order_events`、`payments`、`payment_callbacks`、`refunds`、`refund_compensation_queue`、`messages`、`reviews`、`complaints`、`complaint_events`、`audit_logs`、`alerts`。
- 关键约束：`users.student_id_hash UNIQUE`；`sessions.access_token_hash/refresh_token_hash UNIQUE`；`products.price_cents > 0`、`stock BETWEEN 0 AND 9999`、状态/成色/分类 CHECK；`orders` 六态 CHECK、`total = goods + handling`、`refunded <= total`、`buyer_id <> seller_id`；`payments.order_id UNIQUE`；`payment_callbacks UNIQUE(provider, callback_token)`；`reviews UNIQUE(order_id, reviewer_id)` 与 `UNIQUE(order_id, reviewer_role)`；`audit_logs` 有 `BEFORE UPDATE/DELETE` 触发器 `RAISE(ABORT, 'audit_logs is append-only')`。
- 商品 FTS 触发器自动同步 `title/description/category/department/campus`。
- **写事务规则**：库存预占/回补、下单、取消、支付回调、退款、评价信用分、投诉与审计必须在 `withWriteTransaction(db, () => { ...同步... })` 中完成；该函数拒绝 async 回调。不得用进程内全局锁替代数据库事务/条件更新。库存预占使用条件更新 `UPDATE products SET stock = stock - ? WHERE id = ? AND status = 'published' AND stock >= ?`，`changes !== 1` 即抛 `STOCK_INSUFFICIENT` 并回滚整批。
- **种子**：`bootstrapDatabase` 在 `products` 行数为 0 时插入卖家账号与 4 件 `status='published'` 且 `stock>0` 的商品（高等数学教材/山地自行车/iPad Air 5/护眼台灯），全部是真实 SQLite 行；非空库不重复插入。
- **账号**：`provisionCampusUser(db, identity, {pii})` 原子查找/创建；同学号不同姓名抛 `IDENTITY_MISMATCH`；学号密文 `student_id_enc` + 掩码 `student_id_masked` + HMAC 索引 `student_id_hash`，无密码列。审计 `before/after`、结构化日志与错误 `details` 同样禁止写入学号/手机号原文、密文或密钥。
- **会话**：`createSession` 写入 `sessions`；`findSessionByAccessToken` 联表校验未撤销/未过期/账号 active；`rotateSessionByRefreshToken` 就地换新哈希使旧令牌立即失效；`revokeSessionByAccessToken/RefreshToken` 写 `revoked_at`。服务重启后会话仍有效且可撤销。

## 5. 领域规则

### 5.1 订单状态机（`order-state.mjs`，FR-05）

| 当前状态 | 动作 → 下一状态 |
|---|---|
| `pending_payment` 待付款 | `pay`→`paid`；`cancel`→`cancelled`（释放预占库存） |
| `paid` 已付款 | `prepare`→`awaiting_delivery`（置 `shipped=1, shipped_at`）；`open_after_sale`→`after_sale` |
| `awaiting_delivery` 待交付 | `complete`→`completed`；`open_after_sale`→`after_sale` |
| `completed` 已完成 | `open_after_sale`→`after_sale` |
| `after_sale` 售后中 | `resolve_after_sale`→`completed`；`refund`→`cancelled` |
| `cancelled` 已取消 | 终态，无动作 |

非法 `(status, action)` 必须抛 `ORDER_INVALID_TRANSITION`（HTTP 409，`details:{from,action,allowedActions}`）。动作参与方：`pay` 仅系统/回调，`cancel` 买家/管理员，`prepare` 卖家，`complete`/`open_after_sale` 买家，`resolve_after_sale` 管理员，`refund` 管理员/系统。每次迁移写 `order_events` 与 `audit_logs`。

### 5.2 金额与退款（FR-07，NFR-02）

- 一切金额为整数分；接口可传 `priceCents`/`amountCents`（整数分）或 `price`/`amount`（元，最多两位小数，仅边界解析用 `BigInt` 转分）。展示用 `formatCents`。
- `calculateRefundableCents({orderAmountCents, shipped, alreadyRefundedCents})`：`remaining = order - refunded`；未发货（`shipped=0`）可退 `remaining`；已发货首次退款扣一次 `REFUND_POLICY.SHIPPED_DEDUCTION_CENTS = 500` 分，之后不再扣；结果不小于 0。`assertRefundRequest(order, requested)` 校验状态（`paid/awaiting_delivery/completed/after_sale`）与金额上限。
- 退款失败：`refunds.status='failed'`→`'compensating'`，同事务写入/更新 `refund_compensation_queue`（`next_retry_at` 退避）与 `alerts` 告警（`type='refund_failed'`, `severity='critical'`），并记 `REFUND_FAILED` 审计。

### 5.3 支付回调与幂等（FR-06）

- 请求：`POST /api/payments/callback`，原始请求体 JSON `{provider?, callbackToken, orderNo, amountCents, status:"succeeded"|"failed", providerTxnId?, paidAt?}`；请求头 `x-payment-signature: sha256=<hex(HMAC_SHA256(secret, 原始字节))>`。
- 先 `verifyPaymentCallbackSignature`/`assertPaymentCallbackSignature`（缺失/不匹配 → 401 `PAYMENT_SIGNATURE_INVALID`），再 `parsePaymentCallback(rawBody)`，然后**同一写事务**内：插入 `payment_callbacks(provider, callback_token, payload_hash, ...)`；若唯一键已存在：返回已记录结果且 `duplicate:true`，不重复入账/不重复发货；若 `payload_hash` 不同则 409 `PAYMENT_CALLBACK_TOKEN_CONFLICT`；新令牌校验订单金额与 `pending_payment`，更新 `payments`、`orders.status='paid'`、`paid_at`、写 `order_events` 与 `PAYMENT_CALLBACK` 审计。重启后仍按表去重。
- `createSandboxCallback({orderNo, amountCents, callbackToken?}, secret)` 供“模拟支付”端点生成同格式签名请求；浏览器 `/orders` 可提供“模拟支付”按钮走同一回调逻辑。

### 5.4 搜索（FR-03，NFR-01）

- `searchProducts(db, {keyword, category, department, campus, minPrice, maxPrice, minPriceCents, maxPriceCents, sort, page, pageSize})`；仅 `status='published'`。`sort ∈ {newest, price_asc, price_desc}`，默认 `newest`（`published_at DESC, id DESC`）。
- 关键词 ≥3 个 Unicode 字符走 `product_fts MATCH`（trigram 索引，按短语匹配）；1–2 字符（如“数学”“教材”）走标题/描述 `LIKE ... ESCAPE '\'`；分类/院系/校区/价格区间/排序均由 `idx_products_*` 复合索引支撑。关键词/筛选参数必须来自查询串并传给 SQLite，不得 JS 过滤。
- 性能目标：1 万条商品下 p95 < 300ms；参数化 SQL、`LIMIT/OFFSET` 分页（默认 20，最大 100）。

### 5.5 其他规则

- **图片**（FR-02）：商品字段 `title, description, conditionGrade, priceCents|price, stock, category, department, campus`；图片最多 9 张、单张 ≤5 MB、MIME 仅 `image/jpeg|png|webp|gif`；`assertImageConstraints` 校验。新商品默认 `pending_review`，管理员 `approve` 后 `published` 并写 `published_at`；`reject/off_shelf` 必须带原因，写 `reviewed_by/reviewed_at` 与审计（`object_type='product'`）。
- **评价**（FR-09）：仅 `completed` 订单；买家评卖家、卖家评买家；`UNIQUE(order_id, reviewer_id)` 冲突映射 409 `REVIEW_ALREADY_EXISTS`；同一事务内更新被评人 `credit_score = applyCreditDelta(...)`。
- **投诉**（FR-10）：`POST` 创建 `complaints`（`due_at = complaintDueAt(now)`，24h）并写 `complaint_events(type='created')`；到期仍 `open/processing` 的工单升级为 `escalated`、写 `escalated_at`、`complaint_events(type='escalated')` 与审计。管理员 `resolve/reject/close` 写 `resolved_at/resolution`。
- **站内消息**（FR-08）：仅订单买家/卖家（`assertMessageAccess`，管理员不可读）；查询必须 `WHERE order_id = ?`，越权 403 `MESSAGE_FORBIDDEN` 并留审计。
- **看板**（FR-12）：`queryDailyDashboard(db,{from,to})` 全部用 SQLite 聚合：成交量=`paid_at` 当日订单数、GMV=`SUM(total_amount_cents - refunded_amount_cents)`、活跃用户=当日会话/下单去重用户、投诉处理时长=当日解决工单 `AVG((julianday(resolved_at)-julianday(created_at))*24)`；缺失日期仅补零。`dashboardToCsv(rows)` 导出。
- **审计**（FR-13/14）：所有 403 必须 `appendPermissionDeniedAudit`（`action='permission.denied'`，含操作人、角色、方法与路径）后再响应；`audit_logs` 只追加，字段含操作人、对象、前后状态、原因、订单号、时间。`listAuditLogs(db,{orderNo,...})` 支持按订单号检索。

### 5.6 结构化日志与可回放（NFR-06，`logging.mjs` / `replay.mjs`）

- 每行 stdout 一条 JSON：`{ts, level, event, ...fields}`；`logEvent(event, fields, {stream, level, now})` 自动补 `ts/level`、返回记录、**永不抛异常**；`fields.level`（`info|warn|error`）可指定级别；`ts/level/event` 不可被 `fields` 覆盖。
- 脱敏：`sanitizeLogFields(fields)` 递归替换敏感键（大小写/下划线/连字符不敏感）为 `"[REDACTED]"`，覆盖 `studentId/student_id/student_id_enc/student_id_hash/phone*/password*/accessToken/refreshToken/*_token_hash/cookie/set-cookie/authorization/headers/ssoTicket/*secret*/apiKey/signature/x-payment-signature/rawBody`；循环引用→`[CIRCULAR]`，超深→`[TRUNCATED]`，Buffer→`[BINARY N bytes]`，BigInt→字符串。非 `AppError` 的 `Error.message` 不写入 stdout（防用户输入泄漏），堆栈只进 stderr。`callbackToken` 是回放关联键，不脱敏。
- 事件名常量 `LOG_EVENTS`：`server.listening/stopped/start.failed`、`http.request`、`auth.login(.failed)`、`auth.refresh(.failed)`、`auth.logout`、`error`、`order.created`、`order.cancelled`、`payment.callback`、`refund.requested/succeeded/failed`。关键路径字段按 w1 契约 §4.2，用 `requestId/orderNo/refundNo/callbackToken` 与 `audit_logs`、`order_events`、`payment_callbacks`、`refunds` 关联。
- 请求号：`resolveRequestId(inboundHeader)` 仅在匹配 `^[A-Za-z0-9._-]{1,64}$` 时沿用，否则 `newRequestId()` 生成 UUID。
- 回放：`parseLogLines(stdoutText)` 跳过非日志行；`toReplayTimeline(records, {orderNo})`（或 `requestId/refundNo/checkoutGroupNo/callbackToken`）返回按 `ts` 稳定排序的 `{ts, stage, event, ...关联键, result/status/actorId/errorCode}` 序列，`stage ∈ order|payment|refund|auth|http|server|other`；空选择器返回空数组。

## 6. HTTP 与页面契约（FR-15 / FR-16，`src/web/server.mjs`）

`npm start` 必须直接运行 `src/web/server.mjs`，尊重 `PORT`/`HOST`/`DB_PATH`，启动时 `bootstrapDatabase`，优雅关闭 `db.close()`；每个 HTML 页面含 `<meta name="viewport">`，真实 `<a href>`、`<form>`、`<button>` 可点击，移动端可用。

| 页面 | 要求 |
|---|---|
| `GET /` | 真实首页，导航到商品/购物车/订单/个人中心 |
| `GET /products` | 可见、可提交的搜索表单 `method="get" action="/products"`：`input[name="keyword"]`、`select[name="category"]`、`input[name="department"]`、`input[name="campus"]`、`input[name="minPrice"]`、`input[name="maxPrice"]`、`select[name="sort"]`、提交按钮；结果来自 `searchProducts`。每张卡片含“加入购物车”表单（`POST /cart/items`，隐藏 `productId`）与详情链接 |
| `GET /products/:id` | 商品详情、图片、库存、卖家、`加入购物车` 表单；不存在 404 HTML |
| `GET /cart` | 未登录 303 → `/profile?next=%2Fcart`；登录后列出购物车项、数量修改/删除表单、“提交订单”表单 `POST /orders/checkout` |
| `GET /orders` | 未登录 303 → `/profile?next=%2Forders`；登录后列出本人订单（状态、金额、商品、自提校区、操作/模拟支付表单） |
| `GET /profile` | 未登录显示 `<form method="post" action="/auth/login">`：`input[name="studentId"]`、`input[name="name"]`、隐藏 `next`、`button[type="submit"]` 登录按钮；登录后显示脱敏资料与退出表单 |
| `GET /healthz` | 200 JSON `{ok:true,status:"ok"}` |
| `GET /readyz` | 检查 `DB_PATH` 可查询且 `schema_migrations` 达到 3：200 `{ok:true,status:"ready",schemaVersion:3}`，否则 503 |

表单动作：`POST /auth/login`（urlencoded，成功 303 到安全本地 `next` 或 `/profile`，设置 Cookie）；`POST /auth/logout` 303；`POST /cart/items`（未登录 303 → `/profile?next=<来源页>&notice=login_required`；已登录 upsert 后 303 回来源/购物车）；`POST /orders/checkout`（未登录 303 → `/profile?next=%2Fcart&notice=login_required`；已登录从购物车原子下单，303 `/orders`）。`next` 只允许以单个 `/` 开头的站内路径。

Cookie：`cm_session`（access，HttpOnly，SameSite=Lax，2h）与 `cm_refresh`（HttpOnly，30d）；也接受 `Authorization: Bearer <accessToken>`。API 未登录 401 `AUTH_REQUIRED`；非管理员访问 `/api/admin/*` → 403 `FORBIDDEN` 且写越权审计；已登录越权访问他人订单/消息 → 403。JSON 成功包装 `{ok:true,data}`，分页附 `meta` 或置于 `data`。

| JSON API（规范路径） | 说明 |
|---|---|
| `POST /api/auth/login`（别名 `/api/login`）、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET /api/auth/me` | 登录/刷新/撤销/当前用户；请求 `{studentId,name,ssoTicket?}`，响应 `data.user` 为 `publicUser` |
| `GET /api/products`、`GET /api/products/:id`、`POST /api/products`、`POST /api/products/:id/images` | 搜索参数同 `/products`；发布需登录（`pending_review`）；图片用 JSON `{images:[{filename,mimeType,sizeBytes,dataBase64}]}`，超限/超 9 张/类型不符分别 413/400/415 |
| `GET /api/cart`、`POST /api/cart/items`、`PATCH /api/cart/items/:productId`、`DELETE /api/cart/items/:productId` | 均需登录；请求 `{productId, quantity}`，数量 1..99 |
| `POST /api/orders` | 登录；`{useCart?:true, items?:[{productId,quantity}], pickupCampus?, pickupNote?, shippingMethod?:"campus_pickup"}`；整批原子下单、按卖家拆单共享 `checkoutGroupNo`，返回 201 `{checkoutGroupNo, orders, order: orders[0]}`；任一库存不足 409 `STOCK_INSUFFICIENT` 全批回滚；成功后移除已购购物车项 |
| `GET /api/orders`、`GET /api/orders/:idOrOrderNo`、`POST /api/orders/:idOrOrderNo/actions` | `:idOrOrderNo` 同时接受数字主键或 `orderNo`；`actions` 请求 `{action, reason?}`，走状态机与参与方校验；默认列表为本人作为买家的订单，`?role=seller` 为卖家订单，管理员可看全部 |
| `POST /api/orders/:idOrOrderNo/sandbox-pay`、`POST /api/payments/callback`、`POST /api/orders/:idOrOrderNo/refund` | 沙箱支付/回调/退款；回调使用原始体验签；退款返回 `{refund, order, compensationQueued, alert}` |
| `GET/POST /api/orders/:idOrOrderNo/messages`、`POST /api/orders/:idOrOrderNo/reviews` | 订单内消息仅买卖双方；评价仅 `completed` 订单双方各一次 |
| `POST /api/complaints`、`GET /api/complaints`、`GET /api/admin/complaints`、`POST /api/admin/complaints/:id/resolve` | 买家发起/查看自己的投诉；管理员列表前先执行超时升级 sweep，再按状态/是否升级处理 |
| `GET /api/admin/products`、`POST /api/admin/products/:id/approve|reject|off-shelf`、`GET /api/admin/dashboard`、`GET /api/admin/reports/export?format=csv`、`GET /api/admin/audit-logs` | 全部仅管理员；审核/下架/看板导出均来自 SQLite 并写审计；`audit-logs` 支持 `orderNo` 过滤 |

## 7. 下游模块与文件范围建议（并行波次不重叠）

| 模块 | 建议文件（每个 <300 行） | 依赖 |
|---|---|---|
| 身份/会话 | `src/services/auth-service.mjs`（登录/刷新/登出/当前用户） | `shared/auth,sessions,accounts,config` |
| 商品/搜索/图片 | `src/services/catalog-service.mjs`、`src/services/image-store.mjs` | `shared/search,parsers,seed` |
| 购物车/订单 | `src/services/cart-order-service.mjs`（批次下单、状态迁移、库存回补） | `shared/transaction,order-state,access` |
| 支付/退款 | `src/services/payment-service.mjs`（回调幂等、沙箱支付、退款补偿） | `shared/payment,refunds,transaction` |
| 互动治理 | `src/services/interaction-service.mjs`（消息/评价/投诉 SLA） | `shared/credit,complaints,access` |
| 运营/看板/审计 | `src/services/admin-service.mjs`、`src/web/admin-routes.mjs` | `shared/reports,audit` |
| Web 层 | `src/web/server.mjs`（入口/路由分发/启停）、`src/web/pages.mjs`（HTML 模板）、`src/web/routes-auth.mjs`、`src/web/routes-catalog.mjs`、`src/web/routes-orders.mjs`、`src/web/routes-admin.mjs` | 上述 services + `shared/api,serializers` |
| 交付文件 | 根 `package.json`、`README.md` | 由打包切片负责 |
| 测试 | `test/auth.test.mjs`、`catalog.test.mjs`、`search.test.mjs`、`cart-order.test.mjs`、`order-state.test.mjs`、`payment-idempotent.test.mjs`、`review-complaint.test.mjs`、`admin-audit.test.mjs`、`permission-403.test.mjs`、`money-integer.test.mjs`、`ui-smoke.test.mjs`、`health-restart.test.mjs`、`persistence.test.mjs`、`concurrency.test.mjs`、`search-performance.test.mjs` | 每个文件顶部直接 import 生产模块；启动真实服务/真实 SQLite 文件，用临时 `DB_PATH` |

Web 路由处理器只做解析→调用 service→序列化/重定向；业务 SQL 全部在 service 中。禁止跨模块直接写对方表；共享表结构变更只能追加迁移 004+。

## 8. 需求覆盖矩阵

| 需求 | 共享契约/实现落点 | 验收测试 |
|---|---|---|
| FR-01 校园登录/绑定/可刷新可撤销会话 | `auth.mjs`、`accounts.mjs`、`sessions.mjs`、`schema 001` | `AC-01 auth`、`AC-13 persistence` |
| FR-02 发布商品/≤9 图/自动压缩边界 | `parsers.mjs(parseProductInput/assertImageConstraints)`、`schema 001`、`constants.LIMITS` | `AC-02 catalog` |
| FR-03 组合筛选/排序/SQLite 查询 | `search.mjs`、`parsers.parseSearchFilters`、索引 001 | `AC-03 search`、`AC-15 search-performance` |
| FR-04 购物车/批量下单/事务预占/拒绝超卖 | `parsers`、`transaction.mjs`、`schema 001/002`、`access` | `AC-04 cart-order`、`AC-14 concurrency` |
| FR-05 六态状态机/非法迁移 | `order-state.mjs`、`constants.ORDER_STATUS*`、`orders` CHECK | `AC-05 order-state` |
| FR-06 回调验签/持久化幂等 | `payment.mjs`、`payment_callbacks UNIQUE`、`schema 002` | `AC-06 payment-idempotent`、`AC-13` |
| FR-07 可退金额/失败补偿告警 | `refunds.mjs`、`refund_compensation_queue`、`alerts` | `AC-06/AC-13` 及服务测试 |
| FR-08 订单内消息隔离 | `access.assertMessageAccess`、`messages` 表 | `AC-07/AC-09` 及服务测试 |
| FR-09 双向评价/信用分/每单一评 | `credit.mjs`、`reviews` 唯一约束、`parsers.parseReviewInput` | `AC-07 review-complaint` |
| FR-10 投诉/超时升级 | `complaints.mjs`、`parsers.parseComplaintInput`、`complaints`/`complaint_events` | `AC-07 review-complaint` |
| FR-11 审核/下架/原因/操作人 | `audit.mjs`、`products` 审核列、`admin-service` 契约 §5.5/§6 | `AC-08 admin-audit` |
| FR-12 看板/导出（SQLite 聚合） | `reports.mjs`、`schema 002/003` | `AC-08 admin-audit` |
| FR-13 角色鉴权/403/越权审计 | `access.mjs`、`audit.appendPermissionDeniedAudit` | `AC-09 permission-403` |
| FR-14 只追加审计/按订单号检索 | `audit.mjs`、`audit_logs` 触发器、`listAuditLogs` | `AC-08/AC-09` |
| FR-15 五页面/登录表单/`keyword`/加购/下单 | `api.mjs`、`serializers.mjs`、§6 页面合同 | `AC-11 ui-smoke` |
| FR-16 启动脚本/健康检查/重启恢复 | `bootstrap.mjs`、`migrate.mjs`、`sessions.mjs`、§6 `/healthz,/readyz` | `AC-12 health-restart`、`AC-13` |
| NFR-01 万级索引搜索 p95<300ms | `search.mjs`、`product_fts`、`idx_products_*` | `AC-15 search-performance` |
| NFR-02 整数分 | `money.mjs`、`refunds.mjs`、SQLite INTEGER/CHECK | `AC-10 money-integer` |
| NFR-03 SQLite 写事务/无应用层全局锁 | `transaction.withWriteTransaction`、`schema 002`、服务契约 | `AC-14 concurrency` |
| NFR-04 敏感字段加密/不原样返回 | `crypto.mjs`、`accounts.mjs`、`serializers.mjs`、`users` 列 | `AC-01/AC-13` + PII 断言 |
| NFR-05 200 并发浏览/20 并发下单不超卖 | WAL+busy_timeout、条件扣库存、`withWriteTransaction` | `AC-14 concurrency` |
| NFR-06 下单/支付/退款结构化日志 | `logging.mjs`（`LOG_EVENTS/sanitizeLogFields/logEvent/resolveRequestId`）、`replay.mjs`（按 requestId/orderNo/refundNo 重建时序）、`api` 请求号、`audit_logs`、`order_events`、`payment_callbacks`、`refunds` | 各服务测试、`structured-log.test.mjs` |
| NFR-07 核心状态全量持久化/重启恢复 | `bootstrap/migrate/seed`、全部表、`sessions.mjs` | `AC-12/AC-13/AC-14` |

## 9. 验证记录

P1.T1 范围内已用真实 SQLite 文件执行：三次迁移与空库种子、重启幂等、FTS/索引搜索（2 字符与 ≥3 字符关键词、过滤、排序、增删改同步）、会话创建/旋转/重启/撤销、审计追加与 UPDATE/DELETE 被触发器拒绝、回调签名与解析、AES-GCM 加解密、金额解析拒绝浮点输入、状态机非法迁移 409、退款公式。P1.T1 不创建 `test/` 或 Web 文件（不在 fileScope 内），对应 AC 由后续切片实现。
