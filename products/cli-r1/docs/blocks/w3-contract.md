# 第 3 波区块契约（P2.W3 · 统一 Web 入口 / 商品发布与图片压缩 / 搜索与性能 / 购物车事务下单 / 订单六态 / 运营审核与看板）

> 本文件是第 3 波区块（P2.W3）**唯一对外契约**。其他区块与下游只需阅读本文件、`docs/blocks/w2-contract.md`、`docs/blocks/w1-contract.md` 与 `src/shared/contracts.md`，不需要了解本区块内部结构。

| 项 | 值 |
| --- | --- |
| 区块 | P2.W3（第 3 波） |
| 唯一对外入口 | P2.W3.LEAD |
| 区块内任务切片 | P2.T2、P2.T3、P2.T4、P2.T5、P2.T7、P2.T9 |
| 输入契约 | 第 2 波区块交付 P2.W2.JOIN：`docs/blocks/w2-contract.md`、`src/shared/**`（冻结）、`src/data/**`、`src/auth/**`、`src/security/**`、`src/ops/**`、`test/auth.test.mjs`、`test/permission-403.test.mjs`、`test/persistence.test.mjs` |
| 已批准需求 | FR-02、FR-03、FR-04、FR-05、FR-08、FR-11、FR-12、NFR-01、NFR-03、NFR-05、NFR-07 |
| 输出契约 | 本文件 `docs/blocks/w3-contract.md` |
| 可运行交付 | `src/web/**`、`test/*.test.mjs`、`test-support/harness.mjs`、`package.json`、`README.md` |
| 验收标准 | AC-02、AC-03、AC-04、AC-05、AC-08、AC-13、AC-14、AC-15（见 §8） |

## 1. 范围与边界

**在范围内**：可一键启动的统一 Web 服务（`npm start` → `src/web/server.mjs`），把 W2 的数据/认证/安全/运维能力装配成真实 HTTP JSON API + 浏览器页面；落地商品发布与图片上传自动压缩（FR-02）、SQLite 索引组合筛选与排序（FR-03/NFR-01）、购物车与事务原子预占库存（FR-04/NFR-03/NFR-05）、订单六态状态机与非法迁移（FR-05）、订单内站内消息与评价（FR-08/FR-09 所需接口）、运营审核/下架与日维度看板/CSV 报表（FR-11/FR-12）、投诉处理与退款补偿路由，以及对 W2 测试（认证、403 审计、持久化）的统一入口适配。

**非目标 / 边界**
- 不修改 `src/shared/**`（冻结）；不新增 npm 依赖；零依赖，仅 Node.js 24 内置模块（`node:sqlite`、`node:http`、`node:zlib`、`node:crypto`、`node:worker_threads` 等）。
- 不新建密码体系（仍为学号 + 姓名 + 可选手机号的校园统一身份认证沙箱）；不接第三方物流（仅 `campus_pickup`）与付费支付（沙箱）。
- 不写密钥或 `.env`；默认沙箱密钥仅用于本地/自动化测试。
- 领域规则（金额整数分、15 张表结构、写事务、PII 加密、会话哈希、只追加审计）沿用 W2 实现，本区块不改变其语义；`src/security/server.mjs` 保留以兼容 W2 的 403 审计测试（`test/permission-403.test.mjs`）。

## 2. 对外接口

### 2.1 进程与脚本

| 项 | 契约 |
| --- | --- |
| `package.json` | 根目录；`"type":"module"`、`"engines":{"node":">=24"}`、`"scripts":{"start":"node src/web/server.mjs","test":"node --test"}`；无 `dependencies`/`devDependencies` |
| `npm start` | 启动 `src/web/server.mjs`：`loadConfig` → 建目录 → `openDatabase`（WAL/外键/`busy_timeout`/幂等迁移）→ 自动发现 `src/web/routes/*.mjs` → `listen(PORT,HOST)` → 输出 `server.started` 单行 JSON（含实际 `port` 整数） |
| 停止 | SIGINT/SIGTERM/SIGBREAK 或 stdout 断开时关闭 HTTP 与 SQLite 后以 0 退出；WAL 已落盘 |
| 配置 | 一律 `loadConfig(process.env)`，尊重 `DB_PATH`、`PORT`、`HOST`、`UPLOAD_DIR`、`PAYMENT_WEBHOOK_SECRET`、`PII_ENCRYPTION_KEY`、`SESSION_TTL_MS`、`ADMIN_STUDENT_IDS`、`ADMIN_NAME`、`COMPLAINT_*`、`LOG_LEVEL`、`NODE_ENV` |
| 路由扩展点 | `src/web/routes/<name>.mjs` 导出 `routes = [{ method, path, handler }]`（`path` 支持 `:param` 段），`server.mjs` 启动时按文件名排序自动注册；`handler(ctx)` 的 `ctx` 含 `{ req, res, url, method, pathname, params, query, body, rawBody, fields, files, user, session, db, config, logger, clientIp, requestId, orderNo, forbiddenAudited }` |
| 投诉定时扫描 | 启动后按 `COMPLAINT_SWEEP_INTERVAL_MS` 调用 `escalateOverdueComplaints`（超时 `open/processing` → `escalated` 并写审计/日志）；管理端列表/处理前亦惰性扫描 |

### 2.2 HTTP JSON API（`application/json; charset=utf-8`，统一错误体 `{ code, message, details?, error:{…} }`）

