# 第 6 波区块契约（P2.W6 · 最终验收统一入口 / 全量 AC 证据）

> 本文件是第 6 波区块（P2.W6）的**唯一对外契约**：其他区块与下游只需阅读本文件，以及上游 `docs/blocks/w5-contract.md`、`docs/blocks/w4-contract.md`、`docs/blocks/w3-contract.md`、`docs/blocks/w2-contract.md`、`docs/blocks/w1-contract.md` 与 `src/shared/contracts.md`，不需要了解本区块内部结构（W6 只做验收收敛，不改实现）。

| 项 | 内容 |
| --- | --- |
| 区块 | P2.W6（第 6 波，最终验收波） |
| 唯一对外接口 | P2.W6.LEAD |
| 本波任务切片 | **P2.T15** 全量验收证据收敛与区块契约（本波唯一 1 个切片） |
| 输入契约 | 第 5 波区块交付（P2.W5.JOIN，`docs/blocks/w5-contract.md`）及其继承的 W1–W4 契约、实现与测试证据 |
| 已批准需求 | **FR-01、FR-02、FR-03、FR-04、FR-05、FR-06、FR-09、FR-11、FR-13、FR-15、FR-16**；**NFR-01、NFR-02、NFR-03、NFR-05、NFR-07**（关联 FR-07/FR-08/FR-10/FR-12/FR-14 回归证据） |
| 输出契约 | 本文件 `docs/blocks/w6-contract.md` |
| 本波交付物 | ① 本契约文档；② 15 条 AC 的可独立执行验收证据（`test/*.test.mjs`，真实服务进程 + 临时 SQLite，W2–W5 交付、P2.T15 逐条复跑确认）；③ 不修改 `src/**`、`package.json`、`README.md`、`test-support/**`、`test/*.test.mjs` 与 W1–W5 契约 |
| 验收标准 | **AC-01 … AC-15**（见 §5.1，共 15 条 `node --test test/<file>.test.mjs` 命令） |
| 全局回归 | `npm test`（`node --test` 自动发现全部 `test/*.test.mjs`：17 个文件 / 34 个用例） |

## 1. 范围与边界

**在范围内（P2.W6 / P2.T15）**

- 作为第 6 波（最终验收波）的唯一对外入口，接收第 5 波区块交付（P2.W5.JOIN）并一次性提交覆盖全部已批准需求的区块契约：对 **AC-01…AC-15** 逐条给出验收命令、证据文件、真实场景断言与历史交付归属，并在本地逐条实跑确认全部通过。
- 验收覆盖面：FR-01 学号绑定与会话令牌；FR-02 商品发布与图片上传压缩；FR-03 SQLite 索引组合筛选与排序；FR-04 购物车与事务原子预占库存/超卖拒绝；FR-05 订单六态状态机与非法迁移；FR-06 支付回调签名与持久化幂等去重；FR-09（含 FR-10）双向评价、信用分与投诉工单升级；FR-11 商品审核/下架与运营看板；FR-13 越权 403 与审计；FR-15 五个浏览器可操作页面/登录表单/移动端；FR-16 健康检查与守护重启恢复；NFR-02 金额整数分；NFR-07/FR-01/FR-06/FR-16 持久化与迁移幂等；NFR-03/NFR-05/FR-04 并发下单不超卖；NFR-01 万级 SQLite 索引搜索 p95。
- 附加回归证据（非 15 条 AC 命令，但由 `node --test` 自动发现并必须通过）：`test/refund-compensation.test.mjs`（FR-07）、`test/web-pages.test.mjs`（浏览器全流程含消息/通知）。

**不在范围内 / 边界**

- 不新增或修改对外 HTTP 接口、页面、错误码、表结构、字段名；对外接口以 W1–W5 契约为准，本文件只做统一收敛复述与验收归属。
- 本波（P2.W6.LEAD）只写 `docs/blocks/w6-contract.md`；不修改 `src/**`、`docs/blocks/w1–w5-contract.md`、`package.json`、`README.md`、`test-support/**`、`test/*.test.mjs`；不引入 npm 依赖（零依赖，仅 Node.js 24 内置模块）。
- 不新建独立密码体系（校园统一身份认证沙箱：学号 + 姓名 + 可选手机号）；不接入第三方物流（仅 `campus_pickup` 校内自提）或付费支付（仅沙箱）；不写密钥或 `.env`。
- 不得删除、跳过（`skip`/`todo`）、改写为恒真或弱化断言来掩盖失败；发现实现缺陷应修复实现与证据，而不是放宽测试。

## 2. 对外接口与输入输出

### 2.1 进程、脚本与配置

| 项 | 契约 |
| --- | --- |
| `package.json` | `"type":"module"`、`"engines":{"node":">=24"}`（`node:sqlite` 基线）、`"scripts":{"start":"node src/web/server.mjs","test":"node --test"}`，无 `dependencies`/`devDependencies` |
| `npm start` | 启动 `src/web/server.mjs`：`loadConfig` → 确保目录 → `openDatabase`（WAL/外键/`busy_timeout=5000`/幂等迁移）→ 自动发现 `src/web/routes/*.mjs` → `listen(PORT,HOST)` → 输出单行 JSON `server.started`（含实际整数 `port`） |
| 守护入口（FR-16） | `node src/ops/start.mjs`：以子进程运行 `src/web/server.mjs`，子进程 PID 写入 `<dirname(DB_PATH)>/server.pid`；异常退出（含强杀）后无人工干预自动重启（200ms 起指数退避 ≤ 2000ms）；收到停止信号转发子进程、清理 PID 文件并以 0 退出且不再重启 |
| 健康自检 CLI | `node src/ops/healthcheck.mjs --base <url>`（或 `HEALTH_URL` / `HOST`+`PORT`）：同时探测 `/healthz` 与 `/readyz`，stdout 单行 JSON，`ok=true` 退出码 0，否则 1 |
| `npm test` | `node --test` 自动发现 `test/*.test.mjs`；共享夹具 `test-support/harness.mjs` 位于 `test/` 之外，不被当作测试执行 |
| 环境变量 | `DB_PATH`（SQLite 文件，默认 `<cwd>/data/campus-market.sqlite`）、`PORT`/`HOST`（默认 `3000`/`127.0.0.1`，`PORT=0` 随机端口）、`UPLOAD_DIR`（默认 `<DB_PATH 目录>/uploads`）、`PAYMENT_WEBHOOK_SECRET`、`PII_ENCRYPTION_KEY`、`SESSION_TTL_MS`、`ADMIN_STUDENT_IDS`、`ADMIN_NAME`、`COMPLAINT_SLA_HOURS`、`COMPLAINT_SWEEP_INTERVAL_MS`、`LOG_LEVEL`、`NODE_ENV`；测试一律使用 `os.tmpdir()` 下的临时 `DB_PATH`/`UPLOAD_DIR` |

