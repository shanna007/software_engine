# 第 2 波区块契约（P2.W2 · 身份会话 / 权限审计 / 金额整数 / 持久化 / 健康重启 / 并发下单）

> 本文件是第 2 波区块（P2.W2）**唯一对外契约**。其他区块与下游只需阅读本文件、`docs/blocks/w1-contract.md` 与 `src/shared/contracts.md`，不需要了解本区块内部实现细节。

| 项 | 值 |
| --- | --- |
| 区块 | P2.W2（第 2 波） |
| 唯一对外入口 | P2.W2.LEAD |
| 区块内任务切片 | P2.T1、P2.T10、P2.T11、P2.T14 |
| 输入契约 | 第 1 波区块交付 P2.W1.JOIN：`docs/blocks/w1-contract.md`、`src/shared/contracts.md`、`src/shared/README.md`、`src/shared/*.mjs`（共享层基线 `b318af0` + W1 日志修订；W1 文档已按当前 HEAD `398ecae` 对齐，共享层导出与运行时行为未变） |
| 已批准需求 | FR-01、FR-04（下单事务部分）、FR-13、FR-14、FR-16、NFR-02、NFR-03、NFR-05、NFR-07 |
| 输出契约 | 本文件 `docs/blocks/w2-contract.md` |
| 验收标准 | AC-01、AC-09、AC-10、AC-12、AC-13、AC-14（见 §8） |
| 本切片文件范围 | 仅 `docs/blocks/w2-contract.md`（LEAD 不改实现/测试文件） |
| 最终仓库核对基线 | `398ecae`（当前分支 HEAD，P1.CKPT；在 `f22d800`/`a8e0b60` 之上纳入非 NFR-06 后继修复：`/readyz` 校验 15 张业务表、迁移幂等补齐审计索引/触发器、新增拒绝 `audit_logs` 复用的 `audit_logs_no_replace` 触发器）+ W1 文档修订（`docs/blocks/w1-contract.md`、`src/shared/README.md`）；Node.js v24.21.0；`node --test` 17 个文件 34 个用例全部通过；§8.1 六条命令全部通过（2026-12-28 核对） |

## 1. 范围与边界

**在范围内**：一个可运行的后端基座（真实 `node:sqlite` 持久化 + 真实 HTTP 服务 + 守护启动脚本），覆盖身份与会话（FR-01）、角色鉴权与 403 审计（FR-13）、审计只追加与按订单号检索（FR-14）、金额整数分（NFR-02）、SQLite 写事务并发不超卖与支付幂等（NFR-03/NFR-05/FR-04/FR-06 持久化面）、健康检查与异常重启恢复（FR-16）、核心状态持久化与幂等迁移（NFR-07）。

**非目标 / 边界**
- 不修改 `src/shared/**`（冻结）；不新增 npm 依赖；不新建密码体系（校园统一身份认证沙箱 = 学号 + 姓名 + 可选手机号）；不接第三方物流/付费支付。
- 不写密钥或 `.env`；默认沙箱密钥仅用于本地与自动化测试。
- 浏览器页面 `/`、`/products`（含 `keyword` 搜索表单）、`/products/:id`、`/cart`、`/orders`、`/profile`，以及投诉/评价/消息/运营看板/CSV 报表的完整页面与接口由后续区块（W3–W6）负责；本区块保证它们可挂在 §2 扩展点上且不破坏本文件契约。
- W1 约定的关键路径结构化日志（`order.created`、`payment.callback.*`、`refund.*`、`authz.forbidden` 等）的字段、级别与写出时机保持 `w1-contract.md §3–§6` 不变；本区块实现负责产生这些日志的真实路径。

## 2. 对外接口（唯一契约面）

外部只通过以下五类界面依赖本区块：

| 契约面 | 入口 | 说明 |
| --- | --- | --- |
| 进程 / 脚本 | `npm start` → `node src/web/server.mjs`；`node src/ops/start.mjs`（守护重启）；`npm test` → `node --test` | §3 |
| HTTP JSON API 与健康检查 | `http://$HOST:$PORT` | §5、§7 |
| SQLite 文件 | `DB_PATH` 指向的 SQLite（WAL） | §4；测试与后续区块可用独立 `DatabaseSync` 连接读写 |
| 模块集成导出 | `src/data/index.mjs`、`src/data/tx.mjs`、`src/auth/service.mjs`、`src/data/audit.mjs`、`src/ops/*` | 见下 |
| 路由扩展点 | `src/web/routes/*.mjs` | 见下 |

