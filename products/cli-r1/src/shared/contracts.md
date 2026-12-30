# 共享接口与数据契约（P1.T1）

本文件是 `src/shared/*.mjs` 的配套契约：环境变量、SQLite 数据模型、状态机、HTTP API、浏览器页面、审计与权限规则。
所有下游模块（db / auth / catalog / cart / orders / payments / complaints / admin / web / test）必须以本文件与 `src/shared` 常量为准。

## 1. 全局约定

- 金额：全部为整数「分」（字段 `*Cents` / 列 `*_cents`），运算只用 `money.mjs`；禁止浮点参与金额运算（NFR-02）。
- 时间：全部为 ISO-8601 UTC 字符串（`nowIso()`，如 `2026-12-28T08:00:00.000Z`），可按字典序比较、可被 SQLite `substr`/`date` 使用。
- 主键：`newId(prefix)` → `prefix_<32hex>`；订单号 `newOrderNo()` → `O<YYYYMMDD><12位大写HEX>`（`UNIQUE`，审计按 `order_no` 检索）。
- 数据库：Node.js 24 内置 `node:sqlite` 的 `DatabaseSync`，文件路径 `DB_PATH`；连接打开后执行
  `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`。
- 迁移：启动时执行幂等迁移（`schema_migrations(version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`，每个版本一个事务）。
- 写事务：库存预占、下单、取消、支付回调、退款、补偿入队一律 `BEGIN IMMEDIATE … COMMIT/ROLLBACK`，遇到 `SQLITE_BUSY` 做有限退避重试；
  禁止用进程内全局锁/内存 Map 代替数据库事务与约束（NFR-03）。
- 所有金额校验使用 `CHECK` 约束兜底；所有枚举列使用 `CHECK (col IN (...))` 与 `constants.mjs` 对齐。

## 2. 环境变量（`loadConfig()`，见 `config.mjs`）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DB_PATH` | `<cwd>/data/campus-market.sqlite` | SQLite 文件路径；测试必须传临时路径 |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | `server.mjs` 监听地址；`PORT=0` 表示随机端口 |
| `UPLOAD_DIR` | `<DB_PATH 目录>/uploads` | 图片文件目录（DB 只存元数据与相对文件名，可替换为对象存储） |
| `PAYMENT_WEBHOOK_SECRET` | 非生产沙箱默认值 | HMAC-SHA256 回调签名密钥 |
| `PII_ENCRYPTION_KEY` | 非生产本地默认值 | 学号/手机号加密密钥（AES-256-GCM，随机 IV，密文格式自定但需带版本前缀） |
| `SESSION_TTL_MS` | `86400000` | 会话有效期；剩余 ≤ 一半时可刷新 |
| `COMPLAINT_SLA_HOURS` | `24` | 投诉处理时限；超过即自动升级 |
| `COMPLAINT_SWEEP_INTERVAL_MS` | `60000` | 超时工单扫描间隔（另在读取/处理工单时惰性判定） |
| `ADMIN_STUDENT_IDS` | `admin` | 逗号分隔的运营管理员学号；命中者登录后 `role=admin` |
| `ADMIN_NAME` | `运营管理员` | 默认管理员姓名 |
| `LOG_LEVEL` / `NODE_ENV` | `info` / `development` | 日志级别、运行环境 |

## 3. SQLite 数据模型（15 张业务表 + 迁移表，`TABLES`）

> 列名 snake_case，API JSON 为 camelCase。所有表必须真实落盘，禁止单 JSON blob。

