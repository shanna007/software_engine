# 校园二手交易平台（Campus Second-hand Marketplace）

Node.js 24+ 内置模块实现的校园二手交易 Web 应用：`node:http` + `node:sqlite`，**零 npm 依赖**。账号、会话、商品、库存、购物车、订单、支付幂等、退款、评价、投诉与审计日志全部持久化到 `DB_PATH` 指定的 SQLite 文件，服务异常退出后重启可完整恢复。

## 快速开始

```bash
# Node.js >= 24（内置 node:sqlite）
node --version

# 启动服务（必须先设置 DB_PATH）
DB_PATH=./data/app.db npm start

# Windows PowerShell
$env:DB_PATH = "./data/app.db"
npm start

# 也可以直接运行入口（PORT=0 时随机端口，启动日志 server.listening 给出实际端口）
DB_PATH=./data/app.db PORT=3000 HOST=127.0.0.1 node src/web/server.mjs
```

Windows CMD：

```bat
set DB_PATH=.\data\app.db
npm start
```

启动后访问 `http://127.0.0.1:3000/`。首次启动自动迁移并写入 4 件已发布种子商品；重复启动幂等，不重复迁移、不重复插种子。

## 测试

```bash
npm test
# 等价于：node --test --test-force-exit --test-timeout=30000
```

验收证据文件（均启动真实 `src/web/server.mjs` 或直接调用真实生产模块，使用临时 `DB_PATH` 和真实 SQLite 文件）。每个文件顶部直接 `import` 生产模块，无 stub/fake/mock：

```bash
# 一键逐条运行全部 15 条 AC 并汇总（可传 AC 编号只跑其中几条）
node scripts/acceptance.mjs
node scripts/acceptance.mjs AC-06 AC-13 AC-14
```

| 验收标准 | 命令 | 覆盖 |
|---|---|---|
| AC-01 | `node --test test/auth.test.mjs` | 学号+姓名校园身份登录、学号绑定/冲突 409、Cookie 会话、刷新轮换、登出撤销、重启后会话有效、PII 加密脱敏 |
| AC-02 | `node --test test/catalog.test.mjs` | 商品发布必填字段校验、一次上传最多 9 张图片、5 MB/MIME 限制、内容寻址存储、PNG 自动压缩（`prepareImage`/`src/catalog` 发布模块）、SQLite 落库 |
| AC-03 | `node --test test/search.test.mjs` | 关键词/分类/院系/校区/价格区间组合筛选、发布时间与价格排序、SQLite FTS5+复合索引执行计划、参数化 SQL、分页、HTTP 实时读取 SQLite |
| AC-04 | `node --test test/cart-order.test.mjs` | 持久化购物车、批量下单在 SQLite 写事务内原子预占库存、库存不足整批回滚返回 409 `STOCK_INSUFFICIENT`、独立连接可见提交结果 |
| AC-05 | `node --test test/order-state.test.mjs` | 六态订单迁移、非法迁移 409 `ORDER_INVALID_TRANSITION`、越权操作 403、取消回补库存、售后与退款结算 |
| AC-06 | `node --test test/payment-idempotent.test.mjs` | 原始报文 HMAC 验签、篡改/缺失签名 401、金额不一致 409、失败后重试、回调令牌幂等、令牌冲突 409、异常重启后重放仍幂等不重复入账 |
| AC-07 | `node --test test/review-complaint.test.mjs` | 完成后双方互评、每人每单仅一次（SQLite UNIQUE 约束）、信用分变动、商品/卖家投诉工单、24h SLA 自动升级、运营处理与重启恢复 |
| AC-08 | `node --test test/admin-audit.test.mjs` | 运营审核/驳回/下架（原因必填）、操作人+原因+前后状态审计、审核后公开可搜、运营看板与 CSV 由 SQLite 聚合 |
| AC-09 | `node --test test/permission-403.test.mjs` | 学生访问运营接口 403 `FORBIDDEN`、越权访问他人订单/消息 403、`permission.denied` 审计写入、审计只追加与按订单号检索、直连 `createApp` 同样生效 |
| AC-10 | `node --test test/money-integer.test.mjs` | 金额整数分运算、拒绝浮点输入、SQLite INTEGER 落库与 CHECK 约束、下单/支付/退款整数运算 |
| AC-11 | `node --test test/ui-smoke.test.mjs` | `/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile` 页面、登录表单（studentId/name）、`keyword` 搜索真实过滤 SQLite、未登录加购/下单引导登录、登录→加购→下单→支付、移动端 viewport/CSS、重启后会话与订单仍在 |
| AC-12 | `node --test test/health-restart.test.mjs` | 交付包脚本、缺 DB_PATH 退出码 1、`/healthz`/`/readyz`、空库种子、SQLite 搜索、异常退出后重启恢复 |
| AC-13 | `node --test test/persistence.test.mjs` | 账号/会话/商品/库存/购物车/订单/消息/评价/投诉/支付幂等/审计跨重启保留、迁移幂等、重启后回调重放仍幂等 |
| AC-14 | `node --test test/concurrency.test.mjs` | 20 个独立 SQLite 连接并发抢购不超卖、双服务进程 20 并发 HTTP 下单不超卖 + 200 并发浏览、并发重复/竞争回调只入账一次 |
| AC-15 | `node --test test/search-performance.test.mjs` | 1 万条 SQLite 商品数据下关键词 FTS5 与复合筛选排序 p95 < 300ms（服务层 + 真实 HTTP）、EXPLAIN 验证索引 |