**模块集成导出（后续区块可依赖，签名固定）**
- `src/data/index.mjs`（聚合导出，亦见 `src/data/connection.mjs`、`src/data/migrate.mjs`）：`openDatabase(config)` → 已执行 PRAGMA（`journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`）与幂等迁移的 `DatabaseSync`；`getSchemaVersion(db)` → 已应用最高迁移版本整数（空库为 0）；`closeDatabase(db)`；`checkReady(db)` → 检查 `SELECT 1`、迁移版本 ≥1 且 15 张业务表齐全；`verifySchema(db)` → 校验迁移版本、15 张业务表及审计索引/触发器齐全，缺项抛 `DB_NOT_READY`。
- `src/data/tx.mjs`：`withWriteTransaction(db, fn, options?)` → 在 `BEGIN IMMEDIATE` 内执行 `fn(db)`，成功 `COMMIT` 并返回结果，抛错 `ROLLBACK` 后原样抛出；仅对 `SQLITE_BUSY` 有限退避重试，耗尽抛 `DB_BUSY`。
- `src/auth/service.mjs`：`login(db, config, { studentId, name, phone? }, meta?)` → `{ user, token, expiresAt }`；`authenticate(db, headers, config?)` → `{ user, session } | null`；`refreshSession(db, config, headers, meta?)`；`logoutSession(db, headers, meta?)`。`user` 一律为公开形状（`id, role, name, studentIdMasked, phoneMasked, creditScore, createdAt`）。
- `src/data/audit.mjs`（经 `src/data/index.mjs` 转出）：`writeAudit(db, entry)`（只 `INSERT`）；`listAuditLogs(db, { orderNo?, action?, limit? })` → 倒序数组（默认 50、最大 200）。
- `src/ops/*`：`healthRoutes`/`checkReadiness`（`health.mjs`）、`createSupervisor`/`runSupervisorCli`（`supervisor.mjs`）、`resolvePidFilePath`/`readPidFile`/`writePidFile`（`pid-file.mjs`）、`parseServerStartedLine`/`probeService`/`waitForReady`（`probe.mjs`）、`runHealthcheck`（`healthcheck.mjs`）。
- **路由扩展点**：`src/web/routes/<name>.mjs` 导出 `routes = [{ method, path, handler }]`（`path` 支持 `:param` 段）；`server.mjs` 启动时按文件名排序自动发现并注册全部路由模块；`handler(ctx)` 的 `ctx` 含 `{ req, res, url, method, pathname, params, query, body, rawBody, fields, files, user, session, token, db, config, logger, clientIp, requestId, orderNo, requiredPermission, forbiddenAudited }`。后续区块只新增自己的 `src/web/routes/<name>.mjs` 与领域模块，不修改 `server.mjs`。
- **兼容入口 `src/security/server.mjs`**：独立的权限/审计真实 HTTP 服务（自身 schema：`users, sessions, orders, audit_logs, schema_migrations`），提供 `/healthz`、`/readyz`、`/api/auth/login|me|logout`、`/api/admin/audit-logs`、`/api/orders/:id` 与 `/api/orders/:id/actions`；供 `test/permission-403.test.mjs`（AC-09）直接启动真实进程验证。主入口 `src/web/server.mjs` 在完整 15 表库上提供等价且更完整的能力。

## 3. 进程、启动与配置契约

| 项 | 契约 |
| --- | --- |
| 配置 | 一律 `loadConfig(process.env)`；尊重 `DB_PATH`、`PORT`、`HOST`、`UPLOAD_DIR`、`PAYMENT_WEBHOOK_SECRET`、`PII_ENCRYPTION_KEY`、`SESSION_TTL_MS`、`ADMIN_STUDENT_IDS`、`ADMIN_NAME`、`LOG_LEVEL`、`NODE_ENV`、`COMPLAINT_*`；`PORT=0` 由系统分配端口 |
| 启动顺序 | 解析配置 → 确保 `DB_PATH` 目录存在 → 打开 SQLite（`journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`）→ 幂等迁移 → 注册路由 → `listen(PORT, HOST)` → 输出就绪日志 |
| 就绪日志（stdout 单行 JSON） | `{"ts":"…","level":"info","event":"server.started","service":"web","host":"<HOST>","port":<实际端口整数>}`；`PORT=0` 时测试按该行 `port` 访问；`LOG_LEVEL=silent` 时不输出，需解析端口的测试不得设 `silent` |
| 单进程退出 | `node src/web/server.mjs` 收到可用的 SIGTERM/SIGINT 或 stdout 管道关闭后关闭 HTTP 与 DB 并以 0 退出，DB 已落盘 |
| 守护进程（FR-16） | `node src/ops/start.mjs` 运行为守护进程：以 `process.execPath` 子进程启动 `<repo>/src/web/server.mjs`（继承 env 与 stdio）；把子进程 PID 写入 `<dirname(DB_PATH)>/server.pid`（每次重启覆盖，退出时删除）。子进程在守护进程未主动停止时退出（任意非零码/信号，含强杀），守护进程无需人工干预自动重启（首次 200ms，指数退避 400/800/1600/2000ms 封顶；子进程稳定运行 ≥1s 后重置）；收到 SIGINT/SIGTERM/SIGBREAK（及 SIGHUP）后转发给子进程、最多等待 3s、清理 PID 文件并以 0 退出（不再重启） |
| 解析就绪端口 | 守护模式 `PORT=0` 时每次重启端口会变化；验证重启应使用显式空闲 `PORT`，或解析新 `server.started` 行与 `server.pid` |
| `package.json` | 根目录；`"type":"module"`、`"engines":{"node":">=24"}`、`"scripts":{"start":"node src/web/server.mjs","test":"node --test"}`；无 `dependencies`/`devDependencies` |
| `README.md` | 根目录；写明 `npm start`、`npm test`、环境变量（尤其 `DB_PATH`/`PORT`/`HOST`）、临时数据库、守护重启与测试方式 |
| 健康检查 | `GET /healthz` → `200 { status:'ok', uptimeSeconds }`（整数 ≥0，进程存活即 200，不查库）；`GET /readyz` → `SELECT 1` 成功、`schema_migrations` 最高版本 ≥1 且 15 张契约业务表齐全时 `200 { status:'ready', db:'ok', migrations }`；数据库不可用/未就绪/缺业务表 → `503 { status:'not_ready', db:'error' }`（缺表时可带 `migrations`、`missing`） |

