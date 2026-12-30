# 第 2 波区块契约（P2.W2 · 统一入口）

> 版本 `w2/1.0` · 状态：已交付，供第 3 波区块与 P3.GATE 消费。
> 输入契约：第 1 波区块交付 `P2.W1.JOIN`（`docs/blocks/w1-contract.md` + `src/shared/**` 共享契约）。
> 本区块对外**只**提交本文档；其他区块与下游只需按本文第 3–6 节调用页面/API 并运行验收命令，无需了解内部切片结构。本文档文件范围：`docs/blocks/w2-contract.md`。

## 1. 区块边界与切片

| 项 | 内容 |
|---|---|
| 区块 | `P2.W2`（第 2 波），唯一对外入口 `P2.W2.LEAD` |
| 输入 | `P2.W1.JOIN`：`docs/blocks/w1-contract.md`（w1/1.0）、`src/shared/**`（锁定，不修改）、`P1.CKPT` 检查点 `15eb908b` |
| 输出 | 可一键启动的完整校园二手交易 Web 应用（真实页面 + JSON API + SQLite 持久化）、交付包（`package.json`、`README.md`）、阻断级测试证据、本契约文档 |
| 下游关系 | 第 3 波与 P3.GATE 通过 §3 页面/API 与 §6 测试命令验证；不依赖本区块内部服务/模块命名 |
| 禁止 | 进程内 Map/数组或硬编码样例作为业务数据源；`sampleProducts()` 式内存商品；npm 依赖；`*.deliverable.md` 代替实现；密钥/`.env`；跨出工作目录读写 |

**本区块 4 个任务切片（内部组织，对外透明）**

| 切片 | 职责 | 交付文件（均 ≤300 行） |
|---|---|---|
| `P2.T1` 领域服务与事务 | 认证会话、商品/图片、购物车、订单状态机、支付回调幂等、退款/补偿、互动/投诉、运营/看板/审计服务 | `src/services/auth-service.mjs`、`catalog-service.mjs`、`image-store.mjs`、`cart-service.mjs`、`order-service.mjs`、`payment-service.mjs`、`refund-service.mjs`、`interaction-service.mjs`、`admin-service.mjs`、`logger.mjs` |
| `P2.T10` HTTP 路由与页面 | 路由、会话守卫、HTML 布局与五页面、表单动作、JSON API、静态图片与错误处理 | `src/web/router.mjs`、`session-guard.mjs`、`pages.mjs`、`shop-pages.mjs`、`routes-auth.mjs`、`routes-catalog.mjs`、`routes-orders.mjs`、`routes-interaction.mjs`、`routes-admin.mjs` |
| `P2.T11` 交付包与运行时 | 真实服务入口、环境变量、健康/就绪检查、优雅关闭、空库种子、一键启动文档 | `src/web/server.mjs`、`package.json`、`README.md` |
| `P2.T14` 验收测试与证据 | 逐条 AC 的可独立执行 `node --test` 证据 + 浏览器契约/性能/支付/状态机/日志/目录测试 | `test/auth.test.mjs`、`permission-403.test.mjs`、`money-integer.test.mjs`、`health-restart.test.mjs`、`persistence.test.mjs`、`concurrency.test.mjs`、`ui-smoke.test.mjs`、`search-performance.test.mjs`、`payment-idempotent.test.mjs`、`order-state.test.mjs`、`structured-log.test.mjs`、`catalog-images.test.mjs` |

## 2. 输入契约（只消费，不修改）

- 共享模块：全部从 `src/shared/index.mjs` 导入（`getRuntimeConfig`、`bootstrapDatabase`、`openDatabase`、`migrate`、`getSchemaVersion`、`LATEST_SCHEMA_VERSION`、`AppError/ERROR_CODES/toErrorPayload`、`ok/sendJson/sendHtml/sendText/redirect/readJsonBody/readFormBody/readBody`、`parseLoginInput/verifyCampusIdentity/signCampusTicket`、`createPiiProtector/publicUser/publicProduct/publicOrder/...`、`createSession/findSessionByAccessToken/rotateSessionByRefreshToken/revokeSessionBy*`、`appendAuditLog/appendPermissionDeniedAudit/listAuditLogs`、`withWriteTransaction`、`searchProducts/explainProductSearch`、`assertImageConstraints`、`signPaymentCallback/verifyPaymentCallbackSignature/parsePaymentCallback/createSandboxCallback` 等）。
- 环境变量：`DB_PATH`（必填）、`PORT`（默认 3000，`0` 随机）、`HOST`（默认 127.0.0.1）、`SESSION_SECRET`、`PII_ENCRYPTION_KEY`、`CAMPUS_SSO_SECRET`、`CAMPUS_SSO_MODE`（`sandbox`/`strict`）、`ADMIN_STUDENT_IDS`、`PAYMENT_CALLBACK_SECRET`、`COOKIE_SECURE`、`UPLOAD_DIR`（可选，默认 `DB_PATH` 同级 `uploads/`）。
- 数据库：**不新增迁移**，沿用共享迁移 1→3（`LATEST_SCHEMA_VERSION=3`，19 张业务表 + `product_fts`）。启动时 `bootstrapDatabase({env,pii})` 打开 → 幂等迁移 → `products` 为 0 行时在写事务内种子 4 件 `published` 且 `stock>0` 商品；非空库不重复插种子。
- 账号与会话：复用校园统一身份认证，**没有密码列/密码表单/密码校验**；学号仅落 `student_id_hash`（HMAC）、`student_id_enc`（AES-256-GCM）、`student_id_masked`；会话仅存令牌 HMAC 哈希于 `sessions`，重启后可校验、刷新（就地轮换）与撤销（`revoked_at`）。

