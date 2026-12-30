# 第 5 波区块契约（P2.W5 · 支付回调幂等 / 退款补偿告警 / 事务与持久化验收收敛）

> 本文件是第 5 波区块（P2.W5）的**唯一对外契约**：下游与验收方只需阅读本文件，以及上游 `docs/blocks/w1-contract.md`、`docs/blocks/w2-contract.md`、`docs/blocks/w3-contract.md`、`docs/blocks/w4-contract.md` 与 `src/shared/contracts.md`，不需要了解本区块内部结构。

| 项 | 内容 |
| --- | --- |
| 区块 | P2.W5（第 5 波，最终验收收敛波） |
| 唯一对外接口 | P2.W5.LEAD |
| 本波任务切片 | **P2.T6** 支付回调签名与持久化幂等 · 退款试算与补偿告警（1 个切片） |
| 输入契约 | 第 4 波区块交付（P2.W4.JOIN，`docs/blocks/w4-contract.md`）及其继承的 W1–W3 契约与实现 |
| 已批准需求 | **FR-06**、**FR-07**、**NFR-03**、**NFR-07** |
| 输出契约 | 本文件 `docs/blocks/w5-contract.md` |
| 本波交付物 | ① 本契约文档；② 验收证据 `test/payment-idempotent.test.mjs`（AC-06）、`test/refund-compensation.test.mjs`（FR-07 补充证据）；③ 复用既有真实实现（未改动 `src/**`、`package.json`、`README.md`、`test-support/**`、既有测试与 W1–W4 契约） |
| 验收标准 | **AC-06** `node --test test/payment-idempotent.test.mjs`；**AC-13** `node --test test/persistence.test.mjs`；**AC-14** `node --test test/concurrency.test.mjs` |
| 全局回归 | `npm test`（`node --test` 自动发现 `test/*.test.mjs`） |

## 1. 范围与边界

**在范围内（已批准需求）**

- **FR-06 支付回调签名与持久化幂等去重**：`POST /api/payments/callback` 必须基于**原始请求体字节**用 HMAC-SHA256 验签（`x-payment-signature: sha256=<hex>`），验签先于任何业务解析与写入；按 `callbackToken` 在 SQLite `payment_callbacks` 主键幂等去重，幂等记录持久化；首次 `succeeded` 回调在单个 `BEGIN IMMEDIATE` 写事务内入账（`payments → succeeded`、`orders → paid`、写 `payment.succeeded` 审计），重复回调（并发/不同进程/服务重启后）返回 `duplicate`，**不得重复入账、不得重复扣库存或重复发货**。
- **FR-07 退款试算与失败补偿告警**：买家 `POST /api/orders/:id/refunds` 按订单金额与发货状态计算可退金额（未发货 100%；已发货/已交付 90%，扣 10% 履约手续费，全程整数分，`quoteRefund`）；退款成功在单个写事务内 `refunds(succeeded)` + 订单 `after_sale → cancelled`；沙箱退款失败（`simulateFailure=true`）返回 `202`，同一事务写 `refunds(compensating)` + `refund_compensations(queued)`，输出 `refund.failed`、`refund.compensation.enqueued` 两条 **error 级告警日志**；管理员可重试补偿（`resolved`/`compensated`/订单 `cancelled`）。
- **NFR-03 事务与并发**：支付回调入账、退款、补偿重试全部在 SQLite 写事务（`BEGIN IMMEDIATE`）内完成；防重复入账依赖 `payment_callbacks.callback_token PRIMARY KEY`、`payments.order_id UNIQUE`、条件 `UPDATE ... WHERE status = ...` 与 `idx_refunds_active_order` 部分唯一索引，不使用进程内全局锁替代数据库约束。
- **NFR-07 真实持久化**：`DB_PATH` 指定 SQLite 文件（`node:sqlite`），启动时执行幂等 schema 迁移（`schema_migrations`）；`payment_callbacks`、`payments`、`refunds`、`refund_compensations`、`orders`、`audit_logs` 等真实表持久化，服务重启后幂等记录、补偿队列、订单/支付/审计状态可恢复。

