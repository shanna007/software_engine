# 第 1 波区块契约（P2.W1 · NFR-06 关键路径可回放结构化日志）

> 本文件是第 1 波区块（P2.W1）**唯一对外契约**。其他区块与下游只需阅读本文件与阶段 1 共享契约，
> 不需要了解本区块内部实现细节。本区块只交付本文件；日志调用点的实现与测试由后续波次在其自有文件内落地（见 §2.1、§7）。

| 项 | 值 |
| --- | --- |
| 区块 | P2.W1（第 1 波） |
| 区块主 DEV / 唯一对外入口 | P2.W1.LEAD |
| 区块内任务切片 | P2.T13（唯一任务切片） |
| 输入契约 | 阶段 1 已验证共享契约：`src/shared/contracts.md`、`src/shared/README.md`、`src/shared/*.mjs`（P1.CKPT `b318af0`；W1 仅做注释/文档级对齐，见 §8） |
| 已批准需求 | **NFR-06**：关键路径（下单、支付、退款）必须记录可回放的结构化日志 |
| 输出契约 | 本文件 `docs/blocks/w1-contract.md` |
| 本切片文件范围 | 仅 `docs/blocks/w1-contract.md`（P2.W1.LEAD 是第 1 波唯一对外入口；P2.T13 的日志实现/测试由后续波次文件承载，见 §2.1） |
| 最终仓库核对基线 | `398ecae`（当前分支 HEAD，P1.CKPT；在 `f22d800`/`a8e0b60` 之上仅含非 NFR-06 后继修复，日志与证据文件未变）；`node --test` 自动发现 17 个测试文件、34 个用例，全部通过、0 跳过（2026-12-28，Node v24.21.0 核对） |

## 1. 范围与非目标

**在范围内（P2.W1 / P2.T13）**

- 为下单、取消/状态迁移、支付回调（含 `/api/orders/:id/pay` 沙箱支付）、退款成功/失败/补偿/重试 的关键路径
  定义 NFR-06 结构化日志：事件名、级别、必填字段、提交时机、脱敏、错误路径与验收归属。
- 完全复用阶段 1 共享契约的 `src/shared/logging.mjs`、`redaction.mjs`、`constants.mjs`、`errors.mjs`、`payment.mjs`、`order-state.mjs`、`money.mjs`。

**非目标 / 边界**

- 不改变 `src/shared/**` 的导出、签名与运行时行为（阶段 1 后冻结；W1 交付仅对 `logging.mjs` 头部注释与 `README.md` 做文档级对齐，见 §8）；关键路径事件名以 `LOG_EVENTS` 为唯一来源，不引入 `LOG_EVENTS` 之外的关键路径事件名。
- 不改变 `src/shared/contracts.md §5` 的 HTTP 响应结构、状态码、错误码，也不新增/修改 SQLite 表结构。
- 日志不是业务数据源：订单/支付/退款状态仍以 SQLite 为准；日志只用于回放与排障。
- 不记录学号、手机号、令牌、Cookie、支付密钥等敏感原值；不引入 npm 依赖。
- 本区块不拥有实现与测试文件（如 `src/web/**`、`src/data/**`、`src/payment/**`、`test/**`）；这些文件由 W2–W6 各自切片主责，
  其演进不改变本文件 §3–§6 的事件名、级别、错误码映射与脱敏规则。

## 2. 对外接口（唯一契约面）

本区块不新增跨区块公共导出。下游只依赖以下共享导出与本文件 §3–§6 的记录格式：

| 接口 | 来源 | 使用方 | 说明 |
| --- | --- | --- | --- |
| `createLogger({ level, sink?, base? })` | `src/shared/logging.mjs` | orders / payments / web 服务装配代码 | 返回含 `debug/info/warn/error` 与 `child(extra)` 的日志器；`base` 可带 `service`、`requestId` |
| `createNullLogger()` | 同上 | 单元测试/脚本 | 静默日志器，不得用于真实服务进程 |
| `LOG_EVENTS` / `ALERT_EVENTS` | 同上 | 所有调用方 | 事件名唯一来源；`ALERT_EVENTS`（`refund.failed`、`refund.compensation.enqueued`）必须 `error` 级 |
| `redactSensitive(value)` / `REDACTED` | `src/shared/redaction.mjs` | `createLogger` 内部自动调用 | 键名命中 `/(student_?id|phone|mobile|password|passwd|secret|token|authorization|cookie|id_?card|bank_?card)/i` 的值替换为 `[REDACTED]` |
| `loadConfig(env).logLevel` | `src/shared/config.mjs` | `src/web/server.mjs`、领域模块 | 读取环境变量 `LOG_LEVEL`（`debug\|info\|warn\|error\|silent`，默认 `info`，非法值回退 `info`） |

