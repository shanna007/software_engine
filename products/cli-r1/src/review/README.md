# src/review — 评价与投诉工单模块（FR-09 / FR-10）

本模块是 P2.T8 的前端/接口切片：把「交易完成后双向互评、评价影响信用分、每人每单一次」与
「买家对商品/卖家发起投诉工单、超过处理时限自动升级到运营管理员、管理员处理并审计」沉淀为
可独立组合的领域策略、应用服务、后台扫描器与 HTTP 路由。持久化全部落在 `node:sqlite`
（`reviews` / `complaints` / `audit_logs` / `users.credit_score`），不引入任何第三方依赖。

## 文件

| 文件 | 说明 |
| --- | --- |
| `policy.mjs` | 纯规则：参与方/双向映射、订单完成校验、评分→信用分增量、投诉对象校验、SLA 计算、结案状态迁移、超时判定 |
| `service.mjs` | 应用服务：`submitReview` / `listOrderReviews` / `fileComplaint` / `listMyComplaints` / `sweepOverdueComplaints` / `listComplaintsForAdmin` / `handleComplaint`；编排审计与结构化日志 |
| `sweeper.mjs` | `createComplaintSweeper({ db, intervalMs, logger })`：可启停的超时扫描器，`start/stop/sweep`，默认 60s、最小 100ms（与 `COMPLAINT_SWEEP_INTERVAL_MS` 契约一致） |
| `routes.mjs` | `routes` / `reviewRoutes` / `complaintRoutes`，契约同 `src/web/router.mjs`（`{ method, path, handler }`） |
| `index.mjs` | 统一出口 |

## 业务规则

### FR-09 双向评价

- 仅 `completed` 订单可评；`submitReview` 的 `orderId` 可为订单主键或订单号，判定顺序固定为 404（订单不存在）→ 403（非参与者）→ 409（未完成 `REVIEW_NOT_ALLOWED`）→ 400（评分非法）。
- 只有订单买家/卖家可评价或查看评价；路人 `403 FORBIDDEN`（`details.audit=true`，由统一错误处理写唯一一条 `authz.forbidden` 审计）。
- 买家评卖家（`reviewerRole=buyer`），卖家评买家（`reviewerRole=seller`）。
- 评分必须为 1–5 的整数，否则 `400 REVIEW_INVALID_RATING`；评价内容可选，最长 500 字。
- 信用分增量：`1 → -5`、`2 → -2`、`3 → 0`、`4 → +2`、`5 → +5`，夹在 `0..150`。
- 同一订单每人只能评价一次：写事务内检查 + `UNIQUE(order_id, reviewer_id)`，并发下恰好 1 个 `201`、其余 `409 REVIEW_ALREADY_EXISTS`，信用分只调整一次。
- 评价插入与信用分调整在同一 SQLite 写事务中完成，重启后保留。

### FR-10 投诉工单

- 登录用户（买家）可对 `product`（`productId`）或 `seller`（`sellerId`）发起投诉，可附带 `orderId`；原因 1–1000 字。
- 对象类型/对象不存在返回 `400 COMPLAINT_INVALID_TARGET`；原因为空返回 `400 VALIDATION_ERROR`。
- 工单初始 `open`，`slaDueAt = now + COMPLAINT_SLA_HOURS`（默认 24h）；创建与 `complaint.created` 审计同事务。
- 超时（`open`/`processing`、未升级、`sla_due_at <= now`）由后台扫描器自动升级为 `escalated`，记录 `escalated_at` 并写唯一一条 `complaint.escalated` 审计（`actor_role=system`、`reason=SLA_TIMEOUT`）；条件 `UPDATE` 保证只升级/审计一次。
- 管理员列表与处理前做惰性升级；工单列表对学生按本人隔离，学生访问管理接口 `403` 并审计。
- 管理员结案仅允许 `resolved`（默认）或 `rejected`，必须填写处理结果，记录 `handled_by` / `resolved_at` / `handling_duration_ms` 并写 `complaint.resolved` 审计；重复处理 `409 COMPLAINT_INVALID_TRANSITION`。

## HTTP 路由

| 方法 | 路径 | 成功响应 |
| --- | --- | --- |
| GET | `/api/orders/:id/reviews` | `200 { reviews }` |
| POST | `/api/orders/:id/reviews` `{ rating, comment? }` | `201 { review, creditDelta, revieweeCreditScore }` |
| POST | `/api/complaints` `{ targetType, productId?, sellerId?, orderId?, reason }` | `201 { complaint }` |
| GET | `/api/complaints` | `200 { complaints }`（仅本人） |
| GET | `/api/admin/complaints?status=` | `200 { complaints }`（先惰性升级） |
| POST | `/api/admin/complaints/:id/resolve` `{ resolution, status? }` | `200 { complaint, from, to, orderNo }` |

错误码：`AUTH_SESSION_REQUIRED`(401)、`FORBIDDEN`(403)、`ORDER_NOT_FOUND`/`COMPLAINT_NOT_FOUND`(404)、
`VALIDATION_ERROR`/`REVIEW_INVALID_RATING`/`COMPLAINT_INVALID_TARGET`/`COMPLAINT_RESOLUTION_REQUIRED`(400)、
`REVIEW_NOT_ALLOWED`/`REVIEW_ALREADY_EXISTS`/`COMPLAINT_INVALID_TRANSITION`(409)。

## 组合方式

`src/web/server.mjs` 已通过 `src/data/complaints.mjs` 与 `src/web/routes/*.mjs` 提供等价能力的在线路由与扫描器；
如需切换到本模块，只需在路由装配时合并 `routes`，并用下面的扫描器替换 `setInterval`：

```js
import { createComplaintSweeper, routes } from './src/review/index.mjs';

const sweeper = createComplaintSweeper({ db, intervalMs: config.complaintSweepIntervalMs, logger }).start();
// 关闭服务时：sweeper.stop();
```

## 验收

```bash
node --test test/review-complaint.test.mjs
```

测试启动真实 `src/web/server.mjs` 进程并使用临时 `DB_PATH`，覆盖：未完成不可评、路人 403 审计、评分校验、
双向评价与信用分增减、并发重复评价只成功一次、重启后评价/信用分/会话保留、投诉创建与隔离、
定时扫描与惰性升级（只升一次并审计）、管理员结案/重复处理/404、重启后工单/审计保留且扫描继续工作。
