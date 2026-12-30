# 第 4 波区块契约（P2.W4 · 双向评价与信用分 / 投诉工单自动升级 / 五页面浏览器交互）

> 本文件是第 4 波区块（P2.W4）的**唯一对外契约**。其他区块与下游只需阅读本文件、`docs/blocks/w3-contract.md`、`docs/blocks/w2-contract.md`、`docs/blocks/w1-contract.md` 与 `src/shared/contracts.md`，不需要了解本区块内部结构。

| 项 | 内容 |
| --- | --- |
| 区块 | P2.W4（第 4 波） |
| 唯一对外入口 | P2.W4.LEAD |
| 区块内任务切片 | P2.T8（评价与投诉工单）、P2.T12（浏览器可操作页面与 UI 冒烟） |
| 输入契约 | 第 3 波区块交付（P2.W3.JOIN）：`docs/blocks/w3-contract.md`、`src/web/**`、`src/data/**`、`src/auth/**`、`src/shared/**`（冻结）、`test-support/harness.mjs`、`package.json`、`README.md` |
| 已批准需求 | FR-09、FR-10、FR-15 |
| 输出契约 | 本文档 `docs/blocks/w4-contract.md` |
| 可运行交付 | `test/review-complaint.test.mjs`（AC-07）、`test/ui-smoke.test.mjs`（AC-11）；复用 W3 已交付的生产模块 `src/data/reviews.mjs`、`src/data/complaints.mjs`、`src/data/users.mjs`、`src/web/routes/{orders,complaints,pages,page-actions,page-admin-actions}.mjs`、`src/web/pages/**`、`src/web/server.mjs` |
| 验收标准 | AC-07、AC-11（见 §5） |

## 1. 范围与边界

**在范围内**
- **FR-09 双向评价与信用分**：交易完成（订单状态 `completed`）后买家与卖家互评；评分 1–5 影响被评人信用分；同一订单每人只能评价一次（并发与重启后依然成立）。
- **FR-10 投诉工单与自动升级**：登录用户（买家）可对商品或卖家发起投诉工单；工单超过处理时限（SLA）由后台定时扫描或管理端惰性扫描自动升级为 `escalated`（升级到运营管理员）；管理员可查看并处理工单，全流程写只追加审计。
- **FR-15 浏览器可操作页面**：`npm start` 启动的真实 HTTP 服务提供 `/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile` 真实 HTML 页面；列表页 `keyword` 搜索表单真实过滤 SQLite；个人中心提供校园统一身份认证登录表单（`studentId`、`name`）；未登录查看购物车/订单、加购或下单时引导登录；移动端可正常操作。

**非目标 / 边界**
- 不新增 npm 依赖，不使用前端框架或浏览器脚本构建步骤；仅 Node.js 24 内置模块（`node:sqlite`、`node:http`、`node:test` 等）。
- 不新建独立密码体系：浏览器登录表单仍为学号 + 姓名（+ 可选手机号）的校园统一身份认证沙箱，不包含 `type="password"` 字段。
- 不修改冻结的 `src/shared/**` 契约与 W2/W3 已有对外签名；不新增 schema 迁移，评价、投诉直接复用 W2/W3 已创建的 `reviews`、`complaints`、`users`、`audit_logs`、`sessions` 等表。
- 首版仅支持校内自提（`campus_pickup`）；支付仍为沙箱；不写密钥或 `.env`。
- 本区块不新增对外 API/页面路由：FR-09、FR-10、FR-15 的对外接口完全沿用 `docs/blocks/w3-contract.md` §2 中已声明的路由与语义；W4 的交付物是用真实服务与临时 SQLite 固定这些语义的可执行验收证据。

## 2. 对外接口

### 2.1 进程与脚本（沿用 W3，W4 验收覆盖）

