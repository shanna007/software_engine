# 第 4 波区块契约（P2.W4 · 统一入口）

> 版本 `w4/1.0` · 状态：已交付，供 P3.GATE 与下游消费。
> 输入契约：第 3 波区块交付 `P2.W3.JOIN`（`docs/blocks/w3-contract.md` w3/1.0 + W2 交付的 `src/shared/**`、`src/services/**`、`src/web/**` 与既有验收证据）。
> 本区块对**外**只提交本文档；其他区块与下游无需了解 W4 内部切片划分，只按本文第 2–4 节调用既有页面/API、运行第 5 节验收命令即可。本文档文件范围：`docs/blocks/w4-contract.md`。

## 1. 区块边界与切片（内部组织，对外透明）

| 项 | 内容 |
|---|---|
| 区块 | `P2.W4`，唯一对外入口 `P2.W4.LEAD` |
| 输入 | `P2.W3.JOIN`：`docs/blocks/w3-contract.md`（w3/1.0）；W2 已交付的评价/投诉服务与路由（`src/services/interaction-service.mjs`、`src/web/routes-interaction.mjs`）、五页面 Web 应用（`src/web/server.mjs`、`pages.mjs`、`shop-pages.mjs`、`routes-*.mjs`）及共享契约 `src/shared/**` |
| 输出 | 面向 AC-07 / AC-11 的可独立执行 `node --test` 验收证据（1 个新增证据文件 + 1 个既有证据文件复核）、本契约文档 |
| 接口承诺 | **零新增/零破坏**：W4 不新增也不修改任何 HTTP 路由、共享契约、数据库迁移或页面模板；对外页面、JSON API、错误码、数据形状与 `w2-contract.md` §3–§5、`w3-contract.md` 完全一致（`schemaVersion=3`，迁移 001–003 不变） |
| 下游关系 | P3.GATE 以第 5 节验收命令 + 宿主门禁逐条复核；下游只依赖 W2 既有页面/API 与本契约验收归属 |
| 禁止 | 进程内 Map/数组或硬编码样例冒充持久化；stub/fake/mock 测试；npm 依赖；密钥/`.env`；跨出工作目录读写；删除/跳过/改写为恒真测试 |

**本区块 2 个任务切片**