认证沿用 W2：`Authorization: Bearer <token>` 与 Cookie `sid` 等价；未登录受保护接口 → `401 AUTH_SESSION_REQUIRED`（`details.loginUrl='/profile'`）；全部 `/api/admin/*` 先鉴权再判权限最后判 404。

| 方法与路径 | 鉴权 | 输入 | 成功输出与关键语义 |
| --- | --- | --- | --- |
| `GET /healthz`、`GET /readyz` | 无 | — | `200 {status:'ok',uptimeSeconds}`；`200 {status:'ready',db:'ok',migrations}` 或 `503 {status:'not_ready',db:'error'}` |
| `POST /api/auth/login`、`refresh`、`logout`；`GET /api/auth/me` | 见 W2 | 同 W2 | 同 W2（`200 {user,token,expiresAt}` + `Set-Cookie: sid=…; HttpOnly; SameSite=Lax; Path=/; Max-Age=…`；`/me` 只含公开用户字段） |
| `POST /api/products` | 登录 | JSON `{title,description,condition,price|priceCents,campus,category?,department?,stock?,fulfillment?}` 或 `multipart/form-data`（同名字段 + 最多 9 个 `images` 文件） | `201 {product}`；`status='pending_review'`、`priceCents` 整数分、`images:[{id,url,sortOrder,width,height,sizeBytes,mimeType}]`；图片先校验数量/MIME/≤5MB 再自动压缩落盘 `UPLOAD_DIR`；写 `product.submitted` 审计 |
| `GET /api/products` | 无 | `keyword,category,department,minPrice,maxPrice,minPriceCents,maxPriceCents,sort,page,pageSize`（`parseProductSearchQuery`） | `200 {items,page,pageSize,total,totalPages,sort}`；仅 `on_sale`；关键词 ≥3 字符走 FTS5 trigram `MATCH`，1–2 字符走参数化 `LIKE … ESCAPE '\'`；筛选/排序/分页全部在 SQLite 中完成 |
| `GET /api/products/:id` | 无（公开/卖家/管理员） | — | `200 {product}`；仅 `on_sale` 对公众可见，其他状态仅卖家本人与 admin 可见，否则 `404 PRODUCT_NOT_FOUND` |
| `GET /api/me/products` | 登录 | — | `200 {products}`（本人全部状态，`created_at` 倒序） |
| `GET /uploads/:fileName` | 无 | — | `200` 图片字节（`image/jpeg|png|webp`，`Cache-Control: public, max-age=3600`）；非法/不存在文件名 → `404 NOT_FOUND`（禁止路径穿越） |
| `GET /api/cart`、`POST /api/cart/items`、`POST /api/cart/items/:productId`、`DELETE /api/cart/items/:productId`、`DELETE /api/cart` | 登录 | `{productId, quantity?}` / 改量 `{quantity}` | 同 W2：`{items:[{productId,title,priceCents,quantity,stock,subtotalCents,sellerId,sellerName,campus,imageUrl,available}],totalCents,count}`；加购返回 `201`；`POST /api/cart/items/:productId`（切片 `src/cart`）改已存在项数量返回 `200`（不存在 → `404 CART_ITEM_NOT_FOUND`）；删除返回 `200 {ok,removed\|cleared,…}` |
| `POST /api/orders` | 登录 | `{items?:[{productId,quantity}], fulfillment?}`（省略 `items` 用购物车） | `201 {orders,orderIds,order,totalCents}`；单个 `BEGIN IMMEDIATE` 事务按 DB 当前价计价、按卖家拆单、条件扣减库存；任一不足 → 整单回滚 `409 ORDER_INSUFFICIENT_STOCK`（`details.shortages=[{productId,requested,available}]`）；成功写订单/明细/payments(pending)/审计并清空已下单购物车项；每单输出 `order.created` 日志 |
| `GET /api/orders?role=buyer\|seller\|all` | 登录 | — | `200 {orders}`（`created_at` 倒序，默认 `buyer`；非法 role → 400） |
| `GET /api/orders/:idOrOrderNo` | 登录 | — | `200 {order}`（买家/卖家/管理员）；不存在 `404 ORDER_NOT_FOUND`；非参与者 `403 FORBIDDEN` + 审计（`permission='order:participant'`，`orderNo` 落审计） |
| `POST /api/orders/:id/actions` | 登录 | `{action,reason?}`，动作 ∈ `cancel/start_delivery/confirm_receipt/open_after_sale/close_after_sale` | `200 {order}`；权限顺序：未知/非法迁移 `409 ORDER_INVALID_TRANSITION` 或系统专属/非参与者/身份不符 `403`（`permission='order:participant'` 或 `order:action:<action>'`）；`cancel` 同事务回补库存；`pay_success`/`refund_closed` 经 HTTP 一律 403 + 审计 |
| `POST /api/orders/:id/pay` | 买家 | 无 | `200 {order,payment}`；仅 `pending_payment` 可付（已付款 `409 ORDER_ALREADY_PAID`，其他 `409 ORDER_NOT_PAYABLE`）；`buildSandboxCallback` 生成签名回调并走同一 `applyPaymentCallback` |
| `POST /api/payments/callback` | 无（验签） | 原始体 `{callbackToken,orderNo,amountCents,providerTransactionId,status,paidAt?}` + `x-payment-signature: sha256=<hex>`（可带 `x-payment-token`） | 首次成功 `200 {result:'applied',duplicate:false,orderNo,status:'paid',order}`；重复 `200 {result:'duplicate',duplicate:true,orderNo,status,callbackResult,firstSeenAt,order}`；`failed` 首次 `200 {result:'applied',duplicate:false,orderNo,status:'failed',order}`；验签失败 `401 PAYMENT_INVALID_SIGNATURE`；金额不符 `409 PAYMENT_AMOUNT_MISMATCH`（先落 `rejected` 幂等行）；并发同 token 仅一个 `applied` |
| `POST /api/orders/:id/refunds` | 买家 | `{reason?, simulateFailure?}` | 成功 `200 {refund,order}`；`simulateFailure` → `202 {refund,compensation,order}`（订单保持 `after_sale`，补偿 `queued`）；非买家 403 |
| `GET /api/orders/:id/messages`、`POST /api/orders/:id/messages` | 买家/卖家（admin 也 403） | `{body}`（1–1000 字） | `200 {messages}` / `201 {message}`；查询恒带 `order_id = ?`；非参与者 403 + 审计 |
| `GET /api/orders/:id/reviews`、`POST /api/orders/:id/reviews` | 参与者 | `{rating:1..5, comment?}` | `200 {reviews}` / `201 {review,creditDelta,revieweeCreditScore}`；仅 `completed` 订单可评；重复 `409 REVIEW_ALREADY_EXISTS`；未完成 `409 REVIEW_NOT_ALLOWED` |
| `GET /api/notifications?limit=` | 登录 | — | `200 {items,total,unreadMessages,messageThreads,limit}`（切片 `src/notice`）：仅含调用方作为买家/卖家的订单——对端新消息提醒（`type='message'`，含 `unreadCount`/摘要）与待办提醒（`type='order'`），按时间倒序，`limit` 默认 20、最大 100 |
| `POST /api/complaints`、`GET /api/complaints` | 登录 | `{targetType:'product'\|'seller', productId?\|sellerId?, orderId?, reason}` | `201 {complaint}`（`status='open'`，`slaDueAt=now+complaintSlaMs`，写 `complaint.created` 审计）/ `200 {complaints}`（本人） |
| `POST /api/admin/products/:id/:action`（`approve\|reject\|delist`） | admin | `{reason?}` | `200 {product}`；approve：`pending_review → on_sale` 且 `published_at=now`；reject/delist 缺 `reason` → `400 ADMIN_REASON_REQUIRED`；非法状态 `409 PRODUCT_INVALID_STATUS`；写 `product.approved/rejected/delisted` 审计（actor、对象、前后状态、原因、IP） |
| `GET /api/admin/audit-logs?orderNo=&action=&limit=` | admin | — | `200 {logs}` 倒序；`limit` 默认 50、最大 200；`orderNo` 精确匹配走 `(order_no, created_at)` 索引 |
| `GET /api/admin/dashboard?from=&to=` | admin | `YYYY-MM-DD`（默认最近 30 个 UTC 自然日，含首尾；最长 366 天） | `200 {range:{from,to}, days:[{date,orderCount,activeUsers,gmvCents,avgComplaintHandlingMs,resolvedComplaints}], totals:{orderCount,gmvCents,avgComplaintHandlingMs,resolvedComplaints,peakActiveUsers}}`；全部来自 SQLite 聚合（口径见 §4.4） |
| `GET /api/admin/reports/daily.csv?from=&to=` | admin | 同上 | `200 text/csv; charset=utf-8`，表头 `date,orderCount,activeUsers,gmvCents,gmvYuan,resolvedComplaints,avgComplaintHandlingMs`，`gmvYuan=centsToYuan(gmvCents)`；每次导出追加 `report.exported` 审计 |
| `GET /api/admin/compensations`、`POST /api/admin/compensations/:id/retry` | admin | — | `200 {compensations}` / `200 {compensation,refund,order}`；非 `queued` → `409 COMPENSATION_NOT_RETRYABLE` |
| `GET /api/admin/complaints?status=`、`POST /api/admin/complaints/:id/resolve` | admin | `{resolution, status?:'resolved'\|'rejected'}` | `200 {complaints}`（先扫描超时升级）/ `200 {complaint,from,to,orderNo}`；缺 `resolution` → `400 COMPLAINT_RESOLUTION_REQUIRED`；写 `handled_by/resolved_at/handling_duration_ms` 与 `complaint.resolved` 审计 |
| 未列出的 `/api/admin/*` | admin 守卫 | — | 未登录 `401 AUTH_SESSION_REQUIRED`；已登录学生 `403 FORBIDDEN` + 恰好 1 条 `authz.forbidden` 审计；admin `404 NOT_FOUND` |

