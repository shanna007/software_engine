# 共享契约与接口边界（`src/shared/**`）

P1.T1 交付物：校园二手交易平台的**共享契约、领域常量、校验/金额/状态机/会话/支付签名/权限/日志/HTTP 原语**。
所有实现模块只依赖 `src/shared`，`src/shared` 不依赖任何其他业务目录；完整的数据模型、API、页面与审计契约见 [`contracts.md`](./contracts.md)。

- 仅使用 Node.js 内置模块（`node:crypto`、`node:path`；测试运行于 Node.js ≥ 24，持久化使用 `node:sqlite`）。
- 本目录不包含持久化实现或 Web 实现，但其中的状态机、错误码、表名、环境变量与路由契约是后续实现的唯一事实来源。
- 每个文件均 < 300 行；`index.mjs` 统一出口，也可按领域直接导入单文件。

## 文件清单与职责

| 文件 | 职责 | 主要导出 |
| --- | --- | --- |
| `constants.mjs` | 领域枚举与限制：订单六态、商品状态/成色、图片（9 张 / 5 MB）、履约（仅校内自提）、会话、支付、退款/补偿、投诉、评价/信用分、审计动作、15 张表名、路由与环境变量名 | `ORDER_STATUS`、`PRODUCT_STATUS`、`IMAGE_LIMITS`、`FULFILLMENT`、`SESSION`、`PAYMENT`、`REFUND_STATUS`、`COMPLAINT_STATUS`、`TABLES`、`AUDIT_ACTIONS`、`ENV_KEYS` |
| `errors.mjs` | 稳定错误码目录（code → HTTP status → 默认文案）、`AppError`、统一错误响应体（details 经 `redactSensitive` 兜底脱敏）、未知异常脱敏 | `ERROR_CODES`、`AppError`、`toHttpError`、`formatErrorBody` |
| `money.mjs` | 整数分金额工具：元↔分字符串解析、加减乘、基点比例、退款试算（未发货 100% / 已发货 90%） | `parseYuanToCents`、`centsToYuan`、`addCents`、`mulCents`、`applyRateBps`、`quoteRefund`、`REFUND_POLICY` |
| `order-state.mjs` | 订单六态状态机：迁移表、动作→目标状态、动作操作方、非法迁移报错 | `ORDER_TRANSITIONS`、`ORDER_ACTIONS`、`ORDER_STATE_ACTIONS`、`canTransition`、`assertTransition`、`assertAction`、`allowedActions` |
| `complaint.mjs` | 投诉工单状态机与 SLA 超时升级判定 | `COMPLAINT_TRANSITIONS`、`assertComplaintTransition`、`computeSlaDueAt`、`shouldEscalateComplaint`、`buildEscalationPatch` |
| `validation.mjs` | 学号/姓名/手机号、商品发布（含中英文成色别名）、图片（MIME/大小/数量）、数量、评分、评论校验 | `validateStudentId`、`validateName`、`validatePhone`、`validateProductInput`、`validateImageFiles`、`validateQuantity`、`validateRating` |
| `query.mjs` | 商品搜索查询解析（keyword/category/department/价格区间/排序/分页）、LIKE 转义、日期参数 | `parseProductSearchQuery`、`parsePagination`、`normalizeSort`、`escapeLike`、`likeContains`、`parseDateOnly` |
| `permissions.mjs` | 角色（student/admin）权限矩阵、401/403 语义、运营路径识别、订单参与者/资源归属校验 | `PERMISSIONS`、`assertPermission`、`assertAdmin`、`isAdminPath`、`assertOrderParticipant`、`orderParticipantRole`、`isOwner` |
| `redaction.mjs` | 脱敏：学号/手机号/姓名掩码、公开用户对象、日志深拷贝脱敏 | `maskStudentId`、`maskPhone`、`toPublicUser`、`redactSensitive`、`SENSITIVE_RESPONSE_FIELDS` |
| `session.mjs` | 不透明会话令牌、SHA-256 哈希存储、有效期/撤销/刷新窗口判定、Cookie 与 Bearer 提取 | `generateSessionToken`、`hashSessionToken`、`isSessionActive`、`sessionNeedsRefresh`、`serializeSessionCookie`、`extractSessionToken` |
| `payment.mjs` | 沙箱支付回调：HMAC-SHA256 验签/签名、payload 归一化、构造已签名回调 | `signCallbackBody`、`verifyCallbackSignature`、`assertCallbackSignature`、`normalizeCallbackPayload`、`buildSandboxCallback` |
| `ids.mjs` | 主键、随机令牌、订单号、沙箱交易号、哈希/HMAC/常量时间比较 | `newId`、`newOrderNo`、`newCallbackToken`、`hmacSha256Hex`、`timingSafeEqualHex` |
| `time.mjs` | ISO-8601 UTC 时间工具 | `toEpochMs`、`nowIso`、`utcDateOf`、`durationMs` |
| `config.mjs` | 环境变量解析（`DB_PATH`/`PORT`/`HOST` 等）、管理员学号判定 | `loadConfig`、`isAdminStudentId` |
| `logging.mjs` | 结构化单行 JSON 日志、关键路径事件名、告警事件、整行脱敏；默认 sink：debug/info→stdout、warn/error→stderr；保留字段 `ts/level/event` 不可被覆盖 | `createLogger`、`LOG_EVENTS`、`ALERT_EVENTS` |
| `http.mjs` | 响应（JSON/HTML/文本/二进制/重定向/错误）、安全头与 CSP、请求体读取（带大小上限）、表单/JSON 解析、HTML 转义 | `sendJson`、`sendHtml`、`sendError`、`readJson`、`readForm`、`readBody`、`escapeHtml`、`redirect` |
| `index.mjs` | 统一再导出（206 个导出，无重名） | — |

