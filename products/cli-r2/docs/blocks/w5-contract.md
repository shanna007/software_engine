# 第 5 波区块契约（P2.W5 · 统一入口）

> 版本 `w5/1.0` · 状态：已交付，供 P3.GATE 与下游消费。
> 输入契约：第 4 波区块交付 `P2.W4.JOIN`（`docs/blocks/w4-contract.md` w4/1.0，及其锁定的 W2/W3 页面、API、共享契约 `src/shared/**`、`src/services/**`、`src/web/**` 与既有验收证据）。
> 本区块对**外**只提交本文档；其他区块与下游无需了解 W5 内部切片划分，只按本文第 2–4 节调用既有页面/API、运行第 5 节验收命令即可。本文档文件范围：`docs/blocks/w5-contract.md`。

## 1. 区块边界与切片（内部组织，对外透明）

| 项 | 内容 |
|---|---|
| 区块 | `P2.W5`，唯一对外入口 `P2.W5.LEAD` |
| 输入 | `P2.W4.JOIN`：`docs/blocks/w4-contract.md`（w4/1.0）；W2 已交付的订单/支付/退款服务与路由（`src/services/payment-service.mjs`、`src/services/order-service.mjs`、`src/services/refund-service.mjs`、`src/web/routes-orders.mjs`）、共享迁移与工具（`src/shared/schema/**`、`migrate.mjs`、`bootstrap.mjs`、`transaction.mjs`、`payment.mjs`、`refunds.mjs`）及 W2/W3/W4 既有测试证据 |
| 输出 | 面向 AC-06 / AC-13 / AC-14 的可独立执行 `node --test` 验收证据（3 个证据文件复核锁定）+ 本契约文档 |
| 接口承诺 | **零新增/零破坏**：W5 不新增也不修改任何 HTTP 路由、共享契约、数据库迁移或页面模板；对外页面、JSON API、错误码、数据形状与 `w2-contract.md` §3–§5、`w3-contract.md` §2–§4、`w4-contract.md` §2–§4 完全一致（`schemaVersion=3`，迁移 001–003 不变） |
| 下游关系 | P3.GATE 以第 5 节验收命令 + 宿主门禁逐条复核；下游只依赖既有页面/API 与本契约验收归属 |
| 禁止 | 进程内 Map/数组或硬编码样例冒充持久化；stub/fake/mock 测试；npm 依赖；密钥/`.env`；跨出工作目录读写；删除/跳过/改写为恒真测试 |

**本区块 1 个任务切片**

| 切片 | 需求 | 职责 | 对外可验证结果 | 证据文件 |
|---|---|---|---|---|
| `P2.T6` 支付幂等、跨重启持久化与并发一致性复核 | FR-06 / FR-07 / NFR-03 / NFR-07 | 复核并锁定：① 支付回调对原始请求字节验签，按 `(provider, callback_token)` 在 SQLite 写事务内幂等去重、持久化首响应，重启后重复回调仍 `duplicate:true` 且不重复入账/发货；② 账号、会话、商品、库存、购物车、订单、支付幂等、消息、评价、投诉、退款、审计全部落 SQLite，启动幂等迁移 + 空库 4 件种子，异常终止重启后完整恢复；③ 下单、取消、支付回调、退款在 `BEGIN IMMEDIATE` 写事务内完成，独立连接/多服务进程并发下单不超卖、并发回调只入账一次；④ 退款按订单金额与已发货状态计算可退金额，退款失败进入补偿队列并写告警 | `POST /api/payments/callback`、`POST /api/orders`、`POST /api/orders/:idOrOrderNo/actions`、`POST /api/orders/:idOrOrderNo/refund`、`GET /readyz`、`GET /api/auth/me`、`GET /api/orders`；SQLite 文件 `orders/payments/payment_callbacks/refund_compensation_queue/alerts` | `test/payment-idempotent.test.mjs`、`test/persistence.test.mjs`、`test/concurrency.test.mjs` |

## 2. 对外接口（与 `w2/w3/w4-contract.md` 一致，按 W5 验收视角摘要）