| 表 | 关键列与约束 | 索引 / 说明 |
| --- | --- | --- |
| `users` | `id PK, student_id_enc NOT NULL, student_id_hash NOT NULL UNIQUE, student_id_masked NOT NULL, name, phone_enc, phone_hash, role CHECK(student/admin) DEFAULT 'student', credit_score INT DEFAULT 100 CHECK(0..150), created_at, updated_at` | `UNIQUE(student_id_hash)` 保证学号只绑定一个账号；学号/手机号只存密文+哈希+掩码 |
| `sessions` | `id PK, user_id FK, token_hash NOT NULL UNIQUE, created_at, expires_at, last_seen_at, revoked_at, rotated_to, user_agent` | 索引 `(user_id)`、`(expires_at)`；只存 `sha256(token)`，重启后可校验/撤销/刷新 |
| `products` | `id PK, seller_id FK, title, description, condition CHECK(brand_new/like_new/good/fair), price_cents INT CHECK(>0), campus, category DEFAULT '其他', department DEFAULT '其他', stock INT CHECK(>=0), status CHECK(pending_review/on_sale/rejected/delisted), fulfillment CHECK(= 'campus_pickup'), review_reason, reviewed_by, created_at, updated_at, published_at` | `(status, published_at DESC, id DESC)`、`(status, price_cents ASC, published_at DESC)`、`(status, price_cents DESC, published_at DESC)`、`(status, category, published_at DESC)`、`(status, department, published_at DESC)`、`(seller_id, created_at DESC)`；关键词用 FTS5 trigram 虚表（`title, description`，触发器同步）或等价 SQL 索引方案 |
| `product_images` | `id PK, product_id FK ON DELETE CASCADE, file_name, mime_type, size_bytes CHECK(1..5242880), width, height, sort_order, created_at` | 索引 `(product_id, sort_order)`；每商品 ≤ 9 张在事务内校验 |
| `cart_items` | `user_id FK, product_id FK, quantity INT CHECK(1..999), added_at, updated_at, PRIMARY KEY(user_id, product_id)` | 购物车持久化在 SQLite（FR-04） |
| `orders` | `id PK, order_no UNIQUE, buyer_id FK, seller_id FK, status CHECK(6 态), fulfillment CHECK(= 'campus_pickup'), items_total_cents CHECK(>=0), total_cents CHECK(= items_total_cents), pickup_campus, item_count, created_at, updated_at, paid_at, delivery_started_at, completed_at, after_sale_at, cancelled_at` | 索引 `(buyer_id, created_at DESC)`、`(seller_id, created_at DESC)`、`(status, created_at)`、`(paid_at)`；每单只有一个卖家（结算按卖家拆单，同一事务内全成或全败） |
| `order_items` | `id PK, order_id FK ON DELETE CASCADE, product_id FK, seller_id, title_snapshot, image_snapshot, unit_price_cents, quantity CHECK(>0), subtotal_cents CHECK(= unit_price_cents*quantity), campus_snapshot, created_at` | 索引 `(order_id)`、`(product_id)` |
| `payments` | `id PK, order_id UNIQUE FK, order_no, provider DEFAULT 'sandbox', provider_transaction_id, amount_cents CHECK(>0), status CHECK(pending/succeeded/failed), callback_token UNIQUE, created_at, updated_at, paid_at` | 下单时为每个订单创建 `pending` 支付单并生成 `callback_token` |
| `payment_callbacks` | `callback_token PK, order_no, order_id, provider_transaction_id, amount_cents, status CHECK(succeeded/failed), result CHECK(applied/rejected), reject_reason, received_at, processed_at` | 支付幂等表（FR-06）；索引 `(order_no)`；去重在 `BEGIN IMMEDIATE` 事务内完成 |
| `refunds` | `id PK, order_id FK, order_no, requested_by, amount_cents CHECK(>0), order_amount_cents, shipped CHECK(0/1), fee_cents, status CHECK(pending/succeeded/failed/compensating/compensated), reason, provider_refund_id, failure_reason, created_at, updated_at, completed_at` | 索引 `(order_id)` |
| `refund_compensations` | `id PK, refund_id FK, order_id, order_no, amount_cents CHECK(>0), status CHECK(queued/processing/resolved/exhausted), attempts DEFAULT 0, last_error, next_retry_at, created_at, updated_at, resolved_at` | 索引 `(status, next_retry_at)`、`(refund_id)`；退款失败必须入队并输出 error 级日志告警 |
| `order_messages` | `id PK, order_id FK ON DELETE CASCADE, sender_id FK, sender_role CHECK(buyer/seller), body CHECK(length 1..1000), created_at` | 索引 `(order_id, created_at)`；任何查询必须带 `order_id` 且先做参与者校验 |
| `reviews` | `id PK, order_id FK, reviewer_id FK, reviewee_id FK, reviewer_role CHECK(buyer/seller), rating CHECK(1..5), comment, credit_delta, created_at, UNIQUE(order_id, reviewer_id)` | 索引 `(reviewee_id, created_at DESC)`；每订单每人仅一次；仅 `completed` 订单可评 |
| `complaints` | `id PK, complainant_id FK, target_type CHECK(product/seller), target_product_id, target_seller_id, order_id, reason, status CHECK(open/processing/escalated/resolved/rejected), sla_due_at NOT NULL, escalated_at, handled_by, resolution, resolved_at, handling_duration_ms, created_at, updated_at` | 索引 `(status, sla_due_at)`、`(complainant_id, created_at DESC)`、`(resolved_at)`；target 与 target_type 一致性由 CHECK 保证 |
| `audit_logs` | `id INTEGER PK AUTOINCREMENT, actor_id, actor_role, action, object_type, object_id, order_no, before_state, after_state, reason, ip, created_at` | 索引 `(order_no, created_at)`、`(action, created_at)`、`(object_type, object_id)`；`BEFORE UPDATE/DELETE` 触发器 `RAISE(ABORT)` 强制只追加 |

