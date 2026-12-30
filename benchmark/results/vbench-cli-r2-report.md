# 编排器 V-Bench 验证基准报告（seeded-defect benchmark）

- 生成时间：2026-12-28T04:00:18.170Z
- 被测产物：`送审/04-验收材料/native-cli-thread/_r2-product`（172 个文件）· suite `cli-r2`
- 运行环境：Node v24.21.0 · win32 x64
- 基准：编排器 V-Bench v2 · cli-r2 —— 校园二手交易平台 · 原生 CLI 线程 R2 产物（WF-009 run-e445001c，172 文件 / 43 测试）

## 1 · 验证层与判定口径

| 层 | 说明 |
| --- | --- |
| AC 测试层 | AC 测试层（node --test · 43 用例 · 17 个 test 文件 + 3 个模块内测试） |
| 独立浏览器门禁 | 独立浏览器门禁（真实 Edge/Chromium + 持久化 SQLite 校验） |

- **检出**：对某个种子缺陷，该层判定失败（AC 测试退出码非 0 / 浏览器门禁 `passed=false`）。
- **误报**：对零缺陷产物或良性改动（仅注释、局部变量重命名），任一层判定失败。

## 2 · 汇总指标

| 指标 | 数值 |
| --- | --- |
| 种子缺陷总数 | 17 |
| 任一层检出（并集） | 17 / 17（100%） |
| AC 测试层单独检出 | 17 / 17（100%） |
| 独立浏览器门禁单独检出 | 4 / 17（24%） |
| 两层均检出 | 4 |
| 仅 AC 测试层检出 | 13 |
| **仅独立浏览器门禁检出（测试层漏检）** | **0** |
| 两层均未检出 | 0 |
| 对照组（零缺陷 + 良性改动）通过 | 3 / 3（误报 0） |
| 平均耗时 | 测试层 4s · 浏览器门禁 12s · 单突变体合计(并行) 12s |

### 分层矩阵（端到端缺陷 vs 领域缺陷）

| 缺陷类别 | 数量 | 任一层检出 | 仅测试层 | 仅浏览器门禁 | 均未检出 |
| --- | --- | --- | --- | --- | --- |
| 端到端 / 浏览器可见（web） | 5 | 5 | 1 | 0 | 0 |
| 领域 / 服务层约束（domain） | 12 | 12 | 12 | 0 | 0 |

## 3 · 逐突变体明细