### 2.3 浏览器页面（真实 HTML；`<meta name="viewport">`；原生 `<a>`/`<form>`/`<button>`；全部动态内容 HTML 转义）

| 页面 / 动作 | 契约 |
| --- | --- |
| `GET /` | 真实 HTML 首页：导航链接（`/products`、`/cart`、`/orders`、`/profile`）、可见搜索表单（`keyword`）与最新 6 件在售商品（空库时提示发布商品）；亦可视作 `/products` 入口 |
| `GET /products` | 可见且可提交的搜索表单 `<form method="get" action="/products">`：`keyword`（`type="search"`）、`category`、`department`、`minPrice`、`maxPrice`、`sort`（`newest/price_asc/price_desc`）与 `<button type="submit">搜索</button>`；结果由 `searchProducts` 实时查询 SQLite 渲染，含分页链接；无结果提示「未找到符合条件的商品」；非法查询参数返回 `400` 且仍渲染可提交表单 |
| `GET /products/:id` | 商品详情（标题、描述、成色、价格、分类/院系、校区、库存、卖家、图片）+ 加购表单 `POST /cart/items`（`productId`、`quantity`）；不可售时展示原因；不存在/不可见 → `404` HTML |
| `GET /cart` | 未登录 → `303 /profile?next=/cart`；已登录显示明细、`POST /cart/items/:productId/update`、`POST /cart/items/:productId/remove` 与 `POST /orders` 提交订单按钮 |
| `GET /orders` | 未登录 → `303 /profile?next=/orders`；买家/卖家分组显示订单号、状态、金额、明细、支付/取消/备货/确认自提/售后/退款/评价/站内消息表单与历史 |
| `GET /profile` | 未登录：登录表单 `<form method="post" action="/auth/login">`，含 `studentId`、`name`、可选 `phone` 与 `<button type="submit">登录</button>`；已登录：脱敏资料（无原样学号/手机号）、退出表单、发布商品表单 `POST /products`（`multipart/form-data`，字段 `title,description,condition,price,campus,category,department,stock,images`，`images` 可多选）、我的商品、我的投诉 |
| `GET /admin` | 仅 admin（学生 403 + 审计）：日维度看板表、日期范围表单、CSV 导出链接 `/api/admin/reports/daily.csv?from=&to=`、待审核商品通过/驳回表单、在售商品下架表单、最近审计日志 |
| `POST /auth/login` | 表单登录：成功 `303` 到 `next`（仅允许单个 `/` 开头的站内路径，否则 `/profile`）并设 `sid` Cookie；失败按 `AppError.status`（400/401/409）重渲染登录表单与错误信息，不设 Cookie |
| `POST /auth/logout` | 撤销会话、清 Cookie、`303 /profile` |
| `POST /cart/items`、`POST /cart/items/:productId/update|remove`、`POST /cart/clear` | 未登录 `303 /profile?next=/cart`（401 统一引导）；成功 `303 /cart`；失败按状态码重渲染错误页（含错误码） |
| `POST /orders` | 表单下单（空体用购物车；`productId+quantity` 立即购买）；成功 `303 /orders`；库存不足等 `409` 重渲染错误页（不静默改价/改量） |
| `POST /orders/:id/pay|actions|refunds|messages|reviews`、`POST /complaints`、`POST /products` | 调用与 JSON API 相同的领域服务；成功 `303` 回 `/orders`（或 `/profile`）；失败按 `AppError.status` 重渲染；**403 一律交统一错误处理写审计**（不吞掉） |
| `POST /admin/products/:id/:action`、`POST /admin/complaints/:id/resolve` | 管理员页面表单动作；成功 `303 /admin` |

