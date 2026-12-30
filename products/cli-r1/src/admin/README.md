# 运营后台与内容治理模块（FR-11 / FR-12）

本目录是运营后台的领域门面，所有状态变更均委托 `src/data/**` 中的领域服务在 SQLite
写事务内完成，不在本层直接改写商品、订单或投诉状态字段；统计报表全部由 SQLite 聚合查询实时计算。

| 文件 | 职责 |
| --- | --- |
| `moderation.mjs` | 商品审核/驳回/下架入参校验（原因必填、管理员角色校验），调用 `reviewProduct` 写入状态与审计 |
| `audit.mjs` | 只追加审计日志的检索/计数与运营动作追加（`report.exported` 等；缺少 `action`/`objectType` 时 400） |
| `dashboard.mjs` | 日维度看板：成交量、活跃用户数、GMV（整数分）、投诉处理量/平均时长；CSV 渲染；严格按时间戳前 10 位 UTC 日期分日 |
| `reports.mjs` | 日维度 CSV 报表导出：管理员校验，看板聚合与 `report.exported` 审计在同一 SQLite 写事务内提交 |
| `complaints.mjs` | 投诉队列查看与处理（委托 `src/data/complaints.mjs`；传入 `actor` 时二次校验管理员角色） |
| `compensations.mjs` | 退款补偿队列查看与重试（委托 `src/data/refunds.mjs`；传入 `actor` 时二次校验管理员角色） |
| `index.mjs` | 统一出口 |

## 统计口径（UTC 自然日）

- `orderCount` / `gmvCents`：按 `paid_at` 分日，状态属于 `paid / pending_delivery / completed / after_sale`；
  `gmvCents` 为整数分求和，`gmvYuan` 仅在 CSV 中格式化为两位小数展示。
- `activeUsers`：当日创建的订单中出现的去重买家/卖家数（`UNION` 去重）。
- `resolvedComplaints` / `avgComplaintHandlingMs`：按 `resolved_at` 分日统计已处理投诉数与平均处理时长（毫秒，四舍五入，无工单为 `null`）。

## 鉴权

HTTP 层 `/api/admin/*` 与 `/admin` 由 `src/security/permissions.mjs` 统一守卫（越权 403 + 追加
`authz.forbidden` 审计）；本目录的导出函数再做管理员角色二次校验，防止绕过路由直接调用。

## 验证

```bash
node --test test/admin-audit.test.mjs
```