额外回归用例：`test/catalog-images.test.mjs`（图片约束/审核/看板）、`test/structured-log.test.mjs`（NFR-06 结构化日志与脱敏）。

## 环境变量

| 变量 | 说明 |
|---|---|
| `DB_PATH` | **必填**，SQLite 文件路径；缺失时进程输出 `server.start.failed`（`DB_PATH_REQUIRED`）并以退出码 1 结束 |
| `PORT` / `HOST` | 监听端口（默认 `3000`，`0` 表示随机端口）与地址（默认 `127.0.0.1`） |
| `SESSION_SECRET` | 会话令牌 HMAC 密钥（生产必填；开发/测试有 `dev-only-` 沙箱回退值） |
| `PII_ENCRYPTION_KEY` | 学号等敏感字段 AES-256-GCM 密钥（生产必填或回退 `SESSION_SECRET`） |
| `CAMPUS_SSO_SECRET` | 校园统一身份认证票据 HMAC 密钥 |
| `CAMPUS_SSO_MODE` | `sandbox`（默认非生产：学号+姓名即校园断言，无密码）或 `strict`（必须带签名 `ssoTicket`） |
| `ADMIN_STUDENT_IDS` | 逗号分隔学号白名单，登录时授予 `admin` 角色（如 `admin001,ops002`） |
| `PAYMENT_CALLBACK_SECRET` | 支付沙箱回调 HMAC 密钥 |
| `COOKIE_SECURE` | `true` 时 Cookie 追加 `Secure` |
| `UPLOAD_DIR` | 可选，图片内容存储目录（默认 `DB_PATH` 同级的 `uploads/`） |

`NODE_ENV=production` 时缺少密钥会以 `CONFIG_ERROR` 启动失败。仓库不包含任何真实密钥或 `.env`。

## 页面（浏览器直接操作）

| 路径 | 说明 |
|---|---|
| `GET /` | 首页，导航到商品/购物车/订单/个人中心 |
| `GET /products` | 商品列表 + 可见可提交的 GET 搜索表单（`keyword`、`category`、`department`、`campus`、`minPrice`、`maxPrice`、`sort`），结果由 SQLite 实时查询；每张卡片有「加入购物车」表单 |
| `GET /products/:id` | 商品详情、图片、库存、卖家与「加入购物车」表单；不存在返回 404 HTML |
| `GET /cart` | 未登录 303 → `/profile?next=%2Fcart&notice=login_required`；登录后列出购物车、数量更新/删除表单与「提交订单」表单（`POST /orders/checkout`） |
| `GET /orders` | 未登录 303 → `/profile?next=%2Forders&notice=login_required`；登录后列出本人订单，提供模拟支付、取消、备货、完成、售后、退款等表单 |
| `GET /profile` | 未登录显示校园登录表单：`studentId`、`name` 与「登录」按钮（无密码框）；登录后显示脱敏学号、角色、信用分与退出表单 |
| `GET /healthz` | 200 `{ "ok": true, "status": "ok" }` |
| `GET /readyz` | DB 可查询且迁移到 3：200 `{ "ok": true, "status": "ready", "schemaVersion": 3 }`，否则 503 |

表单动作：`POST /auth/login`、`POST /auth/logout`、`POST /cart/items`（未登录 303 到登录入口并带 `next`）、`POST /cart/items/:productId/quantity`、`POST /cart/items/:productId/remove`、`POST /orders/checkout`、`POST /orders/:id/action`、`POST /orders/:id/sandbox-pay`、`POST /orders/:id/refund`。

## JSON API

成功 `{ ok: true, data, meta? }`；失败 `{ ok: false, error: { code, message, details?, requestId } }`。所有响应带 `x-request-id`，Cookie 为 `cm_session`（2h）与 `cm_refresh`（30d），也接受 `Authorization: Bearer <accessToken>`。