### 2.2 HTTP JSON 接口（错误体统一 `{ code, message, details?, error:{ code, message, details? } }`）

| 领域（需求） | 方法与路径 | 鉴权 | 输入 → 成功输出（完整字段见 W2/W3/W5 契约） |
| --- | --- | --- | --- |
| 健康检查（FR-16） | `GET /healthz`、`GET /readyz` | 无 | `/healthz` → `200 {status:'ok',uptimeSeconds}`（不查库）；`/readyz` → 真实查询 SQLite（`SELECT 1` + 迁移版本）`200 {status:'ready',db:'ok',migrations}`，否则 `503 {status:'not_ready',db:'error'}`，不缓存 |
| 认证与会话（FR-01） | `POST /api/auth/login`、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET /api/auth/me` | login 无；其余需登录 | login `{studentId,name,phone?}` → `200 {user,token,expiresAt}` + `Set-Cookie: sid=…; HttpOnly; SameSite=Lax; Path=/`（首次即注册；同学号异名 `409 AUTH_STUDENT_ALREADY_BOUND`）；refresh 轮换令牌（旧令牌立即失效）；logout `200 {ok:true}`；me `200 {user}`（仅公开脱敏字段）；`Authorization: Bearer <token>` 与 Cookie `sid` 等价 |
| 商品与搜索（FR-02/03/11） | `GET /api/products`、`GET /api/products/:id`、`POST /api/products`、`GET /api/me/products`、`GET /uploads/:file` | 发布/我的商品需登录 | 搜索 `keyword,category,department,minPrice,maxPrice,minPriceCents,maxPriceCents,sort,page,pageSize` → `200 {items,page,pageSize,total,totalPages,sort}`（仅 `on_sale`）；发布 JSON 或 `multipart/form-data`（字段 `title,description,condition,price\|priceCents,campus,category?,department?,stock?,fulfillment?` + ≤9 个 `images`，单张 ≤ 5 MB，JPEG/PNG/WebP，自动压缩最长边 ≤ 1600）→ `201 {product}`（`status='pending_review'`） |
| 购物车（FR-04） | `GET /api/cart`、`POST /api/cart/items`、`POST /api/cart/items/:productId`、`DELETE /api/cart/items/:productId`、`DELETE /api/cart` | 需登录 | `POST /api/cart/items` `{productId,quantity?}`（绝对数量 upsert）；`GET /api/cart` → `{items,totalCents,count}` |
| 订单与状态机（FR-04/05） | `POST /api/orders`、`GET /api/orders?role=buyer\|seller\|all`、`GET /api/orders/:idOrOrderNo`、`POST /api/orders/:id/actions` | 需登录 | 下单 `{items?,fulfillment?}` → `201 {orders,orderIds,order,totalCents}`（按卖家拆单、单事务预占库存）；动作 `{action:'cancel'\|'start_delivery'\|'confirm_receipt'\|'open_after_sale'\|'close_after_sale',reason?}` → `200 {order}` |
| 支付与退款（FR-06/07） | `POST /api/orders/:id/pay`、`POST /api/payments/callback`、`POST /api/orders/:id/refunds` | pay/refunds 需登录买家；callback 无会话但必须验签 | callback 原始体 `{callbackToken,orderNo,amountCents,providerTransactionId,status:'succeeded'\|'failed',paidAt?}` + `x-payment-signature: sha256=<hex>` → 首次 `200 {result:'applied',duplicate:false,…}`、重复 `200 {result:'duplicate',duplicate:true,firstSeenAt,…}`；pay → `200 {order,payment}`；refunds `{reason?,simulateFailure?}` → `200 {refund,order}` 或沙箱失败 `202 {refund,compensation,order}` |
| 评价/投诉/消息（FR-08/09/10） | `GET\|POST /api/orders/:id/reviews`、`GET\|POST /api/orders/:id/messages`、`POST\|GET /api/complaints`、`GET /api/notifications` | 需登录（订单参与者/本人） | 评价 `{rating:1..5,comment?}` → `201 {review,creditDelta,revieweeCreditScore}`；投诉 `{targetType:'product'\|'seller',productId?,sellerId?,orderId?,reason}` → `201 {complaint}`（`status='open'`，`slaDueAt`） |
| 运营后台（FR-11/12/13/14） | `POST /api/admin/products/:id/approve\|reject\|delist`、`GET /api/admin/audit-logs`、`GET /api/admin/dashboard`、`GET /api/admin/reports/daily.csv`、`GET\|POST /api/admin/complaints*`、`GET /api/admin/compensations`、`POST /api/admin/compensations/:id/retry` | 仅 admin（学生 → `403 FORBIDDEN` + 每次恰好 1 条 `authz.forbidden` 审计） | approve/reject/delist `{reason?}`（reject/delist 缺原因 `400 ADMIN_REASON_REQUIRED`）→ `200`；dashboard `?from=&to=` → `{range,days,totals}`；CSV `text/csv; charset=utf-8` 并写 `report.exported` 审计 |

### 2.3 浏览器页面与表单（FR-15）

| 页面 / 端点 | 行为 |
| --- | --- |
| `GET /`、`GET /products` | 真实 HTML + `<meta name="viewport" content="width=device-width, initial-scale=1">`；`/products` 含可见且可提交的 `<form method="get" action="/products">`：`<input name="keyword">`、`category`、`department`、`minPrice`、`maxPrice`、`sort` 与提交按钮；结果来自 SQLite 查询并真实过滤，含分页与无结果提示 |
| `GET /products/:id` | 商品详情与图片、加购表单 `POST /cart/items`（`productId`、`quantity`）；未登录提交 → 303 `/profile?next=…` |
| `GET /cart`、`GET /orders` | 未登录 → 303 `/profile?next=/cart` / `/orders`；已登录展示明细/改量/移除/`POST /orders` 下单，以及订单支付/取消/备货/确认自提/售后/退款/评价/消息原生表单 |
| `GET /profile` | 未登录：登录表单 `<form method="post" action="/auth/login">`，含 `<input name="studentId">`、`<input name="name">`、可选 `phone`、提交按钮，**无密码字段**；已登录：脱敏资料、退出、发布商品（multipart 多图） |
| `GET /admin` | 仅管理员：看板、CSV 导出、待审核审批/驳回、在售下架、最近审计日志 |
| 表单动作 | `POST /auth/login`、`POST /auth/logout`、`POST /cart/items`、`POST /cart/items/:productId/update\|remove`、`POST /orders`、`POST /orders/:id/pay\|actions\|refunds\|messages\|reviews`、`POST /complaints`、`POST /products`；成功 303 回对应页面，未登录 303 引导 `/profile?next=…`，失败按 `AppError.status` 重渲染错误 |

### 2.4 模块集成导出（下游可依赖，W6 未改动）

- `src/data/connection.mjs`：`openDatabase`、`closeDatabase`、`checkReady`；`src/data/tx.mjs`：`withWriteTransaction`；`src/data/index.mjs` 聚合导出（含 `createOrders`、`applyPaymentCallback`、`payOrderSandbox`、`createRefund`、`retryCompensation` 等）。
- `src/auth/service.mjs`：`login`、`authenticate`、`refreshSession`、`logoutSession`；`src/shared/payment.mjs`：`signCallbackBody`、`verifyCallbackSignature`、`assertCallbackSignature`、`normalizeCallbackPayload`、`buildSandboxCallback`。
- `src/shared/money.mjs`：`MAX_AMOUNT_CENTS=99_999_999_999`、`REFUND_POLICY`、`isCents`、`assertCents`、`assertPositiveCents`、`parseYuanToCents`、`centsToYuan`、`formatYuan`、`addCents`、`subCents`、`mulCents`、`sumCents`、`applyRateBps`、`quoteRefund`。
- `src/review/service.mjs`：`submitReview`、`listOrderReviews`、`fileComplaint`、`sweepOverdueComplaints`、`handleComplaint`；`src/admin/moderation.mjs`：`moderateProduct`、`approveProduct`、`rejectProduct`、`delistProduct`；`src/admin/dashboard.mjs`：`buildDashboard`、`renderDailyCsv`。
- `src/ops/health.mjs`：`checkReadiness`、`createHealthRoutes`；`src/ops/supervisor.mjs`：`createSupervisor`、`runSupervisorCli`；`src/ops/probe.mjs`；`src/ops/pid-file.mjs`。

## 3. 错误码

唯一来源 `src/shared/errors.mjs` 的 `ERROR_CODES` / `ERROR_CATALOG`（W6 不新增、不修改）。通用映射：未登录 `401 AUTH_SESSION_REQUIRED`（`details.loginUrl='/profile'`）；越权 `403 FORBIDDEN`（`details.audit=true` 且写审计）；不存在 `404`；状态冲突/非法迁移/库存不足/重复评价/重复绑定 `409`；参数或金额格式错误 `400`。

| 领域 | 错误码（HTTP）与关键触发 |
| --- | --- |
| 通用 | `VALIDATION_ERROR`(400)、`UNAUTHORIZED`(401)、`FORBIDDEN`(403)、`NOT_FOUND`(404)、`METHOD_NOT_ALLOWED`(405)、`CONFLICT`(409)、`PAYLOAD_TOO_LARGE`(413)、`UNSUPPORTED_MEDIA_TYPE`(415)、`INTERNAL_ERROR`(500)、`SERVICE_UNAVAILABLE`(503)、`DB_NOT_READY`(503)、`DB_BUSY`(503) |
| 认证会话（FR-01） | `AUTH_SESSION_REQUIRED`(401)、`AUTH_SESSION_INVALID`(401)、`AUTH_SESSION_EXPIRED`(401，不可刷新)、`AUTH_SESSION_REVOKED`(401)、`AUTH_IDENTITY_INVALID`(401)、`AUTH_STUDENT_ALREADY_BOUND`(409，同学号异名/重复绑定)、`AUTH_REFRESH_NOT_ALLOWED`(401) |
| 商品与运营（FR-02/03/11） | `PRODUCT_NOT_FOUND`(404)、`PRODUCT_NOT_AVAILABLE`(409)、`PRODUCT_TOO_MANY_IMAGES`(400，>9 张)、`PRODUCT_IMAGE_TOO_LARGE`(413，单张 >5 MB)、`PRODUCT_UNSUPPORTED_IMAGE_TYPE`(415)、`PRODUCT_INVALID_STATUS`(409)、`ADMIN_REASON_REQUIRED`(400，reject/delist 缺原因) |
| 购物车与订单（FR-04/05） | `CART_EMPTY`(400)、`CART_ITEM_NOT_FOUND`(404)、`CART_INVALID_QUANTITY`(400)、`ORDER_NOT_FOUND`(404)、`ORDER_EMPTY`(400)、`ORDER_INSUFFICIENT_STOCK`(409，`details.shortages`，整单回滚且不改量/改价)、`ORDER_INVALID_TRANSITION`(409，非法状态迁移/未知动作)、`ORDER_INVALID_STATUS`(400)、`ORDER_NOT_PAYABLE`(409)、`ORDER_ALREADY_PAID`(409)、`ORDER_FULFILLMENT_UNSUPPORTED`(400) |
| 支付回调（FR-06） | `PAYMENT_INVALID_SIGNATURE`(401，验签失败零写入)、`PAYMENT_TOKEN_MISSING`(400)、`PAYMENT_CALLBACK_INVALID`(400)、`PAYMENT_AMOUNT_MISMATCH`(409，落 `rejected` 幂等行)、`PAYMENT_ORDER_MISMATCH`(409)、`PAYMENT_NOT_FOUND`(404)、`PAYMENT_PROVIDER_ERROR`(502) |
| 退款与补偿（FR-07） | `REFUND_NOT_ALLOWED`(409)、`REFUND_AMOUNT_INVALID`(400)、`REFUND_ALREADY_EXISTS`(409)、`REFUND_PROVIDER_FAILED`(502，入补偿队列)、`REFUND_NOT_FOUND`(404)、`COMPENSATION_NOT_FOUND`(404)、`COMPENSATION_NOT_RETRYABLE`(409) |
| 消息/评价/投诉（FR-08/09/10） | `MESSAGE_EMPTY`(400)、`MESSAGE_TOO_LONG`(400)、`REVIEW_NOT_ALLOWED`(409，订单未完成)、`REVIEW_ALREADY_EXISTS`(409，每人每单一次)、`REVIEW_INVALID_RATING`(400)、`COMPLAINT_NOT_FOUND`(404)、`COMPLAINT_INVALID_TARGET`(400)、`COMPLAINT_INVALID_TRANSITION`(409)、`COMPLAINT_RESOLUTION_REQUIRED`(400) |
| 金额与健康（NFR-02/FR-16） | `MONEY_INVALID_AMOUNT`(400，浮点/负数/超两位小数/科学计数法/千分位/非整数数量/费率非法，零写入)、`MONEY_OVERFLOW`(400，超过 `MAX_AMOUNT_CENTS`)；`/readyz` 未就绪 `503 {status:'not_ready',db:'error'}`；healthcheck CLI 失败退出码 1；启动迁移失败 `DB_NOT_READY` 并输出 `server.error` 以 1 退出 |

## 4. 数据持久化与不变量

| 不变量 | 验证语义 |
| --- | --- |
| 唯一事实源（NFR-07） | `DB_PATH` 指定的 SQLite 文件（`node:sqlite` `DatabaseSync`，WAL、`foreign_keys=ON`、`busy_timeout=5000`）；启动时幂等迁移（`schema_migrations` 最高版本整数）；**15 张业务表**：`users`、`sessions`、`products`、`product_images`、`cart_items`、`orders`、`order_items`、`payments`、`payment_callbacks`、`refunds`、`refund_compensations`、`order_messages`、`reviews`、`complaints`、`audit_logs`；另有 FTS5 trigram 外部内容虚表 `products_fts`（触发器同步）与索引/触发器；禁止以进程内 Map/数组、JSON 文件或 `localStorage` 作为唯一数据源，禁止 `sampleProducts()` 硬编码样例商品 |
| 重启恢复（FR-01/06/16、NFR-07） | 服务重启（含守护强杀重启）后同一 `DB_PATH` 下账号、会话（旧 token 仍可 `/api/auth/me`/refresh/logout）、商品与库存、购物车、订单、支付幂等记录、退款/补偿、评价、投诉与审计全部保留；重放已处理支付回调仍返回 `duplicate:true` 且不新增幂等行/审计、不重复入账或发货 |
| 会话与学号（FR-01） | `users.student_id_hash` UNIQUE 保证学号只绑定一个账号；学号/手机号仅存 AES-256-GCM 密文（`v1:` 前缀）+ 哈希 + 掩码，DB 文件与 `-wal` 不含明文；`sessions` 只存 `sha256(token)`；refresh 轮换时旧行写 `revoked_at` 与 `rotated_to`；会话状态全部在 SQLite，不在进程内 Map |
| 写事务与并发（NFR-03/05、FR-04/06） | 库存预占、下单、取消回补、支付回调入账、退款与补偿重试均在 `BEGIN IMMEDIATE` 写事务内完成；库存条件更新 `UPDATE products SET stock = stock - ? WHERE id = ? AND status = 'on_sale' AND stock >= ?`，任一不足整单回滚并返回 `409 ORDER_INSUFFICIENT_STOCK`；防重复入账依赖 `payment_callbacks.callback_token` 主键、`payments.order_id UNIQUE`、条件更新与 `idx_refunds_active_order` 部分唯一索引；不使用进程内全局锁替代数据库事务与约束 |
| 支付幂等（FR-06） | 回调先验签（HMAC-SHA256 基于原始请求体字节，`sha256=<hex>`）再解析；`payment_callbacks` 持久化幂等行（`applied`/`rejected`）；重复回调（原样/改报文/并发/多独立连接/重启后）返回 `200 {result:'duplicate',duplicate:true,firstSeenAt}` 且零写入；`/api/orders/:id/pay` 复用同一回调处理路径 |
| 金额整数分（NFR-02） | 所有金额列为 `INTEGER` 且带 `typeof(col)='integer'` CHECK（`products.price_cents`、`orders.items_total_cents`/`total_cents`、`order_items.unit_price_cents`/`subtotal_cents`、`payments.amount_cents`、`payment_callbacks.amount_cents`、`refunds.amount_cents`/`fee_cents`/`order_amount_cents`、`refund_compensations.amount_cents`）；API 所有 `*Cents` 为 `Number.isSafeInteger`；元→分只做十进制字符串解析，运算用整数/BigInt；`subtotal=unit_price×quantity`、`orders.total=items_total`、`payments.amount=orders.total`、`refund.amount+fee=order_amount`（未发货 100%、已发货 90% 向下取整） |
| 状态机与审计（FR-05/11/13） | 订单六态：`pending_payment → paid → pending_delivery → completed → after_sale → completed\|cancelled`，且 `pending_payment → cancelled`、`paid\|pending_delivery\|completed → after_sale`；`cancelled` 终态；非法迁移 `409 ORDER_INVALID_TRANSITION`；每次状态变更、审核/下架、支付、退款、评价、投诉升级/处理、报表导出写 `audit_logs`（操作人、动作、对象、前后状态、原因）；`audit_logs` 由 BEFORE UPDATE/DELETE 触发器强制只追加；**任何 403** 恰好追加 1 条 `action='authz.forbidden'` 审计并输出 `authz.forbidden` 结构化日志 |
| 搜索与索引（FR-03、NFR-01） | 全部筛选/排序/分页在 SQLite 中完成：关键词 ≥3 字符走 `products_fts` FTS5 trigram `MATCH`，1–2 字符走参数化 `LIKE ? ESCAPE '\'`；复合索引 `idx_products_status_published`、`idx_products_status_price_asc/desc`、`idx_products_status_category`、`idx_products_status_department`；`EXPLAIN QUERY PLAN` 命中索引/虚表且 `products` 无全表扫描；1 万条 `on_sale` 商品下 p95 < 300 ms |
| 健康与守护（FR-16） | `/healthz` 不查库恒 200（服务存活）；`/readyz` 每次真实查询 SQLite 与迁移版本，连接关闭/不可用/未迁移立即 503 不缓存；守护强杀子进程后自动拉起新 PID 并写新 `server.pid`，同 `DB_PATH`/显式端口恢复；停止信号后清理 `server.pid`、以 0 退出且不再重启 |
| 测试隔离 | 所有证据启动真实 `src/web/server.mjs` / `src/security/server.mjs` / `src/ops/start.mjs` 进程，使用 `os.tmpdir()` 下临时 `DB_PATH`/`UPLOAD_DIR`，以独立 `DatabaseSync` 连接或 `worker_threads` 多连接核对落库；不写仓库 `data/`，`finally` 清理临时目录 |

