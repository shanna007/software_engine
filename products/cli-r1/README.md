# 校园二手交易平台（Campus Market）

基于 **Node.js 24 + 内置 `node:sqlite`** 的单进程 Web 服务：商品发布（最多 9 张图片、自动压缩）、SQLite 索引搜索筛选、购物车与事务下单（不超卖）、订单六态状态机、站内消息、评价、投诉工单、沙箱支付与退款补偿、运营审核/下架与日维度看板/CSV 报表。
**零 npm 依赖**，仅使用 Node.js 内置模块。

## 快速开始

```bash
# 需要 Node.js >= 24（使用内置 node:sqlite）
npm start        # 等价于 node src/web/server.mjs
npm test         # 等价于 node --test（自动发现 test/*.test.mjs）
```

- 启动后输出单行 JSON 就绪日志：`{"ts":"…","level":"info","event":"server.started","service":"web","host":"…","port":<端口>}`。
- 默认访问 `http://127.0.0.1:3000/`（`PORT=0` 由系统分配端口）。
- 默认数据库文件：`data/campus-market.sqlite`（首次启动自动创建目录并执行幂等 schema 迁移）；图片默认保存在数据库同目录的 `uploads/`。
- 停止：`Ctrl+C`（SIGINT/SIGTERM/SIGBREAK）会关闭 HTTP 服务与 SQLite 连接后退出。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DB_PATH` | `<cwd>/data/campus-market.sqlite` | SQLite 文件路径；**测试请使用临时目录** |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | 监听端口/地址；`PORT=0` 随机端口 |
| `UPLOAD_DIR` | `<DB_PATH 目录>/uploads` | 商品图片存储目录 |
| `PAYMENT_WEBHOOK_SECRET` | 非生产沙箱默认值 | 支付回调 HMAC-SHA256 签名密钥 |
| `PII_ENCRYPTION_KEY` | 非生产本地默认值 | 学号/手机号加密密钥（AES-256-GCM） |
| `SESSION_TTL_MS` | `86400000` | 会话有效期（毫秒） |
| `COMPLAINT_SLA_HOURS` | `24` | 投诉处理时限（超时自动升级） |
| `COMPLAINT_SWEEP_INTERVAL_MS` | `60000` | 投诉超时扫描间隔 |
| `ADMIN_STUDENT_IDS` | `admin` | 逗号分隔的运营管理员学号（登录后 `role=admin`） |
| `ADMIN_NAME` | `运营管理员` | 管理员姓名 |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` / `silent` |
| `NODE_ENV` | `development` | 运行环境 |

示例（临时数据库 + 随机端口）：

```powershell
$env:DB_PATH = "$env:TEMP\campus-demo.sqlite"; $env:PORT = "3100"; npm start
```

## 浏览器页面（真实 HTML + 原生表单，Cookie 会话）

| 页面 | 说明 |
| --- | --- |
| `/` | 首页：导航链接、搜索入口与最新上架商品（真实 HTML） |
| `/products` | 搜索/筛选表单（`keyword`、`category`、`department`、`minPrice`、`maxPrice`、`sort`），结果来自 SQLite 查询，含分页与空结果提示 |
| `/products/:id` | 商品详情、图片、加购表单（`POST /cart/items`）；未登录提交会被引导至登录页 |
| `/cart` | 登录后可见：明细、改数量/移除表单、`POST /orders` 提交订单（未登录 303 → `/profile?next=/cart`） |
| `/orders` | 登录后可见：买家/卖家订单分组、支付/取消/确认备货/确认自提/售后/退款/评价/站内消息表单 |
| `/profile` | 未登录：校园统一身份认证登录表单（`studentId`、`name`、可选 `phone`）；已登录：脱敏资料、退出、发布商品（multipart，可多图）、我的商品、我的投诉 |
| `/admin` | 仅管理员：日维度看板、CSV 导出链接、待审核商品审批/驳回、在售商品下架、最近审计日志 |

