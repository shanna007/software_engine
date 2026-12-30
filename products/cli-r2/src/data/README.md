# 数据模型与持久化模块（P2.T10，`src/data/**`）

本目录是 SQLite 持久化访问层：数据模型目录、启动迁移校验、同步写事务、整数分守卫与分领域仓储。
物理表结构仍由 `src/shared/schema/**`（迁移 1→3，`LATEST_SCHEMA_VERSION=3`）创建；本模块不新增迁移、
不引入 npm 依赖、不使用进程内 Map/数组保存业务状态。所有数据都在 `DB_PATH` 指向的 SQLite 文件中。

覆盖需求：NFR-02（整数分）、NFR-03（SQLite 写事务/唯一约束/幂等）、NFR-07（全量持久化/重启恢复）。

## 1. 文件

| 文件 | 职责 |
|---|---|
| `model.mjs` | 声明式数据模型：表分组、金额列（含 `typeof(col)='integer'` 守卫列）、唯一键、41 个命名索引、5 个触发器、只追加表 |
| `database.mjs` | `openDatabase`/`migrate` 转出、`bootstrapDataLayer({env})`、`inspectSchema`、`checkDataModel`、`assertDataModel`、`checkDatabaseIntegrity`、`getDataLayerStatus`、`closeDataLayer` |
| `transaction.mjs` | `writeTransaction(db, fn, {retries})`（`BEGIN IMMEDIATE`/嵌套 SAVEPOINT + SQLITE_BUSY 有限重试）、`readTransaction`、`isBusyError` |
| `money.mjs` | `cents`/`positiveCents`/`moneyInput`/`assertMoneyRow`/`withYuanView`/`countNonIntegerMoneyRows`/`checkMoneyInvariants`/`assertMoneyInvariants`，并转出共享整数分运算 |
| `repositories/identity.mjs` | `provisionUser`、`findUserBy*`、`setUserRole`、`adjustCreditScore`、会话计数/列表/撤销/心跳，并转出共享 `createSession`/`rotateSessionByRefreshToken` 等 |
| `repositories/catalog.mjs` | `insertProduct`、`moderateProduct`、`reserveStock`、`releaseStock`、`setStock`、`listPublishedProducts`、购物车 `addCartItem`/`setCartItemQuantity`/`removeCartItem`/`clearCart`/`listCartRows` |
| `repositories/orders.mjs` | `insertOrder`、`markOrderPaid`、`cancelOrder`（回补库存）、`transitionOrder`、`appendOrderEvent`、订单/明细/事件查询 |
| `repositories/payments.mjs` | `ensurePaymentForOrder`、`markPaymentSucceeded/Failed`、`recordPaymentCallback`（`UNIQUE(provider, callback_token)` 幂等）、`findPaymentCallback`、退款/补偿队列、`insertAlert` |
| `repositories/governance.mjs` | `insertMessage`、`insertReview`（同事务更新信用分）、`insertComplaint`、`appendComplaintEvent`、`insertAlert`、转出审计 `appendAuditLog`/`listAuditLogs`/`appendPermissionDeniedAudit` |
| `layer.mjs` | `createDataLayer({env, dbPath, now, pii, seed})` 门面：一键打开→迁移→空库种子→校验，返回 `{db, repositories, verify(), close()}` |
| `index.mjs` | 统一 barrel 导出 |

## 2. 用法

```js
import { createDataLayer, writeTransaction } from '../data/index.mjs';
import { AppError, ERROR_CODES } from '../shared/index.mjs';

const layer = createDataLayer({ env: process.env }); // 读取 DB_PATH，迁移幂等，空库种子 4 件商品
const { db, repositories: { catalog, orders, payments } } = layer;

// 一次写事务内完成：条件扣库存（不超卖）+ 建单；任一失败整批回滚
const order = writeTransaction(db, () => {
  if (!catalog.reserveStock(db, { productId: 1, quantity: 1 })) {
    throw new AppError(ERROR_CODES.STOCK_INSUFFICIENT); // 或返回 false 由外层处理
  }
  return orders.insertOrder(db, {
    buyerId: 2, sellerId: 1, goodsAmountCents: 2800,
    items: [{ productId: 1, title: '高等数学', conditionGrade: 'good', unitPriceCents: 2800, quantity: 1 }],
  });
});

// 支付回调幂等：新令牌写入、重复令牌返回首次结果、同令牌异载荷 409（payloadHash = sha256(原始请求体)）
payments.recordPaymentCallback(db, {
  callbackToken: 'cb-1', orderId: order.id, orderNo: order.order_no, amountCents: 2800,
  payloadHash: sha256Hex, result: 'applied', httpStatus: 200, response: { applied: true },
});

layer.verify(); // { ok, model, integrity, money } —— 结构/完整性/整数分不变量
layer.close();
```

## 3. 关键不变量

- **整数分（NFR-02）**：`money.mjs` 只接受安全整数分；元输入经 `moneyInput`→`parseYuanToCents`（BigInt）。`checkDataModel` 检查真实 DDL 中金额列的 `typeof(col) = 'integer'` 守卫；`checkMoneyInvariants` 校验 `orders.goods = SUM(order_items.subtotal)`、`payments.amount = orders.total`、`orders.refunded = SUM(成功退款)`。
- **事务与并发（NFR-03）**：所有写操作都在 `writeTransaction` 内；`reserveStock` 是单条条件 `UPDATE ... WHERE stock >= ?`；`recordPaymentCallback` 在 `BEGIN IMMEDIATE` 内先查后插并依赖 `UNIQUE(provider, callback_token)`；`markOrderPaid`/`transitionOrder` 用 `WHERE status = ?` 条件更新。没有任何进程级锁。
- **迁移与重启（NFR-07）**：`createDataLayer`→`bootstrapDataLayer`→共享 `bootstrapDatabase` 打开 `DB_PATH`、幂等迁移 1→3、仅在 `products` 为 0 行时种子。启动后用 `checkDataModel` 对照真实 `sqlite_master`/`PRAGMA`，缺失表/索引/触发器/唯一键/金额守卫即抛 `DB_MIGRATION_FAILED` 并关闭连接。
- **幂等与唯一约束**：`users.student_id_hash`（账号绑定）、`sessions.access_token_hash/refresh_token_hash`（令牌）、`cart_items(user_id, product_id)`、`orders.order_no`、`order_items(order_id, product_id)`、`payments.order_id`、`payment_callbacks(provider, callback_token)`、`refunds.refund_no`、`refund_compensation_queue.refund_id`、`reviews(order_id, reviewer_id|reviewer_role)`、`complaints.complaint_no`。
- **审计只追加**：`audit_logs` 的 UPDATE/DELETE 被触发器拒绝；`database.mjs` 启动校验要求触发器存在。

## 4. 验证

- 验收命令：`node --test test/money-integer.test.mjs`、`node --test test/persistence.test.mjs`、`node --test test/concurrency.test.mjs`（均通过真实服务与真实 SQLite 文件执行）。
- 本目录额外以独立连接/worker 线程实测：12 个连接抢 4 件库存恰好 4 成功；8 个并发同令牌回调仅 1 次写入；8 个并发不同令牌抢付同一订单仅 1 次成功且仅 1 条 `pay` 事件/1 条回调记录；重启后行数与整数分不变量保持一致。