- 服务进程按 `createLogger({ level: config.logLevel, base: { service: 'web' } })` 创建根日志器（`src/web/server.mjs`），
  因此真实服务输出的每条记录都带 `service: 'web'`；`logger.child({ requestId })` / `logger.child(extra)` 可用于派生上下文，
  但当前实现仅在 `order.created`（必填）与少数错误日志中显式携带 `requestId`，§4 其他事件不带 `requestId`（见 §7.4）。
  直接调用 `createLogger` 并注入 `sink` 时，脱敏同样由 `createLogger` 内部统一执行，不得绕过。
- `LOG_LEVEL` 行为：低于阈值的级别不输出；`error` 告警事件在 `LOG_LEVEL=error` 时仍必须输出；`silent` 不输出任何日志。

### 2.1 实现落点（信息性，不属于对外契约）

| 关注点 | 最终仓库位置（基线 `398ecae`） |
| --- | --- |
| 日志器 / 脱敏 / 配置 / 事件名 | `src/shared/logging.mjs`、`src/shared/redaction.mjs`、`src/shared/config.mjs` |
| `order.created` / `order.cancelled` / `order.status_changed` | `src/web/order-service.mjs`（`logOrderCreated`、`performOrderAction`），被 `src/web/routes/orders.mjs` 与 `src/web/routes/page-actions.mjs` 调用 |
| `payment.callback.*`（webhook）、`/api/orders/:id/pay` | `src/web/routes/payments.mjs`（入账调用 `src/data/payments.mjs#applyPaymentCallback`；页面表单 `POST /orders/:id/pay` 在 `src/web/routes/page-actions.mjs`） |
| `refund.*`（API）与 `refund.compensated` | `src/web/routes/refunds.mjs`；失败事件字段由 `src/data/refunds.mjs` 生成；页面表单 `POST /orders/:id/refunds` 在 `src/web/routes/page-actions.mjs` |
| `authz.forbidden` | `src/web/routes/*` 的 403 路径经 `src/security/guard.mjs` 写审计并输出日志 |
| 领域辅助导出（旧调用方） | `src/payment/callback.mjs`、`src/payment/refund.mjs`、`src/order/service.mjs`（保持与路由一致的日志字段，不另起一套处理逻辑） |

## 3. 日志记录格式（输出格式固定）

每条日志为**单行 JSON**（`JSON.stringify(record)`，无换行、无缩进），形如：

```json
{"ts":"2026-12-28T08:00:00.000Z","level":"info","event":"order.created","service":"web","requestId":"req_...","orderId":"ord_...","orderNo":"O20261228A1B2C3D4E5F6","buyerId":"usr_...","sellerId":"usr_...","totalCents":2550,"itemCount":1,"items":[{"productId":"prd_...","quantity":1,"unitPriceCents":2550,"subtotalCents":2550}]}
```

| 字段 | 规则 |
| --- | --- |
| `ts` | ISO-8601 UTC 毫秒字符串（`new Date().toISOString()`），可按字典序排序 |
| `level` | `debug` / `info` / `warn` / `error`；默认 sink 下 `warn`/`error` 写 stderr，`info`/`debug` 写 stdout，测试同时捕获两路 |
| `event` | 关键路径事件（§4）与 NFR-06 相关事件必须取自 `LOG_EVENTS`（唯一来源）；实现另输出少量非关键路径运维/页面日志使用字面量事件名（`report.exported`、`request.error`、`page.action.error`、启动失败直写 stderr 的 `server.error` 等，见 §7.4），不属于 NFR-06 回放事件 |
| 业务字段 | 金额一律为**整数分**（`*Cents`，不出现浮点/元）；时间为 ISO-8601 UTC；布尔为 `true/false`；真实服务记录固定带 `service: 'web'`（来自 `base`），`requestId` 仅在显式传入的事件中出现 |
| 脱敏 | 整条记录（含 `base`）写流前经 `redactSensitive`；敏感键值一律为 `[REDACTED]` |
| `callbackToken` | 键名命中敏感模式（含 `token`），**值恒为 `[REDACTED]`**；保留键名用于证明字段已输出，但**不得**用于回放关联 |
| 禁止内容 | 原始 `studentId` / `phone` / `password` / `token` / `callbackToken` 明文、`Authorization` / `Cookie` 头、`PAYMENT_WEBHOOK_SECRET` / `PII_ENCRYPTION_KEY`、请求体原文 |