### 2.4 模块集成导出（供后续区块/测试复用，签名固定）

- `src/web/server.mjs`：`startServer({ env?, routeDir?, exitOnSignal? }) → Promise<{ server, db, config, logger, port, close }>`；`loadRoutes(dir?) → compiledRoutes`。
- `src/web/app.mjs`：`createRequestHandler({ db, config, logger, routes, startedAt? }) → (req, res) => void`。
- `src/web/admin/dashboard.mjs`：`resolveRange({from,to,now?})`、`buildDashboard(db, {from,to,now?})`、`renderDailyCsv(dashboard)`、`CSV_HEADER`。
- `src/web/images/compress.mjs`：`compressImage(buffer, mimeType, {maxDimension?,quality?}) → { buffer, mimeType, width, height, compressed, originalBytes }`；`src/web/images/png.mjs`：`decodePng/encodePng/resizeRgba`；`src/web/images/jpeg-encode.mjs`：`encodeJpeg(image, quality?)`；`src/web/images/jpeg-decode.mjs`：`decodeJpeg(buffer)`。
- `src/web/multipart.mjs`：`parseMultipart(buffer, contentType) → { fields, files }`；`src/web/uploads.mjs`：`storeProductImages(files, config) → { images, cleanup }`。
- **切片领域模块（区块内交付，可独立复用；`src/web` 路由按下方方式委托）**：`src/catalog/publish.mjs`（`publishProduct/publishProductFromContext`，`src/web/products-service.mjs` 直接委托）与 `src/catalog/media.mjs`（`storeProductImages/resolveUploadedFile/sniffImageMime`）；`src/search/index.mjs`（`searchProducts/countOnSaleProducts/explainSearch`，`routes/products.mjs` 与 `routes/pages.mjs` 直接委托）；`src/cart/index.mjs`（`addItem/updateItem/removeItem/clearCart/placeOrder/cartRoutes`，`POST /api/cart/items/:productId` 由 `routes/slice-extras.mjs` 挂载其路由）；`src/notice/index.mjs`（`sendOrderMessage/listOrderMessages/getNotificationFeed/noticeRoutes`，`GET /api/notifications` 由 `routes/slice-extras.mjs` 挂载其路由）；`src/order/index.mjs`（六态状态机与 `performAction` 领域服务）；`src/admin/index.mjs`（`moderation/dashboard/reports/complaints/compensations/audit` 领域服务）。
- W2 既有导出（`src/data/index.mjs`、`src/auth/service.mjs`、`src/security/*`）保持签名不变。

## 3. 数据与持久化契约

