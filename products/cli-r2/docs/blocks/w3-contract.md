# 第 3 波区块契约（P2.W3 · 统一入口）

> 版本 `w3/1.0` · 状态：已交付，供 P3.GATE 与下游消费。
> 输入契约：第 2 波区块交付 `P2.W2.JOIN`（`docs/blocks/w2-contract.md` w2/1.0 + `src/shared/**` 共享契约 + W2 已交付的 `src/services/**`、`src/web/**`）。
> 本区块对**外**只提交本文档；其他区块与下游无需了解 W3 内部切片划分，只按本文第 2–4 节调用既有页面/API、运行第 5 节验收命令即可。本文档文件范围：`docs/blocks/w3-contract.md`。

## 1. 区块边界与切片（内部组织，对外透明）

| 项 | 内容 |
|---|---|
| 区块 | `P2.W3`，唯一对外入口 `P2.W3.LEAD` |
| 输入 | `P2.W2.JOIN`：`docs/blocks/w2-contract.md`（w2/1.0）、W2 交付的完整 Web 应用（真实 HTML 页面 + JSON API + `node:sqlite` 持久化）与 W2 已通过的 12 个测试文件 |
| 输出 | 面向 AC-02/03/04/05/08/13/14/15 的可独立执行 `node --test` 验收证据（4 个新增证据文件 + 4 个既有证据文件复核）、本契约文档 |
| 接口承诺 | **零新增/零破坏**：W3 不新增也不修改任何 HTTP 路由、共享契约或数据库迁移；对外页面、JSON API、错误码、数据形状与 `w2-contract.md` §3–§5 完全一致（`schemaVersion=3`，迁移 001–003 不变） |
| 下游关系 | P3.GATE 以第 5 节验收命令 + 宿主门禁逐条复核；下游只依赖 W2 既有页面/API 与本契约验收归属 |
| 禁止 | 进程内 Map/数组或硬编码样例冒充持久化；stub/fake/mock 测试；`sampleProducts()` 式内存商品；npm 依赖；密钥/`.env`；跨出工作目录读写；删除/跳过/改写为恒真测试 |

**本区块 6 个任务切片**

| 切片 | 需求 | 职责 | 对外可验证结果 | 证据文件 |
|---|---|---|---|---|
| `P2.T2` 商品发布与图片上传 | FR-02 | 校验标题/描述/成色/价格/校区，发布落 `pending_review`；单次上传 ≤9 张、单张 ≤5 MB、MIME 白名单、内容寻址存储 | `POST /api/products`、`POST /api/products/:id/images`、`GET /uploads/:key` | `test/catalog.test.mjs`（新增） |
| `P2.T3` SQLite 索引组合筛选与排序 | FR-03 | 关键词（≥3 字 FTS5 trigram，1–2 字 LIKE）+ 分类/院系/校区/价格区间组合过滤，按发布时间/价格升降序排序与分页，全部在 SQLite 内以参数化 SQL 执行 | `GET /api/products`、`GET /products` | `test/search.test.mjs`（新增） |
| `P2.T4` 购物车与事务原子预占库存 | FR-04 | 持久化购物车；`BEGIN IMMEDIATE` 写事务内按卖家拆单、条件更新预占库存；任一库存不足整批回滚并返回 `STOCK_INSUFFICIENT` | `GET/POST/PATCH/DELETE /api/cart*`、`POST /api/orders` | `test/cart-order.test.mjs`（新增） |
| `P2.T5` 六态订单状态机 | FR-05 | 待付款/已付款/待交付/已完成/售后中/已取消六态迁移；非法迁移 `409 ORDER_INVALID_TRANSITION` 并返回 `allowedActions`；取消回补库存 | `POST /api/orders/:idOrOrderNo/actions`、`POST /orders/:id/action` | `test/order-state.test.mjs`（复核通过） |
| `P2.T7` 运营审核、下架与运营看板 | FR-11 / FR-12 | 管理员审核待发布商品、下架违规商品并强制记录原因；`audit_logs` 记录操作人/角色/原因/前后状态；看板与 CSV 导出为 SQLite 聚合查询 | `/api/admin/products*`、`/api/admin/dashboard`、`/api/admin/reports/export`、`/api/admin/audit-logs` | `test/admin-audit.test.mjs`（新增） |
| `P2.T9` 持久化、并发与搜索性能 | NFR-07 / NFR-01 / NFR-03 / NFR-05 | 重启后账号/会话/商品/库存/购物车/订单/支付幂等/审计可恢复；多连接/多进程并发下单不超卖、并发回调只入账一次；1 万条商品索引搜索 p95 < 300 ms | 进程重启、独立 SQLite 连接、`worker_threads`、真实 HTTP | `test/persistence.test.mjs`、`test/concurrency.test.mjs`、`test/search-performance.test.mjs`（复核通过） |