| 项 | 契约 |
| --- | --- |
| `package.json` | `"type":"module"`、`"engines":{"node":">=24"}`、`"scripts":{"start":"node src/web/server.mjs","test":"node --test"}`，无 `dependencies`/`devDependencies` |
| `npm start` | 启动 `src/web/server.mjs`：尊重 `HOST`、`PORT`（`PORT=0` 随机端口）、`DB_PATH`（SQLite 文件，启动时幂等迁移）、`UPLOAD_DIR`；输出包含实际整数端口的一行 `server.started` JSON 日志 |
| `npm test` | `node --test` 自动发现 `test/*.test.mjs`，测试只使用 Node.js 内置模块，真实 `spawn` 服务进程并各自使用 `os.tmpdir()` 下的临时 `DB_PATH`/`UPLOAD_DIR`，结束清理 |
| 数据唯一事实源 | `DB_PATH` 指向的 SQLite 文件（WAL）；评价、信用分、投诉、工单升级/处理状态与审计均落库，进程内不保存业务状态 |

### 2.2 FR-09 评价接口（`/api/orders/:id/reviews`）

| 方法与路径 | 鉴权 | 输入 | 成功输出 |
| --- | --- | --- | --- |
| `GET /api/orders/:id/reviews` | 订单买家或卖家（其他登录用户 403 + 审计） | 路径参数 `id` 或 `orderNo` | `200 {reviews:[{id,orderId,reviewerId,revieweeId,reviewerRole:'buyer'\|'seller',rating,comment,creditDelta,createdAt}]}`，按 `createdAt ASC, id ASC` |
| `POST /api/orders/:id/reviews` | 订单买家或卖家 | `{rating: 1..5, comment?: string}`（`comment` 去除首尾空白，最长 500 字，空串视为 `null`） | `201 {review, creditDelta, revieweeCreditScore}` |

**领域规则**
- 仅 `status='completed'` 的订单可评价；未完成订单（待付款/已付款/待交付/售后中/已取消）返回 `409 REVIEW_NOT_ALLOWED`。
- 方向由评价人身份唯一决定：买家评价 → 被评人为卖家（`reviewerRole='buyer'`）；卖家评价 → 被评人为买家（`reviewerRole='seller'`）；双向各一次，合计最多 2 条/订单。
- **每人每单一次**：业务预检 + SQLite 唯一约束 `UNIQUE(order_id, reviewer_id)` 双重保证；重复提交（含多请求并发）返回 `409 REVIEW_ALREADY_EXISTS`，不新增评价、不重复调整信用分。
- **信用分**：初始 100，范围 `0..150`；在同一 `BEGIN IMMEDIATE` 写事务内插入评价并调整被评人 `users.credit_score`，结果夹取到 `[0,150]`。评分增量：`1 → -5`、`2 → -2`、`3 → 0`、`4 → +2`、`5 → +5`。
- 浏览器页面动作 `POST /orders/:id/reviews`（表单字段 `rating`、`comment`）调用同一领域服务 `createReview`；成功 `303 /orders`，失败按 `AppError.status` 重渲染错误页；`403` 交统一错误处理写审计。`GET /orders` 展示订单已有评价与 `completed` 订单的评价表单。

### 2.3 FR-10 投诉工单接口

| 方法与路径 | 鉴权 | 输入 | 成功输出 |
| --- | --- | --- | --- |
| `POST /api/complaints` | 登录 | `{targetType:'product'\|'seller', productId?（targetType=product 必填）, sellerId?（targetType=seller 必填）, orderId?, reason}`；`reason` 长度 1–1000 | `201 {complaint:{id,complainantId,targetType,targetProductId,targetSellerId,orderId,reason,status:'open',slaDueAt,escalatedAt:null,handledBy:null,resolution:null,resolvedAt:null,handlingDurationMs:null,createdAt,updatedAt}}` |
| `GET /api/complaints` | 登录 | 无 | `200 {complaints}`：仅当前登录用户本人发起的工单（按创建时间倒序） |
| `GET /api/admin/complaints?status=` | admin（未登录 401；学生 403 + 1 条 `authz.forbidden` 审计） | 可选 `status` 过滤 | `200 {complaints}`：**先执行超时升级扫描**再返回全部工单；`status` 可取 `open/processing/escalated/resolved/rejected` |
| `POST /api/admin/complaints/:id/resolve` | admin | `{resolution（必填，1–1000 字）, status?:'resolved'\|'rejected'（默认 resolved）, reason?}` | `200 {complaint, from, to, orderNo}`；工单记录 `handled_by`、`resolution`、`resolved_at`、`handling_duration_ms` |
| `POST /complaints`（浏览器表单动作） | 登录（未登录 `303 /profile?next=%2Fprofile`） | 同 `POST /api/complaints` 字段 | 成功 `303 /profile`；`/profile` 展示当前用户「我的投诉」及状态/处理结果 |
| `POST /admin/complaints/:id/resolve`（浏览器表单动作） | admin | 同管理员处理接口 | 成功 `303 /admin` |