登录示例：学号 `2023001` + 姓名 `张三` 即首次注册登录；学号命中 `ADMIN_STUDENT_IDS`（默认 `admin`）登录为运营管理员。不设独立密码体系。

## HTTP 接口速览

- 健康检查：`GET /healthz`、`GET /readyz`
- 认证：`POST /api/auth/login`、`POST /api/auth/refresh`、`POST /api/auth/logout`、`GET /api/auth/me`（支持 `Authorization: Bearer <token>` 与 Cookie `sid`）
- 商品：`GET /api/products`（`keyword/category/department/minPrice/maxPrice/sort/page/pageSize`）、`GET /api/products/:id`、`POST /api/products`（JSON 或 `multipart/form-data`，图片字段 `images`，最多 9 张、单张 ≤ 5 MB、JPEG/PNG/WebP，自动压缩）、`GET /api/me/products`、`GET /uploads/:file`
- 购物车：`GET /api/cart`、`POST /api/cart/items`、`POST /api/cart/items/:productId`（改量）、`DELETE /api/cart/items/:productId`、`DELETE /api/cart`
- 站内通知：`GET /api/notifications`（本人订单的对端新消息提醒与待办，`limit` 默认 20/最大 100）
- 订单：`POST /api/orders`、`GET /api/orders?role=buyer|seller|all`、`GET /api/orders/:idOrOrderNo`、`POST /api/orders/:id/actions`（`cancel/start_delivery/confirm_receipt/open_after_sale/close_after_sale`）
- 支付/退款：`POST /api/orders/:id/pay`、`POST /api/payments/callback`（HMAC 签名 + 幂等）、`POST /api/orders/:id/refunds`
- 订单内协作：`GET|POST /api/orders/:id/messages`、`GET|POST /api/orders/:id/reviews`
- 投诉：`POST|GET /api/complaints`
- 运营（仅 admin，学生 403 + 审计）：`POST /api/admin/products/:id/approve|reject|delist`、`GET /api/admin/audit-logs`、`GET /api/admin/dashboard`、`GET /api/admin/reports/daily.csv`、`GET /api/admin/compensations`、`POST /api/admin/compensations/:id/retry`、`GET /api/admin/complaints`、`POST /api/admin/complaints/:id/resolve`

错误响应统一为 `{ code, message, details?, error: { code, message, details? } }`；完整错误码见 `src/shared/errors.mjs` 与 `docs/blocks/w3-contract.md`。

## 真实持久化与事务

- **唯一事实源**：`DB_PATH` 指向的 SQLite 文件（WAL、外键开启、`busy_timeout=5000`）。启动时幂等迁移（`schema_migrations` + 15 张业务表 + 复合索引 + FTS5 trigram 虚表 + 审计只追加触发器），重启后账号、会话、商品、库存、购物车、订单、支付幂等、退款/补偿、消息、评价、投诉与审计全部恢复。
- **写事务**：下单、取消回补、支付回调入账、退款、补偿重试均在 `BEGIN IMMEDIATE` 写事务内完成；库存扣减用条件更新 `UPDATE products SET stock = stock - ? WHERE id = ? AND status = 'on_sale' AND stock >= ?`，任一不足整单回滚并返回 `409 ORDER_INSUFFICIENT_STOCK`（不静默改量/改价）。
- **并发**：不依赖进程内全局锁；多个独立 SQLite 连接/进程并发下单由事务、条件更新与唯一约束保证不超卖；同一 `callbackToken` 并发回调只入账一次。
- **金额**：全链路整数分（`*_cents` 列为 `INTEGER` + `typeof` CHECK），元→分只做十进制字符串解析。
- **图片压缩**：纯 Node.js 内置实现（`src/web/images/`）：PNG 解码/盒式缩放/自适应滤波 + zlib 重编码；基线 JPEG 解码/缩放/质量 80 重编码；最长边 ≤ 1600。无法重编码的格式（WebP、渐进式 JPEG 等）在校验通过后原样保存。

## 测试