## 4. 数据与持久化契约

- **唯一事实源**：`DB_PATH` 的 SQLite 文件，使用 Node.js 24 内置 `node:sqlite` 的 `DatabaseSync`。禁止用进程内 Map/数组、JSON 文件、localStorage 或硬编码 `sampleProducts()` 唯一承载任何业务状态；进程内缓存只能加速，不得替代 DB 校验。
- **迁移**：`schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`；每个版本在独立 `BEGIN IMMEDIATE … COMMIT` 事务内执行并记录；版本 1 建立 `src/shared/contracts.md §3` 的 15 张业务表 + 索引 + 约束 + 触发器 + FTS5；重复启动幂等（不报错、不重复插行、不丢数据）；多个进程同时启动迁移（`SQLITE_BUSY` 有限重试）不得互相破坏。
- **15 张业务表名固定为 `TABLES`**：`users, sessions, products, product_images, cart_items, orders, order_items, payments, payment_callbacks, refunds, refund_compensations, order_messages, reviews, complaints, audit_logs`（FTS5 虚表/影子表不计入）。列、CHECK、UNIQUE、外键、索引按 `contracts.md §3`；不得把多表状态合并成单个 JSON blob 表。
- **关键约束（DB 层与业务层同时生效）**：`users.student_id_hash UNIQUE`；`sessions.token_hash UNIQUE`；`orders.order_no UNIQUE`；`payments.order_id UNIQUE`、`payments.callback_token UNIQUE`；`payment_callbacks.callback_token PRIMARY KEY`；`cart_items PRIMARY KEY(user_id, product_id)`；`reviews UNIQUE(order_id, reviewer_id)`；库存/金额/评分/枚举 CHECK；`products.stock >= 0`、`orders.total_cents = items_total_cents`、`order_items.subtotal_cents = unit_price_cents * quantity`。
- **审计只追加**：`audit_logs` 上 `BEFORE UPDATE`、`BEFORE DELETE` 与 `audit_logs_no_replace`（`BEFORE INSERT`，当 `NEW.id` 已存在时 `RAISE(ABORT, …)`，拒绝 `INSERT OR REPLACE` 复用既有 id）触发器保护；业务代码不得更新/删除审计行；索引 `(order_no, created_at)`、`(action, created_at)`、`(object_type, object_id)` 必须存在，`?orderNo=` 精确检索走 `(order_no, created_at)`；启动迁移在版本 1 已被占用但审计索引/触发器缺失时以幂等 DDL 补齐（不新增迁移行）。
- **敏感字段（NFR-04）**：`users` 不存学号/手机号明文；`student_id_enc`/`phone_enc` 为带版本前缀（`v1:`）的 AES-256-GCM 密文（密钥由 `PII_ENCRYPTION_KEY` 派生、随机 IV）；`student_id_hash` 为基于 `PII_ENCRYPTION_KEY` 的确定性 HMAC-SHA256 十六进制，用于登录查找与唯一绑定；另存 `student_id_masked`（`maskStudentId`）与手机号哈希/掩码。DB 文件及其 `-wal` 中不得出现原始学号/手机号字节。
- **会话持久化（FR-01）**：`sessions` 只存 `sha256(token)`（`hashSessionToken`）及 `user_id, created_at, expires_at, last_seen_at, revoked_at, rotated_to, user_agent`；每次鉴权查 DB 并用 `isSessionActive` 判定；重启与多连接下同一 token 的校验、刷新、撤销结果一致。
- **数据库并发**：WAL 模式；测试与工具可用多个独立 `DatabaseSync` 连接直接检查/写入；写事务遇 `SQLITE_BUSY` 仅有限退避重试，耗尽返回 `DB_BUSY`（503）；不得用进程级全局锁/互斥量冒充数据库事务。

## 5. HTTP 接口契约（W2 保证可用的最小面）

约定：JSON 请求/响应为 `application/json; charset=utf-8`；Cookie `sid` 与 `Authorization: Bearer <token>` 等价（`extractSessionToken`）；成功创建返回 201（特别注明除外）；完整对象字段与 `contracts.md §5` 一致。错误响应统一 `{ code, message, details?, error: { code, message, details? } }`（`toHttpError`）。