## 2. 对外接口（与 `w2-contract.md` §3 一致，按 W3 验收视角摘要）

### 2.1 进程与交付包
- `package.json`：`scripts.start="node src/web/server.mjs"`、`scripts.test="node --test --test-force-exit --test-timeout=30000"`、`engines.node=">=24"`、`type="module"`；无 dependencies。
- `node src/web/server.mjs` 读取 `DB_PATH`（必填）、`PORT`（默认 3000，`0` 随机）、`HOST`（默认 127.0.0.1）、`ADMIN_STUDENT_IDS`、`UPLOAD_DIR`（可选，默认 `DB_PATH` 同级 `uploads/`）等环境变量；启动输出 `server.listening`（含 `host`、`port`、`schemaVersion:3`）。
- 启动：`bootstrapDatabase` 打开 SQLite → 幂等迁移 001–003（9 张业务表 + `product_fts`）→ 空库（`products` 0 行）写入 4 件 `published`、`stock>0` 种子商品；非空库不重复种子。
- `README.md` 写明启动命令、环境变量、页面与 API。

### 2.2 页面路由（真实 HTML，无 JS 也可操作）
| 方法 路径 | 登录态 | W3 验收关注点 |
|---|---|---|
| `GET /`、`GET /profile`、`GET /healthz`、`GET /readyz` | 任意 | 首页导航；`/profile` 登录表单 `studentId`/`name`/登录按钮（无密码框）；健康/就绪 200 |
| `GET /products` | 任意 | 可见可提交的 GET 搜索表单（`keyword`、`category`、`department`、`campus`、`minPrice`、`maxPrice`、`sort`），结果来自 SQLite 实时查询；卡片含「加入购物车」表单与详情链接 |
| `GET /products/:id` | 任意 | 详情含标题/描述/成色/价格/校区/库存/卖家/图片/加购表单；不存在或非 `published` 返回 404 HTML |
| `GET /cart`、`GET /orders` | 未登录 | `303` → `/profile?next=...&notice=login_required`（加购 `POST /cart/items`、结算 `POST /orders/checkout` 未登录同样引导登录） |
| `GET /cart` | 已登录 | 购物车条目、数量/删除表单、合计、「提交订单」表单 `POST /orders/checkout` |
| `GET /orders` | 已登录 | 本人订单、状态标签与对应动作表单（模拟支付/取消/备货/完成/售后/退款） |

### 2.3 页面表单动作（`application/x-www-form-urlencoded`，成功 `303`）
`POST /auth/login`、`POST /auth/logout`、`POST /cart/items`、`POST /cart/items/:productId/quantity`、`POST /cart/items/:productId/remove`、`POST /orders/checkout`、`POST /orders/:id/action`、`POST /orders/:id/sandbox-pay`、`POST /orders/:id/refund`（字段与失败语义见 `w2-contract.md` §3.3）。