```bash
npm test   # 等价于 node --test，自动发现 test/*.test.mjs（全部验收用例）

# 逐条 AC 验收命令（可独立执行）
node --test test/auth.test.mjs               # AC-01 FR-01 学号绑定与令牌签发
node --test test/catalog.test.mjs            # AC-02 FR-02 商品发布与图片上传
node --test test/search.test.mjs             # AC-03 FR-03 SQLite 索引组合筛选与排序
node --test test/cart-order.test.mjs         # AC-04 FR-04 事务预占库存与超卖拒绝
node --test test/order-state.test.mjs        # AC-05 FR-05 六态订单状态机与非法迁移
node --test test/payment-idempotent.test.mjs # AC-06 FR-06 支付回调签名与幂等
node --test test/review-complaint.test.mjs   # AC-07 FR-09 双向评价与投诉工单
node --test test/admin-audit.test.mjs        # AC-08 FR-11 商品审核、下架与看板
node --test test/permission-403.test.mjs     # AC-09 FR-13 越权 403 与审计
node --test test/money-integer.test.mjs      # AC-10 NFR-02 金额整数分
node --test test/ui-smoke.test.mjs           # AC-11 FR-15 五页面与移动端交互
node --test test/health-restart.test.mjs     # AC-12 FR-16 健康检查与异常重启恢复
node --test test/persistence.test.mjs        # AC-13 NFR-07 SQLite 迁移与重启持久化
node --test test/concurrency.test.mjs        # AC-14 NFR-03/NFR-05 并发下单不超卖
node --test test/search-performance.test.mjs # AC-15 NFR-01 万级索引搜索 p95
node --test test/refund-compensation.test.mjs # FR-07 退款试算与补偿队列
node --test test/web-pages.test.mjs           # 浏览器页面契约（含消息/通知）

# 或一键逐条执行 15 条 AC 验收并汇总（等价于依次运行上面的 AC 命令）
node scripts/verify-ac.mjs
```

所有测试都启动真实 `src/web/server.mjs` 进程、使用 `os.tmpdir()` 下的临时 `DB_PATH`/`UPLOAD_DIR`，并用独立 `DatabaseSync` 连接或 worker_threads 多连接核对落库结果；不写仓库 `data/`，结束时清理临时目录。`test-support/harness.mjs` 为共享测试夹具（位于 `test/` 之外，不会被 `node --test` 当作测试文件）。

## 目录结构

```
package.json / README.md
src/shared/      冻结契约：常量、错误码、金额、校验、查询解析、状态机、HTTP/日志/脱敏工具
src/data/        SQLite 持久化与领域事务（15 表、迁移、商品/搜索/购物车/下单/支付/退款/消息/评价/投诉/审计）
src/auth/        校园统一身份认证登录、会话签发/刷新/撤销（SQLite，PII 加密）
src/security/    角色权限、403 审计守卫、独立安全服务入口（兼容 W2 测试）
src/ops/         健康检查与守护启动工具
src/admin/       W3 切片领域：商品审核/下架、看板、CSV 报表、投诉与补偿
src/catalog/     W3 切片领域：商品发布、媒体魔数校验/压缩/原子落盘
src/search/      W3 切片领域：SQLite 搜索查询引擎与 EXPLAIN 诊断
src/cart/        W3 切片领域：购物车服务与路由
src/order/       W3 切片领域：六态状态机与订单动作服务
src/notice/      W3 切片领域：订单内消息与站内通知流
src/web/         W3 统一入口：server.mjs、app.mjs、路由（src/web/routes/*.mjs 自动发现）、页面、图片压缩、看板适配
test/            验收测试（*.test.mjs）
test-support/    测试夹具
scripts/         验收辅助脚本（verify-ac.mjs 逐条运行 15 条 AC 命令并汇总）
docs/blocks/     区块契约（w1-contract.md ～ w6-contract.md，按波次 1–6 递增）
```

对外契约与最终集成说明见 [`docs/blocks/w6-contract.md`](docs/blocks/w6-contract.md)（前序契约见 `docs/blocks/w1-contract.md` ～ `w5-contract.md`）。