- **唯一事实源**：`DB_PATH` 指向的 SQLite 文件（WAL）；进程内不缓存业务状态。迁移版本 1 创建 15 张业务表（`TABLES`）+ `schema_migrations` + 复合索引 + FTS5 trigram 虚表 `products_fts`（INSERT/UPDATE/DELETE 触发器同步）+ `audit_logs` 只追加触发器；重复启动/多进程启动幂等。
- **商品搜索索引**：`idx_products_status_published`、`idx_products_status_price_asc/desc`、`idx_products_status_category`、`idx_products_status_department`、`idx_products_seller_created`、`products_fts`。实测 10,000 在售商品下 `EXPLAIN QUERY PLAN` 命中上述索引 / FTS5，HTTP 搜索接口 p95 远低于 300ms。
- **上传文件**：`product_images` 存元数据（`file_name` 相对名、`mime_type`、`size_bytes ∈ [1, 5242880]`、`width/height`、`sort_order` 0..8）；文件落盘 `UPLOAD_DIR/<pimg_xxx>.<jpg|png|webp>`；失败上传清理孤儿文件。图片压缩：最长边 ≤ 1600，PNG 以 zlib level 9 重编码，基线 JPEG 以质量 80 重编码；重编码不更小且尺寸未超限时保留原图；WebP/渐进式 JPEG/隔行 PNG 回退原图。
- **写事务**：下单、取消回补、支付回调入账、退款、补偿重试与 W2 一致在 `BEGIN IMMEDIATE` 内完成，条件更新 + 主键/唯一约束兜底，不使用进程内全局锁。
- **看板口径（FR-12）**：`orderCount` / `gmvCents` = 按 `substr(paid_at,1,10)` 分日、`paid_at IS NOT NULL` 且 `status ∈ (paid,pending_delivery,completed,after_sale)` 的订单数与 `SUM(total_cents)`；`activeUsers` = 当日 `created_at` 订单中 `buyer_id` 与 `seller_id` 的 `UNION` 去重数；`resolvedComplaints` / `avgComplaintHandlingMs` = 当日 `resolved_at IS NOT NULL` 工单数与 `AVG(handling_duration_ms)`（无则 `null`）；`totals.avgComplaintHandlingMs` 为区间整体平均，`totals.peakActiveUsers` 为单日峰值。
- **审计**：`audit_logs` 只追加；本区块产生/可检索动作：`auth.login`、`auth.logout`、`product.submitted`、`product.approved`、`product.rejected`、`product.delisted`、`order.created`、`order.cancelled`、`order.status_changed`、`payment.succeeded`、`refund.succeeded`、`refund.failed`、`complaint.created`、`complaint.escalated`、`complaint.resolved`、`report.exported`、`authz.forbidden`。每个 403 响应恰好追加 1 条 `authz.forbidden`（`object_type='endpoint'`、`object_id='<METHOD> <pathname>'`、`after_state={"requiredPermission":…}`、可关联时 `order_no`），并输出 `authz.forbidden` 日志。
- **关键日志事件**：`server.started`、`order.created`（`requestId,orderId,orderNo,buyerId,sellerId,totalCents,itemCount,items`）、`order.cancelled`、`order.status_changed`、`payment.callback.received/applied/duplicate/rejected`、`refund.requested/succeeded/failed/compensation.enqueued/compensated`、`product.submitted/approved/rejected/delisted`、`report.exported`、`complaint.escalated/resolved`（字段沿用 `w1-contract.md`/`src/shared/logging.mjs`）。

## 4. 错误码

唯一来源 `ERROR_CODES`（`src/shared/errors.mjs`），HTTP 状态以 `ERROR_CATALOG` 为准；错误体 `{ code, message, details?, error:{code,message,details?} }`。本区块主要使用：