## 4. 状态机（`order-state.mjs` / `complaint.mjs`）

订单：`pending_payment → paid → pending_delivery → completed → after_sale → completed | cancelled`；`pending_payment → cancelled`；
`paid|pending_delivery|completed → after_sale`。`cancelled` 为终态；已付款订单不得直接取消（必须走售后退款）。非法迁移 → `ORDER_INVALID_TRANSITION`（409）。

| 动作 `action` | from → to | 允许操作方 |
| --- | --- | --- |
| `pay_success` | `pending_payment → paid` | system（仅支付回调内部） |
| `cancel` | `pending_payment → cancelled` | buyer（HTTP 可调）/ system（超时） |
| `start_delivery` | `paid → pending_delivery` | seller（确认备货，等待自提） |
| `confirm_receipt` | `pending_delivery → completed` | buyer（确认自提完成） |
| `open_after_sale` | `paid / pending_delivery / completed → after_sale` | buyer |
| `close_after_sale` | `after_sale → completed` | seller / admin（售后关闭） |
| `refund_closed` | `after_sale → cancelled` | system（退款成功内部） |

工单：`open → processing → resolved | rejected`；`open|processing → escalated`（系统超时自动）；`escalated → processing | resolved | rejected`；`resolved/rejected` 为终态。

## 5. JSON API 契约

错误响应统一为 `{ code, message, details?, error: { code, message, details? } }`（`errors.mjs` 的 `toHttpError`）。
未登录 API → `401 AUTH_SESSION_REQUIRED`（`details.loginUrl = '/profile'`）；越权 → `403 FORBIDDEN`（`details.audit = true`，必须写审计）；
资源不存在 → `404`；状态冲突/非法迁移/库存不足/重复评价 → `409`；参数错误 → `400`。

**认证（FR-01，校园统一身份认证沙箱，不建密码体系）**
- `POST /api/auth/login` `{ studentId, name, phone? }` → `200 { user, token, expiresAt }` + `Set-Cookie: sid=…; HttpOnly; SameSite=Lax; Path=/`。
  首次登录即注册（学号在 `ADMIN_STUDENT_IDS` 中则 `role=admin` 且姓名取 `ADMIN_NAME`）；同一学号再次登录且姓名一致 → 复用账号；姓名不一致 → `409 AUTH_STUDENT_ALREADY_BOUND`。
- `POST /api/auth/refresh`（需登录）→ 轮换令牌：旧会话写 `revoked_at` 与 `rotated_to`，新建会话行，返回 `{ user, token, expiresAt }` 并重设 Cookie；失效 → `401`。
- `POST /api/auth/logout` → 撤销当前会话，清 Cookie，`200 { ok: true }`。
- `GET /api/auth/me` → `{ user }`（`user` 为 `toPublicUser()`，绝不含原样学号/手机号）。
- 令牌同时支持 `Authorization: Bearer <token>` 与 Cookie `sid`（`extractSessionToken`）。