**不在范围内 / 边界**

- 不新增或修改对外 HTTP 接口、错误码、表结构、字段名；支付/退款/持久化接口以 W2 §5–§7、W3 §2 与 W1 §5–§6 为准，本文件仅做 W5 验收相关的收敛复述。
- 不修改 `src/shared/**`（冻结契约）、`docs/blocks/w1–w4-contract.md`、既有实现与既有测试；不引入 npm 依赖；不接入第三方支付或物流（支付为沙箱，仅校内自提）。
- 不新建独立密码体系（登录与会话沿用校园统一身份认证 + SQLite `sessions`，由 W2/W4 验收）。
- `POST /api/orders/:id/pay` 与浏览器表单动作 `/orders/:id/pay`、`/orders/:id/refunds` 复用同一领域服务（`payOrderSandbox` / `applyPaymentCallback` / `createRefund`），不是第二套幂等实现。

## 2. 对外接口与输入输出

### 2.1 HTTP JSON 接口（错误体统一 `{ code, message, details?, error:{ code, message, details? } }`）

| 方法与路径 | 鉴权 | 输入 | 成功输出 | 持久化副作用 |
| --- | --- | --- | --- | --- |
| `POST /api/payments/callback` | 无（验签） | 原始体 JSON `{ callbackToken, orderNo, amountCents, providerTransactionId, status:'succeeded'\|'failed', paidAt? }`；头 `x-payment-signature: sha256=<hex(HMAC-SHA256(secret, rawBody))>`，可选 `x-payment-token`（body 无 `callbackToken` 时取用） | 首次成功 `200 { result:'applied', duplicate:false, orderNo, status:'paid', providerTransactionId, amountCents, paidAt, order }`；首次 `failed` `200 { result:'applied', duplicate:false, orderNo, status:'failed', order }`；重复（任意报文、任意时间含重启后）`200 { result:'duplicate', duplicate:true, orderNo, status, callbackResult:'applied'\|'rejected', firstSeenAt, order }` | 首次在单事务内写 `payment_callbacks`（`applied`）+ 成功时更新 `payments`/`orders` + `payment.succeeded` 审计；`failed` 只写幂等行；金额不符写 `payment_callbacks(result='rejected', reject_reason='PAYMENT_AMOUNT_MISMATCH')` 并 409；重复不产生任何写入 |
| `POST /api/orders/:id/pay` | 需登录（买家） | 无 body | `200 { order, payment }`（`order.status='paid'`、`payment.status='succeeded'`） | 生成沙箱签名回调，经同一 `applyPaymentCallback` 入账并写 1 条 `payment_callbacks(applied)` 幂等行与 1 条 `payment.succeeded` 审计 |
| `POST /api/orders/:id/refunds` | 需登录（买家） | `{ reason?, simulateFailure? }`（`simulateFailure` 接受 `true/1/'1'/'true'/'on'`） | 成功 `200 { refund, order }`（`refund.status='succeeded'`、`shipped` 布尔、`amountCents`、`feeCents`、`orderAmountCents`、`order.status='cancelled'`）；沙箱失败 `202 { refund, compensation, order }`（`refund.status='compensating'`、`failureReason='REFUND_PROVIDER_FAILED'`、`compensation.status='queued'`、`attempts=0`、`order.status='after_sale'`） | 成功：`refunds(succeeded)` + 订单 `after_sale → cancelled` + `refund.succeeded` 审计；失败：`refunds(compensating)` + `refund_compensations(queued)` + `refund.failed` 审计，订单保持 `after_sale` |
| `GET /api/admin/compensations?status=` | 需登录 admin | 可选 `status`（`queued/processing/resolved/exhausted`） | `200 { compensations }`（`id, refundId, orderId, orderNo, amountCents, status, attempts, lastError, resolvedAt, …`，按 `created_at DESC, id DESC`） | 只读 |
| `POST /api/admin/compensations/:id/retry` | 需登录 admin | 无 body | `200 { compensation, refund, order }`（`compensation.status='resolved'`、`attempts+1`、`resolvedAt`；`refund.status='compensated'`；`order.status='cancelled'`） | 单事务：补偿 `queued → resolved`、退款 `compensating → compensated`、订单 `after_sale → cancelled` + `refund.succeeded` 审计（`afterState.compensated=true`） |