| 错误码 | HTTP | 触发与副作用 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 请求体/查询参数/表单字段非法（JSON 非法、`sort`/`page`/`pageSize` 非法、`from>to`、日期非法、范围 >366 天）；无写入 |
| `AUTH_SESSION_REQUIRED` / `AUTH_SESSION_INVALID` / `AUTH_SESSION_EXPIRED` / `AUTH_SESSION_REVOKED` | 401 | 同 W2；`details.loginUrl='/profile'`；页面 GET 视为匿名并引导登录，页面 POST 401 → `303 /profile?next=…` |
| `FORBIDDEN` | 403 | 学生访问 `/api/admin/*` 或 `/admin*`、非订单参与者访问订单/消息/评价/支付/退款、身份不允许的动作、系统专属动作经 HTTP；`details.audit=true`；恰好 1 条审计 |
| `NOT_FOUND` / `PRODUCT_NOT_FOUND` / `ORDER_NOT_FOUND` / `COMPENSATION_NOT_FOUND` / `COMPLAINT_NOT_FOUND` | 404 | 资源不存在或商品不可见；无写入 |
| `PRODUCT_TOO_MANY_IMAGES` | 400 | 单次上传 > 9 张；不落盘、无商品 |
| `PRODUCT_IMAGE_TOO_LARGE` | 413 | 单张图片 > 5 MB（压缩后仍超限亦拒绝）；清理已写文件、无商品 |
| `PRODUCT_UNSUPPORTED_IMAGE_TYPE` | 415 | 非 JPEG/PNG/WebP；不落盘、无商品 |
| `PRODUCT_INVALID_STATUS` | 409 | 商品当前状态不允许审核/下架动作 |
| `ADMIN_REASON_REQUIRED` | 400 | reject/delist 缺少 `reason`；商品不变 |
| `PRODUCT_NOT_AVAILABLE` | 409 | 加购未上架/已下架/待审核商品 |
| `CART_INVALID_QUANTITY` / `CART_EMPTY` / `CART_ITEM_NOT_FOUND` | 400/400/404 | 数量非 1–999 整数 / 空购物车下单 / 改量项不存在 |
| `ORDER_EMPTY` / `ORDER_FULFILLMENT_UNSUPPORTED` | 400 | `items: []` / 非 `campus_pickup`；无写入 |
| `ORDER_INSUFFICIENT_STOCK` | 409 | 库存不足（加购或下单）；**整单回滚**，`details.shortages=[{productId,requested,available}]`，不静默改量/改价 |
| `ORDER_INVALID_TRANSITION` | 409 | 未知动作或非法六态迁移；订单状态不变 |
| `ORDER_NOT_PAYABLE` / `ORDER_ALREADY_PAID` | 409 | 非待付款支付 / 已付款再次支付 |
| `PAYMENT_INVALID_SIGNATURE` / `PAYMENT_TOKEN_MISSING` / `PAYMENT_CALLBACK_INVALID` / `PAYMENT_AMOUNT_MISMATCH` | 401/400/400/409 | 回调验签失败无副作用；金额不符先落 `rejected` 幂等行再 409 |
| `REFUND_NOT_ALLOWED` / `REFUND_ALREADY_EXISTS` / `REFUND_PROVIDER_FAILED` | 409/409/502 | 退款资格/并发冲突；沙箱失败走 `202` + 补偿队列而非错误响应 |
| `COMPENSATION_NOT_RETRYABLE` | 409 | 非 `queued` 补偿重试 |
| `MESSAGE_EMPTY` / `MESSAGE_TOO_LONG` | 400 | 消息空/超过 1000 字 |
| `REVIEW_INVALID_RATING` / `REVIEW_NOT_ALLOWED` / `REVIEW_ALREADY_EXISTS` | 400/409/409 | 评分非法/订单未完成/重复评价 |
| `COMPLAINT_INVALID_TARGET` / `COMPLAINT_RESOLUTION_REQUIRED` / `COMPLAINT_INVALID_TRANSITION` | 400/400/409 | 投诉对象非法/缺处理结果/状态迁移非法 |
| `MONEY_INVALID_AMOUNT` / `MONEY_OVERFLOW` | 400 | 金额格式非法/溢出（如 `19.999`、`-1`、`1e3`、`abc`） |
| `PAYLOAD_TOO_LARGE` | 413 | 请求体超过上限（JSON 1 MB / 表单 256 KB / multipart 48 MB） |
| `METHOD_NOT_ALLOWED` | 405 | 路径存在但方法不匹配（`details.allowed`） |
| `DB_BUSY` / `DB_NOT_READY` / `INTERNAL_ERROR` | 503/503/500 | 写事务重试耗尽 / 数据库不可用 / 未预期异常（响应脱敏） |

## 5. 切片职责与验收归属

每个切片只写自己名下文件；`src/shared/**`、`docs/blocks/w1-contract.md`、`docs/blocks/w2-contract.md` 只读。`src/data/**`、`src/auth/**`、`src/security/**` 沿用 W2 交付，本区块仅在发现缺陷时最小修复（本次未改动其语义）。