## 5. 切片职责与验收归属

| 切片 | 波次 | 职责 | 验收 / 证据 |
| --- | --- | --- | --- |
| **P2.T15** 全量验收证据收敛与区块契约（本波唯一切片） | W6 | 逐条复跑 AC-01…AC-15 验收命令、核对每条 AC 的证据文件与真实场景断言、维护本契约文档作为 W6 唯一对外输出 | 本文件 §2–§5；15 条命令全部通过（§5.4） |
| 历史交付切片（证据主责，W6 未改其实现/测试语义） | W2–W5 | P2.T1 持久化/启动基座/健康/守护（AC-12、AC-13）；P2.T10 身份会话与访问控制（AC-01、AC-09）；P2.T11 商品/购物车/订单/金额整数（AC-10）；P2.T14 支付回调幂等与并发（AC-14）；P2.T2 商品发布与图片（AC-02）；P2.T3 搜索与性能（AC-03、AC-15）；P2.T4 购物车与事务下单（AC-04、AC-14）；P2.T5 订单六态与协作（AC-05）；P2.T7 运营审核/看板/报表（AC-08）；P2.T8 评价与投诉（AC-07）；P2.T12 浏览器页面（AC-11）；P2.T9 统一 Web 入口（AC-13）；P2.T6 支付幂等与退款补偿（AC-06、FR-07） | 各 AC 证据文件见 §5.1，均位于 `test/` 且以 `.test.mjs` 结尾、每个文件 ≤ 300 行 |