| 方法与路径 | 鉴权 | 输入 | 成功输出与关键语义 |
| --- | --- | --- | --- |
| `POST /api/auth/login` | 无 | `{ studentId, name, phone? }` | `200 { user, token, expiresAt }` + `Set-Cookie: sid=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=…`；首次即注册（写 `users`，学号/手机号加密）；学号在 `ADMIN_STUDENT_IDS` → `role=admin`、姓名取 `ADMIN_NAME`；已存在且姓名一致 → 复用账号并新建会话；姓名不一致 → `409 AUTH_STUDENT_ALREADY_BOUND`；写 `auth.login` 审计与日志；响应只含公开 user 字段 |
| `POST /api/auth/refresh` | 需登录 | 无 | `200 { user, token, expiresAt }` + 新 Cookie；旧会话行 `revoked_at=now, rotated_to=<新 session id>`，新建会话行；旧 token 立即失效；任何有效会话均可刷新（`SESSION_TTL_MS` 可配置，供过期用例）；无效/缺失/已撤销/已过期 → 401（§7） |
| `POST /api/auth/logout` | 需登录 | 无 | `200 { ok:true }` + 清 Cookie；当前会话 `revoked_at=now`；写 `auth.logout` 审计；旧 token 再用 → 401 |
| `GET /api/auth/me` | 需登录 | 无 | `200 { user }`（`id, role, name, studentIdMasked, phoneMasked, creditScore, createdAt`，绝无原样学号/手机号/密文/token） |
| `POST /api/products` | 学生/管理员 | JSON 或 multipart：`title, description, condition, price`（元字符串，≤2 位小数）或 `priceCents`（整数分）, `campus, category?, department?, stock?, fulfillment?` | `201 { product }`；`priceCents` 为整数分，`status='pending_review'`，`fulfillment` 仅 `campus_pickup`；非法金额 → 400 `MONEY_*` |
| `GET /api/products`、`GET /api/products/:id` | 无（公开） | `keyword, category, department, minPrice, maxPrice, sort, page, pageSize`（解析用 `parseProductSearchQuery`） | `200 { items, page, pageSize, total, totalPages, sort }` / `200 { product }`；仅 `on_sale` 公开；`priceCents` 为整数分 |
| `GET /api/me/products` | 需登录 | 无 | `200 { products }`（本人全部状态） |
| `POST /api/cart/items`、`GET /api/cart`、`DELETE /api/cart/items/:productId`、`DELETE /api/cart` | 需登录 | `{ productId, quantity? }` | 写 `cart_items`（绝对数量 upsert，持久化）；`GET` → `{ items:[{ productId, title, priceCents, quantity, stock, subtotalCents, sellerId, sellerName, campus, imageUrl, available }], totalCents, count }`；未上架/库存不足/非法数量 → 4xx（§7） |
| `POST /api/orders` | 需登录 | `{ items?: [{ productId, quantity }], fulfillment? }`（省略 `items` 用购物车） | `201 { orders, orderIds, order, totalCents }`；单个 `BEGIN IMMEDIATE` 事务：按 DB 当前 `price_cents` 计价、按卖家拆单、逐商品条件扣减 `UPDATE products SET stock = stock - ? WHERE id = ? AND status='on_sale' AND stock >= ?`；任一不足 → 整单回滚 `409 ORDER_INSUFFICIENT_STOCK`（`details.shortages=[{ productId, requested, available }]`），无任何订单/明细/支付/购物车变化；成功写 `orders/order_items/payments(pending, callback_token)`、清空已下单购物车项、写 `order.created` 审计与日志（每单一条）；非 `campus_pickup` → 400 `ORDER_FULFILLMENT_UNSUPPORTED` |
| `GET /api/orders?role=buyer\|seller`、`GET /api/orders/:idOrOrderNo` | 需登录 | — | `200 { orders }` / `200 { order }`；仅买家/卖家（详情可 `allowAdmin`）；订单含 `items[]`（`unitPriceCents, subtotalCents` 整数）、`totalCents`、`status`、时间戳、`actions[]` |
| `POST /api/orders/:id/actions` | 需登录 | `{ action, reason? }`，action ∈ `cancel/start_delivery/confirm_receipt/open_after_sale/close_after_sale` | `200 { order }`；按 `assertAction` + `ORDER_ACTION_ACTORS` + `assertOrderParticipant`；`cancel` 同事务回补库存；`pay_success`/`refund_closed` 经 HTTP → 403+审计；非法迁移 → 409 `ORDER_INVALID_TRANSITION` |
| `POST /api/orders/:id/pay` | 买家 | 无 | `200 { order, payment }`；仅 `pending_payment`（否则 409 `ORDER_NOT_PAYABLE`）；`buildSandboxCallback` 生成签名回调并走与 webhook 相同处理函数 |
| `POST /api/payments/callback` | 无（验签） | 原始体 `{ callbackToken, orderNo, amountCents, providerTransactionId, status, paidAt? }` + `x-payment-signature: sha256=<hex>`（可带 `x-payment-token`） | 首次成功 `200 { result:'applied', duplicate:false, orderNo, status:'paid', order }`；重复 `200 { result:'duplicate', duplicate:true, orderNo }`；`failed` 首次 `200 { result:'applied', status:'failed', … }` 订单不变；验签失败 `401 PAYMENT_INVALID_SIGNATURE` 无副作用；金额不符 `409 PAYMENT_AMOUNT_MISMATCH` 并落 `rejected` 幂等行；并发同 token 仅一个 `applied` |
| `POST /api/orders/:id/refunds` | 买家 | `{ reason?, simulateFailure? }` | 成功 `200 { refund, order }`（未发货 100%、已发货 90%，`quoteRefund`）；`simulateFailure:true` → `202 { refund, compensation:{ id, status:'queued' } }` 且订单保持 `after_sale`；失败路径写补偿队列与 error 日志 |
| `GET /api/admin/audit-logs?orderNo=&action=&limit=` | admin | — | `200 { logs }` 倒序，`limit` 默认 50、最大 200；`orderNo` 精确匹配走索引；每条含 `actorId, actorRole, action, objectType, objectId, orderNo, beforeState, afterState, reason, ip, createdAt` |
| `GET /api/admin/compensations`、`POST /api/admin/compensations/:id/retry` | admin | — | `200 { compensations }` / `200 { compensation, refund, order }`；非 `queued` → 409 `COMPENSATION_NOT_RETRYABLE` |
| `POST /api/admin/products/:id/approve`（及 reject/delist） | admin | `{ reason? }` | `200 { product }`；approve：`pending_review → on_sale` 且 `published_at=now`；reject/delist 缺 `reason` → 400 `ADMIN_REASON_REQUIRED`；写 `product.*` 审计 |
| 未列出的 `/api/admin/*`（任何方法） | admin 守卫 | — | 未登录 → 401 `AUTH_SESSION_REQUIRED`；已登录学生 → **403 `FORBIDDEN` + 审计**（`src/web/app.mjs` 先过守卫再判 404）；admin → 404 `NOT_FOUND` |
| 健康检查 | 无 | — | `GET /healthz`、`GET /readyz` 见 §3 |