## NFR-06 关键路径日志与错误码（共享层核对）

- 事件名唯一来源 `LOG_EVENTS`：下单 `order.created / order.cancelled / order.status_changed`；支付
  `payment.callback.received / applied / duplicate / rejected`；退款 `refund.requested / succeeded / failed /
  compensation.enqueued / compensated`；403 审计联动 `authz.forbidden`。
- 告警事件 `ALERT_EVENTS = ['refund.failed', 'refund.compensation.enqueued']` 必须以 `error` 级别输出；
  `LOG_LEVEL=error` 时仅保留 error 及以上（即两条告警仍输出），`LOG_LEVEL=silent` 不输出任何日志。
- 每条日志为单行 JSON：`ts/level/event` 为保留字段（业务字段不可覆盖）；整行（含 `base`）写流前经
  `redactSensitive`，`callbackToken` 等令牌键的值恒为 `[REDACTED]`；默认 sink 下 `debug/info → stdout`、
  `warn/error → stderr`，注入自定义 `sink` 时逐行回调。
- 错误码目录 `ERROR_CODES` / `ERROR_CATALOG`（`errors.mjs`）覆盖区块契约 §6 的全部错误码及其 HTTP 状态：
  401 `AUTH_SESSION_REQUIRED`/`PAYMENT_INVALID_SIGNATURE`，403 `FORBIDDEN`，404 `ORDER_NOT_FOUND`/
  `COMPENSATION_NOT_FOUND`，409 `ORDER_INSUFFICIENT_STOCK`/`ORDER_INVALID_TRANSITION`/`ORDER_NOT_PAYABLE`/
  `ORDER_ALREADY_PAID`/`PAYMENT_AMOUNT_MISMATCH`/`PAYMENT_ORDER_MISMATCH`/`REFUND_NOT_ALLOWED`/
  `REFUND_ALREADY_EXISTS`/`COMPENSATION_NOT_RETRYABLE`，400 `VALIDATION_ERROR`/`CART_EMPTY`/`ORDER_EMPTY`/
  `CART_INVALID_QUANTITY`/`ORDER_FULFILLMENT_UNSUPPORTED`/`PAYMENT_TOKEN_MISSING`/`PAYMENT_CALLBACK_INVALID`/
  `REFUND_AMOUNT_INVALID`，502 `REFUND_PROVIDER_FAILED`，503 `DB_BUSY`/`DB_NOT_READY`，500 `INTERNAL_ERROR`。
- `formatErrorBody` / `toHttpError` / `AppError.toJSON` 对 `details` 再做一次 `redactSensitive` 兜底；
  响应体固定为 `{ code, message, details?, error: { code, message, details? } }`。
