# src/order — 订单状态机模块（P2.T5 / FR-05 / NFR-07）

六态订单状态机与 SQLite 写事务持久化：

`pending_payment → paid → awaiting_delivery → completed ⇄ after_sale → cancelled`

| 文件 | 职责 |
| --- | --- |
| `state-machine.mjs` | 纯领域状态机：迁移表、操作者角色约束、`ORDER_INVALID_TRANSITION`(409) / `ORDER_FORBIDDEN`(403) 判定 |
| `order-repository.mjs` | `node:sqlite` 访问 `orders` / `order_items` / `order_events` / `products`，释放预占库存，条件 UPDATE（`status + version` 乐观并发保护） |
| `order-service.mjs` | `applyOrderAction`：单个 `BEGIN IMMEDIATE` 事务内完成状态行更新、取消回补库存、订单事件、审计日志；`refund` 复用退款核心逻辑 |
| `index.mjs` | 统一导出入口 |

```js
import { applyOrderAction, allowedActions, transitionOrder } from '../order/index.mjs';

allowedActions('pending_payment');            // ['pay', 'cancel']
transitionOrder('completed', 'complete');     // throws AppError(ORDER_INVALID_TRANSITION, 409)
applyOrderAction(db, { user, idOrOrderNo: orderNo, input: { action: 'cancel', reason: '不想要了' } });
```

所有状态均从 SQLite 读取与写回，不使用进程内 Map/数组缓存；金额字段沿用整数分，不涉及浮点运算。