| 切片 | 职责 | 主责文件 | 验收 / 证据 |
| --- | --- | --- | --- |
| **P2.T2** 商品发布与图片上传 | JSON/multipart 发布、必填与金额校验、≤9 张/≤5MB/MIME 白名单、魔数校验、PNG/JPEG 自动压缩落盘、`/uploads` 静态访问、`product.submitted` 审计与可见性规则 | `src/catalog/**`（切片发布服务与媒体存储）、`src/web/multipart.mjs`、`src/web/uploads.mjs`、`src/web/products-service.mjs`、`src/web/images/**`、`src/web/routes/products.mjs`、`src/web/routes/page-actions.mjs`（`/products`） | **AC-02** `node --test test/catalog.test.mjs`（FR-02） |
| **P2.T3** 搜索筛选与索引性能 | 商品搜索路由与页面表单、FTS5/LIKE + 复合索引组合筛选、发布时间/价格排序、分页、查询计划与 1 万行 p95 | `src/search/**`（切片查询引擎、关键词分类与 EXPLAIN 工具）、`src/web/routes/products.mjs`（GET）、`src/web/pages/catalog.mjs` | **AC-03** `node --test test/search.test.mjs`（FR-03）；**AC-15** `node --test test/search-performance.test.mjs`（NFR-01） |
| **P2.T4** 购物车与事务下单 | 购物车 API/页面、按卖家拆单事务下单、条件扣减库存、整单回滚、超卖/库存不足明确拒绝、取消回补、并发下单与回调幂等 | `src/cart/**`（切片购物车/下单服务与路由）、`src/web/routes/cart.mjs`、`src/web/routes/orders.mjs`（下单/查询）、`src/web/routes/payments.mjs`、`src/web/routes/slice-extras.mjs`、`src/web/pages/cart.mjs`、`src/web/routes/page-actions.mjs`（购物车/订单/支付） | **AC-04** `node --test test/cart-order.test.mjs`（FR-04）；**AC-14** `node --test test/concurrency.test.mjs`（NFR-03/NFR-05/FR-04/FR-06） |
| **P2.T5** 订单六态状态机与订单内协作 | 六态流转、动作权限顺序（403/409）、系统专属动作拦截、时间戳与逐次审计、站内消息按订单隔离与通知流、评价与信用分 | `src/order/**`（切片状态机领域服务）、`src/notice/**`（切片站内消息/通知领域服务与路由）、`src/web/order-service.mjs`、`src/web/routes/orders.mjs`（actions/messages/reviews）、`src/web/routes/refunds.mjs`、`src/web/routes/slice-extras.mjs`、`src/web/pages/orders.mjs`、`src/web/routes/page-actions.mjs`（订单动作） | **AC-05** `node --test test/order-state.test.mjs`（FR-05，含 FR-08 消息隔离与 403 审计）；页面/通知流证据 `test/web-pages.test.mjs`；评价/投诉追加证据 `test/review-complaint.test.mjs` |
| **P2.T7** 运营审核、下架、看板与报表 | 商品 approve/reject/delist 与原因/操作人审计、管理员 403 守卫、审计检索、SQLite 日维度看板、CSV 导出与 `report.exported`、投诉处理、补偿重试 | `src/admin/**`（切片审核/看板/报表/投诉/补偿领域服务）、`src/web/routes/admin.mjs`、`src/web/routes/page-admin-actions.mjs`、`src/web/routes/complaints.mjs`、`src/web/routes/refunds.mjs`、`src/web/admin/dashboard.mjs`、`src/web/pages/admin.mjs` | **AC-08** `node --test test/admin-audit.test.mjs`（FR-11/FR-12） |
| **P2.T9** 统一 Web 入口与打包 | `npm start` 入口、`server.mjs` 装配与路由自动发现、请求体解析与统一错误处理、认证/会话路由、健康检查、全部浏览器页面与表单动作、切片路由挂载、`package.json`/`README.md`、W2 测试入口兼容 | `src/web/server.mjs`、`src/web/app.mjs`、`src/web/router.mjs`、`src/web/context.mjs`、`src/web/form-action.mjs`、`src/web/routes/{health,auth,pages,page-actions,slice-extras}.mjs`、`src/web/pages/**`、`package.json`、`README.md` | **AC-13** `node --test test/persistence.test.mjs`（既有 W2 用例在新入口全绿）；浏览器契约 `node --test test/web-pages.test.mjs`；W2 回归 `test/auth.test.mjs`、`test/permission-403.test.mjs` |

### 5.1 验收命令与证据要求（仓库根目录执行，命令必须原样通过）

| 验收 | 命令 | 证据文件 | 必须断言的真实场景（真实 `src/web/server.mjs` 进程 + 临时 `DB_PATH`） |
| --- | --- | --- | --- |
| AC-02（FR-02，P2.T2） | `node --test test/catalog.test.mjs` | `test/catalog.test.mjs` | JSON 发布必填校验/初始 `pending_review`/审计落库/未审核对公众 404；multipart 正好 9 张成功且落盘可访问，10 张 → 400 `PRODUCT_TOO_MANY_IMAGES`，>5MB → 413 `PRODUCT_IMAGE_TOO_LARGE`，非法 MIME → 415，失败无孤儿文件/无商品；1800×1400 PNG 与 1800×1300 JPEG 上传后最长边缩至 1600、体积变小、尺寸入库、`/uploads` 返回压缩后字节 |
| AC-03（FR-03，P2.T3） | `node --test test/search.test.mjs` | `test/search.test.mjs` | FTS5 标题/描述关键词、2 字符 LIKE、`%`/`_` 转义、分类/院系/价格区间（元与分）组合、newest/price_asc/price_desc 排序、分页、待审核/已下架不可见、非法参数 400；直接改 SQLite 标题/状态后搜索结果立即变化；`EXPLAIN QUERY PLAN` 命中复合索引与 `products_fts`；`/products?keyword=` 表单可见可提交并真实过滤 |
| AC-04（FR-04，P2.T4） | `node --test test/cart-order.test.mjs` | `test/cart-order.test.mjs` | 购物车绝对数量 upsert + SQLite 落库 + 删除/清空 + 非法数量/未上架/超库存 4xx；按卖家拆单 201、库存条件扣减、payments(pending, callback_token) 与 `order.created` 审计、清空已下单购物车项、显式 items 保留其他购物车项；库存不足 409 `details.shortages` 且不改量/不改价/无残留；直接改库价格后下单按最新 DB 价；多商品含不足项整单回滚；取消回补库存 |
| AC-05（FR-05，P2.T5） | `node --test test/order-state.test.mjs` | `test/order-state.test.mjs` | 完整合法链路 `pending_payment→paid→pending_delivery→completed→after_sale→completed`（时间戳、`actions[]`、逐次 `order.status_changed` 审计前后状态）；售后→退款→`cancelled` 终态；待付款取消回补库存；各状态非法迁移 409 且状态不变；非参与者/管理员访问消息、越权动作、系统专属动作（`pay_success`/`refund_closed`）→ 403 + 恰好 1 条 `authz.forbidden` 审计（含 `order_no`）；未知动作 409；404/401；DB CHECK 拒绝非法状态 |
| AC-08（FR-11/FR-12，P2.T7） | `node --test test/admin-audit.test.mjs` | `test/admin-audit.test.mjs` | approve/reject/delist 原因必填（`ADMIN_REASON_REQUIRED`）、非法状态 409、操作人/对象/前后状态/原因审计、学生 403 + 审计、未登录 401 不写审计、审计只追加（UPDATE/DELETE 触发器拒绝）、action 过滤/倒序/limit；看板 `days/totals` 与独立 SQLite 聚合一致（成交量、活跃用户、GMV、投诉平均处理时长）、默认 30 天、空区间、非法范围 400；CSV 表头/行值/GMV 元、`report.exported` 审计；投诉处理与缺结果 400；补偿队列/重试/不可重试 409 |
| AC-13（NFR-07/FR-01/FR-06/FR-16，P2.T9） | `node --test test/persistence.test.mjs` | `test/persistence.test.mjs` | W2 既有用例经统一入口全绿：迁移幂等、15 表、重启后会话/购物车/订单/库存/支付幂等/退款/审计/PII 加密全部保留，重放回调 `duplicate:true` |
| AC-14（NFR-03/NFR-05/FR-04，P2.T4） | `node --test test/concurrency.test.mjs` | `test/concurrency.test.mjs` | 20 并发 HTTP 下单（库存 5）→ 恰好 5×201 + 15×409 `ORDER_INSUFFICIENT_STOCK`，DB 库存 0/订单 5/明细 5/支付 5/无负库存；10 并发同 `callbackToken` 签名回调 → 1 applied + 9 duplicate，幂等表 1 行、`payment.succeeded` 审计 1 条；多商品不足整单回滚；取消回补；200 并发浏览全部 200；10 个 worker_threads 各自 `openDatabase` 独立连接并发下单（库存 3）→ 恰好 3 成功、7 个 409、库存 0 |
| AC-15（NFR-01，P2.T3） | `node --test test/search-performance.test.mjs` | `test/search-performance.test.mjs` | 直接向 SQLite 写入 10,000 条 `on_sale` 商品（FTS 行数一致）；FTS 关键词、关键词+价格升序翻页、分类+院系+价格区间+升序翻页、分类+价格降序、newest、2 字符 LIKE 六类查询各 40 次 HTTP 采样 p95 < 300ms 且结果 total/排序/过滤正确；`EXPLAIN QUERY PLAN` 命中 `idx_products_status_*` 与 `products_fts`，无 `products` 全表扫描 |