### 2.4 JSON API（成功 `{ok:true,data,meta?}`；失败 `{ok:false,error:{code,message,details?,requestId}}`）
| 方法 路径 | 鉴权 | W3 验收关注点 |
|---|---|---|
| `GET /api/products`、`GET /api/products/:id` | 公开 | 组合筛选/排序/分页全部在 SQLite；仅 `published` 可见 |
| `POST /api/products` | 登录 | 必填 `title`、`description`、`conditionGrade`、`priceCents|price`、`campus`（`stock` 默认 1、`category` 默认 `other`）；可内联 `images[]`；成功 201、状态 `pending_review`，写 `product.create` 审计 |
| `POST /api/products/:id/images` | 所有者/管理员 | `{images:[{mimeType,sizeBytes?,dataBase64}]}`；累计 ≤9 张、单张解码后 ≤5 MB、MIME `image/jpeg|png|webp|gif`；内容寻址落 `UPLOAD_DIR` |
| `GET /uploads/:key` | 公开 | 按 `product_images.storage_key` 返回原图字节与 MIME |
| `GET /api/cart`、`POST /api/cart/items`、`PATCH /api/cart/items/:productId`、`DELETE /api/cart/items/:productId` | 登录 | 数量 1..99 且 ≤库存；库存不足 409 `STOCK_INSUFFICIENT` |
| `POST /api/orders` | 登录 | `{useCart?:true, items?:[{productId,quantity}], pickupCampus?, pickupNote?}`；201 `{checkoutGroupNo, orders[], order}`，按卖家拆单、共享 `checkoutGroupNo`；任一库存不足 409 整批回滚；成功后清空已购购物车项 |
| `GET /api/orders`、`GET /api/orders/:idOrOrderNo` | 登录/参与方 | 本人买家订单（`?role=seller` 卖家订单、管理员 `?role=all`） |
| `POST /api/orders/:idOrOrderNo/actions` | 参与方/管理员 | `{action, reason?}`；六态迁移，非法 409 `ORDER_INVALID_TRANSITION` |
| `POST /api/orders/:idOrOrderNo/sandbox-pay`、`POST /api/payments/callback`、`POST /api/orders/:idOrOrderNo/refund` | 买家/回调签名/买家或管理员 | 沙箱支付、签名回调幂等、退款补偿（W2 既有，AC-13/14 持久化与并发复核对象） |
| `GET /api/admin/products`、`POST /api/admin/products/:id/approve|reject|off-shelf` | 管理员 | 审核/驳回/下架；`reject`/`off-shelf` 必须带 `reason`；状态非法 409 `PRODUCT_INVALID_STATUS`；每次动作写 `audit_logs` |
| `GET /api/admin/dashboard`、`GET /api/admin/reports/export?format=csv` | 管理员 | `from`/`to`（默认近 7 天，UTC 日维度）；`days[]` 含 `orderCount/grossCents/refundedCents/gmvCents/gmvYuan/activeUsers/complaintResolvedCount/avgComplaintResolutionHours`；CSV 带 UTF-8 BOM 与表头；查询/导出分别写 `admin.dashboard.view`/`admin.report.export` 审计 |
| `GET /api/admin/audit-logs` | 管理员 | 按 `orderNo/action/objectType/actorId/limit/offset` 查询，`id DESC`，含 `actorId/actorRole/action/objectType/objectId/before/after/reason/requestId` |

## 3. 输入输出数据形状（摘要，完整定义见 `w2-contract.md` §4）

- `publicProduct`：`{id,sellerId,seller?,title,description,conditionGrade,conditionLabel,priceCents,priceYuan,stock,category,categoryLabel,department,campus,status,statusLabel,rejectReason,offShelfReason,publishedAt,createdAt,updatedAt,images:[{id,url,mimeType,sizeBytes,width,height,sortOrder}]}`。
- 搜索输入：`keyword,category,department,campus,minPrice,maxPrice,minPriceCents,maxPriceCents,sort(newest|price_asc|price_desc),page,pageSize`；搜索输出：`{items:publicProduct[], total, page, pageSize, totalPages, sort, filters}`。
- 购物车输入：`productId`、`quantity`（整数 1..99）；输出 `{item, cart:{items[],totalCents,totalYuan,count}}`。
- 下单输出：`{checkoutGroupNo, orders:publicOrder[], order}`；`publicOrder` 含 `orderNo/status/statusLabel/goodsAmountCents/totalAmountCents/refundedAmountCents/allowedActions/items[]`。
- 审核输入：`approve {}`；`reject {reason}`；`off-shelf {reason}`（`reason` 1..300 字符，缺失 400）。
- 看板输出：`{from,to,days:[{date,orderCount,grossCents,refundedCents,gmvCents,gmvYuan,activeUsers,complaintResolvedCount,avgComplaintResolutionHours}],totals}`；`gmvCents = SUM(total_amount_cents - refunded_amount_cents)`（按 `paid_at` 落在 UTC 日内的订单），`activeUsers` 为当天下单或建立/刷新会话的去重用户数。
- 金额一律整数分（`*Cents`），展示 `*Yuan` 为两位小数字符串；元输入经 `parseYuanToCents`（`BigInt`）解析，拒绝浮点。