- 测试解析方式：逐行读取子进程 stdout+stderr，仅对以 `{` 开头的行做 `JSON.parse`，非法 JSON 行视为失败。
- 写出时机：结果类事件在对应 SQLite 事务 `COMMIT` 成功之后、发送 HTTP 响应之前同步写出；
  回滚或抛错未提交 → 不得输出结果类事件。`payment.callback.received` 在验签与报文归一化通过后、进入写事务前写出。
  因此客户端收到成功响应时，对应日志行已写入流。
- 实测补充（基线 `398ecae`）：`order.created`、`order.cancelled`、`order.status_changed`、`payment.callback.applied`（沙箱 `/pay`）等事件的字段集合与 §4 一致，均不含 `requestId`（`order.created` 除外）。

## 4. 关键路径事件契约（NFR-06 核心）

`level` 为契约要求的最低级别；`必填字段` 缺一即验收失败；未列出的附加字段不得包含 §3 禁止内容。

| 事件 `event` | `level` | 触发点（写事务提交后） | 必填字段 |
| --- | --- | --- | --- |
| `order.created` | info | `POST /api/orders`（及页面 `POST /orders`）成功；按卖家拆单时**每个订单一条**，共享同一 `requestId` | `requestId, orderId, orderNo, buyerId, sellerId, totalCents, itemCount, items`；`items` 为 `[{ productId, quantity, unitPriceCents, subtotalCents }]`（`title` 为可选附加字段，当前实现不输出） |
| `order.cancelled` | info | 待付款订单由买家经 `POST /api/orders/:id/actions` 或页面表单 `cancel` 取消（系统超时取消当前未实现；若未来增加，`actorId='system'`） | `orderId, orderNo, actorId, from, to`；`from='pending_payment'`，`to='cancelled'`，买家发起 `actorId=user.id` |
| `order.status_changed` | info | 非取消、非支付、非退款关闭的状态迁移：`start_delivery` / `confirm_receipt` / `open_after_sale` / `close_after_sale` | `orderId, orderNo, actorId, action, from, to` |
| `payment.callback.received` | info | 签名校验通过且 `normalizeCallbackPayload` 成功后（含后续重复/拒绝/订单不存在的回调），每次 webhook 回调一条 | `callbackToken`（值 `[REDACTED]`）、`orderNo, amountCents, status` |
| `payment.callback.applied` | info | webhook 首次合法且 `status='succeeded'` 的回调提交成功（订单 `pending_payment → paid`）；`/api/orders/:id/pay` 与页面 `/orders/:id/pay` 走同一入账函数 `applyPaymentCallback`，同样输出本事件 | `orderNo, providerTransactionId, amountCents, from, to`；`from='pending_payment'`，`to='paid'`；webhook 路径还必带 `callbackToken`（值 `[REDACTED]`），沙箱 `/pay` 路径不输出 `callbackToken`、也不输出 `received` |
| `payment.callback.duplicate` | info | 命中 `payment_callbacks` 幂等行（并发或重启后重复回调） | `orderNo, callbackToken, firstSeenAt`；`firstSeenAt` 取首次幂等行的 `received_at`；不重复入账、不输出 `applied` |
| `payment.callback.rejected` | warn | 合法签名回调被拒绝并落 `rejected` 幂等行（金额或订单不匹配） | `orderNo, callbackToken, code, reason`；`code` 取 `ERROR_CODES` 原值（`PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_ORDER_MISMATCH`）；`reason` 为对应可读消息（如 `支付金额与订单金额不一致`），不是错误码 |
| `refund.requested` | info | 退款写事务提交成功（试算通过后）；失败路径（`simulateFailure`）同样输出 | `orderId, orderNo, refundableCents, shipped, feeCents`；`shipped` 为布尔 |
| `refund.succeeded` | info | 退款成功且订单 `after_sale → cancelled` 提交成功 | `refundId, orderId, orderNo, amountCents, from, to`；`from='after_sale'`，`to='cancelled'` |
| `refund.failed` | **error** | 沙箱退款失败：`refunds(compensating)` 与 `refund_compensations(queued)` 已提交、订单保持 `after_sale` | `refundId, compensationId, orderId, orderNo, amountCents, reason`（`reason='REFUND_PROVIDER_FAILED'`）；实现另带同值附加字段 `code='REFUND_PROVIDER_FAILED'` |
| `refund.compensation.enqueued` | **error** | 与 `refund.failed` 同一失败事务提交后输出（告警）；API 路径 `POST /api/orders/:id/refunds` 已输出，页面表单路径当前缺失（见 §7.4） | `refundId, compensationId, orderId, orderNo, amountCents, reason` |
| `refund.compensated` | info | 管理员重试补偿成功：补偿队列 `resolved`、退款 `compensated`、订单 `after_sale → cancelled` 提交后 | `refundId, compensationId, orderId, orderNo, amountCents` |