- 错误路径与日志的对应（与 `docs/blocks/w1-contract.md §6` 一致）：
  - `FORBIDDEN`（403）：写 `audit_logs(action='authz.forbidden')` 并输出 `authz.forbidden`，不产生状态迁移事件；
  - `ORDER_INSUFFICIENT_STOCK`（409）与其他 4xx（`ORDER_INVALID_TRANSITION`/`ORDER_NOT_PAYABLE`/`ORDER_ALREADY_PAID`/
    `REFUND_NOT_ALLOWED`/`REFUND_AMOUNT_INVALID`/`REFUND_ALREADY_EXISTS`/`COMPENSATION_NOT_RETRYABLE` 等）：
    事务回滚、无写入，不输出对应成功结果事件（`order.created`/`order.cancelled`/`order.status_changed`/
    `payment.callback.applied`/`refund.requested` 及后续事件）；
  - `PAYMENT_AMOUNT_MISMATCH` / `PAYMENT_ORDER_MISMATCH`（409）：落 `payment_callbacks(result='rejected')`，仅输出
    `payment.callback.rejected`（`level='warn'`，`code` 为错误码原值，`reason` 为可读文案）；
  - `PAYMENT_INVALID_SIGNATURE`（401）/ `PAYMENT_TOKEN_MISSING` / `PAYMENT_CALLBACK_INVALID`（400）：零写入且不输出
    任何 `payment.callback.*` 事件；
  - `REFUND_PROVIDER_FAILED`（目录码 502；沙箱失败接口对外返回 202 + 补偿队列）：提交后输出 `refund.failed` 与
    `refund.compensation.enqueued` 两条 `error` 告警；
  - `DB_BUSY` / `DB_NOT_READY`（503）、`INTERNAL_ERROR`（500）：回滚且不输出结果事件，响应体经 `toHttpError` 脱敏
    （非 `AppError` 一律归为 `INTERNAL_ERROR`，不泄露内部错误信息）。
- 结果类事件只在对应 SQLite 写事务 `COMMIT` 之后输出；日志只用于回放与排障，不作为业务数据源。
- P2.T13 核对记录（NFR-06，仅文档）：上述事件名、级别、脱敏规则、错误码与 HTTP 状态映射已与 `logging.mjs`、
  `errors.mjs`、`redaction.mjs`、`config.mjs` 实现逐项核对一致；本次核对未改变任何导出、签名与运行时行为。

## 模块边界与依赖方向

```
                          src/shared/**  （本包：纯契约与原语，零业务 IO）
                                ▲
   ┌──────────┬──────────┬──────┴────┬──────────┬──────────┬──────────┐
 src/data/** src/auth/** src/catalog/** src/search/** src/cart/** src/order/** src/payment/**
 src/review/** src/notice/** src/admin/** src/security/** src/ops/**
   └──────────┴──────────┴───────────┴──────────┴──────────┴──────────┘
                                ▲
                        src/web/**  (server.mjs / 页面 / JSON API / 表单动作)
```

- **禁止循环**：`src/shared/**` 不导入任何业务模块；`src/data/**`（连接、幂等迁移、事务助手、SQL、PII 加密）只依赖 `shared` 与 Node.js 内置模块；领域模块（`auth`/`catalog`/`search`/`cart`/`order`/`payment`/`review`/`notice`/`admin`/`security`）依赖 `data` 与 `shared`；`src/web/**` 经领域/数据模块访问 SQLite。
- **文件范围（并行波次互不重叠）**：`src/data/**`、`src/auth/**`、`src/security/**`、`src/ops/**`、`src/catalog/**`、`src/search/**`、`src/cart/**`、`src/order/**`、`src/payment/**`、`src/review/**`、`src/notice/**`、`src/admin/**`、`src/web/**`（`server.mjs`、页面、API 路由、表单动作）、`test/*.test.mjs`、`test-support/harness.mjs`、根目录 `package.json` / `README.md` / `docs/blocks/*.md`。`src/shared/**` 在 P1.T1 后冻结，如需变更须走后续任务。
- **持久化唯一来源**：所有业务状态存 `DB_PATH` 指向的 SQLite（15 张表，见 `contracts.md §3`），禁止进程内 Map/数组、JSON 文件、localStorage 作为唯一数据源；`sampleProducts()` 等硬编码样例数组不得冒充持久化商品。
- **事务边界**：库存预占、下单、取消、支付回调、退款、补偿入队均在 `src/data/**` 内通过 `BEGIN IMMEDIATE` 写事务完成（`src/data/tx.mjs` 提供 `withWriteTransaction(db, fn)`，遇 `SQLITE_BUSY` 默认最多 6 次尝试），不得用应用层全局锁代替数据库约束。
- **启动与重启**：`npm start` 等价于 `node src/web/server.mjs`（迁移数据库 → 监听 `HOST:PORT`）；`src/ops/start.mjs`（`src/ops/supervisor.mjs`）为守护入口，用当前 Node 可执行文件拉起 `src/web/server.mjs`，把子进程 PID 写入 `<DB_PATH 所在目录>/server.pid`，子进程异常退出后自动重启，收到停止信号后以 0 退出；重启后从 SQLite 恢复会话与全部业务数据（FR-16）。
- **测试真实性**：`test/*.test.mjs` 经 `test-support/harness.mjs` 使用临时 `DB_PATH`（`fs.mkdtempSync(path.join(os.tmpdir(), 'campus-'))`），通过 `child_process.spawn(process.execPath, ['src/web/server.mjs'], { env: { ...process.env, DB_PATH, PORT: '0' | 指定端口, HOST: '127.0.0.1', LOG_LEVEL: 'info' } })` 启动真实服务，使用 `fetch` 与真实 HTTP 请求验证；并发用例用多个独立 SQLite 连接、worker_threads 或并发 HTTP 请求。