### 2.1 进程与交付包
- `package.json`：`scripts.start="node src/web/server.mjs"`、`scripts.test="node --test --test-force-exit --test-timeout=30000"`、`engines.node=">=24"`、`type="module"`；无 dependencies。
- `node src/web/server.mjs` 读取 `DB_PATH`（必填，缺失时 `DB_PATH_REQUIRED` 启动失败退出码 1）、`PORT`（默认 3000，`0` 随机）、`HOST`（默认 `127.0.0.1`）、`ADMIN_STUDENT_IDS`、`PAYMENT_CALLBACK_SECRET`、`SESSION_SECRET`、`PII_ENCRYPTION_KEY`、`UPLOAD_DIR`（可选，默认 `DB_PATH` 同级 `uploads/`）等环境变量；启动输出 `server.listening`（含 `host`、`port`、`schemaVersion:3`）。
- 启动：`bootstrapDatabase` 打开 SQLite（`DatabaseSync`，`busy_timeout=5000`、`foreign_keys=ON`、文件库 `journal_mode=WAL`、`synchronous=NORMAL`）→ 幂等迁移 001–003 → 空库（`products` 0 行）写入 4 件 `published`、`stock>0` 种子商品；非空库不重复迁移、不重复种子。
- `README.md` 写明 `npm start` / `npm test`、环境变量、页面与 API。

### 2.2 支付回调接口（FR-06，真实 HTTP JSON API）
| 方法 路径 | 鉴权 | 请求 | 成功 | 失败 |
|---|---|---|---|---|
| `POST /api/payments/callback` | 回调签名（无需登录 Cookie） | 请求头 `x-payment-signature: sha256=<hex(HMAC_SHA256(secret, rawBody))>`（亦接受裸 64 位 hex；密钥取 `PAYMENT_CALLBACK_SECRET`）；请求体为**原始字节** JSON：`{provider?, callbackToken, orderNo, amountCents, status:"succeeded"\|"failed", providerTxnId?, paidAt?}`（别名 `callback_token/token/idempotencyKey`、`order_no`、`amount_cents`、`provider_txn_id`、`paid_at`；`provider` 默认 `campus-sandbox-pay`） | `200 {applied, duplicate, result, orderNo, orderStatus, paymentStatus, amountCents, callbackToken, paidAt?}` | 见 §4：`PAYMENT_SIGNATURE_INVALID` 401、`PAYMENT_CALLBACK_INVALID` 400、`ORDER_NOT_FOUND` 404、`PAYMENT_AMOUNT_MISMATCH` 409、`PAYMENT_ORDER_NOT_PAYABLE` 409、`PAYMENT_CALLBACK_TOKEN_CONFLICT` 409 |
| `POST /api/orders/:idOrOrderNo/sandbox-pay` | 登录且为订单买家 | 无 | 生成签名沙箱回调并走同一 `processPaymentCallback`；`200 {applied, duplicate, orderStatus, paymentStatus, amountCents, callbackToken, paidAt?, order}` | 未登录 401 `AUTH_REQUIRED`；非买家 403 `ORDER_FORBIDDEN`；非 `pending_payment` 409 `PAYMENT_ORDER_NOT_PAYABLE` |

- **验签**：`assertPaymentCallbackSignature` 对精确原始请求字节做 HMAC-SHA256 常量时间比较（`sha256=` 前缀可选、大小写不敏感）；缺少/畸形/错误签名或请求体任一字节被改写（如空白/缩进变化）均 401 `PAYMENT_SIGNATURE_INVALID`，且不写任何业务表。
- **处理顺序（一个 `BEGIN IMMEDIATE` 写事务内）**：验签 → 解析校验载荷并计算 `payload_hash = sha256(rawBody)` → 查 `payment_callbacks WHERE provider=? AND callback_token=?`：
  - 已存在且 `payload_hash` 相同：直接返回持久化的首次响应（`duplicate:true`，沿用首次 `applied/orderStatus/paymentStatus/paidAt/httpStatus`），不写事件/审计、不入账、不改订单、不新增幂等行；
  - 已存在但 `payload_hash` 不同：409 `PAYMENT_CALLBACK_TOKEN_CONFLICT`（`details.callbackToken`）；
  - 不存在：校验订单存在（否则 404 `ORDER_NOT_FOUND`）、`amountCents === orders.total_amount_cents`（否则 409 `PAYMENT_AMOUNT_MISMATCH`，`details:{expectedCents,receivedCents}`）、订单为 `pending_payment`（否则 409 `PAYMENT_ORDER_NOT_PAYABLE`，`details.status`）、存在 `payments` 行（否则 409 `PAYMENT_ORDER_NOT_PAYABLE`）；`status="failed"` 时仅把 `pending` 支付置 `failed`（订单仍 `pending_payment`，`applied:false`）并写入幂等行；`status="succeeded"` 时同事务内：`payments` → `succeeded`（写 `provider_txn_id`、`paid_at`）、`orders` → `paid`（`paid_at`、`version+1`，条件 `status='pending_payment'`）、写 1 条 `order_events(action='pay')`、写 1 条 `audit_logs(action='payment.callback')`、插入 `payment_callbacks` 行（含 `payload_hash`、`result`、`http_status`、`response_json`、`received_at`、`processed_at`）。