补充规则：

- **互斥与唯一**：`cancel` 只输出 `order.cancelled`，不同时输出 `order.status_changed`；`pay_success` 只由
  `payment.callback.applied` 表达，不另输出 `order.status_changed`；`refund_closed` 只由 `refund.succeeded`
  （或补偿路径的 `refund.compensated`）表达。一次成功状态迁移只输出一条对应事件。
- **失败回调**：`status='failed'` 的首次合法回调写幂等行、订单保持 `pending_payment`，只输出 `payment.callback.received`
  （不输出 `applied`、不输出 `rejected`）；重复的 `failed` 回调按幂等命中输出 `payment.callback.duplicate`。
- **非 NFR-06 事件**：`authz.forbidden`、`complaint.escalated`、`complaint.resolved`、`server.started` 等按
  `logging.mjs` 与共享契约输出；每个 403 必须同时写 `audit_logs(action='authz.forbidden')` 与本事件。
- **回放算法**：按 `orderNo`（或 `orderId`）过滤该订单的全部事件，按 `ts` 升序（同毫秒按日志流出现顺序）即可重建：
  `order.created → payment.callback.received → payment.callback.applied → order.status_changed* → refund.requested →
  refund.succeeded | (refund.failed + refund.compensation.enqueued → refund.compensated)`；
  出现 `payment.callback.received` 而无后续 `applied/duplicate/rejected` 表示回调未完成（订单不存在等可重试）；出现
  `payment.callback.duplicate` 表示该令牌已入账，可从首次 `payment.callback.applied` 找回 `providerTransactionId`。
- **并发幂等**：同一 `callbackToken` 的 N 个并发回调，日志中 `payment.callback.applied` 恰好 1 条，其余为 `payment.callback.duplicate`。

## 5. 输入 / 输出契约（按入口）

日志输出不改变任何接口的输入与成功响应；输入/输出沿用 `contracts.md §5`、`§6`。

| 入口 | 输入 | 成功输出 | NFR-06 日志输出（按时间顺序） |
| --- | --- | --- | --- |
| `POST /api/orders`（页面 `POST /orders`） | `{ items?: [{ productId, quantity }], fulfillment? }` 或表单购物车/立即购买 | `201 { orders, orderIds, order, totalCents }` | `order.created` × 生成订单数（每单一条，同 `requestId`） |
| `POST /api/orders/:id/actions` | `{ action, reason? }`（HTTP 仅 `cancel/start_delivery/confirm_receipt/open_after_sale/close_after_sale`） | `200 { order }` | `cancel` → `order.cancelled`；其余四个 → `order.status_changed` |
| `POST /api/orders/:id/pay`（及页面 `POST /orders/:id/pay`） | 无 body（买家沙箱支付） | `200 { order, payment }` | `payment.callback.applied`（单条，不带 `callbackToken`；不输出 `payment.callback.received`） |
| `POST /api/payments/callback` | 签名原始体 + `x-payment-signature`（可带 `x-payment-token`） | 首次成功 `200 { result:'applied', duplicate:false, orderNo, status:'paid', providerTransactionId, amountCents, paidAt, order }`；`status='failed'` 首次回调 `200 { result:'applied', duplicate:false, orderNo, status:'failed', order }`；重复 `200 { result:'duplicate', duplicate:true, orderNo, status, callbackResult, firstSeenAt, order }`（首次记录为被拒绝时 `callbackResult='rejected'`） | 首次成功：`received → applied`；重复：`received → duplicate`；金额/订单不符：`received → rejected(warn)` 且响应 `409` 错误体；验签/报文非法：无 `payment.callback.*` |
| `POST /api/orders/:id/refunds` | `{ reason?, simulateFailure? }`（买家） | 成功 `200 { refund, order }`；沙箱失败 `202 { refund, compensation, order }` | 成功：`refund.requested → refund.succeeded`；失败：`refund.requested → refund.failed(error) → refund.compensation.enqueued(error)` |
| 页面 `POST /orders/:id/refunds` | 表单字段（含 `simulateFailure`） | 303 回 `/orders` | 成功：`refund.requested → refund.succeeded`；失败：`refund.requested → refund.failed(error)`（当前缺少 `refund.compensation.enqueued`，见 §7.4） |
| `POST /api/admin/compensations/:id/retry` | 无 body（admin） | `200 { compensation, refund, order }` | `refund.compensated` |