## 6. 金额、事务与并发不变量（NFR-02/03/05、FR-04）

- **金额一律整数分**：DB 中 `*_cents` 列声明为 `INTEGER` 且写入值 `typeof = 'integer'`；API 中 `*Cents` 为 `Number.isSafeInteger`；所有运算经 `src/shared/money.mjs`（`parseYuanToCents/centsToYuan/addCents/subCents/mulCents/applyRateBps/quoteRefund`）；禁止浮点乘除参与金额；入参 `price` 以十进制字符串解析（`"19.90"→1990`；`"19.999"`/`"-1"`/`"1e3"`/`"1,000"`/NaN → 400 `MONEY_INVALID_AMOUNT`，超上限 → `MONEY_OVERFLOW`）。
- **写事务范围**：下单、取消回补、支付回调入账、退款、补偿入队/重试一律 `BEGIN IMMEDIATE` 单事务；条件更新与主键/唯一约束是防超卖、防重复入账的最终依据。
- **并发不变量**：库存 `S` 的商品并发 `N>S` 个单件下单 → 恰好 `S` 个 201、其余 409 `ORDER_INSUFFICIENT_STOCK`，`products.stock=0`，成功订单的 `order_items` 数量和 = `S`，订单数 = 支付单数 = `S`；多商品订单任一不足则整单 0 残留且其他商品库存不变；同一 `callbackToken` 并发 `N` 次回调 → 恰好 1 个 `applied`、其余 `duplicate`，`payment_callbacks` 仅 1 行，`payments` 仅 1 次入账，订单只从 `pending_payment` 迁移到 `paid` 一次。

## 7. 错误码与 403 审计契约

错误码唯一来源 `ERROR_CODES`，HTTP 状态以 `ERROR_CATALOG` 为准。本区块重点映射：

| 错误码 | HTTP | 触发与副作用 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 登录/商品/购物车/订单/退款入参非法（学号不匹配 `^[A-Za-z0-9_-]{3,32}$`、姓名 1–50 字符等）；无写入 |
| `AUTH_SESSION_REQUIRED` | 401 | 受保护接口未带或带空 token；`details.loginUrl='/profile'`；不写审计 |
| `AUTH_SESSION_INVALID` / `AUTH_SESSION_EXPIRED` / `AUTH_SESSION_REVOKED` | 401 | token 不存在 / 已过期 / 已撤销（含刷新后的旧 token、登出后的 token）；`details.loginUrl='/profile'` |
| `AUTH_IDENTITY_INVALID` | 401 | 校园统一身份认证沙箱校验未通过；不建号 |
| `AUTH_STUDENT_ALREADY_BOUND` | 409 | 同一学号已绑定不同姓名账号；不新建用户、不建会话 |
| `FORBIDDEN` | 403 | 学生访问 `/api/admin/*`、非订单参与者查看/操作订单及订单内资源、HTTP 调用 `pay_success`/`refund_closed`、资源归属校验失败；`details.audit=true`；**每个 403 响应恰好追加 1 条审计行**（见下） |
| `NOT_FOUND` / `ORDER_NOT_FOUND` / `PRODUCT_NOT_FOUND` / `PAYMENT_NOT_FOUND` / `REFUND_NOT_FOUND` / `COMPENSATION_NOT_FOUND` | 404 | 资源不存在或不可见；无写入；非参与者访问已存在订单返回 403 而非 404 |
| `ORDER_INSUFFICIENT_STOCK` | 409 | 并发/库存不足；整单回滚；`details.shortages=[{ productId, requested, available }]` |
| `ORDER_INVALID_TRANSITION` / `ORDER_NOT_PAYABLE` / `ORDER_ALREADY_PAID` | 409 | 非法订单迁移 / 非待付款支付；无写入 |
| `PAYMENT_INVALID_SIGNATURE` | 401 | 回调验签失败；不解析业务、不消耗令牌、无写入 |
| `PAYMENT_TOKEN_MISSING` / `PAYMENT_CALLBACK_INVALID` | 400 | 回调缺令牌/报文非法；无写入 |
| `PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_ORDER_MISMATCH` | 409 | 回调金额或订单不匹配；金额不符落 `payment_callbacks(result='rejected')` 并输出 `payment.callback.rejected(warn)`；订单不变 |
| `REFUND_NOT_ALLOWED` / `REFUND_AMOUNT_INVALID` / `REFUND_ALREADY_EXISTS` | 409/400/409 | 退款资格/金额/进行中退款冲突；无写入 |
| `COMPENSATION_NOT_RETRYABLE` | 409 | 非 `queued` 补偿重试；无写入 |
| `ADMIN_REASON_REQUIRED` | 400 | reject/delist 缺 `reason` |
| `MONEY_INVALID_AMOUNT` / `MONEY_OVERFLOW` | 400 | 金额非整数分/格式非法/溢出 |
| `PAYLOAD_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` | 413 / 415 | 请求体超限 / 媒体类型不支持 |
| `DB_BUSY` / `DB_NOT_READY` | 503 | 写事务重试耗尽 / 数据库未就绪；回滚、无结果事件 |
| `INTERNAL_ERROR` | 500 | 未预期异常；响应与日志脱敏，不泄露敏感值或堆栈原文 |