- **持久化幂等约束（数据库层，非仅应用层）**：`payment_callbacks` 表 `UNIQUE(provider, callback_token)` + `idx_payment_callbacks_order(order_no, id)`；`payments.order_id UNIQUE`；重启后重复回调命中同一行，返回 `duplicate:true` 与相同 `paidAt`，`payments`/`payment_callbacks`/`order_events('pay')`/`audit_logs('payment.callback')` 均不增加。回调本身不触发发货动作；发货只能由卖家后续 `prepare` 状态迁移产生，因此重复回调不会重复入账或重复发货。
- **日志**：结构化事件 `payment.callback` 记录 `result: applied/duplicate/rejected`、`orderNo`、`callbackToken`、`amountCents`、`status`、`errorCode?`；不输出签名值、回调密钥或原始请求体。

### 2.3 订单事务、并发与退款（NFR-03 / FR-04 / FR-07）
| 方法 路径 | 鉴权 | 请求 | 成功 | 失败 |
|---|---|---|---|---|
| `POST /api/orders` | 登录 | `{useCart?:true, items?:[{productId, quantity}], pickupCampus?, pickupNote?}` | `201 {checkoutGroupNo, orders[], order}`；`BEGIN IMMEDIATE` 内逐项 `UPDATE products SET stock = stock - ? WHERE id = ? AND status='published' AND stock >= ?`，任一影响 0 行整批回滚 | 空车 400 `CART_EMPTY`；库存不足 409 `STOCK_INSUFFICIENT`（`details:{productId,requested,stock}`，整批零落库、购物车不清空） |
| `POST /api/orders/:idOrOrderNo/actions` | 订单参与方/管理员 | `{action, reason?}` | `200 {order}`；`action="cancel"` 在同写事务内按 `order_items` 回补库存并写 `order_events`/审计 | 非法迁移 409 `ORDER_INVALID_TRANSITION`；越权 403 `ORDER_FORBIDDEN` |
| `POST /api/orders/:idOrOrderNo/refund` | 登录且为买家或管理员 | `{amountCents?\|amount?, reason?, simulateFailure?}`（不传金额默认全额可退） | `200 {refund, order, compensationQueued:false, alert:null}`；`refund.status="succeeded"` | 非买家/管理员 403 `ORDER_FORBIDDEN`；不可退状态 409 `REFUND_NOT_ALLOWED`；金额 ≤0 或超可退 400 `REFUND_AMOUNT_INVALID` |

