# 运营后台与内容治理模块（src/admin/**，P2.T9 / FR-11 / FR-12）

真实实现，零 npm 依赖，仅使用 Node.js 24 内置模块与 `node:sqlite`。

## 模块划分

| 文件 | 职责 |
| --- | --- |
| `moderation.mjs` | FR-11：运营管理员审核待发布商品（approve/reject）、下架违规商品（off_shelf）；校验动作、原因与起始状态；在同一 `BEGIN IMMEDIATE` 写事务内更新 `products` 并追加 `audit_logs`（操作人、角色、原因、requestId、before/after 快照）。`adminListProducts` 按状态筛选 SQLite 商品。 |
| `dashboard.mjs` | FR-12：`getAdminDashboard` 以 SQLite 聚合查询（orders / sessions / complaints）计算日维度成交量、GMV、退款、活跃用户数、投诉解决数与平均处理时长；`exportDashboardCsv` 导出带固定表头的 CSV（CRLF）。金额全程以整数分存储与聚合，`gmvYuan` 仅用于展示。 |
| `audit.mjs` | 审计日志筛选/分页查询（只读 SELECT，`audit_logs` 由数据库触发器保证只追加）与运营操作审计写入辅助。 |
| `index.mjs` | 统一出口：具名导出 + `createAdminModule({ db })` 门面（无进程内状态）。 |

## 使用

```js
import { createAdminModule, moderateProduct, getAdminDashboard, exportDashboardCsv } from './src/admin/index.mjs';

const admin = createAdminModule({ db });
admin.approveProduct({ admin: operator, productId: 12, requestId: 'req-1' });
admin.offShelfProduct({ admin: operator, productId: 12, input: { reason: '违规商品' } });
const dashboard = admin.dashboard({ from: '2026-01-01', to: '2026-01-07' });
const { csv } = admin.exportCsv({ from: '2026-01-01', to: '2026-01-07' });
```

## 约束落实

- 状态变更只经 `moderateProduct` 进入写事务，不直接改写 `products.status`。
- 驳回/下架缺少原因返回 `VALIDATION_ERROR`（400）；状态不允许返回 `PRODUCT_INVALID_STATUS`（409）；商品不存在返回 `PRODUCT_NOT_FOUND`（404）；非管理员调用返回 `FORBIDDEN`（403）。
- 看板与 CSV 全部来自 SQLite 聚合查询，无硬编码样例数据。