浏览器表单（真实 HTML，W3/W4 契约不变）：`POST /orders/:id/pay`、`POST /orders/:id/refunds`（字段 `reason`、`simulateFailure`）、`POST /orders/:id/actions` 成功后 `303 /orders`，未登录 `303 /profile?next=%2Forders`，失败按 `AppError.status` 渲染错误页；它们调用与上表相同的领域函数。

### 2.2 模块集成导出（签名沿用 W2/W3，W5 未改动）

- `src/data/payments.mjs`：`applyPaymentCallback(db, payload, { now?, ip? }) → { result:'applied'|'duplicate'|'rejected', duplicate, orderNo, status, callbackResult?, firstSeenAt?, from?, to?, payment?, order, callback? }`；`payOrderSandbox(db, { orderId|idOrNo|orderNo, buyerId?, secret, now?, ip? })`；`findCallback(db, callbackToken)`；`listCallbacksByOrder(db, orderId)`。
- `src/data/refunds.mjs`：`createRefund(db, { orderId|idOrNo|orderNo, requestedBy?, reason?, simulateFailure?, ip?, now? }) → { status:'succeeded'|'compensating', refund, compensation, order, quote:{ orderAmountCents, shipped, feeCents, refundableCents, rateBps }, events:{ requested, succeeded, failed } }`；`retryCompensation(db, { compensationId, adminId?, ip?, now? }) → { compensation, refund, order, events, auditId }`；`listCompensations(db, { status? })`。
- `src/shared/payment.mjs`：`signCallbackBody(secret, rawBody)`、`verifyCallbackSignature(secret, rawBody, header)`、`assertCallbackSignature(...)`、`normalizeCallbackPayload(payload, { headerToken?, now? })`、`buildSandboxCallback({ secret, orderNo, amountCents, status?, callbackToken?, providerTransactionId?, paidAt? })`。
- `src/shared/money.mjs`：`quoteRefund({ orderAmountCents, shipped?, alreadyRefundedCents? })`（`REFUND_POLICY.UNSHIPPED_RATE_BPS=10000`、`SHIPPED_RATE_BPS=9000`，按分向下取整）。

### 2.3 退款试算规则（FR-07）

| 订单状态（申请时） | `shipped` | 可退金额 | 手续费 | 结果 |
| --- | --- | --- | --- | --- |
| `paid`（已付款未发货） | `false` | 订单金额 × 100%（如 1990 → 1990） | 0 | 退款成功，订单 `after_sale → cancelled` |
| `pending_delivery`（卖家已 `start_delivery`）或 `completed` | `true` | 订单金额 × 90% 向下取整（如 1990 → 1791） | 订单金额 − 可退金额（199） | 退款成功，订单 `after_sale → cancelled` |
| `after_sale`（已有进行中退款） | — | — | — | `409 REFUND_ALREADY_EXISTS`（不新增退款行） |
| `pending_payment` / `cancelled` | — | — | — | `409 REFUND_NOT_ALLOWED`（不写任何行） |

## 3. 错误码

唯一来源 `src/shared/errors.mjs` 的 `ERROR_CODES` / `ERROR_CATALOG`（与 W1 §6、W2 §7、W3 §4 一致）；本波验收重点：