- **并发模型（NFR-03）**：库存预占、下单、取消、支付回调与退款全部经共享 `withWriteTransaction`（`BEGIN IMMEDIATE`，嵌套用 `SAVEPOINT`）在 SQLite 写事务内完成；并发安全来自 SQLite 写锁 + 条件 `UPDATE ... AND stock >= ?` + 表级 `CHECK (stock >= 0 ...)`/`UNIQUE` 约束，**不使用任何进程内全局锁/内存队列**；多进程共享同一 `DB_PATH` 同样成立。补充约束：`products.stock CHECK (stock >= 0 AND stock <= 9999 AND typeof(stock)='integer')`、`orders.total_amount_cents CHECK (= goods_amount_cents + handling_fee_cents)`、`order_items UNIQUE(order_id, product_id)`。
- **退款计算（FR-07，`calculateRefundableCents` / `assertRefundRequest`，整数分）**：可退基数 = 订单 `total_amount_cents` − 已退 `refunded_amount_cents`；订单 `shipped=0`（未备货/未交付）时剩余金额全额可退；`shipped=1` 时**首次**退款一次性扣除手续费 `REFUND_POLICY.SHIPPED_DEDUCTION_CENTS = 500` 分（`max(0, 剩余 − 500)`），后续部分退款不再重复扣手续费；结果永不为负。可退状态：`paid`、`awaiting_delivery`、`completed`、`after_sale`。
- **退款成功**（同写事务）：插入 `refunds(status='succeeded', provider_refund_id='sandbox-refund-…', attempts=1)`；`payments.status` → `refunded`（全额）/`partially_refunded`（部分，仅对非 `pending` 支付）；`orders.refunded_amount_cents` 更新，全额退款或原状态 `after_sale` 时订单转 `cancelled`；写 `order_events(action='refund')` 与 `audit_logs(action='refund.complete')`；结构化日志 `refund.requested` + `refund.succeeded`。
- **退款失败补偿与告警**（`simulateFailure:true`，沙箱支付方失败；同写事务）：`refunds.status='compensating'`、`failure_reason='sandbox refund provider failure'`；插入 `refund_compensation_queue(refund_id, order_id, error_message, attempts=0, status='pending', next_retry_at=now+5min)`；插入 `alerts(type='refund_failed', severity='critical', title='退款失败待补偿', status='open', ref_type='refund', ref_id=refundNo)`；写 `audit_logs(action='refund.failed')`；订单保持原状态、`refunded_amount_cents` 不变；响应 `compensationQueued:true`、`alert:{id,type:"refund_failed",severity:"critical",status:"open"}`；结构化日志 `refund.failed`（`level:"error"`）。HTTP 表单动作 `POST /orders/:id/refund` 走同一服务（成功 `303 /orders`）。

### 2.4 浏览器页面与其余接口
- 页面 `/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile` 与 `/healthz`、`/readyz`，表单动作与 JSON API（认证、购物车、商品、评价、投诉、运营）与 `w2-contract.md` §3、`w3-contract.md` §2–§3、`w4-contract.md` §2 完全一致；W5 未改动任何页面、路由或模板。
- 会话持久化：`sessions` 表仅存访问/刷新令牌哈希，重启后原 Cookie 仍可通过 `GET /api/auth/me`、`GET /api/orders` 校验；`GET /readyz` 在 DB 可查询且迁移达 v3 时返回 `200 {ok:true,status:"ready",schemaVersion:3}`。
- 登录仍复用校园统一身份认证（学号 + 姓名，无独立密码体系）。

## 3. 输入输出数据形状
- 支付回调载荷（解析后）：`{provider, callbackToken(1..200), orderNo(1..64), amountCents(正整数), status("succeeded"|"failed"), providerTxnId(≤128|null), paidAt(ISO|null), rawHash}`。
- 支付回调成功 `data`：`{applied:boolean, duplicate:boolean, result:"applied", orderNo, orderStatus, paymentStatus:"succeeded"|"failed", amountCents, callbackToken, paidAt?}`；首次成功 `applied:true, duplicate:false`；失败通知 `applied:false, duplicate:false, orderStatus:"pending_payment", paymentStatus:"failed"`；重放返回首次响应并置 `duplicate:true`。
- 退款输入：`amountCents`（整数分）或 `amount`（元字符串，经 `parseYuanToCents` 解析，拒绝浮点）/ 省略=全额；`reason?`（≤300 字符）；`simulateFailure?`。
- `publicRefund`：`{id, refundNo("RFD"+14 位 UTC 时间+8 位大写十六进制), orderId, orderNo, amountCents, amountYuan, reason, status("pending"|"processing"|"succeeded"|"failed"|"compensating"), providerRefundId, failureReason, attempts, createdAt, updatedAt}`。
- 退款响应 `data`：`{refund:publicRefund, order:publicOrder, compensationQueued:boolean, alert:null|{id,type:"refund_failed",severity:"critical",status:"open"}}`。
- `GET /readyz`：`{ok:true,status:"ready",schemaVersion:3}`；`GET /api/auth/me`：`{user:{id,studentIdMasked,name,role,roleLabel,creditScore,...}}`。

## 4. 错误码（取自共享 `ERROR_CODES`，HTTP 状态取自 `ERROR_DEFINITIONS`；其余错误码与 `w2-contract.md` §5 / `w3-contract.md` §4 / `w4-contract.md` §4 一致）

