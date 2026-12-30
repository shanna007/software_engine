# src/order — 订单状态机模块（P2.T5 / FR-05 / NFR-07）

## 职责
- `state-machine.mjs`：在 `src/shared/order-state.mjs` 六态迁移表之上补充领域副作用描述：目标状态、时间戳列
  （`paid_at` / `delivery_started_at` / `completed_at` / `after_sale_at` / `cancelled_at`）、审计动作、
  待付款取消回补库存、系统专属动作，以及按身份过滤的可用动作。纯函数，非法迁移抛 `ORDER_INVALID_TRANSITION`。
- `service.mjs`：订单状态动作业务接口（`performAction` / `getOrder` / `listOrders` / `availableActions`），
  负责登录态（401）、参与者/身份鉴权（403 + 只追加 `authz.forbidden` 审计）、状态机预校验（409），
  然后委托 `src/data/orders.mjs#applyOrderAction` 在单个 SQLite 写事务内完成状态变更、库存回补与迁移审计。
- `index.mjs`：统一出口（状态机工具 + 领域服务）。

## 六态与合法迁移
| 当前状态 | 动作 | 目标状态 | 允许身份 |
| --- | --- | --- | --- |
| `pending_payment` 待付款 | `pay_success`（系统） / `cancel` | `paid` / `cancelled` | system / buyer |
| `paid` 已付款 | `start_delivery` / `open_after_sale` | `pending_delivery` / `after_sale` | seller / buyer |
| `pending_delivery` 待交付 | `confirm_receipt` / `open_after_sale` | `completed` / `after_sale` | buyer / buyer |
| `completed` 已完成 | `open_after_sale` | `after_sale` | buyer |
| `after_sale` 售后中 | `close_after_sale` / `refund_closed`（系统） | `completed` / `cancelled` | seller、admin / system |
| `cancelled` 已取消 | —（终态） | — | — |

## 关键语义
- 非法状态迁移（含未知/缺失动作）返回 `409 ORDER_INVALID_TRANSITION`，订单状态保持不变。
- 越权（系统专属动作经用户接口触发、非参与者、身份不允许该动作）返回 `403 FORBIDDEN`，并追加恰好一条
  `audit_logs(action='authz.forbidden', object_type='endpoint', order_no=…)`。
- 待付款取消在同一写事务内条件更新状态并回补库存，写 `order.cancelled` 审计；已付款订单不能直接取消。
- 数据库 `orders.status` 的 `CHECK` 约束与六态枚举一致，绕过状态机直接写入非法状态会被 SQLite 拒绝。
- 不引入进程内 Map/锁，全部状态存于 `DB_PATH` 指向的 SQLite 文件，服务重启后可恢复。

## 验收
```bash
node --test test/order-state.test.mjs
node --test test/persistence.test.mjs
```