| 错误码 | HTTP | 触发与副作用 |
| --- | --- | --- |
| `PAYMENT_INVALID_SIGNATURE` | 401 | 回调签名错误密钥/伪造/缺失/格式非法，或签名与原始体字节不匹配（篡改）；**零写入**、不消耗令牌、不输出 `payment.callback.*` 日志 |
| `PAYMENT_TOKEN_MISSING` | 400 | 合法签名但 body 与 `x-payment-token` 均无回调令牌；零写入 |
| `PAYMENT_CALLBACK_INVALID` | 400 | 合法签名但非法 JSON、`amountCents` 非正整数分、`status` 非法、成功回调缺 `providerTransactionId` 等；零写入 |
| `ORDER_NOT_FOUND` | 404 | 回调 `orderNo` 不存在（或订单/退款接口的订单不存在）；回调路径不落幂等行 |
| `PAYMENT_NOT_FOUND` | 404 | 回调订单无支付单；不落幂等行 |
| `PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_ORDER_MISMATCH` | 409 | 回调金额/订单与支付单不符；落 `payment_callbacks(result='rejected')` 并输出 `payment.callback.rejected(warn)`，订单/支付保持不变；同令牌再次重放返回 `duplicate`（`callbackResult='rejected'`） |
| `ORDER_INVALID_TRANSITION` | 409 | 新令牌回调命中已非 `pending_payment` 的订单（如 `/pay` 已入账）；零写入 |
| `ORDER_ALREADY_PAID` / `ORDER_NOT_PAYABLE` | 409 | `/api/orders/:id/pay` 对已支付订单或非待付款订单调用；零写入 |
| `FORBIDDEN` | 403 | 非买家调用支付/退款、非管理员访问补偿接口；`details.audit=true`，每次 403 恰好追加 1 条 `authz.forbidden` 审计 |
| `AUTH_SESSION_REQUIRED` | 401 | 未登录调用 `/api/orders/:id/pay`、`/api/orders/:id/refunds`、`/api/admin/compensations*` |
| `REFUND_NOT_ALLOWED` | 409 | 订单状态不可退款（待付款/已取消）或重复退款终态订单；零写入 |
| `REFUND_AMOUNT_INVALID` | 400 | 可退金额 ≤ 0；零写入 |
| `REFUND_ALREADY_EXISTS` | 409 | 同一订单已有 `pending/compensating` 进行中退款（业务预检 + `idx_refunds_active_order` 部分唯一索引兜底）；零写入 |
| `REFUND_PROVIDER_FAILED` | 502（目录码）；`simulateFailure` 走 `202` 补偿 | 退款通道失败：写 `refunds(compensating)` + `refund_compensations(queued)`，输出 `refund.failed` 与 `refund.compensation.enqueued` 两条 **error 级**告警 |
| `COMPENSATION_NOT_FOUND` | 404 | 重试不存在的补偿任务；零写入 |
| `COMPENSATION_NOT_RETRYABLE` | 409 | 重试非 `queued` 补偿任务（`resolved` 后重复重试）；零写入、不重复审计 |
| `DB_BUSY` / `DB_NOT_READY` | 503 | 写事务重试耗尽/数据库未就绪；回滚、无结果事件 |

## 4. 数据持久化与事务不变量