## 3. 对外接口

### 3.1 进程与交付契约

- `npm start` / `node src/web/server.mjs`：`getRuntimeConfig` → `bootstrapDatabase` → `createApp` → `listen(PORT, HOST)`。`server.mjs` 直接执行才监听；被 `import` 时仅导出 `startServer({env})`、`createApp({db,env,config,pii,secrets,log})`、`ROUTE_MODULES`。
- 启动成功向 stdout 输出一行 JSON：`event:"server.listening"`，含 `host`、`port`（`PORT=0` 时为实际端口）、`schemaVersion:3`。
- 启动失败（`DB_PATH_REQUIRED` / `DB_OPEN_FAILED` / `DB_MIGRATION_FAILED` / `CONFIG_ERROR`）：输出 `event:"server.start.failed"`（含 `errorCode`），退出码 `1`，不监听端口。
- `SIGINT`/`SIGTERM`：`server.close()` → `db.close()` → 输出 `event:"server.stopped"`，退出码 `0`。进程被异常终止后重启，WAL 恢复数据且迁移/种子幂等。
- 日志只写 stdout 一行一条 JSON（`server.listening/stopped/start.failed`、`http.request`、`auth.login(.failed)`、`auth.refresh(.failed)`、`auth.logout`、`order.created`、`order.cancelled`、`payment.callback`、`refund.requested/succeeded/failed`、`error`）；诊断写 stderr。Cookie、令牌、密钥、学号/手机号原文不入日志。

### 3.2 页面路由（HTML，`text/html; charset=utf-8`，含 `<meta name="viewport">`，真实 `<a href>`/`<form>`/`<button>`，无 JS 也可操作）

| 方法 路径 | 登录态 | 行为 |
|---|---|---|
| `GET /` | 任意 | 200 首页：导航 `/products`、`/cart`、`/orders`、`/profile`，显示登录状态 |
| `GET /products` | 任意 | 200 商品列表：可见可提交的 `<form method="get" action="/products">`，字段 `keyword`（`input[type=search]`）、`category`、`department`、`campus`、`minPrice`、`maxPrice`、`sort` 与「搜索」按钮；结果来自 SQLite；每张卡片有「加入购物车」表单（`POST /cart/items`，隐藏 `productId`、`quantity`、`next`）与 `/products/:id` 详情链接 |
| `GET /products/:id` | 任意 | 200 详情：标题、描述、价格、成色、校区/院系、库存、卖家、图片、数量与「加入购物车」表单；不存在/已下架 → 404 HTML |
| `GET /cart` | 未登录 | `303` → `/profile?next=%2Fcart&notice=login_required` |
| `GET /cart` | 已登录 | 200 购物车：条目、单价/小计、数量更新表单（`POST /cart/items/:productId/quantity`）、删除表单（`POST /cart/items/:productId/remove`）、合计、自提校区/备注与「提交订单」表单（`POST /orders/checkout`） |
| `GET /orders` | 未登录 | `303` → `/profile?next=%2Forders&notice=login_required` |
| `GET /orders` | 已登录 | 200 本人订单：`orderNo`、状态标签、金额、自提校区、条目；按角色/状态提供「模拟支付」「取消订单」「确认备货待自提」「确认完成自提」「申请售后」「申请退款」「处理售后」表单 |
| `GET /profile` | 未登录 | 200 含 `<form method="post" action="/auth/login">`：`input[name="studentId"]`、`input[name="name"]`、隐藏 `input[name="next"]`、`<button type="submit">登录</button>`；`?notice=login_required` 显示「请先登录」；**无 `type="password"`** |
| `GET /profile` | 已登录 | 200 显示脱敏资料（`name`、`studentIdMasked`、`roleLabel`、`creditScore`）与 `POST /auth/logout` 退出表单；不出现登录表单 |
| `GET /healthz` | 任意 | 200 JSON `{ok:true,status:"ok"}` |
| `GET /readyz` | 任意 | DB 可查询且迁移达到 3：200 `{ok:true,status:"ready",schemaVersion:3}`；否则 503 `{ok:false,status:"not_ready",schemaVersion}` |
| 其他未匹配 | 任意 | 页面请求 404 HTML；`/api/*` 404 JSON `NOT_FOUND`；路径存在但方法不符：API 405 JSON `METHOD_NOT_ALLOWED`（带 `allow` 头），页面 405 HTML |

### 3.3 页面表单动作（`application/x-www-form-urlencoded`，成功均为 `303`）