失败路径的 HTTP 错误响应统一为 `{ code, message, details?, error: { code, message, details? } }`（`errors.mjs` 的 `toHttpError`），
且**不得**输出对应成功结果事件（见 §6）。

## 6. 错误码契约（与日志/事务的对应）

| 错误码 | HTTP | 触发路径 | 事务副作用与日志 |
| --- | --- | --- | --- |
| `AUTH_SESSION_REQUIRED` | 401 | 未登录调用下单/支付/退款/补偿接口 | 无写入；无关键路径日志；`details.loginUrl='/profile'` |
| `VALIDATION_ERROR` / `CART_EMPTY` / `ORDER_EMPTY` / `CART_INVALID_QUANTITY` / `ORDER_FULFILLMENT_UNSUPPORTED` | 400 | 下单/退款入参非法、购物车为空、非 `campus_pickup` 履约 | 无写入；不输出 `order.created`/`refund.requested` |
| `FORBIDDEN` | 403 | 越权（非参与者、学生访问 `/api/admin/*`、HTTP 调 `pay_success`/`refund_closed` 等） | 必须写 `audit_logs(action='authz.forbidden')` 并输出 `authz.forbidden` 日志；无状态迁移事件 |
| `ORDER_INSUFFICIENT_STOCK` | 409 | 并发下单库存不足（`details.shortages=[{ productId, requested, available }]`） | 整单回滚、库存不变；**不输出** `order.created` |
| `ORDER_NOT_FOUND` / `COMPENSATION_NOT_FOUND` | 404 | 订单/补偿任务不存在（订单存在但调用方非买家/卖家/管理员时为 `403 FORBIDDEN`，不是 404） | 无写入；不输出结果事件（支付回调订单不存在时已输出 `received`，但不落幂等行、不输出 `applied/duplicate/rejected`） |
| `ORDER_INVALID_TRANSITION` | 409 | 非法订单状态迁移（含已付款直接取消） | 无写入；不输出 `order.cancelled`/`order.status_changed` |
| `ORDER_NOT_PAYABLE` / `ORDER_ALREADY_PAID` | 409 | 非 `pending_payment` 订单调用 `/api/orders/:id/pay` | 无写入；不输出 `payment.callback.applied` |
| `PAYMENT_INVALID_SIGNATURE` | 401 | 回调验签失败 | 无任何副作用、不消耗令牌；**不输出** `payment.callback.*` 事件 |
| `PAYMENT_TOKEN_MISSING` / `PAYMENT_CALLBACK_INVALID` | 400 | 回调报文不合法（`normalizeCallbackPayload` 失败） | 无写入；不输出 `payment.callback.*` 事件 |
| `PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_ORDER_MISMATCH` | 409 | 回调金额/订单不匹配 | 落 `payment_callbacks(result='rejected')`，订单不变；输出 `payment.callback.rejected(warn)`，`code` 为错误码原值 |
| `REFUND_NOT_ALLOWED` / `REFUND_AMOUNT_INVALID` / `REFUND_ALREADY_EXISTS` | 409/400/409 | 当前状态不可退、可退金额 ≤ 0、已有处理中退款 | 无写入；不输出 `refund.requested` 及后续事件 |
| `REFUND_PROVIDER_FAILED` | 目录码 502；沙箱失败接口对外返回 `202` 补偿 | 退款通道失败（`simulateFailure:true`） | 落 `refunds(compensating)` + `refund_compensations(queued)`；`refund.failed` 的 `reason` 记录 `REFUND_PROVIDER_FAILED`；API 路径输出 `refund.failed` 与 `refund.compensation.enqueued` 两条 error 告警 |
| `COMPENSATION_NOT_RETRYABLE` | 409 | 非 `queued` 补偿任务重试 | 无写入；不输出 `refund.compensated` |
| `DB_BUSY` / `DB_NOT_READY` | 503 | 写事务重试耗尽（`withWriteTransaction` 默认最多 6 次尝试）/ 数据库未就绪（`DB_NOT_READY` 为 `ERROR_CODES` 目录保留码，当前实现未显式抛出） | 回滚、无结果事件；不得用内存状态兜底 |
| `INTERNAL_ERROR` | 500 | 未预期异常 | 响应脱敏；不得把原始错误中的敏感值写入日志 |