## 4. 错误码（取自共享 `ERROR_CODES`，HTTP 状态取自 `ERROR_DEFINITIONS`）

| code | HTTP | W3 场景 |
|---|---|---|
| `DB_PATH_REQUIRED` | 500（启动退出码 1） | 缺 `DB_PATH` → `server.start.failed` |
| `DB_OPEN_FAILED` / `DB_MIGRATION_FAILED` / `CONFIG_ERROR` | 500（启动退出码 1） | 打开/迁移失败、生产缺密钥、非法 PORT |
| `VALIDATION_ERROR` | 400 | 商品必填字段缺失、成色/分类枚举非法、浮点金额、`minPrice>maxPrice`、驳回/下架缺 `reason`、非法查询参数、非 `csv` 导出 |
| `INVALID_JSON` / `PAYLOAD_TOO_LARGE` | 400 / 413 | 非法 JSON / 请求体超限 |
| `AUTH_REQUIRED` | 401 | API 未登录或访问令牌无效（含匿名访问 `/api/admin/*`、`/api/cart`） |
| `FORBIDDEN` | 403 | 学生访问 `/api/admin/*`、非所有者上传图片；写 `permission.denied` 审计 |
| `IMAGE_COUNT_EXCEEDED` | 400 | 单次或累计超过 9 张图片 |
| `IMAGE_TOO_LARGE` | 413 | 单张声明或解码后超过 5 MB |
| `IMAGE_TYPE_UNSUPPORTED` | 415 | MIME 不在 `image/jpeg|png|webp|gif` 白名单 |
| `PRODUCT_NOT_FOUND` | 404 | 商品不存在或（公开详情/购买时）非 `published` |
| `PRODUCT_NOT_PUBLISHED` / `PRODUCT_INVALID_STATUS` | 409 / 409 | 下单时商品未发布 / 审核状态不允许该动作（如对未发布商品下架、重复下架） |
| `CART_EMPTY` / `CART_ITEM_NOT_FOUND` / `CART_PRODUCT_UNAVAILABLE` / `STOCK_INSUFFICIENT` | 400 / 404 / 409 / 409 | 空车结算 / 更新或删除不存在的行 / 加购商品下架 / 库存不足（加购、改数量、批量下单整批回滚） |
| `ORDER_NOT_FOUND` / `ORDER_INVALID_TRANSITION` / `ORDER_FORBIDDEN` | 404 / 409 / 403 | 订单不存在 / 非法六态迁移（`details.from`、`details.allowedActions`）/ 非参与方或角色不符（写审计） |
| `PAYMENT_*`（`PAYMENT_SIGNATURE_INVALID` 等） | 401/400/409 | 支付回调验签、载荷、金额、状态与令牌幂等冲突（W2 既有，AC-13/14 复核） |
| `REFUND_NOT_ALLOWED` / `REFUND_AMOUNT_INVALID` | 409 / 400 | 不可退状态 / 退款金额非法 |
| `NOT_FOUND` / `METHOD_NOT_ALLOWED` | 404 / 405 | 未匹配路由 / 方法不符 |
| `INTERNAL_ERROR` | 500 | 未知异常脱敏，仅 `requestId` 可回查日志 |

## 5. 验收归属（AC 与证据）