| 方法 路径 | 登录态 | 请求字段 | 成功 | 失败 |
|---|---|---|---|---|
| `POST /auth/login` | 匿名 | `studentId`、`name`、可选 `ssoTicket`、可选 `next` | `303` → `safeNextPath(next,"/profile")`；`Set-Cookie` 下发 `cm_session`+`cm_refresh` | 不建会话不下发 Cookie；以 `400/401/409/413` 重渲染 `/profile` 登录页（含错误文案与表单） |
| `POST /auth/logout` | 任意 | 无 | `303` → `/profile`，清除两个 Cookie（幂等） | — |
| `POST /cart/items` | 匿名 | `productId`、`quantity=1`、可选 `next` | 未登录：`303` → `/profile?next=<encodeURIComponent(safeNextPath(next,"/cart"))>&notice=login_required` | — |
| `POST /cart/items` | 已登录 | `productId`、`quantity=1`、可选 `next` | 数量累加（≤库存且≤99）后 `303` → `safeNextPath(next,"/cart")` | 商品不存在 404 / 未发布或下架 409 / 库存不足 409 / 数量非法 400 |
| `POST /cart/items/:productId/quantity` | 已登录 | `quantity` (1..99) | 设置数量后 `303` → `/cart` | 未登录 303 登录入口；`CART_ITEM_NOT_FOUND` 404；`STOCK_INSUFFICIENT` 409 |
| `POST /cart/items/:productId/remove` | 已登录 | 无 | 删除后 `303` → `/cart` | `CART_ITEM_NOT_FOUND` 404 |
| `POST /orders/checkout` | 匿名 | 可选 `pickupCampus`/`pickupNote` | `303` → `/profile?next=%2Fcart&notice=login_required` | — |
| `POST /orders/checkout` | 已登录 | `pickupCampus`、`pickupNote` | 从购物车整批下单（按卖家拆单、共享 `checkoutGroupNo`、清空已购项）后 `303` → `/orders` | `CART_EMPTY` 400 / `STOCK_INSUFFICIENT` 409（整批回滚，HTML 错误页） |
| `POST /orders/:id/action` | 已登录 | `action`、可选 `reason` | 状态迁移后 `303` → `/orders` | 未登录 303；非法迁移 409；越权 403（记审计） |
| `POST /orders/:id/sandbox-pay` | 已登录（买家） | 无 | 生成签名沙箱回调并走 `processPaymentCallback`，`303` → `/orders` | 非买家 403；非 `pending_payment` 409 |
| `POST /orders/:id/refund` | 已登录（买家/管理员） | 可选 `amountCents`、`amount`、`reason` | 退款/补偿后 `303` → `/orders` | 越权/非参与者 403；状态或金额非法 409/400 |