| 切片 | 需求 | 职责 | 对外可验证结果 | 证据文件 |
|---|---|---|---|---|
| `P2.T8` 双向评价与投诉工单升级 | FR-09 / FR-10 | 复核并锁定：订单完成后买卖双方互评、评价写入同一事务并更新被评人信用分、同订单每人仅一次（应用层 + SQLite 唯一约束）；投诉工单（商品/卖家）落库并带 24h SLA，超时自动升级至运营队列、管理员处理、重启保留 | `POST /api/orders/:idOrOrderNo/reviews`、`POST/GET /api/complaints`、`GET /api/admin/complaints`、`POST /api/admin/complaints/:id/resolve` | `test/review-complaint.test.mjs`（新增） |
| `P2.T12` 五个浏览器可操作页面 | FR-15 | 复核并锁定：`npm start` 启动真实 `src/web/server.mjs`，五个页面可打开且真实来自 SQLite；浏览器登录表单；`/products` 可见可提交的 `keyword` 搜索与组合筛选；未登录访问/加购/下单引导登录；登录→加购→提交订单→订单可查；重启后会话与订单仍在；移动端 viewport 与响应式布局 | `GET /`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile` 及对应表单动作 | `test/ui-smoke.test.mjs`（复核通过） |

## 2. 对外接口（与 `w2-contract.md` §3、`w3-contract.md` §2 一致，按 W4 验收视角摘要）

### 2.1 进程与交付包
- `package.json`：`scripts.start="node src/web/server.mjs"`、`scripts.test="node --test --test-force-exit --test-timeout=30000"`、`engines.node=">=24"`、`type="module"`；无 dependencies。
- `node src/web/server.mjs` 读取 `DB_PATH`（必填）、`PORT`（默认 3000，`0` 随机）、`HOST`（默认 `127.0.0.1`）、`ADMIN_STUDENT_IDS`、`UPLOAD_DIR`（可选，默认 `DB_PATH` 同级 `uploads/`）等环境变量；启动输出 `server.listening`（含 `host`、`port`、`schemaVersion:3`）。
- 启动：`bootstrapDatabase` 打开 SQLite → 幂等迁移 001–003（账号/会话、商品/库存、订单/支付、消息/评价/投诉/审计等业务表 + `product_fts`）→ 空库（`products` 0 行）写入 4 件 `published`、`stock>0` 种子商品；非空库不重复种子。
- `README.md` 写明 `npm start` / `npm test`、环境变量、页面与 API。

### 2.2 评价接口（FR-09，真实 HTTP JSON API）
| 方法 路径 | 鉴权 | 请求 | 成功 | 失败 |
|---|---|---|---|---|
| `POST /api/orders/:idOrOrderNo/reviews` | 已登录且为该订单买家或卖家 | `{rating: 1..5 整数, comment?: ≤500 字符}` | `201 {review: publicReview}`；同事务内给被评人加信用分：5→+2、4→+1、3→0、2→-1、1→-2（夹在 0..1000） | 未登录 401 `AUTH_REQUIRED`；订单不存在 404 `ORDER_NOT_FOUND`；非买卖双方 403 `ORDER_FORBIDDEN`；订单未 `completed` 409 `REVIEW_NOT_ALLOWED`（`details.status`）；同一方重复评价 409 `REVIEW_ALREADY_EXISTS`（`details.orderId`）；评分/评论非法 400 `VALIDATION_ERROR` |

- 评价角色由订单关系判定：买家评卖家 `reviewerRole='buyer'`、被评人 `seller_id`；卖家评买家 `reviewerRole='seller'`、被评人 `buyer_id`；`reviewer_id <> reviewee_id`。
- 数据库约束（非仅应用层检查）：`reviews` 上 `UNIQUE(order_id, reviewer_id)`、`UNIQUE(order_id, reviewer_role)`、`CHECK(rating BETWEEN 1 AND 5 AND typeof(rating)='integer')`、`CHECK(credit_delta BETWEEN -2 AND 2)`；插入评价与 `users.credit_score` 更新在同一个 `BEGIN IMMEDIATE` 写事务内完成，重复评价不改变信用分。
- 信用分实时读取：`GET /api/auth/me`、`GET /profile` 展示的 `creditScore` 为 SQLite 当前值。

### 2.3 投诉工单接口（FR-10，真实 HTTP JSON API）
| 方法 路径 | 鉴权 | 请求 | 成功 | 失败 |
|---|---|---|---|---|
| `POST /api/complaints` | 登录 | `{targetType?: "product"\|"seller", productId?, sellerId?, orderId?, subject: 1..120 字符, description: 1..2000 字符}` | `201 {complaint: publicComplaint}`；`status='open'`；`complaintNo` 形如 `CMP` + 14 位 UTC 时间 + 8 位大写十六进制；`dueAt = createdAt + 24h`（`TTL.COMPLAINT_SLA_MS=86400000`）；写 `complaint_events(created)` 与 `complaint.create` 审计 | 未登录 401 `AUTH_REQUIRED`；缺 `subject`/`description`、`targetType=product` 缺 `productId`、`targetType=seller` 缺 `sellerId` 均 400 `VALIDATION_ERROR`；投诉的商品不存在 404 `PRODUCT_NOT_FOUND` |
| `GET /api/complaints` | 登录 | 无 | `200 {items: publicComplaint[]}`，仅本人发起的工单（`id DESC`，最多 200） | 未登录 401 `AUTH_REQUIRED` |
| `GET /api/admin/complaints` | 管理员 | 无 | 查询前先执行 SLA 超时升级 sweep；`200 {items}` 为全部工单（`id DESC`，最多 200），超时的 `open/processing` 工单此时已为 `escalated` 并带 `escalatedAt` | 匿名 401 `AUTH_REQUIRED`；学生 403 `FORBIDDEN`（写 `permission.denied` 审计） |
| `POST /api/admin/complaints/:id/resolve` | 管理员 | `{action: "resolve"\|"reject"\|"close", resolution?: ≤500 字符}` | `200 {complaint}`；状态改为 `resolved/rejected/closed`，写 `resolution`、`resolvedAt`、`complaint_events` 与 `complaint.resolve` 审计 | 缺/非法 `action` 400 `VALIDATION_ERROR`；工单不存在 404 `COMPLAINT_NOT_FOUND`；当前状态非 `open/processing/escalated` 409 `COMPLAINT_INVALID_TRANSITION`（`details.from`、`details.action`）；学生 403；匿名 401 |

- **超时自动升级**：由生产服务 `sweepOverdueComplaints(db, {now?, requestId?})` 实现——选出 `status IN ('open','processing') AND due_at <= now` 的工单，在写事务内改为 `escalated`、写 `escalated_at`、追加 `complaint_events(type='escalated', actor_id=NULL)` 与 `audit_logs(action='complaint.escalate', actor_id=NULL, actor_role='system', before={status}, after={status:'escalated', escalatedAt})`。每次运营查询工单队列（`GET /api/admin/complaints`）前自动执行，无需管理员手动触发；重复执行幂等（第二次返回 0，不重复写事件/审计）；终态 `resolved/rejected/closed` 永不被升级。
- 投诉商品时 `sellerId` 由 `products.seller_id` 自动推导并落库；投诉卖家时直接取 `sellerId`。
- 升级后工单进入运营队列（`GET /api/admin/complaints`）并可由管理员 `resolve/reject/close`；投诉人 `GET /api/complaints` 可见最新 `status/statusLabel/escalatedAt/resolution/resolvedAt`。

### 2.4 浏览器页面与表单（FR-15，服务端渲染真实 HTML，无 JS 也可操作）
| 方法 路径 | 登录态 | W4/AC-11 验收关注点 |
|---|---|---|
| `GET /` | 任意 | 200；`<meta name="viewport" content="width=device-width, initial-scale=1">`；导航链接 `/`、`/products`、`/cart`、`/orders`、`/profile` |
| `GET /products` | 任意 | 200；可见可提交的 `<form method="get" action="/products">`：`input[type=search][name=keyword]`、`select[name=category]`、`input[name=department]`、`input[name=campus]`、`input[name=minPrice]`、`input[name=maxPrice]`、`select[name=sort]` 与「搜索」按钮；结果逐条来自 SQLite 实时查询（含直接写入 SQLite 的新行）；卡片含「加入购物车」`POST /cart/items` 表单（隐藏 `productId`、`quantity`、`next`）与 `/products/:id` 链接 |
| `GET /products/:id` | 任意 | `published` 商品 200：标题、描述、成色、分类、校区、库存、卖家（含信用分）、图片、「加入购物车」表单（`productId`、`quantity`、`next`）；不存在或非 `published` 返回 404 HTML |
| `GET /cart` | 未登录 | `303` → `/profile?next=%2Fcart&notice=login_required` |
| `GET /cart` | 已登录 | 200；空车提示「购物车还是空的」；有条目时含数量更新（`POST /cart/items/:productId/quantity`）、删除（`POST /cart/items/:productId/remove`）、合计与「提交订单」表单 `POST /orders/checkout`（`pickupCampus`、`pickupNote`） |
| `GET /orders` | 未登录 | `303` → `/profile?next=%2Forders&notice=login_required` |
| `GET /orders` | 已登录 | 200；仅本人订单（订单号、状态标签、合计、自提校区、条目）与状态对应动作表单：模拟支付、取消、备货、完成、售后、退款 |
| `GET /profile` | 未登录 | 200；`<form method="post" action="/auth/login">`：`input[name=studentId]`、`input[name=name]`、隐藏 `name=next` 与「登录」按钮；无密码框；`?notice=login_required` 显示「请先登录」 |
| `GET /profile` | 已登录 | 200；姓名、脱敏学号、角色、信用分与 `POST /auth/logout` 退出表单 |

### 2.5 页面表单动作（`application/x-www-form-urlencoded`，成功 `303`）
- `POST /auth/login`（`studentId`、`name`、可选 `next`）→ 成功 `303` 到安全 `next`（默认为 `/profile`）并下发 `cm_session`/`cm_refresh` Cookie；失败重渲染登录页。
- `POST /auth/logout` → `303 /profile` 并清 Cookie。
- `POST /cart/items`（`productId`、`quantity?`、`next?`）：未登录 `303` → `/profile?next=<next>&notice=login_required`；已登录加购后 `303` 回 `next`（默认 `/cart`），库存不足按共享错误页返回 409 HTML。
- `POST /cart/items/:productId/quantity`、`POST /cart/items/:productId/remove`、`POST /orders/checkout`、`POST /orders/:id/action`、`POST /orders/:id/sandbox-pay`、`POST /orders/:id/refund`：未登录一律 `303` 引导登录；已登录成功 `303` 回 `/cart` 或 `/orders`。
- 所有 JSON API 成功包络 `{ok:true,data,meta?}`；失败包络 `{ok:false,error:{code,message,details?,requestId}}`；响应头带 `x-request-id`。

## 3. 输入输出数据形状
- `publicReview`：`{id, orderId, reviewerId, revieweeId, reviewerRole("buyer"|"seller"), rating, comment, creditDelta, createdAt}`。
- `publicComplaint`：`{id, complaintNo, complainantId, targetType("product"|"seller"), productId, sellerId, orderId, subject, description, status("open"|"processing"|"escalated"|"resolved"|"rejected"|"closed"), statusLabel, assignedAdminId, dueAt, escalatedAt, resolution, resolvedAt, createdAt, updatedAt}`；`statusLabel`：`open=待处理`、`processing=处理中`、`escalated=已升级`、`resolved=已解决`、`rejected=已驳回`、`closed=已关闭`。
- 评价输入：`rating` 必填整数 1..5（拒绝 0、6、小数、非数字字符串、null），`comment` 可选 ≤500 字符；`creditDelta = rating - 3`，信用分初始 100、范围 0..1000。
- 投诉输入：`targetType` 省略时由 `productId`/`sellerId` 推断；`subject` 1..120、`description` 1..2000；`dueAt = createdAt + 86400000 ms`。
- 页面表单输入：登录 `studentId`、`name`、`next`；搜索 `keyword`、`category`、`department`、`campus`、`minPrice`、`maxPrice`、`sort`（`newest|price_asc|price_desc`）、`page`；加购 `productId`、`quantity`（1..99）、`next`；结算 `pickupCampus`、`pickupNote`（仅校内自提）。

## 4. 错误码（取自共享 `ERROR_CODES`，HTTP 状态取自 `ERROR_DEFINITIONS`；其余错误码与 `w2-contract.md` §5 / `w3-contract.md` §4 一致）

| code | HTTP | W4 场景 |
|---|---|---|
| `AUTH_REQUIRED` | 401 | 未登录访问评价、投诉、我的投诉、运营投诉队列/处理 |
| `FORBIDDEN` | 403 | 学生访问 `/api/admin/complaints*`（写 `permission.denied` 审计） |
| `ORDER_NOT_FOUND` / `ORDER_FORBIDDEN` | 404 / 403 | 评价不存在的订单 / 非订单买卖双方（含管理员、无关路人）发起评价 |
| `REVIEW_NOT_ALLOWED` | 409 | 订单未处于 `completed`（`details.status` 为当前状态） |
| `REVIEW_ALREADY_EXISTS` | 409 | 同一订单同一方（或同一 `reviewer_id`）再次评价（`details.orderId`） |
| `VALIDATION_ERROR` | 400 | 评分非 1..5 整数、评论超 500、投诉缺 `subject`/`description`、`targetType` 非法、`product` 缺 `productId`、`seller` 缺 `sellerId`、`resolve` 的 `action` 非法、`resolution` 超 500 |
| `PRODUCT_NOT_FOUND` | 404 | 投诉的商品不存在（`details.productId`） |
| `COMPLAINT_NOT_FOUND` | 404 | 处理不存在的工单（`details.complaintId`） |
| `COMPLAINT_INVALID_TRANSITION` | 409 | 对已 `resolved/rejected/closed` 的工单再次处理（`details.from`、`details.action`） |
| `NOT_FOUND` / `METHOD_NOT_ALLOWED` | 404 / 405 | 未匹配路径 / 方法不符（页面 HTML、API JSON） |
| `INTERNAL_ERROR` | 500 | 未知异常脱敏，仅 `requestId` 可回查日志 |
| `DB_PATH_REQUIRED` / `CONFIG_ERROR` | 500（启动退出码 1） | 缺 `DB_PATH` / 端口非法 → 启动失败 |

## 5. 验收归属（AC 与证据）

| AC | 需求 | 验收命令 | 证据文件（顶部直接 import 生产模块） | 关键断言 |
|---|---|---|---|---|
| AC-07 | FR-09 双向评价与投诉工单升级 | `node --test test/review-complaint.test.mjs` | `test/review-complaint.test.mjs`（`../src/shared/index.mjs`：`creditDeltaForRating`、`applyCreditDelta`、`complaintDueAt`、`isComplaintOverdue`、`CREDIT_POLICY`、`TTL`；`../src/services/interaction-service.mjs`：`sweepOverdueComplaints`） | 规则助手：评分 1..5 → -2..+2、信用分夹在 0..1000、SLA=24h、`due_at <= now` 才算超时。真实 HTTP + 临时 `DB_PATH`：未登录评价 401；`pending_payment→paid→awaiting_delivery` 评价均 409 `REVIEW_NOT_ALLOWED`；无关路人 403 `ORDER_FORBIDDEN`；评分 0/6/3.5/'5.5'/null 均 400；`completed` 后买家评 5 星 201 → 卖家信用 100→102、`creditDelta=2`，买家重复评 409 `REVIEW_ALREADY_EXISTS` 且信用仍 102、评价仍 1 条，直接向 SQLite 插重复行被 `UNIQUE` 拒绝；卖家评 2 星 201 → 买家信用 100→99、`creditDelta=-1`，卖家重复评 409；`/api/auth/me` 返回持久化信用分。未登录投诉 401；缺主题/缺 productId 400；不存在商品 404 `PRODUCT_NOT_FOUND`；商品投诉 201（`status=open`、`sellerId` 由商品推导、`complaintNo` 格式、`dueAt-createdAt=86400000ms`、`complaint_events(created)`、`complaint.create` 审计），卖家投诉 201（`sellerId` 正确、编号唯一）；学生/匿名访问运营队列 403/401；未到期时队列全部原状；回填 `due_at` 模拟超时后：独立 SQLite 连接上生产 `sweepOverdueComplaints` 只升级 `open` 工单且第二次返回 0（幂等），`processing` 工单在运营队列读取前由 sweep 自动升级，`resolved` 终态升过 `due_at` 也不被升级；升级后 `status=escalated`、`statusLabel=已升级`、`escalatedAt` 非空且重复读取不变；`complaint_events` 依次 `created→escalated`（`actor_id=NULL`，备注含「自动升级」）；`audit_logs` 恰 2 条 `complaint.escalate`（`actor_id=NULL`、`actor_role=system`，`before` 分别为 `open`/`processing`，`after.status=escalated`）；投诉人只见本人 3 条且看到 `escalated`，无关同学 0 条；非法 action 400、不存在 404；管理员 resolve 后 `resolved`+`resolution`+`resolvedAt`，再次 close 409 `COMPLAINT_INVALID_TRANSITION`（`from=resolved`），reject 后 `rejected`，3 条 `complaint.resolve` 审计 `actor_role=admin`；杀进程重启后旧 Cookie 仍可读 3 条工单（`resolved/rejected/resolved`），`resolution`/`escalatedAt` 保留，直接读 SQLite 复核状态、2 条升级审计与 2 条升级事件、3 条处理审计不变 |
| AC-11 | FR-15 五个浏览器可操作页面、浏览器登录表单与移动端交互 | `node --test test/ui-smoke.test.mjs` | `test/ui-smoke.test.mjs`（`../src/web/server.mjs`：`ROUTE_MODULES`；`../src/shared/index.mjs`：`getRuntimeConfig`） | 用 `child_process.spawn` 启动真实 `src/web/server.mjs`（临时 `DB_PATH`、`PORT=0`）：`/` 200 且含 viewport 与五个导航链接；`/products` 200 且含 `<form method="get" action="/products">`、`input[type=search][name=keyword]`、分类/院系/校区/价格/排序字段与搜索按钮、4 件 SQLite 种子商品、「加入购物车」表单；`/products/:id` 200 含加购表单、不存在 404；`/profile` 200 含 `POST /auth/login`、`studentId`、`name`、登录按钮且无密码框；`keyword=数学/自行车/平板电脑` 与分类、价格、组合筛选真实过滤 SQLite（含直接插入 SQLite 的新行「手工香薰蜡烛礼盒」仅按关键词命中 1 件）；未登录 `GET /cart`、`GET /orders`、`POST /cart/items`、`POST /orders/checkout` 全部 `303` 到 `/profile?next=...&notice=login_required`，登录页显示「请先登录」并保留 `next`；表单登录（`POST /auth/login`）→ `/cart` 空车 → 加购 → 购物车页含商品名、数量/删除表单、「提交订单」表单 → 提交订单 `303 /orders` → 订单页含待付款、订单号、商品名 → 模拟支付后显示已付款与「申请售后」；杀进程重启后旧 Cookie 打开 `/orders` 仍见该订单（已付款、商品名）与 `/profile` 已登录、`/cart` 已清空，直接读 SQLite 复核 `orders.status='paid'`、`pickup_note`、`total_amount_cents=2800×2` |

**测试真实性**：两个 AC 证据文件均仅使用 Node 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process` 等）；文件顶部直接 `import` 已存在生产模块（路径均为 `../src/...`）；每个用例使用 `fs.mkdtempSync` 临时目录内 `DB_PATH`（不使用 `:memory:`），启动真实 `src/web/server.mjs` 并/或直连独立 `DatabaseSync` 连接读取同一 SQLite 文件；不依赖 `test/` 下 stub/fake/mock/helper；无 skipped/todo/恒真测试。