**商品 / 搜索（FR-02/03/11，NFR-01）**
- `GET /api/products?keyword=&category=&department=&minPrice=&maxPrice=&sort=&page=&pageSize=&minPriceCents=&maxPriceCents=`
  → `{ items, page, pageSize, total, totalPages, sort }`，仅 `on_sale`。参数解析用 `parseProductSearchQuery`；
  SQL 必须使用绑定参数、`ORDER BY published_at DESC, id DESC`（`newest`）/ `price_cents ASC`（`price_asc`）/ `price_cents DESC`（`price_desc`）；
  关键词 ≥ 3 字符走 FTS5 trigram 索引，1–2 字符用参数化 `LIKE ? ESCAPE '\'`（`likeContains`）。
- 商品对象：`{ id, title, description, condition, conditionLabel, priceCents, campus, category, department, stock, status, sellerId, seller: { id, name, creditScore }, images: [{ id, url: '/uploads/<file>', sortOrder }], createdAt, publishedAt }`。
- `GET /api/products/:id`：`on_sale` 对所有人可见；其他状态仅卖家本人与 admin 可见，否则 `404 PRODUCT_NOT_FOUND`。
- `POST /api/products`（登录；`multipart/form-data` 字段 `title, description, condition, price|priceCents, campus, category?, department?, stock?, fulfillment?` + 最多 9 个 `images` 文件；无图时也接受 JSON）
  → `201 { product }`，初始 `status='pending_review'`；图片先校验（`validateImageFiles`：9 张 / 单张 ≤ 5 MB / JPEG·PNG·WebP；multipart 读取上限用 `DEFAULT_UPLOAD_LIMIT_BYTES` = 48 MB）再压缩后落盘 `UPLOAD_DIR`。
- `GET /api/me/products` → `{ products }`（本人全部状态）。

**购物车 / 订单（FR-04/05，NFR-03）**
- `GET /api/cart` → `{ items: [{ productId, title, priceCents, quantity, stock, subtotalCents, sellerId, sellerName, campus, imageUrl, available }], totalCents, count }`。
- `POST /api/cart/items` `{ productId, quantity? }` → 上架且库存>0 的商品可加购（绝对数量 upsert，`validateQuantity`）；`DELETE /api/cart/items/:productId`；`DELETE /api/cart`。
- `POST /api/orders` `{ items?: [{ productId, quantity }], fulfillment? }` → 不传 `items` 用购物车；`fulfillment` 仅允许 `campus_pickup`。
  在**单个 `BEGIN IMMEDIATE` 事务**内：读价（以 DB 当前 `price_cents` 为准，不静默改价）→ 按卖家分组 → 条件更新 `UPDATE products SET stock = stock - ? WHERE id = ? AND status='on_sale' AND stock >= ?`
  → 任一失败则回滚整单并返回 `409 ORDER_INSUFFICIENT_STOCK`（`details.shortages = [{ productId, requested, available }]`）→ 写 `orders` / `order_items` / `payments(pending, callback_token)` / 清空已下单购物车项 / 审计 + `order.created` 日志。
  成功：`201 { orders: [...], orderIds: [...], order: <唯一订单或 null>, totalCents }`。
- 订单对象：`{ id, orderNo, buyerId, sellerId, status, statusLabel, fulfillment, pickupCampus, items: [{ productId, title, imageUrl, unitPriceCents, quantity, subtotalCents }], itemCount, itemsTotalCents, totalCents, createdAt, updatedAt, paidAt, deliveryStartedAt, completedAt, afterSaleAt, cancelledAt, actions: [...] }`。
- `GET /api/orders?role=buyer|seller` → `{ orders }`；`GET /api/orders/:idOrOrderNo`（买家/卖家，或 `allowAdmin` 的 admin）→ `{ order }`。
- `POST /api/orders/:id/actions` `{ action, reason? }` → 只接受 `cancel / start_delivery / confirm_receipt / open_after_sale / close_after_sale`（`pay_success`、`refund_closed` 仅系统内部，经 HTTP 调用返回 `403`）；
  校验 `assertAction` + `ORDER_ACTION_ACTORS` + `assertOrderParticipant`；`cancel` 在同一事务内回补库存；非法迁移 → `409 ORDER_INVALID_TRANSITION`；成功 `200 { order }`。