**状态机与 SLA 自动升级**
- 状态值：`open`、`processing`、`escalated`、`resolved`、`rejected`。允许迁移：`open → processing/escalated/resolved/rejected`；`processing → escalated/resolved/rejected`；`escalated → processing/resolved/rejected`；`resolved`、`rejected` 为终态（再处理返回 `409 COMPLAINT_INVALID_TRANSITION`）。
- 创建时 `status='open'`，`slaDueAt = createdAt + complaintSlaMs`；`complaintSlaMs = COMPLAINT_SLA_HOURS × 3600000`（默认 24 小时，可由环境变量覆盖）；同时写 `complaint.created` 审计。
- **自动升级**：服务启动后每隔 `COMPLAINT_SWEEP_INTERVAL_MS`（默认 60000 ms，最小 100 ms）调用 `escalateOverdueComplaints`；`GET /api/admin/complaints` 前亦惰性调用。满足 `status IN ('open','processing') AND escalated_at IS NULL AND sla_due_at <= now` 的工单在 `BEGIN IMMEDIATE` 事务内条件更新为 `status='escalated'`、`escalated_at=now`（条件 `WHERE ... AND escalated_at IS NULL` 保证并发/重复扫描只升级一次），并追加 `complaint.escalated` 审计（`actorRole='system'`、`reason='SLA_TIMEOUT'`、前后状态、`slaDueAt/escalatedAt`）与 `complaint.escalated` 结构化日志。
- **管理员处理**：在写事务内校验状态迁移，更新工单并追加 `complaint.resolved` 审计（`actorId=adminId`、`actorRole='admin'`、前后状态、`resolution`、`handlingDurationMs`、`resolvedAt`）；升级后的工单 `from='escalated'`、`to='resolved'|'rejected'`。
- `assignedRole` 语义为运营管理员（`admin`）；`GET /api/admin/complaints?status=escalated` 即运营管理员待处理队列。

### 2.4 FR-15 浏览器页面（真实 HTML，`text/html; charset=utf-8`）

所有页面均为完整 `<!doctype html>` 文档，包含 `<meta name="viewport" content="width=device-width, initial-scale=1">`、响应式换行样式（`flex-wrap:wrap`）与真实可点击的 `<a>`/`<form>`/`<button>`，动态内容全部 HTML 转义，不依赖前端脚本。

| 页面 | 匿名访问 | 已登录访问与可完成的基础操作 |
| --- | --- | --- |
| `GET /` | `200`：导航链接（`/products`、`/cart`、`/orders`、`/profile`）、`keyword` 搜索入口、最新在售商品；空库提示去发布商品 | 同左，显示当前用户与（admin 时）`/admin` 链接 |
| `GET /products` | `200`：可见且可提交的 `<form method="get" action="/products">`，字段 `keyword`（`type="search"`）、`category`、`department`、`minPrice`、`maxPrice`、`sort` 与 `<button type="submit">搜索</button>`；结果实时查询 SQLite 仅展示 `on_sale` 商品，含商品详情链接、分页与「未找到符合条件的商品」空态；非法参数 `400` 仍渲染搜索表单 | 同左 |
| `GET /products/:id` | `200`：标题、描述、成色、价格、分类/院系、校区、库存、卖家与图片；可售时提供加购表单 `POST /cart/items`（字段 `productId`、`quantity`）与提交按钮；不存在或不可见 `404` HTML | 同左；卖家本人/管理员可查看非 `on_sale` 商品 |
| `GET /cart` | `303 Location: /profile?next=/cart`（引导登录） | `200`：购物车明细、`POST /cart/items/:productId/update`（`quantity`）改数量表单、`POST /cart/items/:productId/remove` 移除表单、`POST /orders` 提交订单表单 |
| `GET /orders` | `303 Location: /profile?next=/orders`（引导登录） | `200`：买家「我买到的」/卖家「我卖出的」分组，展示订单号、状态、金额、明细、支付/取消/备货/确认自提/售后/退款/评价/站内消息表单与历史 |
| `GET /profile` | `200`：校园统一身份认证登录表单 `<form method="post" action="/auth/login">`，必填 `studentId`、`name`，可选 `phone`，`<button type="submit">登录</button>`；无密码字段 | `200`：脱敏资料（不出现原样学号/手机号）、`POST /auth/logout` 退出表单、`POST /products` 发布商品（`multipart/form-data`）、「我的商品」、「我的投诉」 |