## 6. 约束与非目标
- 仅校内自提（`shippingMethod=campus_pickup`），不接第三方物流；支付仅沙箱（`campus-sandbox-pay`）；无付费第三方服务；无 npm 依赖。
- 复用校园统一身份认证（学号 + 姓名，无独立密码体系），页面不出现密码框，学号脱敏展示。
- 账号、会话、商品、库存、购物车、订单、支付幂等、退款、消息、评价、投诉与审计全部存于 `DB_PATH` 指定的 SQLite 文件；启动幂等迁移 + 空库 4 件 SQLite 种子商品；图片字节内容寻址存于 `UPLOAD_DIR`（可指向共享存储水平扩展），SQLite 存元数据。
- 单次图片上传最多 9 张、单张 ≤5 MB（W2 既有约束，W4 未改动）；所有源文件/测试/配置/文档文件均 ≤300 行；仓库无密钥/`.env`。
- 本波浏览器验收范围以 FR-15 / AC-11 为准（五页面、登录表单、搜索筛选、加购、下单与订单查看、未登录引导、移动端可操作）；FR-09 / FR-10 的评价与投诉通过第 2.2–2.3 节 JSON API 验收，未新增评价/投诉浏览器表单。
- 评价与投诉的表结构、路由、错误码沿用 W2；W4 的投诉超时升级以 `due_at <= now` 判定，由运营队列读取前自动 sweep 与 `sweepOverdueComplaints` 服务提供（未引入后台常驻定时器）。

## 7. 验证记录（本区块最终状态）
- 环境：Node.js `v24.21.0`（Windows）；`npm test`（= `node --test --test-force-exit --test-timeout=30000`，Node 自动发现）：**全部通过，0 失败、0 跳过、0 取消**（含 `src/notice/*.test.mjs` 共 20 个文件、43 个用例；其中 `test/` 下 17 个 AC 证据文件、40 个用例）。
- `node --test test/review-complaint.test.mjs`：**3/3 通过**（约 0.9 s；连续运行 3 次均通过）。
- `node --test test/ui-smoke.test.mjs`：**2/2 通过**（约 0.5 s）。
- 本波新增证据文件：`test/review-complaint.test.mjs`；复核既有证据：`test/ui-smoke.test.mjs`。未修改任何 `src/**`、`package.json`、`README.md` 或 `docs/blocks/w1–w3` 契约。