| code | HTTP | W5 场景 |
|---|---|---|
| `PAYMENT_SIGNATURE_INVALID` | 401 | 回调缺 `x-payment-signature`、格式非法、HMAC 不匹配，或签名对应的原始字节被改写（`details:{header,present}`） |
| `PAYMENT_CALLBACK_INVALID` | 400 | 回调体非 JSON、非对象，`callbackToken`/`orderNo`/`amountCents`/`status`/`providerTxnId`/`paidAt` 非法（`details.field`） |
| `ORDER_NOT_FOUND` | 404 | 回调或退款引用的订单不存在 |
| `PAYMENT_AMOUNT_MISMATCH` | 409 | 回调 `amountCents` 与订单 `total_amount_cents` 不一致（`details:{expectedCents,receivedCents}`） |
| `PAYMENT_ORDER_NOT_PAYABLE` | 409 | 订单不处于 `pending_payment`（重复/竞争令牌、已支付后再回调）或缺少支付单（`details.status`/`details.orderId`） |
| `PAYMENT_CALLBACK_TOKEN_CONFLICT` | 409 | 同一 `(provider, callback_token)` 已用不同载荷（`payload_hash` 不同）提交（`details.callbackToken`） |
| `STOCK_INSUFFICIENT` | 409 | 并发/批量下单库存不足，整批回滚（`details:{productId,requested,stock}`） |
| `CART_EMPTY` / `ORDER_INVALID_TRANSITION` / `ORDER_FORBIDDEN` | 400 / 409 / 403 | 空车结算 / 非法订单状态迁移（`details:{from,allowedActions}`）/ 非参与方或角色不符 |
| `REFUND_NOT_ALLOWED` | 409 | 订单状态不在 `paid/awaiting_delivery/completed/after_sale`（`details.status`） |
| `REFUND_AMOUNT_INVALID` | 400 | 退款金额非整数分/≤0/超过可退金额（`details:{refundableCents,requestedCents}`） |
| `AUTH_REQUIRED` | 401 | 未登录调用下单、订单动作、退款、沙箱支付等 API（`/api/payments/callback` 不要求登录，仅验签） |
| `VALIDATION_ERROR` | 400 | 请求字段非法（数量、金额元格式、空 `items` 等） |
| `DB_PATH_REQUIRED` / `DB_OPEN_FAILED` / `DB_MIGRATION_FAILED` / `CONFIG_ERROR` | 500（启动退出码 1） | 缺 `DB_PATH` / 打开、迁移失败 / 生产缺密钥或端口非法 |
| `NOT_FOUND` / `METHOD_NOT_ALLOWED` / `INTERNAL_ERROR` | 404 / 405 / 500 | 未匹配路径 / 方法不符 / 未知异常脱敏（仅 `requestId` 可回查日志） |

## 5. 验收归属（AC 与证据）