**403 审计规则（FR-13/FR-14）**：任何 403 响应在发送前向 `audit_logs` 追加恰好一条：`action='authz.forbidden'`、`actor_id`=当前用户 id（未登录为 NULL）、`actor_role`、`object_type='endpoint'`、`object_id='<METHOD> <pathname>'`（如 `GET /api/admin/audit-logs`）、`order_no`=涉及订单时填订单号否则 NULL、`after_state`=JSON 文本且含 `requiredPermission`（与 `assertPermission/assertAdmin` 抛出的 `details.permission` 一致）、`reason`、`ip`、`created_at`=ISO UTC；同时输出 `authz.forbidden` 结构化日志（含 `actorId, role, method, path, requiredPermission`）。除该审计行外，403 请求不得产生任何业务状态变更。审计必须记录操作人、对象、前后状态与时间；业务审计（登录/登出/审核/下单/取消/支付/退款）写 `before_state`/`after_state`（无则 NULL）并在可关联时填 `order_no`。

## 8. 切片职责与验收归属

每个切片只写自己名下的文件；跨切片共享文件以“主责”为准，协作切片不直接改写他人文件（需变更时回报 LEAD 裁决）。`src/shared/**` 与 `docs/blocks/w1-contract.md` 只读。下表列出最终仓库中的实际落点。

| 切片 | 职责 | 主责文件（最终仓库） | 主责验收 |
| --- | --- | --- | --- |
| **P2.T1** 持久化与启动基座 | DB 打开/PRAGMA/幂等迁移（15 表+索引+触发器+FTS5）、事务助手、PII 加密、`server.mjs` 装配与路由自动发现、`/healthz` `/readyz`、守护重启、`package.json`、`README.md` | `src/data/**`（`schema*.mjs`、`connection.mjs`、`migrate.mjs`、`tx.mjs`、`crypto.mjs` 等）、`src/ops/**`（`start.mjs`、`supervisor.mjs`、`health.mjs`、`pid-file.mjs`、`probe.mjs`、`healthcheck.mjs`）、`src/web/server.mjs`、`src/web/routes/health.mjs`、`package.json`、`README.md`、`test/health-restart.test.mjs`、`test/persistence.test.mjs` | AC-12、AC-13 |
| **P2.T10** 身份、会话与访问控制 | 校园统一身份认证沙箱登录/唯一绑定、会话签发/校验/刷新/撤销（SQLite）、Cookie/Bearer、权限守卫、`authz.forbidden` 403 审计与日志、`audit-logs` 查询、审核审计 | `src/auth/**`、`src/security/**`（独立兼容服务，AC-09 证据入口）、`src/data/audit.mjs`、`src/web/routes/auth.mjs`、`src/admin/audit.mjs`、`test/auth.test.mjs`、`test/permission-403.test.mjs` | AC-01、AC-09 |
| **P2.T11** 商品、购物车、订单与金额整数 | 商品发布/审核状态/`priceCents`、购物车持久化、按卖家拆单的事务下单与库存条件扣减、订单查询与状态动作/取消回补、退款试算与补偿、金额整数贯穿 DB 与 API | `src/data/products.mjs`、`src/data/search.mjs`、`src/data/cart.mjs`、`src/data/checkout.mjs`、`src/data/orders.mjs`、`src/data/refunds.mjs`、`src/web/routes/products.mjs`、`src/web/routes/cart.mjs`、`src/web/routes/orders.mjs`、`src/web/routes/refunds.mjs`、`src/web/routes/admin.mjs`、`src/web/order-service.mjs`、`src/web/products-service.mjs`、`src/catalog/**`、`src/search/**`、`src/cart/**`、`src/order/**`、`test/money-integer.test.mjs` | AC-10 |
| **P2.T14** 支付回调幂等与并发 | 支付回调验签/归一化/`BEGIN IMMEDIATE` 幂等入账、沙箱 `/api/orders/:id/pay`、失败回调与拒绝行、并发下单/并发回调一致性、并发测试夹具 | `src/data/payments.mjs`、`src/payment/**`、`src/web/routes/payments.mjs`、`test/concurrency.test.mjs`、`test/payment-idempotent.test.mjs` | AC-14 |

### 8.1 验收命令与证据要求（从仓库根目录运行；命令必须原样通过）

