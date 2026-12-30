# P2.T7 站内消息与通知模块（FR-08）

订单内买卖双方会商消息 + 站内通知。全部状态持久化到 `DB_PATH` 指向的 SQLite 文件，
零 npm 依赖，仅使用 Node.js 24 内置模块与 `src/shared` 既有契约；不改动共享迁移
（001–003）、`schema_migrations` 或既有数据模型。

## 文件

| 文件 | 职责 |
|---|---|
| `constants.mjs` | 通知类型、限额、模块自有表/索引名 |
| `schema.mjs` | `ensureNoticeSchema(db)` 幂等 DDL（`notice_order_reads`、`notice_notifications`） |
| `access.mjs` | 订单参与方校验（仅 buyer/seller，管理员不可见消息）；越权 403 前写 `permission.denied` 审计 |
| `message-repository.mjs` | `messages` 与已读游标的参数化 SQL（恒带 `order_id = ?`） |
| `notification-repository.mjs` | 通知 SQL；带 `messageId` 的插入 `ON CONFLICT DO NOTHING` 幂等 |
| `serializers.mjs` | `publicNotification` / `publicConversation`（不输出敏感列） |
| `helpers.mjs` | 分页/游标/消息体校验助手 |
| `notice-service.mjs` | 领域服务：`listOrderMessages`、`postOrderMessage`、`markOrderMessagesRead`、`listUserConversations` |
| `notification-service.mjs` | 领域服务：`listUserNotifications`、`markNotificationRead`、`markAllNotificationsRead`、`notifyUser`、`getNoticeSummary` |
| `routes.mjs` | `registerNoticeRoutes(router, ctx)`：JSON API 路由注册器 |
| `index.mjs` | 统一导出 + `createNoticeService(db)` |
| `notice*.test.mjs` | 3 个 `node --test` 用例文件（真实 HTTP + 真实 SQLite 文件 + 重启/并发/约束） |

## 接入现有 Web 服务（一行）

`src/web/server.mjs` 的 `createApp` 中，在 `registerInteractionRoutes(router, ctx);` 之后加入：

```js
import registerNoticeRoutes from '../notice/routes.mjs';
// ...
registerNoticeRoutes(router, ctx);
```

`registerNoticeRoutes` 会先幂等执行 `ensureNoticeSchema(ctx.db)`。后注册的
`GET/POST /api/orders/:idOrOrderNo/messages` 按路由表 LIFO 覆盖既有实现，响应仍含
`data.items` / `data.message`，与既有测试和调用方兼容。

## HTTP API（均需登录；未登录 401 `AUTH_REQUIRED`）

| 方法与路径 | 说明 |
|---|---|
| `GET /api/orders/:idOrOrderNo/messages?afterId=&limit=` | 订单消息列表（仅买卖双方）；返回 `items/role/unreadCount/lastReadMessageId/lastMessageId/total` |
| `POST /api/orders/:idOrOrderNo/messages` `{ body }` | 发送消息（1..1000 字符）；同一写事务内写消息、推进发送方游标、给对方生成通知；201 |
| `POST /api/orders/:idOrOrderNo/messages/read` `{ lastReadMessageId? }` | 推进已读游标（只增不减、钳制到最新消息） |
| `GET /api/notice/conversations` | 我参与的订单会话摘要（最后一条消息、未读数、对方昵称） |
| `GET /api/notice/summary` | 未读汇总 `{ unreadNotifications, unreadMessages, unreadConversations }` |
| `GET /api/notifications?unread=1&limit=&beforeId=` | 本人通知列表 |
| `POST /api/notifications/:id/read` | 标记单条已读（幂等）；他人通知 403 + 审计；不存在 404 |
| `POST /api/notifications/read-all` `{ orderId? }` | 全部或按（本人参与的）订单批量已读 |

错误码沿用 `src/shared/errors.mjs`：`AUTH_REQUIRED`(401)、`MESSAGE_FORBIDDEN`(403)、
`FORBIDDEN`(403，通知越权)、`MESSAGE_EMPTY`(400)、`VALIDATION_ERROR`(400)、
`ORDER_NOT_FOUND`/`NOT_FOUND`(404)。

## 不变式

- **订单隔离**：消息读取/发送/已读/会话摘要全部以订单参与方（buyer/seller）为前提；
  非参与方（含 admin）一律 403 `MESSAGE_FORBIDDEN`（`details.requiredRoles=['buyer','seller']`）。
  查询恒为 `WHERE order_id = ?`（命中 `idx_messages_order`），不存在跨订单查询路径。
- **越权审计（403 → 恰好一条 `permission.denied`）**：
  - 经 HTTP 路由调用：路由向服务传 `auditDenied: false`，由 `src/web/server.mjs` 的统一错误处理
    为 403 写一条 endpoint 级审计（`object_type='endpoint'`、`object_id='METHOD path'`，
    并按 `details.requiredRoles` 记录），满足既有 `permission-403` 契约且不重复。
  - 服务层直接调用（默认 `auditDenied=true`）：在抛 403 前写一条领域级审计
    （`object_type='order_message'` 含 `order_no` + `requiredRoles`，或
    `object_type='notification'`）；审计在写事务之外写入，不会随 403 回滚。
- **写事务**：`postOrderMessage` 在 `BEGIN IMMEDIATE` 内完成 `messages` 插入、
  `notice_order_reads` upsert、`notice_notifications` 插入；任一步失败整体回滚
  （测试用触发器在通知插入处注入失败验证消息/通知/游标计数不变）。
- **幂等**：部分唯一索引 `uq_notice_notifications_message_user(message_id, user_id)
  WHERE message_id IS NOT NULL` + `ON CONFLICT DO NOTHING` 回读，重试/并发不重复通知。
- **无进程内状态**：模块不持有任何业务缓存或全局锁，只依赖 SQLite 文件与约束。

## 测试

```bash
node --test src/notice/notice.test.mjs src/notice/notice-flow.test.mjs src/notice/notice-persistence.test.mjs
```

也可直接运行仓库默认 `node --test --test-force-exit --test-timeout=30000`（Node 默认
发现 `**/*.test.mjs`，这三个文件会被自动执行）。每个用例使用 `fs.mkdtempSync` 生成的
临时 `DB_PATH`，启动真实 `http.createServer(createApp(...).handler)` 并通过 `fetch`
发起真实请求，直连 `DatabaseSync` 校验落库、约束与 `integrity_check`。