**表单动作与登录引导**

| 动作 | 未登录 | 成功 | 失败 |
| --- | --- | --- | --- |
| `POST /auth/login` | — | `303` 到 `next`（仅允许单个 `/` 开头的站内路径，否则 `/profile`），`Set-Cookie: sid=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=…` | 按 `AppError.status`（如 400/401/409）重渲染登录表单与错误信息，不设置 Cookie |
| `POST /auth/logout` | `303 /profile` 清 Cookie | 撤销 SQLite 会话，`303 /profile`，`Set-Cookie` `Max-Age=0` | — |
| `POST /cart/items`、`POST /cart/items/:productId/update\|remove`、`POST /cart/clear` | `303 /profile?next=%2Fcart`（或等价 `next=/cart` 编码形式） | `303 /cart` | 按 `AppError.status` 重渲染错误页（含错误码） |
| `POST /orders` | `303 /profile?next=%2Forders`，不产生订单 | `303 /orders`，SQLite 事务内扣减库存并生成 `pending_payment` 订单 | 库存不足等 `409` 重渲染错误页 |
| `POST /orders/:id/pay\|actions\|refunds\|messages\|reviews` | `303 /profile?next=%2Forders` | `303 /orders` | 按 `AppError.status` 重渲染错误页；403 交统一错误处理写审计 |

**会话与移动端**
- 浏览器会话使用 `sid` Cookie（HttpOnly、SameSite=Lax），会话存储于 SQLite `sessions` 表；服务重启后原 Cookie 仍可访问 `/orders`、`/profile`、`/cart`。
- 移动端（以 iPhone Mobile UA 访问验证）：所有页面 HTTP 200、包含 viewport 元信息与响应式换行布局，搜索结果、加购/改数量、提交订单、支付与查看订单等表单/按钮均可提交。

### 2.5 模块集成导出（签名沿用 W2/W3，供测试与下游复用）

- `src/data/reviews.mjs`：`createReview(db, { orderId, reviewerId, rating, comment?, now? }) → { review, creditDelta, revieweeCreditScore }`；`listByOrder(db, orderId) → review[]`；`listByReviewee(db, revieweeId, { limit? })`；`listByReviewer(db, reviewerId)`；`findById(db, id)`；默认导出 `reviews`。
- `src/data/complaints.mjs`：`createComplaint(db, { complainantId, targetType, productId?, sellerId?, orderId?, reason, complaintSlaMs?, slaMs?, ip?, now? }) → complaint`；`escalateOverdueComplaints(db, { now?, ip? }) → [{ complaint, previousStatus, slaDueAt, escalatedAt, orderNo }]`；`resolveComplaint(db, { complaintId, adminId, resolution, status?, reason?, ip?, now? }) → { complaint, from, to, auditId, orderNo }`；`listByUser(db, complainantId)`；`listAll(db, { status? })`；`findById(db, id)`；默认导出 `complaints`。
- `src/shared/complaint.mjs`（冻结）：`COMPLAINT_TRANSITIONS`、`canTransitionComplaint(from, to)`、`assertComplaintTransition(from, to)`、`computeSlaDueAt(createdAt, slaMs)`、`isComplaintOverdue(row, now?)`、`shouldEscalateComplaint(row, now?)`、`buildEscalationPatch(row, now?)`。
- `src/web/server.mjs`：`startServer({ env?, routeDir?, exitOnSignal? }) → Promise<{ server, db, config, logger, port, close }>`、`loadRoutes(dir?)`。
- 测试夹具 `test-support/harness.mjs`：`makeTempEnv`、`startServer`、`call`、`postForm`、`postMultipart`、`login`、`withDb`、`publishAndApprove`、`sleep`。