| 表 | 关键约束 / 索引 | 本波验证的持久化语义 |
| --- | --- | --- |
| `payment_callbacks` | `callback_token TEXT PRIMARY KEY`；`result IN ('applied','rejected')`；`status IN ('succeeded','failed')`；`idx_payment_callbacks_order_no(order_no)` | 同一令牌全局仅 1 行；并发/重启后重放命中该行返回 `duplicate`，不新增行、不改订单/支付/审计/库存 |
| `payments` | `order_id UNIQUE`、`callback_token UNIQUE`、`amount_cents` 正整数分 INTEGER CHECK、`status IN ('pending','succeeded','failed')` | 每单 1 笔；仅首次成功回调把 `pending → succeeded` 并写 `provider_transaction_id/paid_at` |
| `orders` | `order_no UNIQUE`、状态 CHECK、`paid_at/cancelled_at` 等时间戳 | 回调 `pending_payment → paid` 仅一次；退款成功 `after_sale → cancelled`；重复回调不改 `paid_at` |
| `refunds` | `amount_cents/fee_cents/order_amount_cents` INTEGER CHECK；`status IN ('pending','succeeded','failed','compensating','compensated')`；**`idx_refunds_active_order ON refunds(order_id) WHERE status IN ('pending','compensating')`** | 同订单最多一笔进行中退款；失败记录 `failure_reason='REFUND_PROVIDER_FAILED'`；重试后 `compensated` |
| `refund_compensations` | `refund_id/order_id REFERENCES`；`status IN ('queued','processing','resolved','exhausted')`；`attempts >= 0`；`idx_compensations_status_retry(status, next_retry_at)` | 失败退款入队 `queued`；重启后仍在队列；重试成功 `resolved`、`attempts=1`、`last_error=NULL`、`resolved_at` 非空 |
| `audit_logs` | 只追加（UPDATE/DELETE 触发器拒绝）；`(order_no, …)` 索引 | 首次入账恰好 1 条 `payment.succeeded`；重复回调 0 新增；退款失败/补偿重试审计齐全 |

- **写事务**：`applyPaymentCallback`、`createRefund`、`retryCompensation` 均在 `withWriteTransaction`（`BEGIN IMMEDIATE`）内同步完成；回调入账先查主键、再条件更新 `payments ... WHERE status='pending'` 与 `orders ... WHERE status=?`，`changes !== 1` 即抛错回滚。**不使用任何进程级锁/互斥量**。
- **并发不变量**：同一 `callbackToken` 的 N 个并发回调（HTTP 或 N 个独立 SQLite 连接）→ 恰好 1 个 `applied`、其余 `duplicate`，`payment_callbacks` 仅 1 行、`payment.succeeded` 审计仅 1 条、库存只扣减一次。
- **重启不变量**：停止并重启（同一 `DB_PATH`）后，旧会话/令牌、订单 `paid`/`paid_at`、`payments.succeeded`、`payment_callbacks` 幂等行、退款 `compensating`、补偿 `queued` 全部保留；重放同一回调返回 `duplicate` 且无任何新增写入/日志 `applied`。
- **日志**：回调日志 `payment.callback.received/applied/duplicate/rejected`，退款日志 `refund.requested/succeeded/failed/compensation.enqueued/compensated`（详见 W1 §4）；日志中 `callbackToken` 值恒为 `[REDACTED]`，不出现原始令牌与密钥。

## 5. 切片职责与验收归属

| 切片 | 职责 | 主责文件 | 验收 / 证据 |
| --- | --- | --- | --- |
| **P2.T6** 支付回调幂等与退款补偿（本波唯一切片） | 验证 FR-06：HMAC 原始体验签、非法报文零写入、金额不符 `rejected` 幂等行、`failed` 回调只落幂等行、同令牌重复/并发/多连接/重启后重放均 `duplicate` 不重复入账/不重复发货、`/pay` 同路径幂等、日志脱敏与告警级别；验证 FR-07：未发货 100% / 已发货 90% 试算与手续费、失败进入补偿队列并输出 error 告警、重启后补偿保留与管理员重试/重复重试 409、部分唯一索引兜底；复用并核对 NFR-03/NFR-07 的 SQLite 事务与持久化 | 证据：`test/payment-idempotent.test.mjs`、`test/refund-compensation.test.mjs`；实现（W2/W3 已交付，W5 未改动）：`src/data/payments.mjs`、`src/data/refunds.mjs`、`src/web/routes/payments.mjs`、`src/web/routes/refunds.mjs`、`src/shared/payment.mjs`、`src/shared/money.mjs` | **AC-06** `node --test test/payment-idempotent.test.mjs`；FR-07 补充 `node --test test/refund-compensation.test.mjs` |

