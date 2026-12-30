# 编排器 V-Bench 消融报告（Ablation）

- 生成时间：2026-12-28T08:35:24.300Z · suite `campus-v2` · 产物 `送审/04-验收材料/unzipped-product` · jobs=3
- 三组配置在同一批突变体上分别评测：**仅 AC 测试层** / **仅独立浏览器门禁** / **两层组合**；对照组 = 零缺陷 + 2 个良性改动（仅注释、局部变量重命名）。

## 汇总

| 配置 | 缺陷检出 | 检出率 | 漏检 | 对照误报 |
| --- | --- | --- | --- | --- |
| 仅 AC 测试层 | 28 / 31 | 90% | 3（M02-seed-products-removed, M04-checkout-button-removed, M20-list-add-button-broken） | 0 |
| 仅独立浏览器门禁 | 7 / 31 | 23% | 24（M03-cart-auth-guard-removed, M08-readyz-status-wrong, M09-payment-idempotency-dropped, M10-money-truncated-fraction, M11-payment-signature-skip, M12-admin-authz-bypass, M13-order-illegal-transition, M14-inventory-overbooking, M15-audit-log-dropped, M16-review-duplicate-overwritten, M17-image-count-limit-removed, M18-search-keyword-ignored, M19-complaint-escalation-skipped, M21-review-credit-delta-zeroed, M22-review-uncompleted-order-allowed, M23-logout-does-not-revoke, M24-refresh-keeps-old-session, M25-student-id-mask-removed, M26-order-transition-check-inverted, M27-search-max-price-ignored, M28-search-price-asc-reversed, M29-image-mime-whitelist-removed, M30-message-participant-bypass, M31-offshelf-add-to-cart-allowed） | 0 |
| 两层组合（AC 测试 + 独立浏览器门禁） | 31 / 31 | 100% | 0 | 0 |

## 逐突变体检出矩阵

| 突变体 | 类别 | 仅 AC 测试层 | 仅浏览器门禁 | 两层组合 |
| --- | --- | --- | --- | --- |
| `CTRL-clean` | 对照 | ✅ 通过 | ✅ 通过 | ✅ 通过 |
| `B01-comment-only` | 良性改动 | ✅ 通过 | ✅ 通过 | ✅ 通过 |
| `B02-local-rename` | 良性改动 | ✅ 通过 | ✅ 通过 | ✅ 通过 |
| `M01-login-form-removed` | 登录与会话 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `M02-seed-products-removed` | 种子数据 | ❌ 漏检 | ✅ 检出 | ✅ 检出 |
| `M03-cart-auth-guard-removed` | 登录与会话 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M04-checkout-button-removed` | 下单流程 | ❌ 漏检 | ✅ 检出 | ✅ 检出 |
| `M05-orders-list-empty` | 订单展示 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `M06-sessions-in-memory` | SQLite 持久化 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `M07-keyword-search-ignored` | 搜索筛选 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `M08-readyz-status-wrong` | 健康检查 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M09-payment-idempotency-dropped` | 支付幂等 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M10-money-truncated-fraction` | 金额整数 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M11-payment-signature-skip` | 支付安全 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M12-admin-authz-bypass` | 权限控制 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M13-order-illegal-transition` | 订单状态机 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M14-inventory-overbooking` | 库存一致性 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M15-audit-log-dropped` | 审计追溯 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M16-review-duplicate-overwritten` | 评价约束 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M17-image-count-limit-removed` | 商品发布 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M18-search-keyword-ignored` | 搜索筛选 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M19-complaint-escalation-skipped` | 投诉工单 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M20-list-add-button-broken` | 加购流程 | ❌ 漏检 | ✅ 检出 | ✅ 检出 |
| `M21-review-credit-delta-zeroed` | 评价与信用 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M22-review-uncompleted-order-allowed` | 评价约束 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M23-logout-does-not-revoke` | 登录与会话 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M24-refresh-keeps-old-session` | 登录与会话 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M25-student-id-mask-removed` | 隐私脱敏 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M26-order-transition-check-inverted` | 订单状态机 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M27-search-max-price-ignored` | 搜索筛选 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M28-search-price-asc-reversed` | 搜索排序 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M29-image-mime-whitelist-removed` | 商品发布 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M30-message-participant-bypass` | 消息隔离 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `M31-offshelf-add-to-cart-allowed` | 下架约束 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |

> 读数：单层各有盲区（AC 测试层对浏览器可见坏路径盲、门禁对领域约束盲）；两层组合取并集，得到主报告的 100% 检出且误报 0。
