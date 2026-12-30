# 站内消息与通知模块（`src/notice/`）— FR-08

本目录实现订单内站内消息会商与站内通知流的领域逻辑：买卖双方可在订单内收发消息，
**消息按订单隔离且不得跨订单可见**；任何读取都先校验调用方是该订单的买家或卖家
（`admin` 与无关用户一律 `403`，由 HTTP 层写唯一一条 `authz.forbidden` 审计）。
数据真实落盘到 `node:sqlite` 管理的 `order_messages` 表（`DB_PATH`），不使用任何进程内
Map/数组保存业务状态，也不新建独立密码体系（身份来自校园统一认证会话）。

## 文件

| 文件 | 职责 |
| --- | --- |
| `policy.mjs` | 纯策略：参与者判定（`assertOrderAccess` / `participantRoleFor`）、消息体校验（1–1000 字）、未读口径、订单待办文案、通知摘要 |
| `service.mjs` | 领域服务：发送/读取订单消息、会话视图、未读数、通知流聚合（全部经 `src/data` 访问 SQLite） |
| `routes.mjs` | HTTP 路由定义（与 `src/web/router.mjs` 的 `{ method, path, handler }` 契约一致） |
| `index.mjs` | 统一出口：领域函数、策略函数、`routes` 与聚合对象 `notice` |

## HTTP 接口（`routes.mjs`）

| 方法与路径 | 鉴权 | 成功响应 | 失败 |
| --- | --- | --- | --- |
| `GET /api/orders/:id/messages` | 登录 + 订单买家/卖家 | `200 { messages }` | 未登录 `401`；订单不存在 `404 ORDER_NOT_FOUND`；非参与者（含 admin）`403 FORBIDDEN`（`details.permission='order:participant'`、`details.audit=true`） |
| `POST /api/orders/:id/messages` `{ body }` | 登录 + 订单买家/卖家 | `201 { message }` | `400 MESSAGE_EMPTY` / `400 MESSAGE_TOO_LONG`；`403`；`404` |
| `GET /api/notifications?limit=` | 登录 | `200 { items, total, unreadMessages, messageThreads, limit }` | 未登录 `401` |

消息对象：`{ id, orderId, senderId, senderRole: 'buyer'|'seller', body, createdAt }`。
`limit` 默认 20、最大 100，非法值回退默认值。

## 行为契约

- **订单隔离**：`listOrderMessages` / `sendOrderMessage` 先按订单 id 或订单号查订单（不存在 `404`），
  再用 `orderParticipantRole` 判定调用方是买家还是卖家；失败抛 `FORBIDDEN`，`details` 带
  `permission/orderId/audit`，不泄漏任何消息内容。查询语句固定 `WHERE order_id = ? ORDER BY created_at ASC, rowid ASC`。
- **鉴权先于校验**：`routes.mjs` 的 POST 与领域服务 `sendOrderMessage` 均按「登录 → 订单存在 → 参与者身份 →
  消息体校验」顺序执行；越权调用方即使提交空消息体或畸形 JSON 也先得到 `403` 并写入恰好 1 条审计，
  不会因 `400` 绕过审计。
- **发送事务**：`sendOrderMessage` 校验消息体后调用 `src/data/messages.mjs` 的 `createMessage`，
  后者在 `BEGIN IMMEDIATE` 写事务内再次校验订单与发送者角色、写入 `order_messages`（`sender_role`
  由订单参与者关系推导，不信任客户端）；`body` 保持原文，仅要求去空白后非空且总长 ≤ 1000。
- **未读口径**（纯推导，无需额外已读表，重启后一致）：取该订单消息中最后一条「自己发送」的消息，
  其后的对端消息数即未读；从未发言则全部消息计为未读。最新一条是自己发出时不产生消息提醒。
- **通知流**：`getNotificationFeed` 合并两类只属于调用方订单的提醒，按 `createdAt` 倒序后截取 `limit`：
  - `type='message'`：最新一条为对端消息的订单会话，含 `unreadCount`、`messageCount`、`latestMessageId` 与截断摘要（≤ 80 字）；
  - `type='order'`：按角色与状态生成的待办提醒——买家 `pending_payment`（待支付）、`pending_delivery`（待自提确认）、
    `after_sale`（售后处理中）；卖家 `paid`（待备货）、`pending_delivery`（等待买家自提）、`after_sale`（买家发起售后）。
- **隐私**：结构化日志只记录 `orderId/orderNo/messageId/senderId/senderRole`，不写消息正文；通知摘要只返回给订单参与者本人。

## 用法

```js
import { loadConfig } from '../shared/index.mjs';
import { openDatabase } from '../data/connection.mjs';
import {
  sendOrderMessage, listOrderMessages, getOrderConversation, getNotificationFeed, noticeRoutes,
} from './index.mjs';

const db = openDatabase(loadConfig(process.env)); // 尊重 DB_PATH，启动时幂等迁移
const messages = listOrderMessages(db, { orderId: order.id, userId: buyer.id });
const sent = sendOrderMessage(db, { orderId: order.id, senderId: seller.id, body: '周六上午东门自提可以吗' });
const conversation = getOrderConversation(db, { orderId: order.id, userId: buyer.id });
const feed = getNotificationFeed(db, { userId: buyer.id, limit: 20 });
```

`noticeRoutes` 可交给 `compileRoutes` 后与 `createRequestHandler` 组合使用，路由处理函数只依赖
`ctx.db / ctx.user / ctx.params / ctx.query / ctx.body / ctx.logger / ctx.orderNo` 等标准请求上下文。
当前运行中的 `src/web/routes/orders.mjs` 已直接提供等价的 `/api/orders/:id/messages` 端点（走同一
`src/data/messages.mjs` 事务与校验），页面表单 `POST /orders/:id/messages` 由
`src/web/routes/page-actions.mjs` 处理；本模块可独立挂载或作为后续通知入口（`/api/notifications`）的领域层。

## 约束对照

- 不使用进程内 Map/数组/全局锁作为数据源：消息与未读均来自 SQLite 行，写事务由 `node:sqlite` 的
  `BEGIN IMMEDIATE` 提供并发一致性。
- 不涉及金额计算；不引入任何 npm 依赖；全部为真实实现，无 stub/mock。
- 单文件均在 300 行以内。

## 验证

```bash
node --test test/order-state.test.mjs test/web-pages.test.mjs   # 消息 403+审计、页面消息收发与订单隔离
```