## 使用示例

```js
import {
  AppError, ERROR_CODES, validateProductInput, validateImageFiles, parseYuanToCents, quoteRefund,
  assertAction, assertAdmin, PERMISSIONS, createLogger, LOG_EVENTS, toPublicUser, extractSessionToken,
  hashSessionToken, isSessionActive, serializeSessionCookie, loadConfig, parseProductSearchQuery,
} from '../shared/index.mjs';

const config = loadConfig(process.env);              // { dbPath, port, host, paymentWebhookSecret, ... }
const logger = createLogger({ level: config.logLevel, base: { service: 'orders' } });

// 校验商品输入（成色别名自动归一化，价格转整数分）
const input = validateProductInput({ title: '高数教材', description: '九成新', condition: '九成新', price: '25.50', campus: '东校区' });
// → { title, description, condition: 'good', priceCents: 2550, campus, category: '其他', department: '其他', stock: 1, fulfillment: 'campus_pickup' }

// 状态机：非法迁移抛 AppError('ORDER_INVALID_TRANSITION', 409)
const { from, action, to } = assertAction('paid', 'start_delivery');   // paid → pending_delivery

// 权限：学生访问运营接口 → 403 且 details.audit = true（web 层据此写 authz.forbidden 审计）
assertAdmin(sessionUser, PERMISSIONS.ADMIN_CONSOLE);

// 退款试算：已发货订单 100.00 元 → 可退 90.00 元（扣 10% 履约费）
quoteRefund({ orderAmountCents: 10000, shipped: true }).refundableCents; // 9000

// 日志：敏感字段自动脱敏为 [REDACTED]
logger.info(LOG_EVENTS.ORDER_CREATED, { orderNo, totalCents: input.priceCents, studentId: '2023001' });

// 公开用户：响应中只出现脱敏学号/手机号
toPublicUser({ id: 'u1', student_id: '2023001', name: '张三', phone: '13800138000' });
// → { id: 'u1', role: 'student', name: '张三', studentIdMasked: '20***01', phoneMasked: '138****8000', ... }
```

## 需求覆盖矩阵（FR / NFR → 共享契约 → 下游归属 → 验收用例）

