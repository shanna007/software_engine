# src/payment — 支付与退款回调模块（P2.T6）

覆盖 **FR-06**（支付回调验签 + 持久化幂等去重）、**FR-07**（退款试算 + 失败补偿队列与告警）、
**NFR-03**（SQLite 写事务）与 **NFR-07**（重启后可恢复）。本模块是 `src/data/payments.mjs`、
`src/data/refunds.mjs` 之上的领域编排层：**不重复实现表结构与事务**，只负责验签、报文归一化、
事务调用、结果映射、日志/告警与只读查询，因此与 `src/web/routes/payments.mjs`、`src/web/routes/refunds.mjs`
共享同一套 SQLite 表（`payments`、`payment_callbacks`、`refunds`、`refund_compensations`）和同一份幂等结果。

## 文件

| 文件 | 职责 |
| --- | --- |
| `callback.mjs` | `parseCallbackRequest`（原始体 HMAC-SHA256 验签 → JSON 解析 → 归一化）、`handlePaymentCallback`（幂等入账 + 日志 + HTTP 语义）、`payWithSandbox`（`/api/orders/:id/pay` 沙箱支付）、`readPaymentHeader` |
| `refund.mjs` | `quoteRefundForOrder`（纯试算）、`previewRefund`（只读试算）、`requestRefund`（退款申请 / 沙箱失败入补偿队列 + 两条 error 告警）、`retryRefundCompensation`（管理员重试补偿） |
| `repo.mjs` | 只读视图：`getPayment*`、`getCallbackRecord`、`hasCallbackRecord`、`listOrderCallbacks`、`getRefund`、`listOrderRefunds`、`getActiveRefund`、`getCompensation*`、`listCompensationQueue` |
| `index.mjs` | 统一出口（扁平函数 + `paymentService.{callback,refund,repo}` + 默认导出） |

## 行为契约

### 支付回调（FR-06）

1. **先验签、后解析**：`x-payment-signature: sha256=<hex(HMAC-SHA256(secret, 原始请求体字节))>`；
   签名错误/缺失/篡改抛 `401 PAYMENT_INVALID_SIGNATURE`，零写入、不消耗 `callbackToken`。
2. **报文校验**：合法签名但缺令牌 → `400 PAYMENT_TOKEN_MISSING`；非法 JSON、金额非正整数分、
   `status` 非 `succeeded|failed`、成功回调缺 `providerTransactionId` → `400 PAYMENT_CALLBACK_INVALID`，零写入。
3. **幂等去重**：`applyPaymentCallback` 在单个 `BEGIN IMMEDIATE` 写事务内查 `payment_callbacks` 主键：
   - 首次 `succeeded`：写幂等行（`applied`）+ `payments → succeeded` + `orders pending_payment → paid` + `payment.succeeded` 审计；
   - 首次 `failed`：只写幂等行，订单保持 `pending_payment`；
   - 金额/订单不符：写 `rejected` 幂等行，订单/支付不变，返回 `409 PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_ORDER_MISMATCH`；
   - 重复（同令牌任意报文、并发、多连接、服务重启后）：命中持久化行返回 `200 duplicate`，**不重复入账、不重复扣库存/发货**。
4. **日志**（`logger.info/warn`，`callbackToken` 由日志器自动替换为 `[REDACTED]`）：
   `payment.callback.received` / `applied` / `duplicate` / `rejected`。
5. **沙箱支付**：`payWithSandbox` 复用 `payOrderSandbox`，生成签名回调后走同一个 `applyPaymentCallback`。

### 退款与补偿（FR-07）

- 可退金额（整数分）：未发货（`paid`）100%；已发货/已交付（`pending_delivery`、`completed`）90%，扣 10% 履约手续费；
  待付款/已取消 `409 REFUND_NOT_ALLOWED`；已有 `pending/compensating` 退款 `409 REFUND_ALREADY_EXISTS`。
- 成功：同一写事务 `refunds(succeeded)` + 订单 `after_sale → cancelled` + `refund.succeeded` 审计；
  日志 `refund.requested`(info)、`refund.succeeded`(info)。
- 沙箱失败（`simulateFailure: true`）：同一写事务 `refunds(compensating)` + `refund_compensations(queued)`，
  订单保持 `after_sale`；`requestRefund` 返回 `202` 并输出 **error 级** `refund.failed` 与
  `refund.compensation.enqueued` 两条告警（含 `refundId`、`compensationId`、`orderNo`、`amountCents`、`reason`）。
- 管理员重试：`retryRefundCompensation` 单事务完成补偿 `queued → resolved`（`attempts+1`）、
  退款 `compensating → compensated`、订单 `after_sale → cancelled`，日志 `refund.compensated`(info)；
  非 `queued` 抛 `409 COMPENSATION_NOT_RETRYABLE`，不存在抛 `404 COMPENSATION_NOT_FOUND`。

## 用法示例

```js
import { handlePaymentCallback, payWithSandbox, previewRefund, requestRefund,
  retryRefundCompensation, signCallbackBody, createLogger } from '../payment/index.mjs';

const logger = createLogger({ level: config.logLevel });

// POST /api/payments/callback：rawBody 必须是原始请求体字节/字符串
const { statusCode, body } = handlePaymentCallback(ctx.db, {
  rawBody: ctx.rawBody, headers: ctx.req.headers, secret: ctx.config.paymentWebhookSecret,
  ip: ctx.clientIp, logger,
});

// POST /api/orders/:id/pay（鉴权/越权审计由调用方先完成）
payWithSandbox(ctx.db, { orderId, buyerId, secret: ctx.config.paymentWebhookSecret, ip: ctx.clientIp, logger });

// POST /api/orders/:id/refunds（成功 200 / 沙箱失败 202 + error 告警）
previewRefund(ctx.db, orderId); // 只读试算
requestRefund(ctx.db, { orderId, requestedBy, reason, simulateFailure: false, ip: ctx.clientIp, logger });

// POST /api/admin/compensations/:id/retry（仅管理员）
retryRefundCompensation(ctx.db, { compensationId, adminId, ip: ctx.clientIp, logger });
```

## 不变量

- **唯一事实源**：`DB_PATH` 指向的 SQLite 文件；本模块无进程内 Map/数组缓存、无应用层全局锁。
- **事务**：回调入账、退款、补偿重试全部在 `src/data` 的 `withWriteTransaction`（`BEGIN IMMEDIATE`）内完成，
  依赖 `payment_callbacks.callback_token` 主键、`payments.order_id UNIQUE`、条件 `UPDATE ... WHERE status = ?`
  与 `idx_refunds_active_order` 部分唯一索引兜底。
- **重启恢复**：幂等记录、支付单、退款与补偿队列均落表，服务重启后重复回调仍返回 `duplicate`。
- **边界**：本模块不注册 HTTP 路由、不做登录鉴权；路由与鉴权分别由 `src/web/routes/*.mjs` 与 `src/security/**` 负责。