| 方法与路径 | 说明 |
|---|---|
| `POST /api/auth/login`（别名 `/api/login`）、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET /api/auth/me` | 校园身份登录、刷新轮换、登出撤销、当前用户 |
| `GET /api/products`、`GET /api/products/:id`、`POST /api/products`、`POST /api/products/:id/images` | 搜索（SQLite FTS5+索引）、详情、发布（`pending_review`）、上传图片（≤9 张、单张 ≤5 MB） |
| `GET /api/cart`、`POST /api/cart/items`、`PATCH /api/cart/items/:productId`、`DELETE /api/cart/items/:productId` | 持久化购物车 |
| `POST /api/orders`、`GET /api/orders`、`GET /api/orders/:idOrOrderNo`、`POST /api/orders/:idOrOrderNo/actions` | 批量下单（按卖家拆单、整批事务预占库存）、列表、详情、六态状态机动作 |
| `POST /api/orders/:idOrOrderNo/sandbox-pay`、`POST /api/payments/callback`、`POST /api/orders/:idOrOrderNo/refund` | 沙箱支付、签名回调（持久化幂等）、退款/补偿告警 |
| `GET/POST /api/orders/:idOrOrderNo/messages`、`POST /api/orders/:idOrOrderNo/reviews` | 订单内消息（仅买卖双方）、双向评价与信用分 |
| `POST /api/complaints`、`GET /api/complaints`、`GET /api/admin/complaints`、`POST /api/admin/complaints/:id/resolve` | 投诉、SLA 超时升级与管理员处理 |
| `GET /api/admin/products`、`POST /api/admin/products/:id/approve\|reject\|off-shelf`、`GET /api/admin/dashboard`、`GET /api/admin/reports/export?format=csv`、`GET /api/admin/audit-logs` | 运营接口，全部仅管理员；学生访问返回 403 并记入审计日志 |

支付回调：`x-payment-signature: sha256=<hex(HMAC_SHA256(PAYMENT_CALLBACK_SECRET, 原始请求体字节))>`，请求体 `{provider?, callbackToken, orderNo, amountCents, status, providerTxnId?, paidAt?}`。

## 架构与持久化

```
src/shared/**            阶段 1 锁定的共享契约（配置、错误码、加密、会话、迁移、种子、搜索、序列化等）
src/services/*.mjs       业务服务：auth / catalog / cart / order / payment / refund / interaction / admin / image-store / logger
src/web/server.mjs       真实 HTTP 入口：配置→引导 DB→装配路由→监听；PORT/HOST/DB_PATH；优雅关闭
src/web/routes-*.mjs     页面与 JSON API 路由（auth / catalog / orders / interaction / admin）
src/web/pages.mjs        布局、首页、个人中心登录表单、错误页
src/web/shop-pages.mjs   商品列表/详情、购物车、订单页面
test/*.test.mjs          node --test 自动化验收证据
docs/blocks/*.md         区块契约（W1 / W2）
```

- **SQLite（WAL + foreign_keys + busy_timeout）**：`schema_migrations` 记录 1→2→3 迁移；19 张业务表 + `product_fts`（FTS5 trigram）。空库启动时在写事务内写入 4 件 `published` 且 `stock > 0` 的种子商品。
- **事务与并发**：下单、取消、支付回调、退款、评价信用分、投诉与审计均在 `BEGIN IMMEDIATE` 写事务（`withWriteTransaction`）内完成；库存预占使用条件更新 `UPDATE products SET stock = stock - ? WHERE id = ? AND status = 'published' AND stock >= ?`，任一失败整批回滚；不使用进程内全局锁。
- **金额**：所有金额为整数分（SQLite `INTEGER` + `CHECK typeof(...)='integer'`）；元字符串经 `BigInt` 转为分，拒绝浮点与超过两位小数的输入。
- **PII**：学号以 HMAC 索引哈希 + AES-256-GCM 密文 + 掩码落库，响应/HTML/日志不出现原文；审计与结构化日志通过 `sanitizeLogFields` 脱敏。
- **会话**：数据库 `sessions` 表只存 access/refresh 令牌的 HMAC 哈希，刷新就地轮换使旧令牌立即失效，登出写 `revoked_at`，重启后仍可校验与撤销。
- **审计**：`audit_logs` 由触发器禁止 UPDATE/DELETE（只追加），所有 403 由 HTTP 层写入 `permission.denied`；支持按 `orderNo` 检索。
- **日志**：每行一条 JSON（`server.listening`、`http.request`、`auth.*`、`order.created`、`order.cancelled`、`payment.callback`、`refund.*`、`server.stopped` 等），可用 `requestId`/`orderNo` 回放关键路径。

## 契约文档

- 第 1 波区块契约：`docs/blocks/w1-contract.md`
- 第 2 波区块契约：`docs/blocks/w2-contract.md`（本波对外接口、输入输出、错误码与验收归属）

## 约束说明

- 仅校内自提（`shippingMethod=campus_pickup`），不接第三方物流。
- 支付为沙箱环境（`campus-sandbox-pay`），不引入付费第三方服务。
- 仅使用 Node.js 内置模块；`engines.node >= 24`（内置 `node:sqlite`）。