- `POST /api/orders/:id/pay`（买家，沙箱）→ 仅 `pending_payment` 可支付（否则 `409 ORDER_NOT_PAYABLE`）；内部用 `buildSandboxCallback` 生成签名回调并走与 webhook 相同的回调处理函数；`200 { order, payment }`。

**支付回调（FR-06）**
- `POST /api/payments/callback`（无会话；`x-payment-signature: sha256=<hex>`，可带 `x-payment-token`；原始请求体参与验签）
  1. `assertCallbackSignature(config.paymentWebhookSecret, rawBody, header)` → 失败 `401 PAYMENT_INVALID_SIGNATURE`（无副作用）；
  2. `normalizeCallbackPayload(json, { headerToken })` → 失败 `400`；
  3. `BEGIN IMMEDIATE`：`SELECT * FROM payment_callbacks WHERE callback_token=?` 命中 → 直接返回 `200 { result: 'duplicate', duplicate: true, orderNo }`（不重复入账、不重复发货）；
     未命中 → 校验订单与金额（订单不存在 `404 ORDER_NOT_FOUND` 不落幂等；金额不等 → 记录 `rejected` 幂等行并返回 `409 PAYMENT_AMOUNT_MISMATCH`）；
     `succeeded`：写 `payment_callbacks(applied)`、`payments.succeeded`、`assertAction(order.status,'pay_success')` → 订单 `paid`、`paid_at`、审计 + 日志；`failed`：写幂等行，订单保持待付款，返回 `200 { result: 'applied', status: 'failed' }`；
  4. 首次成功返回 `200 { result: 'applied', duplicate: false, orderNo, status: 'paid', order }`；并发同令牌回调只能有一个 `applied`（主键 + `BEGIN IMMEDIATE`）。

**退款 / 补偿（FR-07）**
- `POST /api/orders/:id/refunds` `{ reason?, simulateFailure? }`（买家；订单状态 ∈ `paid / pending_delivery / completed / after_sale`）
  在单个写事务内：若状态非 `after_sale` 先执行 `open_after_sale`；`shipped = (原状态 ∈ pending_delivery/completed)`；
  `quoteRefund({ orderAmountCents: order.total_cents, shipped, alreadyRefundedCents })`（未发货 100%，已发货 90%，扣 10% 履约费）；可退 ≤ 0 → `409 REFUND_NOT_ALLOWED`；已有 `pending/compensating` 退款 → `409 REFUND_ALREADY_EXISTS`。
  - 成功：落 `refunds(succeeded)` → 订单 `refund_closed` 到 `cancelled`，审计 + `refund.requested/succeeded` 日志，`200 { refund, order }`。
  - 沙箱失败（`simulateFailure: true`）：落 `refunds(compensating)` + `refund_compensations(queued)`，订单保持 `after_sale`，必须输出 error 级 `refund.failed` 与 `refund.compensation.enqueued` 告警日志，返回 `202 { refund, compensation: { id, status: 'queued' } }`。
- `GET /api/admin/compensations`（admin）→ `{ compensations }`；`POST /api/admin/compensations/:id/retry`（admin）→ 成功则 `refunds.compensated`、订单 `refund_closed → cancelled`、队列 `resolved`；非 `queued` 状态 → `409 COMPENSATION_NOT_RETRYABLE`。