## 3. 数据持久化契约

| 表 | W4 关注字段与约束 |
| --- | --- |
| `reviews` | `id` PK、`order_id` FK→`orders(id)`、`reviewer_id`/`reviewee_id` FK→`users(id)`、`reviewer_role IN ('buyer','seller')`、`rating` 整数 `1..5`、`comment`、`credit_delta` 整数 `-5..5`、`created_at`；**`UNIQUE(order_id, reviewer_id)`**；索引 `idx_reviews_reviewee(reviewee_id, created_at DESC)` |
| `complaints` | `id` PK、`complainant_id` FK→`users(id)`、`target_type IN ('product','seller')`、`target_product_id`/`target_seller_id`/`order_id` FK、`reason`、`status IN ('open','processing','escalated','resolved','rejected')`、`sla_due_at`、`escalated_at`、`handled_by`、`resolution`、`resolved_at`、`handling_duration_ms >= 0`、`created_at`、`updated_at`；CHECK 保证 product 投诉带 `target_product_id`、seller 投诉带 `target_seller_id`；索引 `idx_complaints_status_sla(status, sla_due_at)`、`idx_complaints_complainant(complainant_id, created_at DESC)`、`idx_complaints_resolved(resolved_at)` |
| `users` | `credit_score` 初始 100，评价事务内更新并夹取到 `[0,150]` |
| `audit_logs` | 只追加（UPDATE/DELETE 触发器拒绝）；W4 相关动作：`complaint.created`、`complaint.escalated`、`complaint.resolved`、`authz.forbidden`（越权评价/查看或处理投诉时恰好 1 条） |
| `sessions` | 浏览器登录 Cookie 对应的服务端会话；重启后保留 |

- 写事务：评价创建与信用分调整、投诉创建、超时升级、管理员处理均在 SQLite `BEGIN IMMEDIATE` 写事务内原子完成；并发重复评价由唯一约束 + 事务兜底，并发超时扫描由条件更新 `escalated_at IS NULL` 兜底，不依赖进程内全局锁。
- 重启持久化：服务停止并以同一 `DB_PATH` 重启后，账号信用分、评价、投诉（含 `escalated`/`resolved` 状态、`resolution`、`handledBy`、`resolvedAt`、`handlingDurationMs`）、审计记录、会话与订单均保留；超时扫描在重启后继续生效。

## 4. 错误码

唯一来源 `ERROR_CODES`（`src/shared/errors.mjs`）；错误响应体 `{ code, message, details?, error:{code,message,details?} }`；浏览器表单动作按同一 `status` 重渲染 HTML 错误页（或对 401 做 `303` 登录引导）。

| 错误码 | HTTP | 触发与副作用 |
| --- | --- | --- |
| `REVIEW_INVALID_RATING` | 400 | `rating` 非 1–5 整数（含 0、6、小数、非数字字符串）；无写入 |
| `VALIDATION_ERROR` | 400 | 评价 `comment` 超 500 字/含控制字符；投诉 `reason` 为空或超 1000 字、`resolution` 超 1000 字、`status` 非 `resolved/rejected`；无写入 |
| `AUTH_SESSION_REQUIRED` / 其他 `AUTH_*` | 401 | 未登录或会话无效访问评价/投诉/运营接口；不写 403 审计 |
| `FORBIDDEN` | 403 | 非订单参与者评价/查看评价；学生访问 `/api/admin/complaints*`、`/admin*`；`details.audit=true`，每次恰好追加 1 条 `authz.forbidden` 审计 |
| `ORDER_NOT_FOUND` | 404 | 评价目标订单不存在；无写入 |
| `REVIEW_NOT_ALLOWED` | 409 | 订单状态不是 `completed`；无写入 |
| `REVIEW_ALREADY_EXISTS` | 409 | 同一订单同一评价人重复/并发评价（业务预检或 `UNIQUE(order_id, reviewer_id)`）；不重复调信用分 |
| `COMPLAINT_INVALID_TARGET` | 400 | `targetType` 非 `product/seller`、投诉商品/卖家不存在、关联 `orderId` 不存在；无写入 |
| `COMPLAINT_NOT_FOUND` | 404 | 管理员处理不存在的工单；无写入 |
| `COMPLAINT_RESOLUTION_REQUIRED` | 400 | 管理员处理缺少/空白 `resolution`；无写入 |
| `COMPLAINT_INVALID_TRANSITION` | 409 | 工单当前状态不允许迁移到目标状态（如已 `resolved` 再次处理、并发处理时状态已变化）；无写入 |