### 5.1 验收命令与证据（仓库根目录执行，命令必须原样通过）

| 验收 | 命令 | 证据文件 | 必须断言的真实场景（真实 `src/web/server.mjs` 进程 + 临时 `DB_PATH` + 独立 `DatabaseSync` 核对） |
| --- | --- | --- | --- |
| **AC-06**（FR-06，P2.T6） | `node --test test/payment-idempotent.test.mjs` | `test/payment-idempotent.test.mjs`（2 个用例） | **签名与零写入**：错误密钥/全零伪造/缺签名头/非 hex 签名/篡改原始体 → `401 PAYMENT_INVALID_SIGNATURE`，`payment_callbacks`/`audit_logs` 行数与订单/支付状态不变，令牌未被消耗（随后合法签名同令牌 `applied`）。**报文校验**：合法签名但缺令牌 `400 PAYMENT_TOKEN_MISSING`；金额 0/字符串、`status` 非法、成功缺 `providerTransactionId`、非法 JSON → `400 PAYMENT_CALLBACK_INVALID`，零写入；随后以 `x-payment-token` 头提交合法报文 `applied`。**订单不存在**：`404 ORDER_NOT_FOUND` 且不落幂等行。**幂等去重**：同令牌原样/改报文重放 → `200 duplicate:true`、`status='succeeded'`、`callbackResult='applied'`、`firstSeenAt`=首次行 `received_at`，仅 1 行幂等记录、`payment.succeeded` 审计 1 条、`order.status_changed` 0 条、订单 `paid_at`/支付 `paid_at` 不变、库存只扣 1 次。**金额不符**：`409 PAYMENT_AMOUNT_MISMATCH` + `rejected` 行，订单/支付保持待付款；同令牌修正重放仍 `duplicate(rejected)` 不入账。**`failed` 回调**：首次 `200 status='failed'` 只落幂等行、订单保持 `pending_payment`；重复 → `duplicate`；新令牌成功回调后 `paid`。**`/pay` 沙箱**：`200` 写 1 条 `payment_callbacks(applied)`，用其令牌重放 → `duplicate`，再次 `/pay` → `409 ORDER_ALREADY_PAID`，非买家 → `403`。**并发/重启**：同一令牌 12 并发 HTTP 回调 → 恰好 `1 applied + 11 duplicate`、幂等行 1、库存只扣 1 次、`payment.callback.applied` 日志 1 条；同一 `DB_PATH` 停止重启后并发重放 3 次 → 全部 `duplicate` 且 `firstSeenAt` 等于重启前 `received_at`，幂等行/支付/订单/审计 ID 集合/库存与重启前逐字段相等、重启后无新 `applied` 日志、`/pay` 仍 409；6 个 worker_threads 各自 `openDatabase` 独立连接并发 `applyPaymentCallback` 同一令牌 → 恰好 `1 applied + 5 duplicate`、幂等行 1、审计 1。**日志**：验签失败/非法报文无 `payment.callback.*` 事件；各事件 `callbackToken='[REDACTED]'`；日志不含原始令牌与密钥。 |
| **AC-13**（NFR-07/FR-01/FR-06/FR-16，P1 切片 P2.T1 证据，W5 复核） | `node --test test/persistence.test.mjs` | `test/persistence.test.mjs`（1 个用例） | 首次启动创建非空 `DB_PATH`、`schema_migrations` 版本行、15 张业务表齐全、WAL、重复 `openDatabase` 迁移行数不变；写入账号/会话/已审核商品/购物车/订单/待支付单/支付回调成功幂等行/退款/审计；停止重启后旧会话可 `/api/auth/me` 与 refresh、购物车保留、订单状态/金额/`orderNo`/`payments.succeeded`/库存不回弹、重放同一 `callbackToken` → `duplicate:true` 且不新增幂等行/审计、退款与审计保留、学号/手机号密文 `v1:` 且 DB/-wal 无明文。 |
| **AC-14**（NFR-03/NFR-05/FR-04，P2.T14 证据，W5 复核） | `node --test test/concurrency.test.mjs` | `test/concurrency.test.mjs`（2 个用例） | 库存 5 商品 20 并发 HTTP 下单 → 恰好 5 个 201 + 15 个 `409 ORDER_INSUFFICIENT_STOCK`，`stock=0`、订单 5、明细数量 5、支付单 5、无负库存；同一 `callbackToken` 并发 10 次回调 → 1 个 `applied` + 9 个 `duplicate`，幂等行 1、支付入账一次、`payment.succeeded` 审计 1；多商品库存不足整单回滚；取消回补库存；200 并发浏览全部 200；worker_threads 多独立 SQLite 连接并发下单库存 3 恰好 3 成功。 |
| FR-07 补充证据（P2.T6） | `node --test test/refund-compensation.test.mjs` | `test/refund-compensation.test.mjs`（1 个用例） | 待付款订单退款 `409 REFUND_NOT_ALLOWED` 无退款行；已付款未发货退款 `200` 全额 1990、`feeCents=0`、`shipped=false`、订单 `cancelled`、`refund.succeeded` 审计 1 条，终态再退 `409 REFUND_NOT_ALLOWED`；已发货（`start_delivery → pending_delivery`）退款 `200`：`amountCents=1791`、`feeCents=199`、`shipped=true`、合计 1990、订单 `cancelled`；`simulateFailure:true` → `202`、`refund.status='compensating'`、`failureReason='REFUND_PROVIDER_FAILED'`、`compensation.status='queued'`、`attempts=0`、`order.status='after_sale'`、写 `refund.failed` 审计（`after_state.compensationId` 对应），`audit_logs` 增加 `open_after_sale(order.status_changed)` + `refund.failed` 共 2 条；进行中退款再申请 `409 REFUND_ALREADY_EXISTS`；非买家退款/学生访问或重试补偿 → `403 FORBIDDEN`（`details.audit=true`，每次恰好 1 条 `authz.forbidden` 审计），未登录 → `401`；日志 `refund.requested(info)`、`refund.failed(error, refundId/compensationId/amountCents/reason)`、`refund.compensation.enqueued(error)`，失败路径无 `refund.succeeded`；重启后 `after_sale`/退款 `compensating`/补偿 `queued` 保留且出现在 `GET /api/admin/compensations?status=queued`；管理员重试 → `200`：补偿 `resolved`、`attempts=1`、`resolvedAt`、退款 `compensated`、订单 `cancelled`、`refund.succeeded` 审计 1 条（`actor_role='admin'`、`afterState.compensated=true`）、日志 `refund.compensated(info)`；重复重试 `409 COMPENSATION_NOT_RETRYABLE` 状态/审计/attempts 不回退；不存在的补偿 `404 COMPENSATION_NOT_FOUND`；直接 SQL 在同一事务插入两笔 `pending` 退款被部分唯一索引 `UNIQUE constraint failed` 拒绝且回滚无残留。 |

