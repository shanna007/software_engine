# src/review — 评价与投诉工单模块（FR-09 / FR-10）

零依赖、基于 Node.js 24 `node:sqlite` 的评价与投诉领域模块，复用 `src/shared/**`
的迁移（`003-governance` 已创建 `reviews` / `complaints` / `complaint_events` /
`audit_logs` 表）、错误码、校验器、序列化器与事务助手。

## 文件

| 文件 | 职责 |
|---|---|
| `policy.mjs` | 评价角色/信用分增量（5→+2 … 1→-2）、24h 投诉 SLA 与升级/处理状态策略 |
| `review-repository.mjs` | 评价与信用分的参数化 SQL（订单查找、插入评价、更新信用分、评分聚合） |
| `review-service.mjs` | 双向评价：仅订单买卖双方、仅 `completed` 订单、每人每单一次、事务内更新信用分；评价资格/概览/汇总 |
| `complaint-repository.mjs` | 投诉工单、事件流水、SLA 超时查询与统计 SQL |
| `complaint-service.mjs` | 发起投诉（商品/卖家）、我的/运营队列、幂等超时升级、管理员处理、后台 SLA 巡检器 |
| `pages.mjs` | 服务端渲染 HTML：`/complaints`、`/complaints/admin`、`/orders/:id/reviews`（移动端可用、无 JS 依赖） |
| `routes-api.mjs` | JSON API 路由 |
| `routes-pages.mjs` | 浏览器表单页面路由（未登录 303 到 `/profile?next=...`） |
| `routes.mjs` | `registerReviewRoutes(router, ctx)` 统一挂载入口 |
| `index.mjs` | 桶导出 |

## 关键规则

- **FR-09**：同一订单买家评卖家、卖家评买家，各一次；`reviews` 表
  `UNIQUE(order_id, reviewer_id)` 与 `UNIQUE(order_id, reviewer_role)` 由 SQLite
  最终兜底，应用层映射为 `409 REVIEW_ALREADY_EXISTS`。评价插入与被评人
  `users.credit_score` 更新在同一 `BEGIN IMMEDIATE` 写事务内提交；订单未完成返回
  `409 REVIEW_NOT_ALLOWED`（`details.status`）；非参与方 `403 ORDER_FORBIDDEN`。
- **FR-10**：`POST /api/complaints` 创建 `open` 工单，`due_at = created_at + 24h`，
  写入 `complaint_events(created)` 与 `audit_logs(complaint.create)`。超时巡检
  `sweepOverdueComplaints(db, { now })` 只升级 `open`/`processing` 且
  `due_at <= now` 的工单（条件更新 + 状态过滤，重复/并发调用幂等），写入
  `escalated_at`、`complaint_events(escalated, actor_id=NULL)` 与
  `audit_logs(complaint.escalate, actor_role='system')`。`startComplaintSlaWatcher`
  可在启动时立即巡检并按间隔重复（定时器 `unref`，不阻塞进程退出）。
- **运营处理**：`resolveComplaint` 支持 `resolve` / `reject` / `close`，仅
  `open`/`processing`/`escalated` 可流转，否则 `409 COMPLAINT_INVALID_TRANSITION`；
  更新状态、`resolved_at`、`resolution`，写入事件与 `audit_logs(complaint.resolve)`。
- 所有写操作走 `withWriteTransaction`（`BEGIN IMMEDIATE`），跨进程/多连接一致。

## 挂载（可选，不修改现有入口）

```js
import { registerReviewRoutes } from './src/review/index.mjs';
// app = createApp(...) 之后
registerReviewRoutes(app.router, app.ctx);
```

挂载后提供的路由：

- 页面：`GET/POST /complaints`、`GET /complaints/admin`、
  `POST /complaints/admin/:id/resolve`、`GET/POST /orders/:idOrOrderNo/reviews`
- API：`POST/GET /api/orders/:idOrOrderNo/reviews`、`GET /api/me/reviews`、
  `POST/GET /api/complaints`、`GET /api/complaints/:id`、
  `GET /api/admin/complaints`（先执行 SLA 巡检再列出全部工单与统计）、
  `POST /api/admin/complaints/:id/resolve`

现有 `src/services/interaction-service.mjs` 与 `src/web/routes-interaction.mjs`
保持兼容，本模块的导出名（`createReview`、`createComplaint`、`listComplaints`、
`sweepOverdueComplaints`、`resolveComplaint`）与其语义一致，可逐步替换为直接引用。

## 最小调用示例

```js
const review = createReview(db, { user, idOrOrderNo: order.id, input: { rating: 5, comment: '很好' } });
const ticket = createComplaint(db, { user, input: { targetType: 'product', productId, subject, description } });
const escalated = sweepOverdueComplaints(db, { now: new Date() });
const resolved = resolveComplaint(db, { admin, id: ticket.id, input: { action: 'resolve', resolution: '已协调' } });
```

验收用例见 `test/review-complaint.test.mjs`（AC-07）。