| AC | 需求 | 验收命令 | 证据文件（顶部直接 import 生产模块） | 关键断言 |
|---|---|---|---|---|
| AC-06 | FR-06 支付回调签名与持久化幂等去重 | `node --test test/payment-idempotent.test.mjs` | `test/payment-idempotent.test.mjs`（`../src/shared/index.mjs`：`signPaymentCallback`；`../src/services/payment-service.mjs`：`processPaymentCallback`） | 启动真实 `src/web/server.mjs`（临时 `DB_PATH`、`PAYMENT_CALLBACK_SECRET`）：缺签名/全零签名/改写原始字节（同签名、不同空白）均 401 `PAYMENT_SIGNATURE_INVALID` 且 `payment_callbacks` 0 行、订单仍 `pending_payment`；金额不符 409 `PAYMENT_AMOUNT_MISMATCH`；订单不存在 404 `ORDER_NOT_FOUND`；`status=failed` 首次 200 `applied:false,paymentStatus:"failed"`、`payments.status="failed"`、订单仍 `pending_payment`，重放 `duplicate:true`；`status=succeeded` 首次 200 `applied:true,duplicate:false,orderStatus:"paid"`，`payments.status="succeeded"`、订单 `paid`、`order_events(action='pay')` 恰 1 条、`payment_callbacks` 共 2 行；相同载荷同令牌重放 200 `duplicate:true,applied:true` 且 `paidAt` 不变、`payment_callbacks` 仍 2 行、`pay` 事件仍 1 条、`audit_logs(action='payment.callback')` 仍 1 条；同令牌不同载荷 409 `PAYMENT_CALLBACK_TOKEN_CONFLICT`；已支付订单换新令牌 409 `PAYMENT_ORDER_NOT_PAYABLE`，`payment_callbacks` 仍 2 行、`payments` 仍 1 行；stdout 含 `payment.callback` + `result:"duplicate"` 且不含签名/密钥；独立 `DatabaseSync` 连接直接调用生产 `processPaymentCallback` 仍返回 `duplicate:true,orderStatus:"paid"`（证明幂等状态在 SQLite 而非进程内存） |
| AC-13 | NFR-07 / FR-01 / FR-06 / FR-16 SQLite 迁移、重启后账号/会话/订单/支付幂等持久化 | `node --test test/persistence.test.mjs` | `test/persistence.test.mjs`（`../src/shared/index.mjs`：`signPaymentCallback`；`../src/services/payment-service.mjs`：`processPaymentCallback`） | 启动真实 `src/web/server.mjs`（临时 `DB_PATH`）：卖家发布商品（`pending_review` 搜索不可见）→ 管理员审核通过（搜索命中 1）→ 买家加购 2 件 → 购物车结算下单（总额 5000 分、库存 4→2）→ 签名回调支付 `paid`、重放 `duplicate:true` → 双向消息 2 条 → 备货 `awaiting_delivery` → 完成 `completed` → 双向评价（信用分 100→102 / 100→101）→ 投诉 1 条 → 再加购 1 件；杀进程后直连 SQLite：`schema_migrations=3`、`products=5`（4 种子 + 1 新建）、`orders=1`、`order_items=1`、`payments=1`、`payment_callbacks=1`、`messages=2`、`reviews=2`、`complaints=1`、`cart_items=1`、`users≥4`、`sessions≥3`、`audit_logs≥5`；同一 `DB_PATH` 重启：快照逐表行数不变（不重复迁移/种子、不丢行），`orders` 行 `completed`、`paid_at` 与 `total_amount_cents=5000` 不变、库存 2、信用分 102/101、`payments.status='succeeded'`；`/readyz` 200 `schemaVersion=3`；旧 Cookie 在 `/api/auth/me` 仍识别买卖双方；重新登录 `created:false` 且同一用户 id；`GET /api/orders` 1 条 `completed` 订单含商品标题，按 `orderNo` 详情金额 5000；消息 2 条、购物车 1 条、搜索命中商品且 `stock=2`、投诉 1 条；重启后重放原回调 200 `duplicate:true,orderStatus:"paid"` 且 `payments`/`payment_callbacks` 不增、`paid_at` 不变；管理员按订单号查到 `order.create`、`payment.callback`、`order.transition` 审计；`completed` 订单退款成功 4500 分（扣 500 分手续费一次）、`refundedAmountCents=4500`、`compensationQueued:false`；再次直连生产 `processPaymentCallback` 仍 `duplicate:true`；最终 `refunds=1`、`orders=1`、`migrations=3`、`products=5` |
| AC-14 | NFR-03 / NFR-05 / FR-04 并发下单 SQLite 事务不超卖 | `node --test test/concurrency.test.mjs` | `test/concurrency.test.mjs`（`../src/shared/index.mjs`：`bootstrapDatabase`、`createPiiProtector`、`provisionCampusUser`、`resolvePiiSecret`、`signPaymentCallback`；`../src/services/order-service.mjs`：`createOrders`） | ① 20 个 `worker_threads` 各开独立 `DatabaseSync` 连接、共享同一 SQLite 文件抢购 `stock=5` 商品：恰好 5 成功、15 个 `STOCK_INSUFFICIENT`；直连复核 `stock=0`、`orders=5`、不同 `order_no` 5、`order_items` 5 行数量和 5、`audit_logs(order.create)=5`、每单 1000 分、`PRAGMA integrity_check=ok`。② 2 个真实 `server.mjs` 进程共享同一 DB：40 个并发浏览请求全 200；`stock=3` 下 20 个并发 `POST /api/orders` 恰好 3×201 + 17×409 `STOCK_INSUFFICIENT`；另一进程 `GET /api/orders` 见 3 单；SQLite `stock=0`、`orders=3`、`payments=3`、`order.create` 审计 3。③ 2 个真实服务进程、10 个并发相同令牌回调：全 200，恰 1 个 `duplicate:false`、9 个 `duplicate:true`；第二单 10 个并发不同令牌回调：恰 1×200 + 9×409 `PAYMENT_ORDER_NOT_PAYABLE`；SQLite 中相同令牌 `payment_callbacks` 仅 1 行、第二单回调仅 1 行、每单 `pay` 事件仅 1 条、两单均 `paid`、`payment.callback` 审计共 2 条（首单 1 条）、每单 `payments.amount_cents` 合计等于订单总额 |