| 验收 | 命令 | 证据测试文件 | 必须断言的真实场景（真实服务进程 + 临时 `DB_PATH`） |
| --- | --- | --- | --- |
| AC-01（FR-01，P2.T10） | `node --test test/auth.test.mjs` | `test/auth.test.mjs`（2 用例） | 学号+姓名登录首次注册 → 200、`Set-Cookie sid`（HttpOnly/SameSite=Lax）、返回 token 与公开 user（无原样学号/手机号）；`users` 行学号/手机号密文以 `v1:` 开头且 DB 文件/`-wal` 无明文字节；同学号同名复登录复用同一 `user.id`；同学号异名 → 409 `AUTH_STUDENT_ALREADY_BOUND` 且用户数不变；`sessions` 只存 token 哈希不存明文；Bearer 与 Cookie 均可访问 `/api/auth/me`；refresh 返回新 token、旧 token 立即 401、旧行 `revoked_at`+`rotated_to`；logout 后旧 token 401；**重启服务后**原 token 仍可 `/api/auth/me`、可 refresh、可 logout；`ADMIN_STUDENT_IDS` 学号登录得 `role=admin`；非法输入 400、未登录 401 且 `details.loginUrl='/profile'`；`SESSION_TTL_MS` 过期 → `AUTH_SESSION_EXPIRED` 且不可刷新 |
| AC-09（FR-13，P2.T10） | `node --test test/permission-403.test.mjs` | `test/permission-403.test.mjs`（1 用例，启动真实 `src/security/server.mjs` + 临时 SQLite） | 学生登录后访问 `/api/admin/audit-logs`、`/api/admin/dashboard`、`POST /api/admin/products/:id/approve` 等 → 403 `FORBIDDEN`、`details.audit=true`、响应不含敏感字段；每次 403 在 `audit_logs` 新增恰好 1 行：`action='authz.forbidden'`、`actor_id/actor_role`、`object_type='endpoint'`、`object_id='<METHOD> <path>'`、`after_state` 含 `requiredPermission`、`created_at` ISO；同时有 `authz.forbidden` 结构化日志；未登录访问 `/api/admin/*` → 401 不写 403 审计；非参与者学生 `GET /api/orders/:id` 或对他人订单 `actions` → 403 + 审计且可按 `order_no` 检索；admin 可 `GET /api/admin/audit-logs`（200 倒序、`limit` 默认 50/最大 200、`?orderNo=` 精确命中）；用独立 `DatabaseSync` 直接 `UPDATE`/`DELETE audit_logs` 均被触发器拒绝且行不变；学生 403 请求不产生业务写入 |
| AC-10（NFR-02，P2.T11） | `node --test test/money-integer.test.mjs` | `test/money-integer.test.mjs`（2 用例） | 真实服务发布商品 `price:'19.90'` → 201 `priceCents=1990`；`PRAGMA table_info` 确认所有 `*_cents` 列为 `INTEGER`、`typeof(price_cents)='integer'`；非法价 `'19.999'`/`'-1'`/`'abc'`/`'1e3'` → 400 `MONEY_INVALID_AMOUNT` 且无新行；admin 审核通过后下单数量 3 → `totalCents=5970`、`itemsTotalCents=5970`，DB `orders.total_cents/order_items.subtotal_cents/unit_price_cents/payments.amount_cents` 均为 integer 且 `subtotal = unit_price * quantity`、`total = items_total`；API 所有 `*Cents` 为整数；支付成功与回调 `amountCents=5970`；未发货退款 `refund.amountCents=5970`；已发货（`start_delivery` 后）退款 `amountCents=5373`、`feeCents=597`；纯函数补充：`addCents(parseYuanToCents('0.10'), parseYuanToCents('0.20'))===30`、浮点误差数值 `0.1+0.2` 与超过 2 位小数被拒绝、`addCents/mulCents/applyRateBps/quoteRefund` 拒绝浮点分与负数 |
| AC-12（FR-16，P2.T1） | `node --test test/health-restart.test.mjs` | `test/health-restart.test.mjs`（2 用例） | 临时 `DB_PATH` 启动真实服务（`src/ops/start.mjs` 守护模式用显式空闲 `PORT`，及直启 `server.mjs`）：`/healthz` → 200 `{status:'ok',uptimeSeconds}`；`/readyz` → 200 `{status:'ready',db:'ok',migrations>=1}`；登录并写入业务数据；强杀守护子进程（PID 来自 `<dbDir>/server.pid`）→ 无人工干预下守护进程自动拉起新 PID（`server.pid` 变化、`/readyz` 重新 200、`server.started` 新行）→ 原会话 token 仍有效且业务数据可读；`DB_PATH` 文件真实存在且非空；数据库不可用时 `/readyz` 返回 503 `{status:'not_ready',db:'error'}`；收到停止信号后守护进程不再重启并以 0 退出 |
| AC-13（NFR-07/FR-01/FR-06/FR-16，P2.T1） | `node --test test/persistence.test.mjs` | `test/persistence.test.mjs`（1 用例） | 首次启动即创建 `DB_PATH` 文件并迁移：`schema_migrations` 有版本行，15 张业务表全部存在且非单 JSON blob，重复启动/再次 `openDatabase` 不报错且迁移行数不变；写入买家/卖家账号、会话、已审核商品、库存、未下单购物车项、订单、待支付单、支付回调成功幂等行与审计；停止并重启（同一 `DB_PATH`）后：旧会话 token 仍可 `/api/auth/me` 并可刷新，`GET /api/cart` 保留未下单购物车项，订单状态/金额/`orderNo` 与 `payments.status='succeeded'` 保留，商品库存不回弹，重放同一 `callbackToken` 返回 `duplicate:true` 且不产生第二条幂等记录/不重复入账，退款与审计记录保留；用户学号仍加密；独立 `DatabaseSync` 连接可读到全部表数据 |
| AC-14（NFR-03/NFR-05/FR-04，P2.T14） | `node --test test/concurrency.test.mjs` | `test/concurrency.test.mjs`（2 用例） | 真实服务 + 临时 `DB_PATH`：库存 5 的商品由 20 个并发 HTTP `POST /api/orders`（每单 1 件）同时下单 → 恰好 5 个 201、15 个 409 `ORDER_INSUFFICIENT_STOCK`（`details.shortages`）；DB `products.stock=0`、成功订单数=5、`order_items` 数量和=5、`payments` 数=5、无负库存；多商品订单含一件库存不足 → 整单回滚（无订单/明细/支付残留、另一商品库存不变）；对同一 `callbackToken` 并发 10 次签名回调 → 恰好 1 个 `{result:'applied',duplicate:false}`、9 个 `{result:'duplicate',duplicate:true}`，`payment_callbacks` 1 行、`payments` 1 次入账、订单只 `paid` 一次、审计无重复入账；取消订单后库存回补；200 并发浏览 `/api/products` 全部 200；`worker_threads` 多独立 SQLite 连接（各自 `openDatabase`）对库存 3 并发下单恰好 3 成功；用独立 `DatabaseSync` 连接核对不变量，不得用应用层全局锁模拟 |