### 5.1 验收命令与证据（仓库根目录执行，命令必须原样通过）

| 验收（需求） | 命令 | 证据文件（行数 / 用例数 / 证据主责） | 必须断言的真实场景（真实服务进程 + 临时 `DB_PATH` + 独立 SQLite 核对） |
| --- | --- | --- | --- |
| **AC-01**（FR-01） | `node --test test/auth.test.mjs` | `test/auth.test.mjs`（294 / 2 / W2 P2.T10） | 学号+姓名首次登录即注册：`200`、`Set-Cookie sid`（HttpOnly/SameSite=Lax）、返回 token 与公开 user（无原样学号/手机号），`users` 学号/手机号密文 `v1:` 且 DB 文件/`-wal` 无明文；同学号同名复登录复用同一 `user.id`，同学号异名 `409 AUTH_STUDENT_ALREADY_BOUND` 且用户数不变；`sessions` 只存 token 哈希不存明文；Bearer 与 Cookie 均可访问 `/api/auth/me`；refresh 返回新 token、旧 token 立即 401、旧行 `revoked_at`+`rotated_to`；logout 后旧 token 401；**重启服务后**原 token 仍可 `/me`、可 refresh、可 logout；`ADMIN_STUDENT_IDS` 登录得 `role=admin`；非法输入 400、未登录 401 且 `details.loginUrl='/profile'`；`SESSION_TTL_MS` 过期 → `AUTH_SESSION_EXPIRED` 且不可刷新 |
| **AC-02**（FR-02） | `node --test test/catalog.test.mjs` | `test/catalog.test.mjs`（220 / 4 / W3 P2.T2） | JSON 发布必填校验、初始 `pending_review`、`product.submitted` 审计落库、仅卖家/管理员可见（未审核对公众 404）；非法发布输入被拒绝且不产生商品/图片行；multipart 正好 9 张图片成功且落盘 `/uploads` 可访问，10 张 → `400 PRODUCT_TOO_MANY_IMAGES`，单张 >5 MB → `413 PRODUCT_IMAGE_TOO_LARGE`，非法类型 → `415 PRODUCT_UNSUPPORTED_IMAGE_TYPE`，失败无孤儿文件/无商品；1800×1400 PNG 与 1800×1300 JPEG 上传后等比缩至最长边 ≤1600、体积变小、尺寸入库、`/uploads` 返回压缩后字节 |
| **AC-03**（FR-03） | `node --test test/search.test.mjs` | `test/search.test.mjs`（171 / 4 / W3 P2.T3） | FTS5 标题/描述关键词（≥3 字符）、1–2 字符参数化 LIKE、`%`/`_` 转义、分类/院系/价格区间（元与分）组合筛选、`newest`/`price_asc`/`price_desc` 排序、分页、待审核/已下架不可见、非法查询参数 400；直接修改 SQLite 中标题/状态后搜索结果立即变化（证明非进程内数组过滤）；`EXPLAIN QUERY PLAN` 命中复合索引与 `products_fts`；浏览器 `GET /products?keyword=` 表单可见可提交并真实过滤 SQLite 结果 |
| **AC-04**（FR-04） | `node --test test/cart-order.test.mjs` | `test/cart-order.test.mjs`（269 / 3 / W3 P2.T4） | 购物车绝对数量 upsert + SQLite 落库 + 删除/清空 + 非法数量/未上架/超库存 4xx + 未登录 401；下单按卖家拆单 `201`、单事务条件扣减库存、写 `payments(pending, callback_token)` 与 `order.created` 审计、清空已下单购物车项、显式 items 保留其他购物车项；库存不足 `409 ORDER_INSUFFICIENT_STOCK`（`details.shortages`，不改量、不改价、无残留）；直接改库价格后下单按最新 DB 当前价结算；多商品含不足项整单回滚（无订单/明细/支付残留、其他商品库存不变）；待付款取消回补库存 |
| **AC-05**（FR-05） | `node --test test/order-state.test.mjs` | `test/order-state.test.mjs`（237 / 3 / W3 P2.T5） | 完整合法链路 `pending_payment→paid→pending_delivery→completed→after_sale→completed`（时间戳、`actions[]`、逐次 `order.status_changed` 审计前后状态）；售后退款 → `cancelled` 终态；待付款取消回补库存；各状态非法迁移 `409 ORDER_INVALID_TRANSITION` 且状态不变；非参与者/管理员越权动作、系统专属动作（`pay_success`/`refund_closed` 经 HTTP）→ 403 + 恰好 1 条 `authz.forbidden` 审计（含 `order_no`）；未知动作 409；不存在订单 404；未登录 401；SQLite CHECK 拒绝非法状态 |
| **AC-06**（FR-06） | `node --test test/payment-idempotent.test.mjs` | `test/payment-idempotent.test.mjs`（299 / 2 / W5 P2.T6） | 基于原始请求体字节的 HMAC-SHA256 验签：错误密钥/全零伪造/缺签名头/非 hex/篡改原始体 → `401 PAYMENT_INVALID_SIGNATURE`，`payment_callbacks`/`audit_logs` 行数与订单/支付状态不变、令牌未被消耗；合法签名但缺令牌 `400 PAYMENT_TOKEN_MISSING`、非法报文 `400 PAYMENT_CALLBACK_INVALID` 零写入；订单不存在 `404 ORDER_NOT_FOUND` 不落幂等行；首次成功在单事务内写 `payment_callbacks(applied)` + `payments.succeeded` + 订单 `paid` + `payment.succeeded` 审计；同令牌原样/改报文重放 → `200 duplicate:true` 不重复入账、不重复发货、库存只扣一次；金额不符 `409 PAYMENT_AMOUNT_MISMATCH` 落 `rejected` 幂等行；`failed` 回调只落幂等行；`/pay` 沙箱同路径幂等；同一令牌 12 并发 HTTP 回调 → 恰好 1 applied + 11 duplicate；**重启后**并发重放全部 `duplicate`，幂等行/支付/订单/审计/库存与重启前逐字段一致；6 个 `worker_threads` 独立连接并发仍只入账一次；日志 `callbackToken='[REDACTED]'` |
| **AC-07**（FR-09 / FR-10） | `node --test test/review-complaint.test.mjs` | `test/review-complaint.test.mjs`（294 / 2 / W4 P2.T8） | **FR-09**：未完成订单 `409 REVIEW_NOT_ALLOWED`、未登录 401、不存在 404、非参与者 403 + 恰好 1 条审计、非法评分 `400 REVIEW_INVALID_RATING`；`completed` 后双向互评：买家 5 星 → 卖家信用分 100→105、重复 `409 REVIEW_ALREADY_EXISTS` 不重复加分；卖家 5 并发评价 → 恰好 1×201 + 4×409、买家信用分仅 -2 → 98、评价表恰好 2 行（`UNIQUE(order_id, reviewer_id)`）；重启后评价列表/信用分/会话保留且重复评价仍 409。**FR-10**：商品/卖家投诉 `201 open`、`slaDueAt=createdAt+1h`、`GET /api/complaints` 仅本人可见；学生访问管理端 403 + 审计；SLA 超时后后台定时扫描与列表惰性扫描自动升级为 `escalated` 且 `complaint.escalated` 审计恰好 1 条（`actorRole=system`、`reason=SLA_TIMEOUT`），未超时不升级；管理员处理（缺结果 `400 COMPLAINT_RESOLUTION_REQUIRED`、成功 `escalated→resolved` 落库+`complaint.resolved` 审计、重复处理 `409 COMPLAINT_INVALID_TRANSITION`）；重启后工单/处理结果/审计/会话保留 |
| **AC-08**（FR-11，关联 FR-12） | `node --test test/admin-audit.test.mjs` | `test/admin-audit.test.mjs`（284 / 2 / W3 P2.T7） | approve/reject/delist：reject/delist 缺原因 `400 ADMIN_REASON_REQUIRED`、非法状态 409、审计记录操作人/对象/前后状态/原因；学生 403 + 恰好 1 条审计、未登录 401 不写审计；`audit_logs` UPDATE/DELETE 被触发器拒绝（只追加）、action 过滤/倒序/limit；看板 `days/totals` 与独立 SQLite 聚合一致（订单数、活跃用户、GMV 整数分、投诉平均处理时长）、默认 30 天、空区间、非法范围 400；CSV 表头/行值/GMV 元 + `report.exported` 审计；投诉处理与缺结果 400；补偿队列/重试/不可重试 409 |
| **AC-09**（FR-13） | `node --test test/permission-403.test.mjs` | `test/permission-403.test.mjs`（297 / 1 / W2 P2.T10，启动真实 `src/security/server.mjs` + 临时 SQLite） | 学生访问 `/api/admin/audit-logs`、`/api/admin/dashboard`、`POST /api/admin/products/:id/approve` 等 → `403 FORBIDDEN`、`details.audit=true`、响应不含敏感字段；每次 403 在 `audit_logs` 新增恰好 1 行：`action='authz.forbidden'`、`actor_id/actor_role`、`object_type='endpoint'`、`object_id='<METHOD> <path>'`、`after_state.requiredPermission`、ISO 时间，并输出 `authz.forbidden` 结构化日志；未登录 `/api/admin/*` → 401 不写 403 审计；非参与者访问他人订单/动作 → 403 + 审计且可按 `order_no` 检索；admin 可查审计（200 倒序、`limit` 默认 50/最大 200、`?orderNo=` 精确命中）；独立连接 UPDATE/DELETE 审计被触发器拒绝；学生 403 请求不产生业务写入 |
| **AC-10**（NFR-02） | `node --test test/money-integer.test.mjs` | `test/money-integer.test.mjs`（218 / 2 / W2 P2.T11，W6 P2.T15 验收补全复核） | **纯函数**：`parseYuanToCents('19.90')=1990`、`addCents(parseYuanToCents('0.10'),parseYuanToCents('0.20'))=30`、`subCents(1990,199)=1791`、`mulCents(1990,3)=5970`、`applyRateBps(5970,9000)=5373`、`quoteRefund` 未发货/已发货；`'19.999'`/`'-1'`/`'1e3'`/`'1,000'`/`'abc'`/`''`/`0.1+0.2`/`0.29*100`/NaN/Infinity/null/undefined → `MONEY_INVALID_AMOUNT`；浮点/负数分、减出负数、费率非法被拒；`addCents(MAX,1)`/`mulCents(MAX,2)` → `MONEY_OVERFLOW`。**真实服务**：发布 `price:'19.90'` → 201 `priceCents=1990`、DB `price_cents=1990` 且 `typeof='integer'`；9 组非法价格 → `400 MONEY_INVALID_AMOUNT` 且 `products` 行数不变；审核后下单数量 3 → `totalCents=5970`、明细 `1990×3=5970`，DB `orders/order_items/payments` 整数分且关系约束成立；`/pay` 与签名回调 `amountCents=5970` 落库整数分；未发货退款 `5970/0`、已发货退款 `5373/597`（合计 5970）；全库 `*_cents` 列为 `INTEGER` 且已存金额 `typeof='integer'`；直接 SQL 写入浮点 `price_cents=19.9` 被 CHECK 拒绝且无脏行 |
| **AC-11**（FR-15） | `node --test test/ui-smoke.test.mjs` | `test/ui-smoke.test.mjs`（206 / 1 / W4 P2.T12） | `package.json` 声明 `start=node src/web/server.mjs`、`test=node --test`、`engines.node>=24`、无依赖；匿名 `GET /`、`/products`、`/products/:id`、`/profile` 200 完整 HTML + viewport + 响应式；`/products` 含 `method="get" action="/products"` 的 `keyword` 搜索表单，`?keyword=线性代数` 仅展示命中商品、`?category=数码&maxPrice=100` 过滤生效、无结果提示且保留表单；详情页加购表单（`productId`/`quantity`）；匿名 `/cart`、`/orders` 303 → `/profile?next=…`，匿名 `POST /cart/items`、`POST /orders` 303 引导登录且订单表 0 行；`/profile` 登录表单含 `studentId`、`name`、登录按钮且无密码字段；移动端 UA 访问 `/`、`/products`、详情、`/profile`、`/cart`、`/orders` 均可操作；登录失败 400 重渲染且无 Cookie，成功 303 + `sid` HttpOnly/SameSite=Lax；已登录 `/profile` 脱敏；加购 → `/cart` 小计 3760 → `POST /orders` 303 `/orders`、SQLite `total_cents=3760`、库存 5→3 → `/orders` 展示订单号/待付款/支付表单 → 表单支付后变已付款；重启后原 Cookie 仍可打开 `/orders`、`/profile`，搜索仍过滤 SQLite；退出登录后旧 Cookie 访问 `/cart` 被引导登录 |
| **AC-12**（FR-16） | `node --test test/health-restart.test.mjs` | `test/health-restart.test.mjs`（269 / 2 / W2 P2.T1，W6 P2.T15 验收补全复核） | **健康检查**：真实服务 + 临时 `DB_PATH`：`/healthz` → 200 `{status:'ok',uptimeSeconds}`（`application/json`）；`/readyz` → 200 `{status:'ready',db:'ok',migrations>=1}`；`DB_PATH` 文件存在且非空；`node src/ops/healthcheck.mjs --base <url>` 退出码 0 且 `ok/healthy/ready=true`；关闭真实 SQLite 连接后 `/readyz` → `503 {status:'not_ready',db:'error'}`，`/healthz` 仍 200。**守护重启**：经 `src/ops/start.mjs` 启动守护进程（显式空闲 `PORT`）：`server.pid` 为子进程 PID、`server.started.port=PORT`；登录卖家/买家/管理员、发布并审核上架商品（`price:'12.50'`→1250）、加购数量 2；强杀子进程（`SIGKILL`/`taskkill /F`）→ 无人工干预自动拉起新 PID（`server.pid` 变化、`server.started` 新行、同端口 `/readyz` 200、旧 PID 已退出）；重启后旧买家 token `/api/auth/me` 200 且 `user.id` 一致、`GET /api/cart` 保留商品且 `subtotalCents=2500`/`totalCents=2500`、商品 `priceCents=1250`/`stock=4`/`on_sale`，DB `users/sessions/products/cart_items` 行数与重启前一致；发送停止信号 → 守护进程退出码 0、无信号终止、`server.pid` 删除、子进程退出、1.2s 后无新 `server.started` 且端口不再响应 |
| **AC-13**（NFR-07 / FR-01 / FR-06 / FR-16） | `node --test test/persistence.test.mjs` | `test/persistence.test.mjs`（294 / 1 / W2 P2.T1，W3 P2.T9 统一入口 / W5 复核） | 首次启动创建非空 `DB_PATH`、`schema_migrations` 版本行、15 张业务表齐全（非单 JSON blob）、WAL 模式；重复 `openDatabase` 迁移幂等（版本行数不变）；写入账号/会话/已审核商品/库存/未下单购物车项/订单/待支付单/支付回调成功幂等行/退款/审计；**停止并重启**（同一 `DB_PATH`）后：旧会话 token 仍可 `/api/auth/me` 并可 refresh、`GET /api/cart` 保留、订单状态/金额/`orderNo` 与 `payments.status='succeeded'` 保留、商品库存不回弹、重放同一 `callbackToken` → `duplicate:true` 且不新增幂等行/不重复入账、退款与审计保留、学号/手机号仍为 `v1:` 密文且 DB/`-wal` 无明文；独立 `DatabaseSync` 可读全部表数据 |
| **AC-14**（NFR-03 / NFR-05 / FR-04） | `node --test test/concurrency.test.mjs` | `test/concurrency.test.mjs`（175 / 2 / W2 P2.T14，W3 P2.T4 / W5 复核） | 库存 5 商品由 20 个并发 HTTP `POST /api/orders`（每单 1 件）同时下单 → 恰好 5×201 + 15×409 `ORDER_INSUFFICIENT_STOCK`（`details.shortages`），DB `stock=0`、成功订单 5、明细数量 5、支付单 5、无负库存、支付金额均为 1250；同一 `callbackToken` 10 并发签名回调 → 恰好 1 个 `applied` + 9 个 `duplicate`，幂等行 1、支付入账一次、`payment.succeeded` 审计 1 条；多商品订单含不足项 → 整单回滚（其他商品库存不变、无订单/支付残留）；取消订单 → 同事务回补库存；200 并发浏览 `/api/products` 全部 200；10 个 `worker_threads` 各自 `openDatabase` 独立连接并发下单（库存 3）→ 恰好 3 成功 + 7×409，库存 0（由 SQLite 事务与约束保证，非应用层全局锁） |
| **AC-15**（NFR-01） | `node --test test/search-performance.test.mjs` | `test/search-performance.test.mjs`（166 / 1 / W3 P2.T3） | 直接向 SQLite 写入 10,000 条 `on_sale` 商品（`products_fts` 行数与商品数一致，`MATCH` 命中 >1000）；6 类查询：FTS 关键词 newest、关键词+`price_asc` 翻页、分类+院系+价格区间+`price_asc` 翻页、分类+`price_desc`、无筛选 newest、1–2 字符关键词 LIKE，各 40 次真实 HTTP 采样 p95 < 300 ms，且 `total`/过滤/排序/分页正确；`EXPLAIN QUERY PLAN` 命中 `idx_products_status_published`、`idx_products_status_*` 复合索引与 `products_fts`，`products` 无全表扫描 |