`next` 安全规则 `safeNextPath(raw, fallback="/profile")`：仅接受以单个 `/` 开头、长度 ≤512、不以 `//` 开头、不含 `\` 与控制字符、不以 `/auth/` 开头、非 scheme 形式的站内路径；否则回落 `fallback`。

### 3.4 JSON API（成功 `{ok:true,data,meta?}`；失败 `{ok:false,error:{code,message,details?,requestId}}`）

| 方法 路径 | 鉴权 | 请求 | 成功 `data` |
|---|---|---|---|
| `POST /api/auth/login`（别名 `/api/login`） | 匿名 | JSON `{studentId,name,ssoTicket?}` | 200 `{user:publicUser,created,accessExpiresAt,refreshExpiresAt}` + `Set-Cookie` 两个令牌；响应/日志不含令牌与学号原文 |
| `POST /api/auth/refresh` | `cm_refresh` Cookie | 无 body | 200 `{user,accessExpiresAt,refreshExpiresAt}` + 轮换后的两个 Cookie；旧 access/refresh 立即失效 |
| `POST /api/auth/logout` | Cookie / Bearer（可匿名） | 无 | 200 `{revoked:boolean}` + 清除 Cookie |
| `GET /api/auth/me` | Cookie / Bearer | 无 | 200 `{user:publicUser}`；未登录/未知/过期/已撤销 → 401 `AUTH_REQUIRED` |
| `GET /api/products` | 公开 | 查询参数同 `/products`：`keyword,category,department,campus,minPrice,maxPrice,minPriceCents,maxPriceCents,sort,page,pageSize` | 200 `{items:publicProduct[],total,page,pageSize,totalPages,sort,filters}`；meta 同含分页字段 |
| `GET /api/products/:id` | 公开 | 路径 id | 200 `{product:publicProduct}`；不存在/未发布 404 `PRODUCT_NOT_FOUND` |
| `POST /api/products` | 登录 | JSON 商品字段（`title,description,conditionGrade,priceCents|price,stock,category,department,campus`，可选 `images[]`） | 201 `{product}`，状态 `pending_review`；写 `product.create` 审计 |
| `POST /api/products/:id/images` | 所有者/管理员 | JSON `{images:[{mimeType,sizeBytes?,dataBase64}]}` | 200 `{images,product}`；≤9 张、单张 ≤5 MB、MIME `image/jpeg|png|webp|gif`；图片字节按 sha256 内容寻址存储于 `UPLOAD_DIR`，`GET /uploads/:key` 提供访问 |
| `GET /api/cart` | 登录 | 无 | 200 `{items:[{productId,title,priceCents,priceYuan,quantity,subtotalCents,subtotalYuan,stock,status,available,sellerId,...}],totalCents,totalYuan,count}` |
| `POST /api/cart/items` | 登录 | JSON `{productId,quantity}` | 201 `{item,cart}`（数量累加） |
| `PATCH /api/cart/items/:productId` | 登录 | JSON `{quantity}` | 200 `{item,cart}` |
| `DELETE /api/cart/items/:productId` | 登录 | 无 | 200 `{removed:true,cart}` |
| `POST /api/orders` | 登录 | JSON `{useCart?:true, items?:[{productId,quantity}], pickupCampus?, pickupNote?, shippingMethod?:"campus_pickup"}` | 201 `{checkoutGroupNo,orders:publicOrder[],order:orders[0]}`；任一库存不足 409 `STOCK_INSUFFICIENT` 全批回滚；成功后移除已购购物车项 |
| `GET /api/orders` | 登录 | `?role=seller` 卖家订单；管理员 `?role=all` 全部；默认本人买家订单 | 200 `{items:publicOrder[]}` |
| `GET /api/orders/:idOrOrderNo` | 参与者/管理员 | 主键或 `orderNo` | 200 `{order:publicOrder}`；非参与者 403 `ORDER_FORBIDDEN`（记审计） |
| `POST /api/orders/:idOrOrderNo/actions` | 参与者/管理员 | JSON `{action,reason?}`；`action ∈ pay|cancel|prepare|complete|open_after_sale|resolve_after_sale|refund` | 200 `{order}`（`action=refund` 时同 `/refund` 返回 `{order,refund,compensationQueued,alert}`） |
| `POST /api/orders/:idOrOrderNo/sandbox-pay` | 买家 | 无 | 200 `{applied,duplicate,result,orderNo,orderStatus,paymentStatus,amountCents,callbackToken,paidAt,order}` |
| `POST /api/payments/callback` | 回调签名 | 原始 JSON `{provider?,callbackToken,orderNo,amountCents,status:"succeeded"|"failed",providerTxnId?,paidAt?}` + 头 `x-payment-signature: sha256=<hex(HMAC_SHA256(PAYMENT_CALLBACK_SECRET, 原始字节))>` | 200 `{applied,duplicate,result,orderNo,orderStatus,paymentStatus,amountCents,callbackToken}`；重复令牌返回首次结果且 `duplicate:true` |
| `POST /api/orders/:idOrOrderNo/refund` | 买家/管理员 | JSON `{amountCents?|amount?, reason?, simulateFailure?}`（省略金额=全部可退） | 200 `{refund,order,compensationQueued,alert}`；失败场景 `refund.status="compensating"`、写补偿队列与 `refund_failed` 告警 |
| `GET /api/orders/:idOrOrderNo/messages` | 仅买卖双方 | 无 | 200 `{items:publicMessage[]}`；非参与者 403 `MESSAGE_FORBIDDEN`（记审计） |
| `POST /api/orders/:idOrOrderNo/messages` | 仅买卖双方 | JSON `{body}` (1..1000 字符) | 201 `{message}` |
| `POST /api/orders/:idOrOrderNo/reviews` | 已完成订单的买卖双方 | JSON `{rating:1..5, comment?}` | 201 `{review}`；更新被评人信用分（5→+2,4→+1,3→0,2→-1,1→-2）；重复 409 `REVIEW_ALREADY_EXISTS` |
| `POST /api/complaints` | 登录 | JSON `{targetType:"product"|"seller", productId?|sellerId, orderId?, subject, description}` | 201 `{complaint}`；`due_at=now+24h` |
| `GET /api/complaints` | 登录 | 无 | 200 `{items:publicComplaint[]}`（仅本人发起） |
| `GET /api/admin/complaints` | 管理员 | 无 | 200 `{items}`；查询前先执行 SLA 超时升级 sweep |
| `POST /api/admin/complaints/:id/resolve` | 管理员 | JSON `{action:"resolve"|"reject"|"close", resolution?}` | 200 `{complaint}` |
| `GET /api/admin/products` | 管理员 | `?status=` 可选 | 200 `{items:publicProduct[]}`（含未发布，最多 300 条最新） |
| `POST /api/admin/products/:id/approve` | 管理员 | `{}` | 200 `{product}` → `published`，写 `published_at`、审核人、`product.approve` 审计 |
| `POST /api/admin/products/:id/reject` | 管理员 | JSON `{reason}`（必填） | 200 `{product}` → `rejected` + `reject_reason` + 审计 |
| `POST /api/admin/products/:id/off-shelf` | 管理员 | JSON `{reason}`（必填） | 200 `{product}` → `off_shelf` + `off_shelf_reason` + 审计 |
| `GET /api/admin/dashboard` | 管理员 | `?from=YYYY-MM-DD&to=YYYY-MM-DD`（默认近 7 天） | 200 `{from,to,days:[{date,orderCount,grossCents,refundedCents,gmvCents,gmvYuan,activeUsers,complaintResolvedCount,avgComplaintResolutionHours}],totals}`；写 `admin.dashboard.view` 审计 |
| `GET /api/admin/reports/export` | 管理员 | `?format=csv&from&to`（非 csv → 400） | 200 `text/csv`（UTF-8 BOM，表头 `date,orderCount,gmvCents,gmvYuan,refundedCents,activeUsers,complaintResolvedCount,avgComplaintResolutionHours`）；写 `admin.report.export` 审计 |
| `GET /api/admin/audit-logs` | 管理员 | `?orderNo=&action=&objectType=&actorId=&limit=&offset=` | 200 `{items:publicAuditLog[]}`（按 `id DESC`，最多 200 条；`audit_logs` 触发器禁止 UPDATE/DELETE） |

### 3.5 通用 HTTP 约定

- Cookie：`cm_session`（access，2h）、`cm_refresh`（refresh，30d），`HttpOnly; SameSite=Lax; Path=/`；`COOKIE_SECURE=true` 追加 `Secure`。令牌只出现在 `Set-Cookie`，不写入 JSON/HTML/日志/审计。也接受 `Authorization: Bearer <accessToken>`。
- 请求号：入站 `x-request-id` 匹配 `^[A-Za-z0-9._-]{1,64}$` 才沿用，否则生成 UUID；所有响应回写 `x-request-id`；JSON 错误体带 `error.requestId`；同一请求的 `http.request` 日志与审计 `request_id` 一致。
- 请求体上限：JSON 1 MiB / 表单 256 KiB（超限 413 `PAYLOAD_TOO_LARGE`）；图片上传 JSON 路由单独放宽至 64 MiB 以容纳最多 9 张 × 5 MB 的 base64（单张解码后仍强制 ≤5 MB，超限 413 `IMAGE_TOO_LARGE`）。
- JSON 响应 `cache-control: no-store`；HTML 响应附加 `x-content-type-options: nosniff`、`x-frame-options: DENY`、`referrer-policy: same-origin`。
- 错误统一 `AppError` 抛出，HTTP 层用 `toErrorPayload(error,{requestId})` 输出；未知异常脱敏为 `500 INTERNAL_ERROR`（异常消息/堆栈不返回客户端）。任何 403 在响应前向 `audit_logs` 追加 `permission.denied`（含操作人、角色、方法、路径、requestId、IP）。
- 金额：所有金额字段均为整数分（`*Cents`），展示字段 `*Yuan` 为两位小数字符串；元输入仅经 `parseYuanToCents`（`BigInt`）解析，拒绝浮点/科学计数/>2 位小数。

## 4. 输入输出数据形状（对外字段摘要）

- `publicUser`：`{id,name,role,roleLabel,studentIdMasked,phoneMasked,department,campus,creditScore,status,createdAt}`（无学号原文/密文/哈希）。
- `publicProduct`：`{id,sellerId,seller?,title,description,conditionGrade,conditionLabel,priceCents,priceYuan,stock,category,categoryLabel,department,campus,status,statusLabel,rejectReason,offShelfReason,publishedAt,createdAt,updatedAt,images:[{id,url,mimeType,sizeBytes,width,height,sortOrder}]}`。
- `publicOrder`：`{id,orderNo,checkoutGroupNo,buyerId,sellerId,status,statusLabel,goodsAmountCents,handlingFeeCents,totalAmountCents,totalAmountYuan,refundedAmountCents,pickupCampus,pickupNote,shipped,shippedAt,paidAt,completedAt,cancelledAt,cancelReason,createdAt,updatedAt,allowedActions,items:[publicOrderItem]}`。
- `publicRefund`：`{id,refundNo,orderId,orderNo,amountCents,amountYuan,reason,status,providerRefundId,failureReason,attempts,createdAt,updatedAt}`。
- `publicMessage`：`{id,orderId,senderId,body,createdAt}`；`publicReview`：`{id,orderId,reviewerId,revieweeId,reviewerRole,rating,comment,creditDelta,createdAt}`；`publicComplaint`：`{id,complaintNo,complainantId,targetType,productId,sellerId,orderId,subject,description,status,statusLabel,assignedAdminId,dueAt,escalatedAt,resolution,resolvedAt,createdAt,updatedAt}`；`publicAuditLog`：`{id,actorId,actorRole,action,objectType,objectId,orderNo,before,after,reason,requestId,createdAt}`。
- 订单六态：`pending_payment →(pay) paid →(prepare) awaiting_delivery →(complete) completed`；`paid/awaiting_delivery/completed →(open_after_sale) after_sale →(resolve_after_sale) completed | →(refund) cancelled`；`pending_payment →(cancel) cancelled`；`cancelled` 为终态。`pay` 仅系统/回调，`cancel` 买家/管理员，`prepare` 卖家，`complete/open_after_sale` 买家，`resolve_after_sale` 管理员，`refund` 管理员/系统/买家（退款端点）。
- 退款策略：可退状态 `paid/awaiting_delivery/completed/after_sale`；未发货（`shipped=0`）全额可退；已发货首次退款扣一次 500 分手续费，后续不再扣；`after_sale` 订单退款后必为 `cancelled`，其他状态仅在退满全部金额时转 `cancelled`，否则保持原状态并累计 `refunded_amount_cents`。

## 5. 错误码（均取自共享 `ERROR_CODES`，HTTP 状态来自 `ERROR_DEFINITIONS`）

| code | HTTP | 本区块场景 |
|---|---|---|
| `DB_PATH_REQUIRED` | 500（启动退出码 1） | 缺 `DB_PATH` → `server.start.failed` |
| `DB_OPEN_FAILED` / `DB_MIGRATION_FAILED` / `CONFIG_ERROR` | 500（启动退出码 1） | 打开/迁移失败、生产缺密钥、非法 PORT |
| `VALIDATION_ERROR` | 400 | 字段缺失/格式非法、浮点金额、非法 next 之外的输入错误、驳回/下架缺原因、非 csv 导出等 |
| `INVALID_JSON` / `PAYLOAD_TOO_LARGE` | 400 / 413 | 非法 JSON 或请求体超限（图片单张超限用 `IMAGE_TOO_LARGE`） |
| `AUTH_INVALID` / `AUTH_SSO_REQUIRED` / `AUTH_TICKET_INVALID` | 401 | 校园身份不完整 / strict 模式缺票据 / 票据无效或过期 |
| `AUTH_REQUIRED` | 401 | API 未登录或访问令牌未知/过期/已撤销 |
| `AUTH_REFRESH_INVALID` | 401 | 刷新令牌缺失/未知/已撤销/过期 |
| `IDENTITY_MISMATCH` | 409 | 同一学号绑定不同姓名（不建账号、不建会话） |
| `STUDENT_ID_TAKEN` | 409 | `users.student_id_hash` 唯一约束兜底 |
| `FORBIDDEN` | 403 | 学生访问 `/api/admin/*`、非所有者上传图片；写 `permission.denied` 审计 |
| `PRODUCT_NOT_FOUND` / `PRODUCT_NOT_PUBLISHED` / `PRODUCT_INVALID_STATUS` | 404 / 409 / 409 | 商品不存在或未发布 / 不可购买 / 审核状态不允许该动作 |
| `PRODUCT_NOT_FOUND`（详情页） | 404 | `/products/:id` 不存在或非 `published` |
| `IMAGE_COUNT_EXCEEDED` / `IMAGE_TOO_LARGE` / `IMAGE_TYPE_UNSUPPORTED` | 400 / 413 / 415 | 图片超 9 张 / 单张超 5 MB / MIME 不在白名单 |
| `CART_EMPTY` / `CART_ITEM_NOT_FOUND` / `CART_PRODUCT_UNAVAILABLE` / `STOCK_INSUFFICIENT` | 400 / 404 / 409 / 409 | 空购物车结算 / 更新不存在的行 / 商品下架 / 库存不足（整批回滚） |
| `ORDER_NOT_FOUND` / `ORDER_INVALID_TRANSITION` / `ORDER_FORBIDDEN` / `ORDER_AMOUNT_MISMATCH` | 404 / 409 / 403 / 409 | 订单不存在 / 非法状态迁移 / 非参与者或角色不符（403 记审计）/ 金额不一致 |
| `PAYMENT_SIGNATURE_INVALID` / `PAYMENT_CALLBACK_INVALID` / `PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_ORDER_NOT_PAYABLE` / `PAYMENT_CALLBACK_TOKEN_CONFLICT` | 401 / 400 / 409 / 409 / 409 | 回调验签失败 / 载荷非法（含浮点金额）/ 金额不符 / 订单非待付款 / 同令牌不同载荷 |
| `REFUND_NOT_ALLOWED` / `REFUND_AMOUNT_INVALID` | 409 / 400 | 订单状态不可退 / 退款金额超出可退范围或非法 |
| `MESSAGE_EMPTY` / `MESSAGE_FORBIDDEN` | 400 / 403 | 空消息 / 非订单买卖双方（403 记审计） |
| `REVIEW_NOT_ALLOWED` / `REVIEW_ALREADY_EXISTS` | 409 / 409 | 订单未完成 / 同一订单重复评价 |
| `COMPLAINT_NOT_FOUND` / `COMPLAINT_INVALID_TRANSITION` | 404 / 409 | 投诉工单不存在 / 终态后再次处理 |
| `NOT_FOUND` / `METHOD_NOT_ALLOWED` | 404 / 405 | 未匹配路由/资源 / 方法不符 |
| `INTERNAL_ERROR` | 500 | 未知异常脱敏；仅 `requestId` 可回查日志 |
| `TRANSACTION_ASYNC_UNSUPPORTED` | 500 | 写事务回调返回 Promise 被共享守卫拒绝（业务代码不触发） |

## 6. 验收归属（AC 与证据）

| AC | 需求 | 验收命令 | 证据文件（顶部直接 import 生产模块） | 关键断言 |
|---|---|---|---|---|
| AC-01 | FR-01 学号绑定与令牌签发 | `node --test test/auth.test.mjs` | `test/auth.test.mjs`（`startServer`） | 表单/API 登录、Cookie `cm_session`/`cm_refresh`、学号加密+哈希+掩码落库且响应/HTML/日志无原文、无密码列/输入；同号同名复用 `user.id`、同号异名 409 `IDENTITY_MISMATCH` 且不建会话；`ADMIN_STUDENT_IDS` 每次登录解析；strict 模式无票据 401 `AUTH_SSO_REQUIRED`、假票据 401 `AUTH_TICKET_INVALID`、`signCampusTicket` 票据成功；`/api/auth/me` 未登录 401；刷新轮换后旧 access/refresh 立即 401；登出写 `revoked_at`、旧令牌 401；异常重启后旧 Cookie 仍有效；`startServer` 直连同库可用 |
| AC-09 | FR-13 越权 403 并记审计 | `node --test test/permission-403.test.mjs` | `test/permission-403.test.mjs`（`createApp`） | 学生访问 10 个 `/api/admin/*` 全部 403 `FORBIDDEN`，每个请求 `x-request-id` 与 `error.requestId` 一致且 `audit_logs` 有对应 `permission.denied`（actor/role/`METHOD path`/after）；管理员 200 不写拒绝审计；匿名 401 不写；学生访问他人订单/消息/评价/退款/动作 7 类请求全部 403 并逐条审计；审计按 `orderNo` 检索、含 `before/after/actorId/createdAt`；`UPDATE/DELETE audit_logs` 被触发器拒绝；`createApp` 直连 HTTP 服务同样生效 |
| AC-10 | NFR-02 金额整数分 | `node --test test/money-integer.test.mjs` | `test/money-integer.test.mjs`（`createProduct`、shared money） | `0.1+0.2` 分运算=30、`parseYuanToCents` 拒绝 3 位小数/科学计数/浮点漂移；API 拒绝浮点 `priceCents`/`price` 400；`price:"19.99"` → `price_cents=1999` 且 SQLite `typeof='integer'`、CHECK 拒绝 REAL；下单 3 件 → 5997 分、订单/明细/支付落库均整数；回调浮点金额 400 不入库；部分退款 1000 + 剩余 `amount:"49.97"`=4997 → 累计 5997 与订单总额一致 |
| AC-12 | FR-16 健康检查与异常重启恢复 | `node --test test/health-restart.test.mjs` | `test/health-restart.test.mjs`（`startServer`） | `package.json` 的 `start`/`test`/`engines` 字面值、README 启动命令；缺 `DB_PATH` 退出码 1 且 stdout 含 `server.start.failed`+`DB_PATH_REQUIRED`；`PORT=0` 从 `server.listening` 取端口与 `schemaVersion:3`；`/healthz` 200、`/readyz` 200 `schemaVersion:3`；空库 `products` 4 行且均 `published`+`stock>0`、`sqlite_master` 用户表 ≥3（含核心 8 表）；动态插入 SQLite 行可被 `/products?keyword=` 搜到（真实过滤，非硬编码）；异常终止重启后迁移 3 行不变、种子不重复、数据仍在、旧 Cookie 有效；`startServer().close()` 释放 DB |
| AC-13 | NFR-07 / FR-01 / FR-06 / FR-16 SQLite 持久化 | `node --test test/persistence.test.mjs` | `test/persistence.test.mjs`（`processPaymentCallback`） | 完整链路：卖家发布 `pending_review`→管理员审批 `published`→搜索可见→加购→下单（库存 4→2）→签名回调支付→重复回调 `duplicate:true`→买卖双方消息→备货→完成→双向评价（信用 100→102/101）→投诉→遗留购物车；杀进程重启后 `users/sessions/products/cart_items/orders/order_items/payments/payment_callbacks/messages/reviews/complaints/refunds/audit_logs/schema_migrations` 行数完全一致、库存与 `paid_at` 不变、旧 Cookie 有效、订单/消息/购物车/搜索/投诉全部可读、同回调重放仍 `duplicate:true` 且仅 1 条支付/1 条幂等记录/1 条 `pay` 事件、按 `orderNo` 审计含 `order.create/payment.callback/order.transition`、重启后退款成功（发货扣 500 → 4500 分）；直接调用 `processPaymentCallback` 仍判重复 |
| AC-14 | NFR-03 / NFR-05 / FR-04 并发不超卖 | `node --test test/concurrency.test.mjs` | `test/concurrency.test.mjs`（`createOrders`） | 20 个独立 `worker_threads` 各自打开 SQLite 连接抢库存 5：恰好 5 成功、15 个 `STOCK_INSUFFICIENT`，库存 0、订单/明细/审计各 5、无超卖、`integrity_check=ok`；2 个真实 `server.mjs` 进程共享同一 DB：40 个并发浏览全 200，20 个并发 HTTP 下单抢库存 3 恰好 3 个 201、17 个 409，库存 0、订单/支付各 3；并发 10 次相同回调令牌：全 200、1 次 `duplicate:false`+9 次 `duplicate:true`；并发 10 个不同令牌抢同一订单：1 个 200、9 个 409 `PAYMENT_ORDER_NOT_PAYABLE`；最终每单仅 1 条 `pay` 事件、1 条 `payment.callbacks`、1 条 `payment.callback` 审计 |

**补充证据（超出 AC 列表的门禁/专项覆盖，全部在 `npm test` 中执行）**

| 文件 | 覆盖 |
|---|---|
| `test/ui-smoke.test.mjs` | 浏览器契约：`/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile` 可打开且含 viewport；登录表单 `studentId`/`name`/登录按钮且无密码框；`/products` GET 搜索表单 `keyword` + 组合筛选真实过滤 SQLite（含直接插入 SQLite 的新行）；未登录 `/cart`、`/orders`、加购、结算均 303 到登录入口；表单登录→加购→购物车→提交订单→模拟支付→异常重启后会话与订单仍在 |
| `test/search-performance.test.mjs` | 10,000 条已发布 + 200 条未发布商品真实 SQLite 文件；12 种关键词/FTS5/2 字 LIKE/复合索引查询经服务层 p95 < 300ms；真实 HTTP `/api/products` p95 < 300ms；`EXPLAIN QUERY PLAN` 命中 `product_fts` 与 `idx_products_*`；未发布商品零泄漏 |
| `test/payment-idempotent.test.mjs` | 回调签名绑定原始字节（缺头/错签/改空白均 401）、金额不一致 409、未知订单 404、失败回调→成功重试、重复令牌 `duplicate:true`、同令牌异载荷 409、已付订单新令牌 409、DB 计数与审计唯一、日志脱敏、服务直连复判 |
| `test/order-state.test.mjs` | 六态全部迁移与非法迁移 409（含 `allowedActions`）、买家调用 `pay` 403、取消回补库存、终态再取消 409、`after_sale` 退款动作（扣 500 → 1499 分→`cancelled`）；消息、完成订单双向评价与信用分、重复评价 409、投诉创建/超时升级/管理员处理/重复处理 409 |
| `test/catalog-images.test.mjs` | 共享图片约束（≤9 张、≤5 MB、MIME 白名单）；真实 HTTP 上传 415/400/413、非所有者 403 审计、有效图片落盘且 `/uploads/:key` 返回原字节、填满 9 张后第 10 张 400；驳回/下架缺原因 400、需原因并写审计、状态非法 409；看板 7 天结构与 CSV 导出/非 csv 400、`admin.dashboard.view`/`admin.report.export` 审计 |
| `test/structured-log.test.mjs` | `logEvent` 单行 JSON、自动 `ts/level`、敏感键递归 `[REDACTED]`、循环引用、坏流不抛；真实服务日志 `server.listening`/`auth.login`/`http.request`/`order.created`/`payment.callback`（含 rejected/duplicate）/`refund.*`/`order.cancelled`；非法 `x-request-id` 重生成；`toReplayTimeline` 按 `orderNo` 重建「下单→支付→退款」时序；stdout 不含学号/令牌/密钥/签名/原始请求体 |

**测试真实性硬性要求（已满足）**：全部测试仅用 Node 内置模块（`node:test`、`node:assert/strict`、`node:sqlite` 等）；每个文件顶部直接 `import` 本区块生产模块（`src/web/server.mjs`、`src/services/*.mjs`、`src/shared/index.mjs`）；每个用例使用 `fs.mkdtempSync` 临时目录内 `DB_PATH`（禁止 `:memory:`），启动真实 `src/web/server.mjs` 或直连同一 SQLite 文件；不依赖 `test/` 下 stub/fake/mock/辅助实现；无 skipped/todo/恒真测试。`package.json` 的 `scripts.test` 精确为 `node --test --test-force-exit --test-timeout=30000`。

## 7. 约束与非目标

- 仅校内自提（`shippingMethod=campus_pickup`），不接第三方物流；支付仅沙箱（`campus-sandbox-pay`）；无付费第三方服务；无 npm 依赖。
- 不新建独立密码体系：登录仅校园统一身份（`studentId`+`name` 沙箱断言或签名 `ssoTicket`）。
- 账号、会话、商品、库存、购物车、订单、支付幂等、退款、消息、评价、投诉与审计全部存于 `DB_PATH` 指定的 SQLite 文件；空库仅种子 4 件已发布商品且写入 SQLite；`sampleProducts()` 式硬编码样例不参与任何业务读取。
- 图片内容存于 `UPLOAD_DIR`（内容寻址），SQLite 存元数据；可指向共享对象存储实现水平扩展。
- 每个源码/测试/配置/文档文件均 ≤300 行；工作目录外无读写；仓库无密钥/`.env`。

## 8. 验证记录（本区块最终状态）

- Node.js `v24.21.0`（Windows）；`npm test` / `node --test --test-force-exit --test-timeout=30000`：**12 个测试文件、29 个用例，全部通过，0 失败、0 跳过、0 取消**（约 1.8s）。
- 逐条验收命令：`node --test test/auth.test.mjs`（5/5）、`node --test test/permission-403.test.mjs`（4/4）、`node --test test/money-integer.test.mjs`（2/2）、`node --test test/health-restart.test.mjs`（4/4）、`node --test test/persistence.test.mjs`（1/1）、`node --test test/concurrency.test.mjs`（3/3）全部通过。
- 空库实测：`schema_migrations=[1,2,3]`，`products` 4 行 `published` 且 `stock>0`；10,004 商品搜索 p95 远低于 300ms。
- 运行环境实际执行 `node src/web/server.mjs`（`PORT=0`）输出 `server.listening`（含实际端口与 `schemaVersion:3`）；缺 `DB_PATH` 退出码 1 并输出 `server.start.failed`/`DB_PATH_REQUIRED`。