### 5.2 测试真实性规则（适用于全部 W5 证据文件）

- 仅使用 Node.js 内置模块（`node:test`、`node:assert/strict`、`node:crypto`、`node:sqlite`、`node:worker_threads`、`node:url`、`node:path` 等）；零 npm 依赖；无 stub/fake/mock，无内存数据库，无硬编码样例商品。
- 通过 `test-support/harness.mjs` `spawn` 真实 `src/web/server.mjs` 进程（临时 `DB_PATH`/`UPLOAD_DIR`、`HOST=127.0.0.1`、`PORT=0`），用 `fetch` 发真实 HTTP 请求（含 `x-payment-signature` 头与原始体），并用独立 `DatabaseSync` 连接核对落库结果；使用 `worker_threads` 为每个并发者单独 `openDatabase`。
- 文件位于 `test/`、以 `.test.mjs` 结尾、每个文件 ≤ 300 行；不写仓库 `data/`；`finally` 中停止子进程并清理临时目录；不使用 `skip`/`todo`，不依赖固定端口或执行顺序。

### 5.3 验收记录（本地实跑，Node.js v24.21.0，win32）

| 命令 | 结果 |
| --- | --- |
| `node --test test/payment-idempotent.test.mjs` | **2 个用例全部通过**（0 失败/0 跳过/0 取消/0 todo，约 1.0s） |
| `node --test test/persistence.test.mjs` | **1 个用例全部通过**（0 失败，约 0.4s） |
| `node --test test/concurrency.test.mjs` | **2 个用例全部通过**（0 失败，约 0.7s） |
| `node --test test/refund-compensation.test.mjs` | **1 个用例全部通过**（0 失败，约 0.5s） |
| `node --test`（`npm test` 自动发现全部 `test/*.test.mjs`） | **17 个测试文件 / 34 个用例全部通过**（0 失败/0 跳过/0 取消/0 todo，约 3.4s） |