| # | 突变体 | 类别 | 缺陷 | AC 测试层 | 浏览器门禁 | 判定 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `R2-CTRL-clean` | 对照 | 零缺陷 R2 产物（对照组） | 通过（5.1s） | 通过（13.5s） | ✅ 通过 |  |
| 2 | `R2-B01-comment-only` | 良性改动 | 仅新增一行注释（src/shared/seed.mjs） | 通过（5.0s） | 通过（13.6s） | ✅ 通过 |  |
| 3 | `R2-B02-local-rename` | 良性改动 | 局部变量重命名（categoryOptions → categorySelectOptions） | 通过（5.1s） | 通过（13.6s） | ✅ 通过 |  |
| 4 | `R2-M01-login-form-removed` | 登录与会话 | /profile 登录表单缺少学号输入框（学生无法从浏览器登录） | **检出**（2 例失败：AC-01 form login issues cookie） | **检出**（浏览器实测失败：/profile 缺少浏览器登录表单（需要 stud） | ✅ 检出 |  |
| 5 | `R2-M02-seed-products-removed` | 种子数据 | 空库启动不再预置种子商品（首屏/搜索无可加购商品） | **检出**（16 例失败：AC-14 20 independent SQLite co） | **检出**（浏览器实测失败：/products 搜索前没有可加购商品） | ✅ 检出 |  |
| 6 | `R2-M03-checkout-button-removed` | 下单流程 | 购物车缺少「提交订单」按钮（浏览器无法下单） | **检出**（1 例失败：guest cart/checkout redirect t） | 通过（13.8s） | ✅ 检出 |  |
| 7 | `R2-M04-list-add-button-broken` | 加购流程 | 商品列表的「加入购物车」表单提交到失效路由（列表页无法加购） | **检出**（2 例失败：AC-12 empty DB seeds published） | **检出**（浏览器实测失败：/cart 未显示已加购商品，加购流程未生效） | ✅ 检出 |  |
| 8 | `R2-M05-search-keyword-ignored` | 搜索筛选 | 共享搜索构造器忽略 keyword（不过滤，全量返回；测试与浏览器门禁双层可见） | **检出**（10 例失败：admin moderation, off-shelf au） | **检出**（浏览器实测失败：/products 关键词搜索未过滤商品列表） | ✅ 检出 |  |
| 9 | `R2-M06-payment-signature-skip` | 支付安全 | 支付回调跳过 HMAC-SHA256 签名校验（伪造回调可通过） | **检出**（1 例失败：payment callback verifies raw ） | 通过（12.1s） | ✅ 检出 |  |
| 10 | `R2-M07-callback-token-conflict-allowed` | 支付幂等 | 同一 callback_token 携带不同载荷时不再返回 409（冲突被吞掉，返回旧响应） | **检出**（1 例失败：payment callback verifies raw ） | 通过（12.3s） | ✅ 检出 |  |
| 11 | `R2-M08-payment-idempotency-dropped` | 支付幂等 | 支付回调跳过 callback_token 幂等去重（重复回调再次入账/抛状态错） | **检出**（3 例失败：AC-14 concurrent duplicate and） | 通过（12.5s） | ✅ 检出 |  |
| 12 | `R2-M09-money-truncated-fraction` | 金额整数 | 元转分丢弃分位（"12.34" 元被算成 12.30 元） | **检出**（3 例失败：catalog service persists to SQ） | 通过（12.7s） | ✅ 检出 |  |
| 13 | `R2-M10-admin-role-guard-bypassed` | 权限控制 | 角色守卫不再校验角色（学生可访问运营接口） | **检出**（4 例失败：admin moderation, off-shelf au） | 通过（12.2s） | ✅ 检出 |  |
| 14 | `R2-M11-order-access-guard-bypassed` | 资源隔离 | 订单访问守卫对任意已登录用户放行（跨用户可读他人订单） | **检出**（1 例失败：AC-09 cross-user order, messag） | 通过（12.1s） | ✅ 检出 |  |
| 15 | `R2-M12-order-illegal-transition-allowed` | 订单状态机 | 订单状态迁移不再拒绝非法迁移（返回 cancelled 而非 409） | **检出**（1 例失败：order state machine: illegal t） | 通过（13.0s） | ✅ 检出 |  |
| 16 | `R2-M13-audit-log-dropped` | 审计追溯 | appendAuditLog 直接返回 0，不写审计日志（关键操作不可追溯） | **检出**（22 例失败：FR-08 会话列表仅含本人订单、游标单调/钳制、通知按订单） | 通过（12.8s） | ✅ 检出 |  |
| 17 | `R2-M14-complaint-escalation-skipped` | 投诉工单 | 超时投诉工单不再自动升级到运营管理员 | **检出**（2 例失败：messages, bilateral reviews wi） | 通过（12.6s） | ✅ 检出 |  |
| 18 | `R2-M15-revoked-sessions-still-valid` | 登录与会话 | 会话解析忽略 revoked_at（登出后旧访问令牌仍然有效） | **检出**（1 例失败：AC-01 refresh rotates tokens, ） | 通过（12.9s） | ✅ 检出 |  |
| 19 | `R2-M16-image-count-limit-removed` | 商品发布 | 图片数量上限校验被移除（超过上限的图片仍被接受） | **检出**（4 例失败：image constraints are enforced） | 通过（11.8s） | ✅ 检出 |  |
| 20 | `R2-M17-stock-oversell-guard-removed` | 库存一致性 | 下单预占库存失败后不再拒绝（并发超卖） | **检出**（4 例失败：cart + batch checkout reserve ） | 通过（11.8s） | ✅ 检出 |  |

## 复跑方式

```powershell
# 在 orchestrator 仓库根目录
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts
# 只跑某个突变体 / 保留副本人工复核
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench.mts --only M02-seed-products-removed --keep
```

> 说明：本基准评估的是「验证系统能否拦住已知缺陷」，不是「产物功能是否丰富」。
> 种子缺陷是人工挑选的典型偷懒/回归模式（去掉鉴权、跳过签名校验、会话只放内存、搜索忽略关键词…），
> 每个突变体都是对产物源码的最小精确替换，注入失败会显式报错而不是静默跳过。
