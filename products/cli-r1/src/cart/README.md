# src/cart — 购物车与下单模块（P2.T4 / FR-04 / NFR-03 / NFR-05）

## 职责
- `service.mjs`：购物车读取/加购/改量/移除/清空与批量下单的业务接口层，负责登录态要求、请求体校验与响应视图。
- `routes.mjs`：`/api/cart*` 与 `POST /api/orders` 路由定义（`{ method, path, handler }`，与 `src/web/router.mjs` 契约一致）。
- 持久化全部复用 `src/data` 的 SQLite 仓储与 `withWriteTransaction`（`BEGIN IMMEDIATE`），本目录不持有任何进程内业务状态或全局锁。

## 关键语义
- 加购为绝对数量 upsert（1–999，整数），商品须 `on_sale` 且库存充足；失败不改变购物车。
- 下单在单个 SQLite 写事务内完成：按 DB 当前价格以整数分计价 → 校验上架/库存 → 条件扣减库存 →
  按卖家拆单写 `orders` / `order_items` / `payments` / `audit_logs` → 移除已下单购物车项。
- 任一商品库存不足或下架：整单回滚、返回 `409 ORDER_INSUFFICIENT_STOCK` 与 `details.shortages`，不静默改量或改价。
- 仅支持校内自提（`campus_pickup`），其它履约方式返回 `400 ORDER_FULFILLMENT_UNSUPPORTED`。
- 未登录访问返回 `401 AUTH_SESSION_REQUIRED`，并携带 `details.loginUrl = '/profile'`。

## 验收
```bash
node --test test/cart-order.test.mjs
node --test test/concurrency.test.mjs
```