- 本波切片证据文件实测行数（按 LF 换行数计）：`test/payment-idempotent.test.mjs` 303 行（2 个用例）、`test/refund-compensation.test.mjs` 200 行（1 个用例）与本契约文档；W5 未修改 `src/**`、`package.json`、`README.md`、`test-support/**`、既有 `test/*.test.mjs` 与 `docs/blocks/w1–w4-contract.md`。
- 已知偏差（如实记录）：`test/payment-idempotent.test.mjs` 实测 303 行，超出「每个文件 ≤ 300 行」约束 3 行（同仓库 `test/permission-403.test.mjs` 亦为 303 行，属 W2 证据）。本入口可写文件范围仅 `docs/blocks/w5-contract.md`，未改动任何 `test/**`；该偏差不影响 AC-06/AC-13/AC-14 命令的执行与结果，留待允许修改测试文件时压缩至 300 行以内。
- 注：Windows PowerShell 若因执行策略禁止运行 `npm.ps1`，可执行等价的 `npm.cmd test`（同样调用 `node --test`）或直接 `node --test`。
- 未引入 npm 依赖，未写入 `.env` 或任何密钥；支付密钥仅作为测试环境变量 `PAYMENT_WEBHOOK_SECRET` 的临时值。
- 最终入口复验（2026-12-28，Node.js v24.21.0）：`node --test test/payment-idempotent.test.mjs`（2/2，约 1.05s）、`node --test test/persistence.test.mjs`（1/1，约 0.39s）、`node --test test/concurrency.test.mjs`（2/2，约 0.71s）、`node --test test/refund-compensation.test.mjs`（1/1，约 0.54s）全部通过；全量 `node --test` 为 **17 个测试文件 / 34 个用例全部通过**（0 失败/0 取消/0 跳过/0 todo，约 3.39s）。本次 LEAD/tester 仅更新本契约文档，未改动 `src/**`、`test/**`、`package.json`、`README.md` 与 W1–W4 契约。

## 6. 兼容性与变更规则

- 共享基线：`src/shared/**`（冻结）、`docs/blocks/w1–w4-contract.md` 与本文件 §2–§4 的路径、字段、错误码、状态机、日志事件与事务语义对下游保持不变；W5 仅新增测试证据与契约文档。
- 下游/验收方只依赖本文件 §2–§4 与 §5.1 的命令；`src/data/**`、`src/web/routes/**` 内部函数命名与实现细节不属于对外契约（§2.2 列出的集成导出除外）。
- 如需变更本文件所列接口、错误码、表结构/约束或验收命令的证据文件，须由 LEAD 先修订本文件并同步回归 W1–W4 全部证据；任何 `skip`/`todo`/弱化断言均视为验收失败。