## 5. 切片职责与验收归属

| 切片 | 职责 | 主责文件 | 验收 / 证据 |
| --- | --- | --- | --- |
| **P2.T8** 评价与投诉工单 | 验证 FR-09 双向评价与信用分（完成态限制、评分校验、每人每单一次、并发唯一、重启保留）；验证 FR-10 投诉工单（商品/卖家对象、本人隔离、SLA 配置、定时与惰性超时自动升级、幂等审计、管理员处理与终态约束、重启保留） | `test/review-complaint.test.mjs`（复用 `src/data/reviews.mjs`、`src/data/complaints.mjs`、`src/web/routes/{orders,complaints}.mjs`） | **AC-07**：`node --test test/review-complaint.test.mjs` |
| **P2.T12** 浏览器可操作页面 | 验证 FR-15：`npm start` 入口声明、五个浏览器页面真实 HTML、`/products` 可见可提交 `keyword` 搜索表单并真实过滤 SQLite、`/profile` 登录表单（`studentId`/`name`、无密码字段）、未登录查看购物车/订单/加购/下单引导登录、登录后浏览→加购→查看购物车→下单→支付→查看订单、退出登录、移动端 UA 可操作、重启后会话/订单/搜索保留 | `test/ui-smoke.test.mjs`（复用 `src/web/server.mjs`、`src/web/routes/**`、`src/web/pages/**`） | **AC-11**：`node --test test/ui-smoke.test.mjs` |

### 5.1 验收命令与证据要求（仓库根目录执行，命令必须原样通过）

| 验收 | 命令 | 证据文件 | 必须断言的真实场景（真实 `src/web/server.mjs` 进程 + 临时 `DB_PATH`） |
| --- | --- | --- | --- |
| AC-07（FR-09/FR-10，P2.T8） | `node --test test/review-complaint.test.mjs` | `test/review-complaint.test.mjs`（2 个用例） | **FR-09**：未完成订单 `409 REVIEW_NOT_ALLOWED`、未登录 `401`、不存在订单 `404`、非参与者 `403` + 恰好 1 条审计；completed 订单买家评卖家 5 星 → `creditDelta=+5`、卖家信用分 105；重复评价 `409 REVIEW_ALREADY_EXISTS` 且信用分不重复增加；非法评分 `400 REVIEW_INVALID_RATING`；卖家 5 并发评价 → 恰好 1×201 + 4×409、买家信用分仅 `-2` → 98、评价表恰好 2 行；服务重启后评价列表、信用分、会话保留且重复评价仍 409。**FR-10**：投诉对象/原因校验 `400`；商品投诉与卖家投诉 `201 open`、`slaDueAt=createdAt+1h`；`GET /api/complaints` 仅本人可见；学生访问管理端 `403` + 审计；直接把 `sla_due_at` 改到过去后后台定时扫描自动升级为 `escalated` 且 `complaint.escalated` 审计恰好 1 条（`actorRole=system`、`reason=SLA_TIMEOUT`），未超时工单不升级；管理端列表惰性升级；处理缺结果 `400 COMPLAINT_RESOLUTION_REQUIRED`、非法状态 `400 VALIDATION_ERROR`、成功 `from=escalated → resolved` 且 `handledBy/resolvedAt/handlingDurationMs` 落库、`complaint.resolved` 审计落库、重复处理 `409 COMPLAINT_INVALID_TRANSITION`、不存在 `404`；重启后工单状态/处理结果/审计/会话保留且超时扫描继续自动升级新工单 |
| AC-11（FR-15，P2.T12） | `node --test test/ui-smoke.test.mjs` | `test/ui-smoke.test.mjs`（1 个用例） | `package.json` 声明 `start=node src/web/server.mjs`、`test=node --test`、`engines.node>=24`、无依赖；匿名 `GET /`、`/products`、`/products/:id`、`/profile` 均 200 完整 HTML + viewport + 响应式换行；`/products` 含 `method="get" action="/products"` 的 `keyword` 搜索表单，`?keyword=线性代数` 仅展示命中商品（共 1 件）不展示未命中商品，`?category=数码&maxPrice=100` 过滤生效，无结果提示且保留表单；详情页加购表单与 `productId/quantity`；匿名 `GET /cart`、`/orders` 303 到 `/profile?next=…`，匿名 `POST /cart/items`、`POST /orders` 303 引导登录且订单表 0 行；`/profile` 登录表单含 `studentId`、`name`、登录按钮且无密码字段；移动端 UA 访问 `/`、`/products`、`/products/:id`、`/profile`、`/cart`、`/orders` 均可操作；登录失败 400 重渲染且无 Cookie，成功 303 `/cart` + `sid` HttpOnly/SameSite=Lax；已登录 `/profile` 脱敏（不含原学号）；加购 → `/cart` 小计 37.60 → `POST /orders` 303 `/orders`、SQLite 订单 `total_cents=3760`、库存 5→3 → `/orders` 展示订单号/待付款/支付表单 → 表单支付后变已付款；重启后原 Cookie 仍可打开 `/orders`、`/profile`，`/products?keyword=` 仍过滤 SQLite；退出登录清 Cookie 后旧 Cookie 访问 `/cart` 被引导登录 |

