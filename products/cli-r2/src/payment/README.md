# src/payment — 支付与退款回调模块（P2.T6）

范围：FR-06、FR-07、NFR-03、NFR-07。仅使用 Node.js 24 内置模块（`node:sqlite`、`node:crypto`）。

## 文件

| 文件 | 职责 |
| --- | --- |
| `signature.mjs` | 对回调**原始字节**做 HMAC-SHA256 签名/验签（常量时间比较，`x-payment-signature: sha256=<hex>`）。 |
| `callback.mjs` | `processPaymentCallback` / `sandboxPay`：验签 → 解析 → 单个 SQLite 写事务内按 `payment_callbacks UNIQUE(provider, callback_token)` 幂等去重、校验金额与 `pending_payment`、更新 `payments`/`orders`、写 `order_events` 与 `audit_logs`。 |
| `refund.mjs` | `refundOrder`：按订单金额与已发货状态计算可退金额（整数分，已发货一次性扣 500 分）；成功在同一写事务更新退款/支付/订单/事件/审计；失败在同一写事务写入 `refunds(status='compensating')`、`refund_compensation_queue` 与 `alerts(refund_failed, critical)`。 |
| `compensation.mjs` | `retryRefundCompensation` / `listDueCompensations` / `compensationSummary`：补偿队列重试；成功结算退款并关闭告警，失败指数退避并在达到上限后置 `dead` 且再次告警。 |
| `order-lookup.mjs` | 订单行查询与公开序列化。 |
| `index.mjs` | 统一导出入口，可被测试/服务 `import`。 |

## 关键不变量

- 验签绑定**原始请求体字节**，任何重新序列化/空白改动都会返回 401 `PAYMENT_SIGNATURE_INVALID`。
- 幂等记录持久化在 `payment_callbacks`；重复令牌且载荷哈希一致时返回首次持久化的响应（`duplicate: true`），不重复入账、不重复发货；服务重启后依然生效。
- 同一令牌不同载荷返回 409 `PAYMENT_CALLBACK_TOKEN_CONFLICT`；金额不符 409 `PAYMENT_AMOUNT_MISMATCH`；非待支付订单 409 `PAYMENT_ORDER_NOT_PAYABLE`。
- 所有资金/状态变更都在 `withWriteTransaction`（`BEGIN IMMEDIATE` 或嵌套 SAVEPOINT）内完成，不使用进程内全局锁。
- 退款失败一定进入补偿队列并产生 `critical` 告警；补偿重试幂等（已解决条目返回 `alreadyResolved: true`）。

## 使用示例

```js
import { processPaymentCallback, retryRefundCompensation } from './src/payment/index.mjs';

processPaymentCallback(db, { rawBody, signature, env, requestId });
retryRefundCompensation(db, { refundNo, success: true, actorId: null });
```

真实 HTTP 入口（`POST /api/payments/callback`、`POST /api/orders/:id/refund`）由 `src/web/routes-orders.mjs` 挂载，底层共享同一套 `payment_callbacks` / `refunds` / `refund_compensation_queue` 表与事务约束。