### 8.2 测试真实性规则（适用于全部证据文件）

- 只使用 Node.js 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:fs`、`node:os`、`node:path`、`node:crypto`、`node:worker_threads` 等）；不引入 npm 包。
- 测试统一放 `test/` 且以 `.test.mjs` 结尾，每个文件 ≤ 300 行；`package.json` 的 `test` 为 `node --test`（自动发现测试文件）。共享夹具位于 `test-support/harness.mjs`（不在 `test/` 下，不被当作测试执行）。
- 必须 `spawn(process.execPath, [...], { env: { ...process.env, DB_PATH: <os.tmpdir() 下临时路径>, PORT: '0' 或显式空闲端口, HOST: '127.0.0.1', LOG_LEVEL: 'info' } })` 启动真实进程并用 `fetch` 交互；禁止 stub/mock 领域模块、禁止内存数据库、禁止 `sampleProducts()` 充当数据源、禁止只测纯函数代替服务验证（纯函数断言仅作补充）。
- 每个测试自建临时 `DB_PATH`（`fs.mkdtempSync(path.join(os.tmpdir(), ...))`），禁止写仓库 `data/`；结束时在 `finally` 中关闭子进程（Windows 可用 `taskkill /PID <pid> /T /F` 或 `child.kill()`）并清理临时目录；不得依赖固定端口 3000 或执行顺序。
- 不得删除、跳过（`skip`/`todo`）、改写为恒真或弱化断言来掩盖真实失败；发现实现缺陷应修复实现而不是放宽测试。

## 9. 兼容性、变更规则与 LEAD 验收

- 共享契约基线：`src/shared/**` 冻结（`b318af0` + W1 修订）；本区块不修改共享层。W1 的日志格式/事件/错误码映射（`w1-contract.md §3–§7`）对本区块实现具有约束力。
- 下游区块只依赖 §2–§7；各领域模块的内部函数命名不属于对外契约（§2 列出的集成导出除外）。W3–W6 在 `src/web/routes/*.mjs` 与 `src/data/**` 之上扩展页面与领域能力时，不改变本文件 §4–§7 的表结构、错误码、审计与事务语义；`src/security/server.mjs` 保留以兼容 AC-09 证据测试。
- 需要新增对外接口、修改错误码/审计字段/表结构或扩展 §2 导出时，必须先由 LEAD 修订本文件；切片内部实现细节变更不需要。
- LEAD 在全部切片完成后逐条执行 §8.1 的 6 条命令并确认全绿，再提交本区块；任何一条失败即视为区块未完成。LEAD 的交付文件仅为本文件 `docs/blocks/w2-contract.md`，切片交付各自名下的实现与测试文件。
- 核对记录（2026-12-28，Node.js v24.21.0，HEAD `398ecae` + W1 文档修订）：六条命令 `node --test test/auth.test.mjs` 2/2、`node --test test/permission-403.test.mjs` 1/1、`node --test test/money-integer.test.mjs` 2/2、`node --test test/health-restart.test.mjs` 2/2、`node --test test/persistence.test.mjs` 1/1、`node --test test/concurrency.test.mjs` 2/2 全部通过；全量 `node --test`（即 `npm test` 脚本）17 个文件 34 个用例全部通过，0 失败、0 跳过；17 个测试文件均 ≤ 300 行且无 `skip/todo/only`；证据测试均启动真实服务/守护进程、使用临时 `DB_PATH` 与独立 `DatabaseSync` 连接，无 stub/mock/内存数据库。