### 5.2 测试真实性规则（适用于全部 W4 证据文件）

- 仅使用 Node.js 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:fs`、`node:os`、`node:path`、`node:url` 等）；无 npm 依赖、无 stub/fake/mock、无内存数据库或 `sampleProducts()` 样例数组。
- 两个测试文件均位于 `test/`、以 `.test.mjs` 结尾、各自不超过 300 行；每个用例自建 `os.tmpdir()` 临时目录作为 `DB_PATH`/`UPLOAD_DIR`，通过 `test-support/harness.mjs` 启动真实 `src/web/server.mjs` 进程并用 `fetch`/表单提交交互，用独立 `DatabaseSync` 连接核对落库结果与构造超时数据，结束时停止进程并清理临时目录；不写仓库 `data/`、不依赖固定端口或执行顺序；未使用 `skip`/`todo`，未弱化任何断言。
- 可独立执行：`node --test test/review-complaint.test.mjs` 与 `node --test test/ui-smoke.test.mjs` 均不依赖其他测试文件、不依赖全量测试的执行结果。

## 6. 兼容性、变更规则与 LEAD 验收记录

- 输入契约 `docs/blocks/w3-contract.md` 及更早的 W1/W2 契约保持不变；`src/shared/**` 冻结未改；W3 既有对外路由、字段、错误码、审计动作与日志事件未变更；W2/W3 既有测试（`test/auth.test.mjs`、`test/permission-403.test.mjs`、`test/persistence.test.mjs`、`test/web-pages.test.mjs` 等）保持通过。
- 下游与后续区块只需依赖本文件 §2–§5：FR-09 评价以 `POST/GET /api/orders/:id/reviews` 与 `createReview` 为准；FR-10 投诉以 `/api/complaints`、`/api/admin/complaints*` 与 `complaints` 导出为准；FR-15 页面以 §2.4 的 URL、表单字段与跳转语义为准；`src/web/**` 内部页面 HTML 细节不属于对外契约。新增对外接口/错误码/表结构/审计字段须先由 LEAD 修订本文件。
- 本区块未修改任何生产代码文件，未新增 npm 依赖，未写入 `.env` 或密钥；仅新增两份验收测试与本契约文档。
- 本次 LEAD 全量验证（Node.js v24.21.0）：
  - `node --test test/review-complaint.test.mjs`：**2 个用例全部通过，0 失败，0 跳过**。
  - `node --test test/ui-smoke.test.mjs`：**1 个用例全部通过，0 失败，0 跳过**。
  - `node --test`（全量，含后续区块新增测试）：**17 个测试文件 / 34 个用例全部通过，0 失败，0 取消，0 跳过，0 todo**（约 3.5s）。
  - `npm start` 入口（`src/web/server.mjs`）在测试夹具中以临时 `DB_PATH`、`HOST=127.0.0.1`、`PORT=0` 实际启动并输出 `server.started`，全部页面与接口经真实 HTTP 访问验证。