**消息 / 评价 / 投诉（FR-08/09/10）**
- `GET|POST /api/orders/:id/messages`（仅买家/卖家，admin 也 `403` 且审计；`{ body }` 长度 1–1000）→ `{ messages }` / `201 { message }`；任何查询必须 `WHERE order_id = ?`。
- `POST /api/orders/:id/reviews` `{ rating, comment? }`（买家或卖家；订单必须 `completed`；`UNIQUE(order_id, reviewer_id)`）→ `201 { review, creditDelta, revieweeCreditScore }`；信用分增量 `CREDIT.RATING_DELTAS`（1→-5, 2→-2, 3→0, 4→+2, 5→+5），夹在 0..150；重复 → `409 REVIEW_ALREADY_EXISTS`；未完成 → `409 REVIEW_NOT_ALLOWED`。
- `GET /api/orders/:id/reviews`（参与者）→ `{ reviews }`。
- `POST /api/complaints` `{ targetType: 'product'|'seller', productId?, sellerId?, orderId?, reason }` → `201 { complaint }`（`status='open'`，`slaDueAt = computeSlaDueAt(now, config.complaintSlaMs)`）；`GET /api/complaints` → 本人 `{ complaints }`。
- 自动升级：定时器每 `COMPLAINT_SWEEP_INTERVAL_MS` 以及读取/处理工单前，在写事务内对 `shouldEscalateComplaint` 命中的行写 `buildEscalationPatch`（`status='escalated'`, `escalated_at`），追加 `complaint.escalated` 审计 + 日志。

**运营后台（FR-11/12/13/14，全部 `/api/admin/*`：admin 专属，学生 → 403 + 审计）**
- `POST /api/admin/products/:id/approve` `{ reason? }`（`pending_review → on_sale`，`published_at=now`）；`/reject` `{ reason }`（`pending_review → rejected`）；`/delist` `{ reason }`（`on_sale → delisted`）。`reject/delist` 缺 `reason` → `400 ADMIN_REASON_REQUIRED`。每次写 `audit_logs`：`actor_id`、`action`（`product.approved/rejected/delisted`）、`object_type='product'`、`before_state/after_state` JSON、`reason`。
- `GET /api/admin/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD`（默认最近 30 个 UTC 自然日，含首尾）→
  `{ range: { from, to }, days: [{ date, orderCount, activeUsers, gmvCents, avgComplaintHandlingMs, resolvedComplaints }], totals: { orderCount, gmvCents, avgComplaintHandlingMs, resolvedComplaints, peakActiveUsers } }`。
  口径（全部来自 SQLite 聚合）：`orderCount` = 当日 `paid_at` 非空且状态 ∈ `paid/pending_delivery/completed/after_sale` 的订单数；`gmvCents = SUM(total_cents)`（同一集合，按 `substr(paid_at,1,10)` 分日）；
  `activeUsers` = 当日创建的订单中出现的去重买家/卖家数；`avgComplaintHandlingMs` = 当日 `resolved_at` 非空工单的 `AVG(handling_duration_ms)`（无则 `null`）。
- `GET /api/admin/reports/daily.csv?from=&to=` → `text/csv; charset=utf-8`，表头 `date,orderCount,activeUsers,gmvCents,gmvYuan,resolvedComplaints,avgComplaintHandlingMs`；导出一律写 `report.exported` 审计。
- `GET /api/admin/complaints?status=` → `{ complaints }`；`POST /api/admin/complaints/:id/resolve` `{ resolution, status?: 'resolved'|'rejected' }` → 写 `handled_by`、`resolved_at`、`handling_duration_ms`、`resolution`；缺 `resolution` → `400 COMPLAINT_RESOLUTION_REQUIRED`；审计 `complaint.resolved`。
- `GET /api/admin/audit-logs?orderNo=&action=&limit=` → `{ logs }`（倒序，`limit` 默认 50、最大 200；`orderNo` 精确匹配走索引）。
- 健康检查：`GET /healthz` → `200 { status: 'ok', uptimeSeconds }`；`GET /readyz` → 执行 `SELECT 1` 与迁移版本检查，通过 `200 { status: 'ready', db: 'ok', migrations }`，否则 `503 { status: 'not_ready', db: 'error' }`。

## 6. 浏览器页面与表单（FR-15，`src/web/**`）