### 5.2 附加回归证据（由 `npm test` / `node --test` 自动发现并必须通过）

| 附加证据 | 命令 | 证据文件（行数 / 用例数） | 必须断言的真实场景 |
| --- | --- | --- | --- |
| FR-07 退款试算与补偿告警 | `node --test test/refund-compensation.test.mjs` | `test/refund-compensation.test.mjs`（196 / 1 / W5 P2.T6） | 未发货退款 100%（1990/0）、已发货 90%（1791/199）且合计等于订单金额、订单 `cancelled`；`simulateFailure:true` → `202`、`refund.compensating` + `compensation.queued` + error 级 `refund.failed`/`refund.compensation.enqueued` 日志、订单保持 `after_sale`；进行中退款再申请 `409 REFUND_ALREADY_EXISTS`；越权 403 + 审计；重启后补偿保留、管理员重试成功、重复重试 409；部分唯一索引兜底 |
| 浏览器全流程与消息/通知 | `node --test test/web-pages.test.mjs` | `test/web-pages.test.mjs`（228 / 1 / W3 P2.T9） | 浏览器页面契约：登录表单、`keyword` 搜索表单、加购/下单/支付/消息/评价/审核全流程（真实服务 + 临时 SQLite + 重启），含 `GET /api/notifications` |