| 需求 | 共享契约落点 | 下游实现归属 | 验收 |
| --- | --- | --- | --- |
| FR-01 学号登录/可刷新会话/唯一绑定 | `session.mjs`、`validation.mjs`、`redaction.mjs`、`config.mjs`（`ADMIN_STUDENT_IDS`）、`errors.mjs` | `src/auth/**`、`src/data/**`（users/sessions） | `test/auth.test.mjs`、`test/persistence.test.mjs`、`test/web-pages.test.mjs` |
| FR-02 商品发布、9 图、自动压缩、≤5MB | `validation.mjs`（`validateProductInput`/`validateImageFiles`）、`constants.mjs`（`IMAGE_LIMITS`） | `src/catalog/**`（含图片压缩与落盘）、`src/data/**`（products/product_images） | `test/catalog.test.mjs`、`test/ui-smoke.test.mjs` |
| FR-03 SQLite 索引组合筛选与排序 | `query.mjs`（`parseProductSearchQuery`/`likeContains`）、`constants.mjs`（`SEARCH_SORTS`） | `src/search/**`、`src/data/products.mjs`、`src/data/schema-indexes.mjs`（复合索引 + FTS5 trigram） | `test/search.test.mjs`、`test/search-performance.test.mjs` |
| FR-04 购物车持久化 + 事务原子预占库存 | `validation.mjs`（`validateQuantity`）、`money.mjs`、`errors.mjs`（`ORDER_INSUFFICIENT_STOCK`/`CART_*`）、`contracts.md §5` | `src/cart/**`、`src/data/checkout.mjs`、`src/data/cart.mjs`、`src/data/tx.mjs` | `test/cart-order.test.mjs`、`test/concurrency.test.mjs` |
| FR-05 六态订单状态机与非法迁移 | `order-state.mjs`、`constants.mjs` | `src/order/state-machine.mjs`、`src/data/orders.mjs`、`src/web/order-service.mjs`（`POST /api/orders/:id/actions`） | `test/order-state.test.mjs` |
| FR-06 支付回调签名 + 持久化幂等 | `payment.mjs`、`ids.mjs`、`constants.mjs`（`PAYMENT`）、`errors.mjs` | `src/payment/callback.mjs`、`src/data/payments.mjs`、`src/web/routes/payments.mjs`（payment_callbacks） | `test/payment-idempotent.test.mjs`、`test/persistence.test.mjs` |
| FR-07 退款试算 + 失败补偿队列与告警 | `money.mjs`（`quoteRefund`/`REFUND_POLICY`）、`constants.mjs`（`REFUND_STATUS`/`COMPENSATION_STATUS`）、`logging.mjs`（`ALERT_EVENTS`） | `src/data/refunds.mjs`、`src/payment/refund.mjs`、`src/web/routes/refunds.mjs`、`src/admin/compensations.mjs` | `test/refund-compensation.test.mjs`、`test/money-integer.test.mjs` |
| FR-08 订单内消息隔离 | `permissions.mjs`（`assertOrderParticipant`，默认不放行 admin）、`constants.mjs`（`MESSAGE`） | `src/notice/**`、`src/data/messages.mjs`（order_messages） | `test/order-state.test.mjs`、`test/web-pages.test.mjs` |
| FR-09 双向互评、信用分、每单每人一次 | `validation.mjs`（`validateRating`/`validateComment`）、`constants.mjs`（`REVIEW`/`CREDIT`）、`errors.mjs` | `src/review/**`、`src/data/reviews.mjs`（reviews + UNIQUE） | `test/review-complaint.test.mjs` |
| FR-10 投诉工单与超时自动升级 | `complaint.mjs`、`constants.mjs`（`COMPLAINT`/`COMPLAINT_STATUS`） | `src/review/**`（服务 + 定时扫描）、`src/data/complaints.mjs`、`src/admin/complaints.mjs` | `test/review-complaint.test.mjs` |
| FR-11 商品审核/下架 + 原因与操作人 | `constants.mjs`（`PRODUCT_STATUS`/`AUDIT_ACTIONS`）、`errors.mjs`（`ADMIN_REASON_REQUIRED`/`PRODUCT_INVALID_STATUS`） | `src/catalog/publish.mjs`、`src/admin/moderation.mjs`、`src/data/audit.mjs`（audit_logs 只追加） | `test/admin-audit.test.mjs`、`test/catalog.test.mjs` |
| FR-12 日维度看板与报表导出（SQLite 聚合） | `query.mjs`（`parseDateOnly`）、`time.mjs`、`logging.mjs`、`contracts.md §5` 口径 | `src/admin/dashboard.mjs`、`src/admin/reports.mjs`、`src/web/admin/dashboard.mjs` | `test/admin-audit.test.mjs` |
| FR-13 角色鉴权、学生访问运营 403 + 审计 | `permissions.mjs`（`assertAdmin`/`assertPermission`/`isAdminPath`/`details.audit`）、`redaction.mjs` | `src/security/**`（`guard.mjs`/`permissions.mjs`/`audit.mjs`）、`src/web/context.mjs`、`src/web/routes/*.mjs` | `test/permission-403.test.mjs`、`test/admin-audit.test.mjs` |
| FR-14 审计日志只追加、按订单号检索 | `constants.mjs`（`AUDIT_ACTIONS`/`AUDIT_REQUIRED_FIELDS`）、`contracts.md §7`（触发器） | `src/data/audit.mjs`、`src/data/schema-indexes.mjs`（audit_logs + 触发器）、`src/admin/audit.mjs`、`src/security/audit.mjs` | `test/admin-audit.test.mjs`、`test/permission-403.test.mjs` |
| FR-15 五个浏览器页面、登录表单、`keyword` 搜索 | `http.mjs`、`session.mjs`、`redaction.mjs`、`contracts.md §6` | `src/web/**`（`server.mjs`、`pages/**`、`routes/**`） | `test/ui-smoke.test.mjs`、`test/web-pages.test.mjs` |
| FR-16 启动脚本、健康检查、异常重启恢复 | `config.mjs`、`contracts.md §2/§5`（`/healthz`、`/readyz`） | `src/web/server.mjs`、`src/ops/**`（`supervisor.mjs`/`start.mjs`/`healthcheck.mjs`）、`src/data/connection.mjs` | `test/health-restart.test.mjs`、`test/persistence.test.mjs` |
| NFR-01 万级数据 p95 < 300ms、走索引 | `query.mjs`、`constants.mjs`（`SEARCH_DEFAULTS`） | `src/data/schema-indexes.mjs`、`src/data/search.mjs`、`src/search/**` | `test/search-performance.test.mjs` |
| NFR-02 金额整数分 | `money.mjs`（所有运算拒绝浮点/负数/溢出） | 全部领域模块 + `src/data/**`（`*_cents` 列 CHECK 约束） | `test/money-integer.test.mjs` |
| NFR-03 写事务一致性、无应用层全局锁 | `contracts.md §1/§5`、`errors.mjs`（`DB_BUSY`） | `src/data/tx.mjs`、`src/data/checkout.mjs`、`src/data/payments.mjs`、`src/data/refunds.mjs` | `test/concurrency.test.mjs`、`test/payment-idempotent.test.mjs`、`test/refund-compensation.test.mjs` |
| NFR-04 敏感字段加密存储、响应不原样返回 | `redaction.mjs`（`toPublicUser`/`SENSITIVE_RESPONSE_FIELDS`） | `src/data/crypto.mjs`（AES-256-GCM + HMAC 检索哈希）、`src/security/pii.mjs`、`src/auth/**` | `test/auth.test.mjs`、`test/permission-403.test.mjs`、`test/persistence.test.mjs` |
| NFR-05 200 并发浏览 / 20 并发下单不超卖 | `contracts.md §5` 条件更新 + 事务、`http.mjs`（`readBody` 上限） | `src/data/checkout.mjs`、`src/data/tx.mjs`、`src/web/server.mjs` | `test/concurrency.test.mjs` |
| NFR-06 下单/支付/退款可回放结构化日志 | `logging.mjs`（`createLogger`/`LOG_EVENTS`/`ALERT_EVENTS`）、`redaction.mjs`、`errors.mjs` | `src/web/order-service.mjs`、`src/web/routes/{orders,page-actions,payments,refunds}.mjs`、`src/data/{payments,refunds}.mjs` | `test/payment-idempotent.test.mjs`、`test/refund-compensation.test.mjs`、`test/cart-order.test.mjs`；契约见 `docs/blocks/w1-contract.md` |
| NFR-07 核心状态持久化、幂等迁移、重启恢复 | `constants.mjs`（`TABLES`）、`session.mjs`、`config.mjs`、`contracts.md §3` | `src/data/migrate.mjs`、`src/data/connection.mjs`、全部领域模块 | `test/persistence.test.mjs`、`test/health-restart.test.mjs` |

## 设计约束核对

- **不新建密码体系**：登录仅校验学号+姓名（校园统一身份认证沙箱，`contracts.md §5`），`users` 表无密码列；运营身份由 `ADMIN_STUDENT_IDS` 决定。
- **无伪持久化**：`contracts.md §3` 定义 15 张真实业务表（账号/会话、商品/图片/库存、购物车、订单/明细、支付/回调幂等、退款/补偿、消息、评价、投诉、审计），无单 JSON blob；会话只存哈希且落 SQLite。
- **仅校内自提**：`FULFILLMENT_VALUES = ['campus_pickup']`，其他履约方式在校验层直接抛 `ORDER_FULFILLMENT_UNSUPPORTED`。
- **不引入付费服务/依赖**：共享层零 npm 依赖；支付为本地沙箱 HMAC 回调；图片存储目录可替换为对象存储（DB 只存元数据）。
- **共享层纯度**：`src/shared/**` 不读写数据库、不监听端口、不写文件，可被任意层与测试安全导入。