**补充复核（FR-07 退款失败分支，无独立 AC 命令）**：`refundOrder({simulateFailure:true})` 在本区块验证中已用临时 `DB_PATH` 实际执行：已付订单返回 `refund.status="compensating"`、`compensationQueued:true`、`alert={type:"refund_failed",severity:"critical",status:"open"}`；`refund_compensation_queue` 新增 1 行（`status='pending'`、`attempts=0`、`next_retry_at=now+5min`）；`alerts` 新增 1 行 `refund_failed/critical/open`；`audit_logs` 新增 `refund.failed`；订单保持 `paid`、`refunded_amount_cents=0`。未发货订单全额退款 `succeeded`（2800/2800 分、订单转 `cancelled`、`compensationQueued:false`）；已发货/已完成订单首次退款扣 500 分手续费（见 AC-13：5000→4500）。

**测试真实性**：三个 AC 证据文件均仅使用 Node 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:worker_threads` 等）；文件顶部直接 `import` 已存在生产模块（路径均为 `../src/...`）；每个用例使用 `fs.mkdtempSync` 临时目录内 `DB_PATH`（不使用 `:memory:`），启动真实 `src/web/server.mjs` 并/或直连独立 `DatabaseSync` 连接读写同一 SQLite 文件；并发测试使用独立连接与多真实服务进程，不依赖进程内全局锁；不依赖 `test/` 下 stub/fake/mock/helper；无 skipped/todo/恒真测试。

## 6. 约束与非目标
- 仅校内自提（`shippingMethod=campus_pickup`），不接第三方物流；支付仅沙箱（`campus-sandbox-pay`）；退款失败补偿为持久化队列 + 告警记录（`refund_compensation_queue` / `alerts`），W5 未引入后台常驻重试定时器；无付费第三方服务；无 npm 依赖。
- 复用校园统一身份认证（学号 + 姓名，无独立密码体系），页面不出现密码框，学号脱敏展示。
- 所有核心业务状态存于 `DB_PATH` 指定的 SQLite 文件：18 张业务表（`users`、`sessions`、`products`、`product_images`、`cart_items`、`orders`、`order_items`、`order_events`、`payments`、`payment_callbacks`、`refunds`、`refund_compensation_queue`、`alerts`、`messages`、`reviews`、`complaints`、`complaint_events`、`audit_logs`）+ `schema_migrations` + FTS5 虚表 `product_fts` 及其触发器；禁止单一 JSON blob/进程内 Map/数组/JSON 文件/浏览器 localStorage 作为唯一数据源；空库 4 件 SQLite 种子商品。图片字节内容寻址存于 `UPLOAD_DIR`（可指向共享存储水平扩展），SQLite 存元数据。
- 单次图片上传最多 9 张、单张 ≤5 MB（W2 既有约束，W5 未改动）；所有源文件/测试/配置/文档文件均 ≤300 行；仓库无密钥/`.env`。
- 本区块只修改/新增 `docs/blocks/w5-contract.md`；未修改任何 `src/**`、`test/**`、`package.json`、`README.md` 或 `docs/blocks/w1–w4` 契约。

## 7. 验证记录（本区块最终状态）
- 环境：Node.js `v24.21.0`（Windows）；`npm test`（= `node --test --test-force-exit --test-timeout=30000`，Node 自动发现）：**全部通过，0 失败、0 跳过、0 取消**（`test/` 下 17 个 AC 证据文件 + `src/notice/` 下 3 个测试文件，共 43 个用例，约 3.3 s）。
- 逐条验收命令结果：
  - `node --test test/payment-idempotent.test.mjs`：**1/1 通过**（exit 0，约 0.30 s）。
  - `node --test test/persistence.test.mjs`：**1/1 通过**（exit 0，约 0.50 s）。
  - `node --test test/concurrency.test.mjs`：**3/3 通过**（exit 0，约 1.05 s）。
- 本区块未新增测试文件（P2.T6 为复核锁定既有证据）：复核 `test/payment-idempotent.test.mjs`、`test/persistence.test.mjs`、`test/concurrency.test.mjs`；三者顶部均直接 import 生产模块、使用临时 `DB_PATH` 与真实 SQLite 文件/真实服务进程，断言未放宽、未跳过、未删除。