| 页面/端点 | 行为 |
| --- | --- |
| `GET /` | 303 跳转 `/products`（或带导航链接的首页） |
| `GET /products` | 可见且可提交的搜索筛选表单：`<form method="get" action="/products">`，含 `<input name="keyword">`、`category`、`department`、`minPrice`、`maxPrice`、`sort` 与提交按钮；结果与分页链接由同一 SQLite 搜索服务生成；无结果有明确提示 |
| `GET /products/:id` | 商品详情 + 加购表单 `POST /cart/items`（`productId`、`quantity`）；未登录提交 → 303 `/profile?next=/products/:id` |
| `GET /cart` | 未登录 → 303 `/profile?next=/cart`；已登录显示明细、改数量/删除表单、`POST /orders` 提交订单按钮 |
| `GET /orders` | 未登录 → 303 `/profile?next=/orders`；按买家/卖家分组显示订单、状态、支付/取消/确认自提/售后/退款/评价/消息表单与历史 |
| `GET /profile` | 未登录：登录表单 `<form method="post" action="/auth/login">`，含 `<input name="studentId">`、`<input name="name">`、可选 `phone`、登录按钮（`type="submit"`）；已登录：公开资料（脱敏学号/手机号）、退出表单、发布商品表单（`POST /products`，`multipart/form-data`，可多图）、我的商品、我的投诉 |
| `POST /auth/login` | 表单登录：成功 303 到 `next`（仅允许以单个 `/` 开头的站内路径）或 `/profile` 并设 Cookie；失败以 400/401 重渲染登录表单与错误信息 |
| `POST /auth/logout` | 撤销会话，303 `/profile` |
| `POST /cart/items`、`POST /cart/items/:productId/update`、`POST /cart/items/:productId/remove` | 表单加购/改量/移除；未登录 → 303 `/profile?next=/cart`；成功 303 `/cart` |
| `POST /orders` | 表单下单（购物车或 `productId`+`quantity` 立即购买）；未登录 → 303 `/profile?next=/orders`；成功 303 `/orders`；库存不足等以 409 渲染错误提示（不静默改价） |
| `POST /orders/:id/pay`、`POST /orders/:id/actions`、`POST /orders/:id/refunds`、`POST /orders/:id/messages`、`POST /orders/:id/reviews`、`POST /complaints`、`POST /products` | 页面表单动作，调用与 JSON API 相同的领域服务；成功 303 回对应页面，失败按 `AppError.status` 重渲染错误 |

无障碍/移动端：所有交互使用原生 `<a>`/`<form>`/`<button>`，含 `<meta name="viewport" content="width=device-width, initial-scale=1">`，不依赖前端框架；
表单隐藏域 `next` 仅允许站内相对路径（`/^\/(?!\/)/`），防止开放重定向。

## 7. 审计与 403 规则（FR-13/14）

- 写审计的字段：`actor_id`（未登录为 NULL）、`actor_role`、`action`、`object_type`、`object_id`、`order_no`（可关联时必填）、`before_state`/`after_state`（JSON 文本或 NULL）、`reason`、`ip`、`created_at`。
- **任何返回 403 的请求**（`isAdminPath` 命中且非 admin、`assertPermission`/`assertAdmin`/`assertOrderParticipant`/`isOwner` 失败）都必须追加以 `action='authz.forbidden'` 的审计行（`object_type='endpoint'`，`object_id = '<METHOD> <pathname>'`，`after_state = {"requiredPermission": ...}`），同时输出 `authz.forbidden` 结构化日志。
- 审计表只允许 `INSERT`（触发器拒绝 UPDATE/DELETE）；检索 `GET /api/admin/audit-logs?orderNo=` 走 `(order_no, created_at)` 索引。

## 8. 响应脱敏（NFR-04）

- `users` 只存学号/手机号的密文、哈希与掩码；登录查询用哈希；任何响应不得出现 `SENSITIVE_RESPONSE_FIELDS` 中的原始值。
- 用户对象一律经 `toPublicUser()` 输出（`studentIdMasked`、`phoneMasked`）；评价、消息、订单中的对端用户只暴露 `id`、`name`（或 `maskName`）、`creditScore`。
- 日志与错误 details 写盘前经 `redactSensitive()`；`AppError.details` 中不得放入令牌、学号、手机号明文。`formatErrorBody`/`toHttpError`/`AppError.toJSON` 会对 details 再做一次脱敏兜底。
- 结构化日志（`logging.mjs`）：`ts/level/event` 为保留字段；默认 sink 下 `debug/info` 写 stdout、`warn/error` 写 stderr，注入自定义 `sink` 时逐行回调且不绕过脱敏。
