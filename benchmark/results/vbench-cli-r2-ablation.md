# 编排器 V-Bench 消融报告（Ablation）

- 生成时间：2026-12-28T04:08:43.690Z · suite `cli-r2` · 产物 `送审/04-验收材料/native-cli-thread/_r2-product` · jobs=3
- 三组配置在同一批突变体上分别评测：**仅 AC 测试层** / **仅独立浏览器门禁** / **两层组合**；对照组 = 零缺陷 + 2 个良性改动（仅注释、局部变量重命名）。

## 汇总

| 配置 | 缺陷检出 | 检出率 | 漏检 | 对照误报 |
| --- | --- | --- | --- | --- |
| 仅 AC 测试层 | 17 / 17 | 100% | 0 | 0 |
| 仅独立浏览器门禁 | 4 / 17 | 24% | 13（R2-M03-checkout-button-removed, R2-M06-payment-signature-skip, R2-M07-callback-token-conflict-allowed, R2-M08-payment-idempotency-dropped, R2-M09-money-truncated-fraction, R2-M10-admin-role-guard-bypassed, R2-M11-order-access-guard-bypassed, R2-M12-order-illegal-transition-allowed, R2-M13-audit-log-dropped, R2-M14-complaint-escalation-skipped, R2-M15-revoked-sessions-still-valid, R2-M16-image-count-limit-removed, R2-M17-stock-oversell-guard-removed） | 0 |
| 两层组合（AC 测试 + 独立浏览器门禁） | 17 / 17 | 100% | 0 | 0 |

## 逐突变体检出矩阵

| 突变体 | 类别 | 仅 AC 测试层 | 仅浏览器门禁 | 两层组合 |
| --- | --- | --- | --- | --- |
| `R2-CTRL-clean` | 对照 | ✅ 通过 | ✅ 通过 | ✅ 通过 |
| `R2-B01-comment-only` | 良性改动 | ✅ 通过 | ✅ 通过 | ✅ 通过 |
| `R2-B02-local-rename` | 良性改动 | ✅ 通过 | ✅ 通过 | ✅ 通过 |
| `R2-M01-login-form-removed` | 登录与会话 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `R2-M02-seed-products-removed` | 种子数据 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `R2-M03-checkout-button-removed` | 下单流程 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M04-list-add-button-broken` | 加购流程 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `R2-M05-search-keyword-ignored` | 搜索筛选 | ✅ 检出 | ✅ 检出 | ✅ 检出 |
| `R2-M06-payment-signature-skip` | 支付安全 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M07-callback-token-conflict-allowed` | 支付幂等 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M08-payment-idempotency-dropped` | 支付幂等 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M09-money-truncated-fraction` | 金额整数 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M10-admin-role-guard-bypassed` | 权限控制 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M11-order-access-guard-bypassed` | 资源隔离 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M12-order-illegal-transition-allowed` | 订单状态机 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M13-audit-log-dropped` | 审计追溯 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M14-complaint-escalation-skipped` | 投诉工单 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M15-revoked-sessions-still-valid` | 登录与会话 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M16-image-count-limit-removed` | 商品发布 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |
| `R2-M17-stock-oversell-guard-removed` | 库存一致性 | ✅ 检出 | ❌ 漏检 | ✅ 检出 |

> 读数：单层各有盲区（AC 测试层对浏览器可见坏路径盲、门禁对领域约束盲）；两层组合取并集，得到主报告的 100% 检出且误报 0。