| AC | 需求 | 验收命令 | 证据文件（顶部直接 import 生产模块） | 关键断言 |
|---|---|---|---|---|
| AC-02 | FR-02 商品发布与图片上传 | `node --test test/catalog.test.mjs` | `test/catalog.test.mjs`（`createProduct/addProductImages/listProducts/getPublishedProduct`、`storeImages`、`LIMITS`） | 真实 HTTP：未登录 401；缺 `title/description/conditionGrade/priceCents/campus` 及浮点价格/非法成色均 400 `VALIDATION_ERROR`；带 9 张图发布 201 → `pending_review`、DB `products` 行字段正确、`product_images` 9 行、`UPLOAD_DIR` 9 个内容寻址文件、`product.create` 审计；第 10 张（内联或追加）400 `IMAGE_COUNT_EXCEEDED`；`/uploads/:key` 返回原字节；未审核详情 404，审批后详情与搜索可见；直连 SQLite：`price:"88.50"` → `price_cents=8850` 且 `typeof='integer'`、同字节图片共享存储键、关闭后新连接仍可读到商品 |
| AC-03 | FR-03 SQLite 索引组合筛选与排序 | `node --test test/search.test.mjs` | `test/search.test.mjs`（`searchProducts/buildProductSearchQuery/explainProductSearch`、`listProducts`） | 直连 SQLite：仅 `published` 可见（`pending_review`/`off_shelf` 排除）；FTS 关键词（≥3 字）与 LIKE 回退（2 字）；`keyword+category+department+minPrice+maxPrice` 组合；`newest/price_asc/price_desc` 顺序精确；SQL 分页 `total/totalPages`；注入形态关键词仅作为绑定参数且返回 0；`EXPLAIN QUERY PLAN` 命中 `idx_products_department_time/idx_products_category_time/idx_products_campus_time`、`product_fts` 且无 `SCAN p`；真实 HTTP：直接向 SQLite 插入/改价/删除后 `/api/products` 结果与排序立即变化（无进程内缓存），非法参数 400 |
| AC-04 | FR-04 SQLite 事务原子预占库存与超卖拒绝 | `node --test test/cart-order.test.mjs` | `test/cart-order.test.mjs`（`addCartItem/getCart/updateCartItem/removeCartItem`、`createOrders`、`bootstrapDatabase`） | 真实 HTTP：加购累加、超库存加购/改数量 409 `STOCK_INSUFFICIENT` 且原数量不变；购物车合计 7000 分；`POST /api/orders {useCart:true}` 201 按卖家拆 2 单共享 `checkoutGroupNo`、金额 2000/5000、库存 3→1 与 2→0、购物车清空；相邻批次 `[A×1(有货), B×1(无货)]` 409 且 A 库存不变、订单数不增（整批回滚）；删除/重复删除 200/404；服务层经独立 `DatabaseSync` 连接确认失败批次零落库、成功批次 `orders/order_items/order_events/payments/audit_logs` 同事务可见 |
| AC-05 | FR-05 六态订单状态机与非法迁移 | `node --test test/order-state.test.mjs` | `test/order-state.test.mjs`（`allowedActions`、`applyOrderAction`） | 六态全链路 `pending_payment→paid→awaiting_delivery→completed→after_sale→completed`；非法迁移 409 `ORDER_INVALID_TRANSITION` 带 `allowedActions`；买家调用 `pay` 403；取消回补库存、终态再取消 409；`after_sale` 退款动作扣 500 手续费后 `cancelled`；`order_events` 顺序完整、审计可按 `orderNo` 检索；消息、双向评价信用分、投诉升级/处理 |
| AC-08 | FR-11 商品审核、下架与运营看板 | `node --test test/admin-audit.test.mjs` | `test/admin-audit.test.mjs`（`moderateProduct/adminListProducts/getAdminDashboard/exportDashboardCsv/listAdminAuditLogs`、`createProduct`） | 服务层：驳回/下架缺原因 400、未发布下架 409 `PRODUCT_INVALID_STATUS`、不存在 404；驳回→通过→下架状态与 `rejectReason/offShelfReason/publishedAt` 正确；`audit_logs`（或其序列化）含 `actorId/actorRole/reason/requestId/before/after`，`reviewed_by` 为管理员；真实 HTTP：学生访问 5 个运营端点全部 403 `FORBIDDEN` 且逐条写 `permission.denied`，匿名 401；管理员驳回→通过→买家下单并沙箱支付→下架（缺原因 400、成功后公开详情 404 且搜索 total=0）；`/api/admin/audit-logs?action=product.off_shelf` 返回原因/操作人/前后状态；`/api/admin/dashboard` 今日 `orderCount=1,gmvCents=3000` 与 SQLite 聚合一致，直接向 `orders` 插入 12345 分已付订单后 `orderCount=2,grossCents=15345`；CSV 带 BOM、表头与数据行一致、非 csv 400；`admin.dashboard.view`/`admin.report.export` 审计落库 |
| AC-13 | NFR-07 / FR-01 / FR-06 / FR-16 重启后持久化 | `node --test test/persistence.test.mjs` | `test/persistence.test.mjs`（`processPaymentCallback`、`signPaymentCallback`） | 完整链路（发布→审批→加购→下单→签名回调→重复回调 `duplicate:true`→消息→备货→完成→双向评价→投诉）后杀进程重启：`users/sessions/products/cart_items/orders/order_items/payments/payment_callbacks/messages/reviews/complaints/refunds/audit_logs/schema_migrations` 行数一致、库存与 `paid_at` 不变、旧 Cookie 仍有效、同回调重放仍 `duplicate:true` 且仅 1 条幂等记录、重启后退款成功 |
| AC-14 | NFR-03 / NFR-05 / FR-04 并发不超卖 | `node --test test/concurrency.test.mjs` | `test/concurrency.test.mjs`（`createOrders`、`openDatabase`、`signPaymentCallback`） | 20 个 `worker_threads` 各自独立 SQLite 连接抢库存 5：恰好 5 成功、15 个 `STOCK_INSUFFICIENT`、库存 0、无超卖、`integrity_check=ok`；2 个真实 `server.mjs` 进程共享同一 DB：40 个并发浏览全 200、20 个并发 HTTP 下单抢库存 3 恰好 3×201、17×409；10 个并发相同回调仅 1 次 `duplicate:false`；10 个并发不同令牌仅 1×200、9×409 `PAYMENT_ORDER_NOT_PAYABLE`；每单仅 1 条 `pay` 事件与 1 条支付幂等记录 |
| AC-15 | NFR-01 万级 SQLite 商品索引搜索 p95 与排序 | `node --test test/search-performance.test.mjs` | `test/search-performance.test.mjs`（`startServer`、`listProducts`、`explainProductSearch`） | 真实 SQLite 文件写入 10,000 条已发布 + 200 条未发布商品：12 种关键词/FTS5/2 字 LIKE/复合筛选/排序查询经服务层 p95 < 300 ms；真实 HTTP `GET /api/products` p95 < 300 ms；`EXPLAIN QUERY PLAN` 命中 `product_fts` 与 `idx_products_*`；未发布商品零泄漏 |