### 5.3 测试真实性规则（适用于全部证据文件）

- 仅使用 Node.js 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:worker_threads`、`node:crypto`、`node:fs`、`node:os`、`node:path`、`node:url` 等）；零 npm 依赖；无 stub/fake/mock、无内存数据库、无 `sampleProducts()` 硬编码样例数组。
- 测试统一位于 `test/`、以 `.test.mjs` 结尾、每个文件 ≤ 300 行（实测 166–299 行）；共享夹具 `test-support/harness.mjs` 位于 `test/` 之外。
- 每个用例自建 `os.tmpdir()` 临时目录作为 `DB_PATH`/`UPLOAD_DIR`，启动真实 `src/web/server.mjs` 进程（或 `src/security/server.mjs`/`src/ops/start.mjs`），用 `fetch`/`FormData`/原生表单提交交互，并以独立 `DatabaseSync` 连接或 `worker_threads` 多连接核对落库结果与构造边界数据；`finally` 停止进程并清理临时目录；不写仓库 `data/`，不依赖固定端口 3000 或执行顺序；不使用 `skip`/`todo`。

### 5.4 LEAD 验收记录（本地实跑，Node.js v24.21.0，win32，仓库根目录）

| 命令 | 结果 |
| --- | --- |
| AC-01…AC-15 共 15 条命令（`node --test test/{auth,catalog,search,cart-order,order-state,payment-idempotent,review-complaint,admin-audit,permission-403,money-integer,ui-smoke,health-restart,persistence,concurrency,search-performance}.test.mjs`） | **15/15 退出码 0**，逐条独立执行全部通过（0 失败/0 跳过/0 取消/0 todo） |
| `node --test`（`npm test` 自动发现全部 `test/*.test.mjs`，含 2 个附加证据文件） | **17 个测试文件 / 34 个用例全部通过**；TAP 汇总：`tests 34 / pass 34 / fail 0 / cancelled 0 / skipped 0 / todo 0`（约 3.4s） |
| 证据文件行数核对 | 17 个 `test/*.test.mjs` 均 ≤ 300 行（最长 `payment-idempotent.test.mjs` 299 行） |
| 文件范围核对 | 本波（P2.W6.LEAD）仅修改 `docs/blocks/w6-contract.md`；未引入 npm 依赖，未写入 `.env` 或任何密钥（测试密钥仅作为临时环境变量 `PAYMENT_WEBHOOK_SECRET` 的值） |

- 注：Windows PowerShell 若因执行策略禁止运行 `npm.ps1`，可执行等价的 `npm.cmd test` 或直接 `node --test`。
- 下游与验收方只需依赖本文件 §2–§4 与 §5.1 的命令：W6 对外只提交本契约与上述 15 条验收证据映射；其余需求（FR-07/FR-08/FR-10/FR-12/FR-14）的回归由 §5.2 与 W1–W5 契约覆盖，未在 W6 修改。
- 最终入口复验（2026-12-28，Node.js v24.21.0，win32，仓库根目录）：作为第 6 波唯一对外入口接收第 5 波交付（P2.W5.JOIN）后，逐条独立执行 AC-01…AC-15 共 15 条 `node --test` 命令，**15/15 退出码 0**（各命令通过用例数依次为 2/4/4/3/3/2/2/2/1/2/1/2/1/2/1，合计 32 个 AC 用例，0 失败/0 跳过/0 取消/0 todo）；`node --test`（及等价的 `npm.cmd test`）自动发现 **17 个测试文件 / 34 个用例全部通过**；契约所列错误码与 `src/shared/errors.mjs` 的 `ERROR_CODES` 逐项核对存在，15 张业务表与 `src/data/schema.mjs` 一致，全部证据文件 ≤ 300 行且无 `skip`/`todo`/`only`。本次仅更新本契约文档，未改动 `src/**`、`test/**`、`test-support/**`、`package.json`、`README.md` 与 W1–W5 契约，未引入 npm 依赖，未写入 `.env` 或任何密钥。

## 6. 兼容性与变更规则

- 共享基线：`src/shared/**`（冻结）、`src/shared/contracts.md`、`docs/blocks/w1–w5-contract.md` 与本文件 §2–§4 的路径、字段、错误码、金额/持久化语义、健康检查与守护行为对下游保持不变；W6 仅交付本契约并复验验收证据。
- 下游/验收方只依赖本文件 §2–§4 与 §5.1 的命令；`src/**` 内部函数命名与实现细节（已列出的模块集成导出除外）不属于对外契约。
- 如需变更本文件所列接口、错误码、数据不变量、验收命令或证据文件归属，须由 LEAD 先修订本文件并同步回归 W1–W5 全部证据与 `npm test`；任何 `skip`/`todo`/弱化断言均视为验收失败。