附加证据：`test/web-pages.test.mjs`（浏览器契约全流程，含站内通知流 `GET /api/notifications`）、`test/ui-smoke.test.mjs`（AC-11 / FR-15 五页面、keyword 搜索表单、移动端视口、重启后会话与数据保留）与 `test/review-complaint.test.mjs`（FR-09 评价 / FR-10 投诉，随切片交付）同样位于 `test/*.test.mjs`，由 `node --test` 自动发现并必须通过。

### 5.2 测试真实性规则（适用于全部证据文件）

- 仅使用 Node.js 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:worker_threads`、`node:fs`、`node:os`、`node:path`、`node:crypto` 等）；无 npm 依赖。
- 测试统一放 `test/` 并以 `.test.mjs` 结尾、每个 ≤ 300 行；共享夹具在 `test-support/harness.mjs`（位于 `test/` 之外，避免被 `node --test` 当测试执行）。
- 每个测试 `spawn(process.execPath, ['src/web/server.mjs'], { env: { DB_PATH: 临时目录, UPLOAD_DIR: 临时目录, PORT: '0', HOST: '127.0.0.1', ... } })` 启动真实进程并用 `fetch`/`FormData` 交互；禁止 stub/mock 领域模块、内存数据库、`sampleProducts()` 样例数组或只测纯函数替代服务验证。
- 每个测试自建临时目录并在 `finally` 清理，不写仓库 `data/`，不依赖固定端口或执行顺序；不得删除、跳过（`skip`/`todo`）或弱化为恒真断言。

## 6. 兼容性、变更规则与 LEAD 验收记录

- 共享契约基线 `src/shared/**` 冻结未改；W2 模块对外签名与既有测试（`test/auth.test.mjs`、`test/permission-403.test.mjs`、`test/persistence.test.mjs`）保持通过。
- 下游只需依赖 §2–§4；`src/web/**` 内部文件划分、页面 HTML 结构与图片编解码内部实现不属于对外契约。新增对外接口/错误码/表结构/审计字段须先由 LEAD 修订本文件。
- 最终 LEAD 全量验证：`npm test`（`node --test`）→ **17 个测试文件、34 个用例全部通过、0 失败、0 跳过**（约 3.5s），含 AC-02/03/04/05/08/13/14/15 全部验收命令（逐条单独执行均 exit 0）、W2 回归（auth/permission-403/persistence）与附加用例（web-pages、ui-smoke/AC-11、health-restart/AC-12、money-integer/AC-10、payment-idempotent/AC-06、refund-compensation、review-complaint/AC-07）；`npm start` 实测输出 `server.started`、`/healthz` 200、`/products` 200。
- 验收复核（2026-12-28，Node.js v24.21.0，仓库根目录）：八条验收命令 `node --test test/{catalog,search,cart-order,order-state,admin-audit,persistence,concurrency,search-performance}.test.mjs` 逐条独立执行均 exit 0；`node --test` 全量 17 文件 34 用例通过（0 失败 / 0 跳过）；真实 `src/web/server.mjs` 启动冒烟 `/healthz` 200、`/products` 200、`/profile` 200 且含 `studentId` 登录字段。