**测试真实性**：8 个 AC 证据文件全部仅使用 Node 内置模块（`node:test`、`node:assert/strict`、`node:sqlite`、`node:child_process`、`node:worker_threads` 等）；每个文件顶部直接 `import` 已存在生产模块（路径均为 `../src/...`）；每个用例使用 `fs.mkdtempSync` 临时目录内 `DB_PATH`（不使用 `:memory:`），启动真实 `src/web/server.mjs` 或直连/多连接同一 SQLite 文件；不依赖 `test/` 下 stub/fake/mock/helper；无 skipped/todo/恒真测试。

## 6. 约束与非目标
- 仅校内自提（`shippingMethod=campus_pickup`），不接第三方物流；支付仅沙箱（`campus-sandbox-pay`）；无付费第三方服务；无 npm 依赖。
- 复用校园统一身份认证，不新建独立密码体系。
- 账号、会话、商品、库存、购物车、订单、支付幂等、退款、消息、评价、投诉与审计全部存于 `DB_PATH` 指定的 SQLite 文件；启动幂等迁移 + 空库 4 件 SQLite 种子商品；图片字节内容寻址存于 `UPLOAD_DIR`（可指向共享存储水平扩展），SQLite 存元数据。
- 单次图片上传最多 9 张、单张 ≤5 MB；所有源码/测试/配置/文档文件均 ≤300 行；仓库无密钥/`.env`。

## 7. 验证记录（本区块最终状态）
- Node.js `v24.21.0`（Windows）；`npm test`（= `node --test --test-force-exit --test-timeout=30000`）：**16 个测试文件、37 个用例，全部通过，0 失败、0 跳过、0 取消**（约 2.4 s）。
- 逐条验收命令结果：`node --test test/catalog.test.mjs`（2/2）、`node --test test/search.test.mjs`（2/2）、`node --test test/cart-order.test.mjs`（2/2）、`node --test test/order-state.test.mjs`（2/2）、`node --test test/admin-audit.test.mjs`（2/2）、`node --test test/persistence.test.mjs`（1/1）、`node --test test/concurrency.test.mjs`（3/3）、`node --test test/search-performance.test.mjs`（1/1）全部通过。
- 本波新增证据文件：`test/catalog.test.mjs`、`test/search.test.mjs`、`test/cart-order.test.mjs`、`test/admin-audit.test.mjs`；复核既有证据：`test/order-state.test.mjs`、`test/persistence.test.mjs`、`test/concurrency.test.mjs`、`test/search-performance.test.mjs`。未修改任何 `src/**`、`package.json`、`README.md` 或共享契约。