## 7. 验收归属

### 7.1 本区块（P2.T13）验收条目（NFR-06）

自动化证据必须使用 Node.js 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:fs`、`node:os`、`node:path`），
`spawn(process.execPath, ['src/web/server.mjs'], { env: { ...process.env, DB_PATH: <临时目录>, PORT: '0', HOST: '127.0.0.1', LOG_LEVEL: 'info' } })`
启动**真实服务**并捕获其 stdout+stderr 逐行解析；禁止 stub/mock 日志器、禁止内存伪造数据库、禁止删除/跳过/改写为恒真测试。

| 验收编号 | 覆盖内容（NFR-06） | 归属 |
| --- | --- | --- |
| W1-AC1 | 真实下单后输出 `order.created`，必填字段齐全，金额为整数分，`orderNo/orderId` 可在 SQLite 中查到；按卖家拆单每单一条、同 `requestId` | P2.T13 |
| W1-AC2 | 支付回调首次 `received → applied(pending_payment→paid)`；同令牌重复/并发回调仅一条 `applied`，其余 `duplicate` 且带 `firstSeenAt`；金额/订单不符 `rejected(warn, code)`；验签失败/非法报文无 `payment.callback.*`；`/pay` 输出 `applied` | P2.T13 |
| W1-AC3 | 取消输出 `order.cancelled`；`start_delivery/confirm_receipt/open_after_sale/close_after_sale` 输出 `order.status_changed(action/from/to)`；非法迁移不输出状态事件 | P2.T13 |
| W1-AC4 | 退款成功 `refund.requested → refund.succeeded`；`simulateFailure` 返回 202 且输出 `refund.failed` + `refund.compensation.enqueued`（均 `level='error'`），管理员重试输出 `refund.compensated`；按 `orderNo` 可完整回放 | P2.T13 |
| W1-AC5 | 关键路径日志行为合法单行 JSON；`callbackToken` 值为 `[REDACTED]`；整条日志流不出现原始学号/手机号/令牌/密钥；`LOG_LEVEL=error` 仅保留 error 告警、`LOG_LEVEL=silent` 无输出 | P2.T13 |
| W1-AC6 | 服务重启后对同一订单继续支付/退款仍输出可回放的连续事件；失败回滚/4xx 路径不输出成功结果事件 | P2.T13 |

> 原计划由 P2.T13 单独交付的 `test/logging-replay.test.mjs` 在最终仓库中不存在；其在当时可自动化断言的部分已由后续波次的证据测试承担（§7.2），
> 未承担的部分列入 §7.4，不得视为已覆盖。

### 7.2 最终仓库中的实际证据映射（基线 `398ecae`，真实服务 + 临时 `DB_PATH`）

| 验收编号 | 实际证据文件 | 已断言内容 | 未覆盖 / 备注 |
| --- | --- | --- | --- |
| W1-AC1 | `test/cart-order.test.mjs`（L168-169） | 按卖家拆单两条 `order.created`，带 `requestId` 且与 `orderId` 对应；同用例验证订单/明细/支付落库与金额整数分 | 未逐字段断言 `buyerId/sellerId/totalCents/itemCount/items` 完整性；`items[].title` 未输出 |
| W1-AC2 | `test/payment-idempotent.test.mjs`（L188-207、L248-269） | `received/applied/duplicate/rejected` 计数与顺序；`rejected.level='warn'` 且 `code='PAYMENT_AMOUNT_MISMATCH'`；`applied` 的 `from/to/providerTransactionId/amountCents`；`callbackToken='[REDACTED]'`；日志流不含原始回调令牌与密钥；12 并发 HTTP 回调日志 `1 applied + 11 duplicate`；重启后重放仅 `duplicate` 且 `firstSeenAt` 等于重启前 `received_at`；验签失败/非法报文无 `payment.callback.*` | `/pay` 的 `applied` 日志不带 `callbackToken`（与 §4 一致）；签名失败无日志的断言通过事件总数间接验证 |
| W1-AC3 | `test/order-state.test.mjs`、`test/refund-compensation.test.mjs` | 六态迁移、取消回补库存与 `audit_logs(order.status_changed/order.cancelled)`；非法迁移 409 无写入 | `order.cancelled` / `order.status_changed` **结构化日志事件本身未被自动化断言**（仅实现输出，见 §7.4） |
| W1-AC4 | `test/refund-compensation.test.mjs`（L89-176） | `refund.requested`（info，`refundableCents/shipped/feeCents`）；`refund.succeeded`（`from/to/amountCents/refundId`）；`refund.failed` 与 `refund.compensation.enqueued` 均 `error` 且字段齐全；失败订单无 `refund.succeeded`；重启后管理员重试输出 `refund.compensated` | 页面表单失败路径缺 `refund.compensation.enqueued`（§7.4）；按 `orderNo` 完整回放无独立回放函数 |
| W1-AC5 | `test/payment-idempotent.test.mjs`；`test-support/harness.mjs` | `callbackToken` 脱敏、原始令牌与密钥不落日志；harness 对 `{` 开头行做 `JSON.parse` | 无 `LOG_LEVEL=error` / `LOG_LEVEL=silent` 的服务级测试；harness 静默忽略非法 JSON 行，未显式“非法 JSON 即失败”；未审计整条日志流的学号/手机号 |
| W1-AC6 | `test/payment-idempotent.test.mjs`（重启后 duplicate）、`test/refund-compensation.test.mjs`（重启后 compensated）、`test/persistence.test.mjs`（重启后幂等重放） | 重启后同一 `DB_PATH` 继续支付/退款/补偿仍输出可回放事件；失败或 4xx 不产生结果事件（部分） | 无“同一订单跨重启全链路事件流”专项断言 |

> 复核命令：仓库根目录执行 `npm test`（即 `node --test`）。2026-12-28 在 Node v24.21.0 上核对：17 个 `test/*.test.mjs`、34 个用例，34 通过 / 0 失败 / 0 跳过。

### 7.3 其他验收约束归属（本区块不实现，仅声明边界）

| 验收约束 | 归属区块（非 W1） | 最终证据文件 |
| --- | --- | --- |
| 复用校园统一身份认证、不新建独立密码体系 | auth | `test/auth.test.mjs`、`test/web-pages.test.mjs` |
| 真实持久化：`node:sqlite` + `DB_PATH` + 幂等迁移 + ≥3 张业务表、禁止 JSON blob/内存唯一数据源/硬编码样例数组、测试用临时 `DB_PATH` | db | `test/persistence.test.mjs` |
| 事务与并发：下单不超卖、支付回调不重复入账、并发用独立连接或并发 HTTP、不得用应用层全局锁代替数据库约束 | orders / payments | `test/concurrency.test.mjs`、`test/payment-idempotent.test.mjs` |
| 重启后账号、会话、商品、库存、购物车、订单、评价/投诉、幂等记录保留；会话不只存内存 | db / auth / web | `test/health-restart.test.mjs`、`test/persistence.test.mjs` |
| 测试真实性：启动真实服务或连接真实 SQLite，覆盖重启恢复、并发、索引搜索性能 | 全部区块 | 全部 `test/*.test.mjs` |
| `/products` 可见可提交搜索表单，`name="keyword"`，实际过滤 SQLite 结果 | web / catalog | `test/search.test.mjs`、`test/ui-smoke.test.mjs` |
| 首版仅校内自提、不接第三方物流 | catalog / orders | `test/catalog.test.mjs`、`test/cart-order.test.mjs` |
| 单图 ≤ 5 MB、总存储可水平扩展 | catalog | `test/catalog.test.mjs` |
| 不引入付费第三方、支付使用沙箱 | payments | `test/payment-idempotent.test.mjs` |
| 可运行实现 + 可执行 `node --test` 用例；根 `package.json` 含 `start`/`test`、`README.md`、`engines.node >= 24` | delivery | `package.json`、`README.md`、`node --test` |
| 浏览器页面 `/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile`、`/healthz`、`/readyz`；`/profile` 登录表单含 `studentId`/`name` 与登录按钮；未登录加购/下单引导登录 | web | `test/ui-smoke.test.mjs`、`test/web-pages.test.mjs`、`test/health-restart.test.mjs` |
| 测试文件在 `test/` 且 `.test.mjs`、仅内置模块、每文件 ≤ 300 行 | 全部区块 | 17 个 `test/*.test.mjs`（均 ≤ 300 行） |

### 7.4 已知偏差与遗留风险（截至基线 `398ecae`，本区块无权限修改范围外文件）

1. `order.created.items[]` 未输出可选的 `title` 字段（仅 `productId/quantity/unitPriceCents/subtotalCents`）。
2. 沙箱支付 `/api/orders/:id/pay` 与页面 `/orders/:id/pay` 只输出 `payment.callback.applied`，不输出 `payment.callback.received`，且不带 `callbackToken`。
3. 页面表单退款失败路径（`POST /orders/:id/refunds`）仅输出 `refund.failed`，缺少 `refund.compensation.enqueued` error 告警（API 路径完整）。
4. 系统超时自动取消待付款订单未实现，`order.cancelled` 仅由买家取消触发。
5. 无 `test/logging-replay.test.mjs`；`order.cancelled`/`order.status_changed` 的结构化日志、`LOG_LEVEL=error|silent` 过滤、跨重启同一订单完整回放均无专门自动化断言。
   其中 `order.cancelled`/`order.status_changed`/非法迁移不输出状态事件已由 P2.W1.LEAD 在 2026-12-28 用真实服务（临时 `DB_PATH`）手工复核输出正确；
   `LOG_LEVEL` 过滤由 `src/shared/logging.mjs` 的阈值逻辑保证（`error` 仅放行 `error` 级，`silent` 不放行任何级别），但无服务级自动化断言。
6. 服务运行期另有非关键路径日志使用 `LOG_EVENTS` 之外的字面量事件名：`report.exported`（管理报表导出）、`request.error`（未预期异常 500）、`page.action.error`（页面表单未预期异常 500）、`server.error`（启动失败时直写 stderr，无 `ts`）；`order.message.sent` 仅存在于未被 `slice-extras.mjs` 挂载的 `src/notice/routes.mjs` POST 处理器。它们不属于 NFR-06 关键路径事件，§4 的关键路径事件全部取自 `LOG_EVENTS`。
7. `ctx.logger` 为 `base: { service: 'web' }` 的根日志器（未按请求 `child({ requestId })`）；`requestId` 仅在 `order.created`（§4 必填）与 `request.error`/`page.action.error`/`order.message.sent` 中显式携带，§4 其他事件不含 `requestId`。
8. `DB_NOT_READY` 仅作为 `ERROR_CODES` 目录码存在，当前实现未显式抛出；`DB_BUSY` 由 `src/data/tx.mjs#withBusyRetry` 在 `SQLITE_BUSY/SQLITE_LOCKED` 重试耗尽后抛出。
9. 上述偏差不影响业务状态机/SQLite 不变量与现有 34 个测试；下游若依赖这些日志字段做回放或告警，须先按 §8 修订本契约并由对应文件主责补齐实现与测试。

## 8. 兼容性与变更规则

- 共享契约基线：`b318af0`（P1.CKPT）。`src/shared/**` 的导出、签名与运行时行为冻结；W1 交付仅对 `src/shared/logging.mjs` 头部注释与 `src/shared/README.md` 增补 NFR-06 说明做文档级对齐（无代码逻辑变化，对应 `a8e0b60` 的 W1 日志修订）。本区块不请求其他共享层变更；若下游需要新事件，必须先修订本文件并同步 `logging.mjs` 的所有者。
- 本文件由 P2.W1.LEAD 维护，最近一次修订依据当前分支 HEAD `398ecae`（P1.CKPT，在 `f22d800`/`a8e0b60` 之上纳入非 NFR-06 后继修复；`src/shared/logging.mjs`、`src/web/order-service.mjs`、`src/web/routes/{orders,payments,refunds,page-actions}.mjs`、`src/data/{payments,refunds}.mjs` 与证据测试均未变）完成：对齐共享层事实、实际证据归属、交付字段现状与已知偏差；不改变下游依赖的事件名、级别、错误码映射与脱敏规则。
- 下游实现 NFR-06 相关路径时，必须保持本文件 §2–§6 的导出、字段名、级别、提交时机与错误码映射不变；新增可选字段不得触发脱敏失败或泄露敏感值。
- 本区块内 P2.T13 的实现细节（文件划分、内部函数命名）不属于对外契约，下游不得直接依赖。
