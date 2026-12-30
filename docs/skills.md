# 技能库（skills）：204 条工程技能

> 技能库回答「团队沉淀了哪些可复用的工程经验」：内置 4 条技能保存在 SQLite `skills` 表，
> 仓库根 `skills/<slug>/SKILL.md` 的 200 张技能卡在启动时由 `src/engines/skill-library.ts` 解析并**幂等**写入同一张表。

## 1 · 概览

| 项 | 数值 |
| --- | --- |
| 技能总数 | **204** = 内置 4 + 技能卡 200 |
| 技能卡分布 | 规划 pm_plan 40 · 治理 governance 40 · 测试 qa 40 · 后端 backend 40 · 前端 frontend 40 |
| 存储 | `skills` 表（slug 唯一；冲突时更新标题/分类/正文，使用次数与稳定时长取较大值，保留原 id） |
| 启动加载 | `runtime.ts` 调用 `seedSkillLibrary(store)`；技能目录缺失或个别卡片非法不影响启动，非法项记入 issues |
| 目录解析 | 显式参数 → `BPQ_SKILLS_DIR` → `<cwd>/skills` → `<cwd>/../skills` → 仓库根 `skills/` |

## 2 · 技能卡规范（`skills/<slug>/SKILL.md`）

```markdown
---
title: 空状态与首屏引导
category: frontend
stabilityHours: 36
timesUsed: 3
---

列表为空时说明原因并给出下一步动作（发布、筛选重置、去逛逛）。区分「真的没有数据」与「筛选无结果」两种空状态文案。
```

| 字段 | 约束 |
| --- | --- |
| 目录名 / slug | `^[a-z0-9][a-z0-9-]{2,47}$`，与 frontmatter `slug`（如填写）及目录名一致 |
| `title` | 2–120 字符，全库标题唯一 |
| `category` | `pm_plan` / `backend` / `frontend` / `qa` / `governance` |
| `stabilityHours` | 1–720，缺省 48 |
| `timesUsed` | 0–1,000,000 的整数，缺省 0；写入时与已有值取最大 |
| 正文 | 20–4000 字符，写入 `skills.content` |

## 3 · 技能卡目录（200 张）

| slug | 标题 | 分类 | 稳定时长 | 初始使用次数 |
| --- | --- | --- | --- | --- |
| `acceptance-criteria-executable` | 验收标准可执行化 | 规划 pm_plan | 72h | 4 |
| `acceptance-workshop-plan` | 验收工作坊计划 | 规划 pm_plan | 48h | 2 |
| `access-review-cadence` | 权限复审节奏 | 治理 governance | 72h | 2 |
| `accessibility-automation` | 可访问性自动检查 | 测试 qa | 48h | 2 |
| `api-deprecation-policy` | API 弃用策略 | 治理 governance | 72h | 2 |
| `api-versioning-strategy` | API 版本策略 | 后端 backend | 72h | 2 |
| `architecture-decision-record` | 架构决策记录 | 治理 governance | 72h | 2 |
| `aria-live-updates` | 动态区域播报 | 前端 frontend | 48h | 2 |
| `arrange-act-assert` | 三段式用例结构 | 测试 qa | 48h | 3 |
| `artifact-retention` | 产物保留策略 | 治理 governance | 48h | 2 |
| `assumption-log` | 假设与待确认清单 | 规划 pm_plan | 48h | 2 |
| `audit-evidence-index` | 证据索引 | 治理 governance | 48h | 2 |
| `audit-log-immutable` | 审计日志只追加 | 后端 backend | 72h | 2 |
| `audit-trail-completeness` | 审计记录完整性 | 治理 governance | 48h | 2 |
| `auth-session-revocation` | 会话与撤销语义 | 后端 backend | 72h | 2 |
| `autofocus-discipline` | 自动聚焦克制 | 前端 frontend | 36h | 1 |
| `background-job-idempotency` | 后台任务幂等 | 后端 backend | 48h | 2 |
| `backlog-grooming` | 待办列表梳理 | 规划 pm_plan | 36h | 2 |
| `backup-policy` | 备份策略 | 治理 governance | 72h | 2 |
| `boundary-value-analysis` | 边界值分析 | 测试 qa | 48h | 2 |
| `branch-protection-policy` | 分支保护策略 | 治理 governance | 72h | 2 |
| `browser-gate-flakiness-audit` | 浏览器门禁稳定性审查 | 测试 qa | 72h | 2 |
| `browser-gate-journey` | 浏览器门禁主旅程 | 测试 qa | 72h | 4 |
| `budget-and-cost-cap` | 预算与成本上限 | 规划 pm_plan | 36h | 2 |
| `bulk-operation-batching` | 批量操作分批 | 后端 backend | 48h | 2 |
| `cache-invalidation` | 缓存失效策略 | 后端 backend | 48h | 2 |
| `change-request-triage` | 变更请求分诊 | 规划 pm_plan | 36h | 2 |
| `changelog-maintenance` | 变更日志维护 | 治理 governance | 48h | 2 |
| `circuit-breaker` | 熔断保护 | 后端 backend | 72h | 2 |
| `code-ownership-map` | 代码归属地图 | 治理 governance | 72h | 2 |
| `color-contrast-check` | 色彩对比度检查 | 前端 frontend | 48h | 2 |
| `commit-message-convention` | 提交信息规范 | 治理 governance | 48h | 3 |
| `compatibility-matrix` | 兼容性矩阵 | 规划 pm_plan | 72h | 2 |
| `component-state-colocation` | 组件状态就近管理 | 前端 frontend | 48h | 2 |
| `concurrency-test` | 并发测试 | 测试 qa | 72h | 2 |
| `constraint-inventory` | 约束清单盘点 | 规划 pm_plan | 48h | 2 |
| `contract-negotiation-notes` | 接口契约协商记录 | 规划 pm_plan | 48h | 2 |
| `contract-test-for-api` | 接口契约测试 | 测试 qa | 72h | 3 |
| `cost-tracking` | 成本跟踪 | 治理 governance | 48h | 2 |
| `coverage-target-review` | 覆盖率目标评审 | 测试 qa | 48h | 2 |
| `cross-team-interface-agreement` | 跨团队接口约定 | 治理 governance | 72h | 2 |
| `data-classification` | 数据分级分类 | 治理 governance | 72h | 2 |
| `data-integrity-checks` | 数据完整性检查 | 测试 qa | 48h | 2 |
| `data-retention-policy` | 数据保留与删除策略 | 规划 pm_plan | 72h | 2 |
| `database-backup-drill` | 备份演练 | 后端 backend | 72h | 2 |
| `date-relative-display` | 相对时间显示 | 前端 frontend | 36h | 1 |
| `db-migration-reversibility` | 迁移可回滚 | 后端 backend | 72h | 3 |
| `defect-reproduction-minimization` | 缺陷最小化复现 | 测试 qa | 72h | 2 |
| `defect-triage-severity` | 缺陷分级与派单 | 测试 qa | 48h | 3 |
| `definition-of-done` | 完成定义 | 治理 governance | 72h | 3 |
| `definition-of-ready` | 就绪定义 | 规划 pm_plan | 72h | 3 |
| `dependency-graph-sketch` | 需求依赖草图 | 规划 pm_plan | 48h | 2 |
| `dependency-license-review` | 依赖与许可证审查 | 治理 governance | 48h | 2 |
| `dependency-timeout` | 外部依赖超时 | 后端 backend | 48h | 3 |
| `dependency-update-cadence` | 依赖更新节奏 | 治理 governance | 48h | 2 |
| `destructive-confirmation` | 破坏性操作确认 | 前端 frontend | 48h | 2 |
| `disabled-state-explanation` | 禁用原因提示 | 前端 frontend | 36h | 1 |
| `documentation-evidence-chain` | 文档与证据链一致性 | 治理 governance | 48h | 2 |
| `documentation-plan` | 文档计划 | 规划 pm_plan | 48h | 2 |
| `documentation-review` | 文档评审 | 治理 governance | 48h | 2 |
| `empty-cart-guidance` | 空购物车引导 | 前端 frontend | 36h | 2 |
| `empty-database-bootstrap` | 空库启动测试 | 测试 qa | 48h | 2 |
| `empty-state-design` | 空状态与首屏引导 | 前端 frontend | 36h | 3 |
| `environment-inventory` | 环境清单 | 治理 governance | 48h | 2 |
| `equivalence-partitioning` | 等价类划分 | 测试 qa | 36h | 2 |
| `error-boundary` | 错误边界兜底 | 前端 frontend | 48h | 2 |
| `error-message-assertion` | 错误文案断言 | 测试 qa | 48h | 2 |
| `error-response-schema` | 统一错误响应结构 | 后端 backend | 48h | 3 |
| `error-taxonomy-and-status` | 错误分类与 HTTP 状态码 | 后端 backend | 36h | 2 |
| `estimation-calibration` | 估算校准 | 规划 pm_plan | 72h | 2 |
| `exploratory-testing-timebox` | 探索式测试时限 | 测试 qa | 36h | 1 |
| `failure-mode-catalog` | 失败模式目录 | 规划 pm_plan | 72h | 2 |
| `feature-flag-lifecycle` | 特性开关生命周期 | 治理 governance | 48h | 2 |
| `feedback-loop-plan` | 反馈回路设计 | 规划 pm_plan | 48h | 2 |
| `file-preview-before-upload` | 上传前预览 | 前端 frontend | 48h | 2 |
| `file-upload-validation` | 上传校验 | 后端 backend | 48h | 2 |
| `final-submission-checklist` | 最终提交清单 | 治理 governance | 72h | 2 |
| `flaky-test-quarantine` | 不稳定测试隔离 | 测试 qa | 36h | 2 |
| `focus-visible-styling` | 焦点可见样式 | 前端 frontend | 48h | 2 |
| `font-loading-fallback` | 字体加载回退 | 前端 frontend | 36h | 1 |
| `form-autosave-draft` | 表单草稿自动保存 | 前端 frontend | 48h | 1 |
| `form-field-affordance` | 表单字段可辨识 | 前端 frontend | 48h | 2 |
| `form-validation-accessibility` | 表单校验与可访问性 | 前端 frontend | 48h | 3 |
| `frontend-state-boundaries` | 前端状态分层 | 前端 frontend | 48h | 2 |
| `gateway-timeout-test` | 网关超时测试 | 测试 qa | 48h | 1 |
| `glossary-alignment` | 术语表对齐 | 规划 pm_plan | 72h | 3 |
| `graceful-shutdown` | 优雅停机 | 后端 backend | 72h | 2 |
| `handoff-checklist` | 交接检查清单 | 规划 pm_plan | 72h | 3 |
| `health-and-readiness` | 健康与就绪探针 | 后端 backend | 72h | 2 |
| `idempotency-key-store` | 幂等键存储 | 后端 backend | 48h | 2 |
| `idempotency-test` | 幂等性测试 | 测试 qa | 72h | 2 |
| `idempotent-write-endpoints` | 幂等写接口设计 | 后端 backend | 72h | 4 |
| `image-alt-policy` | 图片替代文本 | 前端 frontend | 36h | 2 |
| `incident-response-runbook` | 故障响应手册 | 治理 governance | 72h | 2 |
| `index-review-checklist` | 索引评审清单 | 后端 backend | 48h | 2 |
| `input-size-limits` | 输入大小上限 | 后端 backend | 48h | 2 |
| `input-validation-at-edge` | 边界输入校验 | 后端 backend | 48h | 3 |
| `issue-triage-sla` | 问题分诊时限 | 治理 governance | 48h | 2 |
| `iteration-retrospective` | 迭代回顾模板 | 规划 pm_plan | 48h | 3 |
| `keyboard-shortcut-map` | 快捷键说明 | 前端 frontend | 36h | 1 |
| `license-header-standard` | 许可证头规范 | 治理 governance | 48h | 1 |
| `loading-skeleton` | 加载骨架屏 | 前端 frontend | 36h | 3 |
| `long-text-clamp` | 长文本截断 | 前端 frontend | 36h | 1 |
| `milestone-checkpoints` | 里程碑检查点 | 规划 pm_plan | 48h | 2 |
| `modal-focus-trap` | 模态框焦点管理 | 前端 frontend | 48h | 3 |
| `module-boundary-decomposition` | 模块边界与文件范围切分 | 规划 pm_plan | 48h | 3 |
| `money-integer-units` | 金额整数存储 | 后端 backend | 72h | 3 |
| `mutation-operator-list` | 突变算子清单 | 测试 qa | 48h | 2 |
| `mutation-thinking-checklist` | 突变思维检查清单 | 测试 qa | 48h | 3 |
| `mvp-slice-definition` | 最小可验证切片定义 | 规划 pm_plan | 48h | 3 |
| `n-plus-one-query-guard` | N+1 查询防护 | 后端 backend | 48h | 2 |
| `negative-auth-matrix` | 鉴权反向矩阵 | 测试 qa | 48h | 2 |
| `negative-test-matrix` | 反向用例矩阵 | 测试 qa | 48h | 2 |
| `network-fault-injection` | 网络故障注入 | 测试 qa | 72h | 2 |
| `non-goal-documentation` | 非目标记录 | 规划 pm_plan | 36h | 2 |
| `number-input-mobile` | 数字输入键盘 | 前端 frontend | 36h | 1 |
| `offline-behavior` | 离线行为 | 前端 frontend | 48h | 1 |
| `offline-ci-constraints` | 离线 CI 约束 | 治理 governance | 72h | 2 |
| `onboarding-path-design` | 首次使用路径设计 | 规划 pm_plan | 48h | 2 |
| `optimistic-cart-merge` | 购物车乐观合并 | 前端 frontend | 48h | 1 |
| `optimistic-locking` | 乐观锁版本号 | 后端 backend | 72h | 2 |
| `optimistic-ui-rollback` | 乐观更新与回滚 | 前端 frontend | 48h | 2 |
| `pagination-and-filter-contracts` | 分页与筛选契约 | 后端 backend | 48h | 2 |
| `pagination-cursor-vs-offset` | 分页游标与偏移 | 后端 backend | 48h | 2 |
| `pagination-edge-cases` | 分页边界用例 | 测试 qa | 48h | 2 |
| `pagination-load-more` | 加载更多模式 | 前端 frontend | 48h | 2 |
| `password-visibility-toggle` | 密码可见切换 | 前端 frontend | 36h | 1 |
| `performance-budget-check` | 性能预算检查 | 测试 qa | 48h | 2 |
| `permission-matrix-definition` | 权限矩阵定义 | 规划 pm_plan | 72h | 3 |
| `pii-minimization` | 个人信息最小化 | 治理 governance | 72h | 2 |
| `post-fix-verification` | 修复后复验 | 测试 qa | 72h | 2 |
| `price-formatting-locale` | 价格格式化 | 前端 frontend | 48h | 2 |
| `print-and-export-view` | 打印与导出视图 | 前端 frontend | 36h | 1 |
| `priority-moscow` | 优先级 MoSCoW 划分 | 规划 pm_plan | 36h | 2 |
| `pull-request-review-checklist` | 评审清单 | 治理 governance | 48h | 2 |
| `quality-attribute-scenarios` | 质量属性场景 | 规划 pm_plan | 72h | 2 |
| `query-param-sync` | 筛选同步地址栏 | 前端 frontend | 48h | 2 |
| `rate-limiting` | 限流策略 | 后端 backend | 72h | 2 |
| `read-replica-consistency` | 读写分离一致性 | 后端 backend | 72h | 2 |
| `regression-test-selection` | 回归测试选择 | 测试 qa | 48h | 2 |
| `release-artifact-manifest` | 发布产物清单 | 治理 governance | 48h | 2 |
| `release-note-template` | 发布说明模板 | 治理 governance | 48h | 2 |
| `release-regression-matrix` | 发布回归矩阵 | 测试 qa | 48h | 3 |
| `release-train-planning` | 发布列车规划 | 规划 pm_plan | 48h | 2 |
| `reproducible-verification` | 可复跑验证 | 治理 governance | 72h | 3 |
| `request-id-propagation` | 请求标识透传 | 后端 backend | 48h | 2 |
| `requirement-clarification-questions` | 需求澄清问题清单 | 规划 pm_plan | 48h | 3 |
| `responsive-breakpoint-contract` | 响应式断点约定 | 前端 frontend | 48h | 2 |
| `responsive-layout-breakpoints` | 响应式断点与触控目标 | 前端 frontend | 36h | 3 |
| `responsive-visual-check` | 响应式视觉检查 | 测试 qa | 48h | 2 |
| `rest-resource-naming` | REST 资源命名规范 | 后端 backend | 48h | 3 |
| `restart-persistence-test` | 重启持久化测试 | 测试 qa | 72h | 3 |
| `retry-with-backoff` | 退避重试 | 后端 backend | 48h | 3 |
| `risk-first-planning` | 风险优先的规划排序 | 规划 pm_plan | 48h | 3 |
| `risk-register-maintenance` | 风险登记册 | 规划 pm_plan | 72h | 3 |
| `rollback-and-recovery-plan` | 回滚与恢复预案 | 治理 governance | 72h | 3 |
| `rollback-test` | 回滚演练测试 | 测试 qa | 48h | 2 |
| `rollout-strategy` | 灰度与回滚策略 | 规划 pm_plan | 72h | 2 |
| `scenario-prioritization` | 场景优先级排序 | 规划 pm_plan | 48h | 2 |
| `scope-boundary-statement` | 范围边界声明 | 规划 pm_plan | 48h | 3 |
| `scope-change-impact-map` | 需求变更影响面清单 | 规划 pm_plan | 36h | 2 |
| `search-debounce` | 搜索防抖 | 前端 frontend | 48h | 2 |
| `search-ranking-stability` | 搜索结果稳定性 | 测试 qa | 48h | 2 |
| `secret-handling-checklist` | 密钥处理检查清单 | 治理 governance | 72h | 3 |
| `secret-rotation` | 密钥轮换 | 后端 backend | 72h | 2 |
| `secret-storage-standard` | 密钥存放标准 | 治理 governance | 72h | 3 |
| `signature-constant-time` | 签名常量时间比较 | 后端 backend | 72h | 2 |
| `skeleton-vs-spinner` | 骨架与转圈选择 | 前端 frontend | 36h | 1 |
| `snapshot-review-policy` | 快照评审规范 | 测试 qa | 48h | 2 |
| `soft-delete-policy` | 软删除策略 | 后端 backend | 72h | 2 |
| `sql-injection-defense` | SQL 注入防护 | 后端 backend | 72h | 3 |
| `sqlite-transaction-boundaries` | SQLite 事务边界与 WAL | 后端 backend | 72h | 4 |
| `staging-parity-check` | 预发环境一致性 | 测试 qa | 72h | 2 |
| `stakeholder-map` | 干系人与角色地图 | 规划 pm_plan | 48h | 2 |
| `status-badge-consistency` | 状态徽标一致性 | 前端 frontend | 48h | 2 |
| `structured-logging` | 结构化日志 | 后端 backend | 48h | 3 |
| `success-metrics-definition` | 成功指标定义 | 规划 pm_plan | 72h | 3 |
| `table-overflow-strategy` | 表格窄屏策略 | 前端 frontend | 48h | 2 |
| `team-onboarding-guide` | 新人上手手册 | 治理 governance | 48h | 2 |
| `test-data-builder` | 测试数据构造器 | 测试 qa | 48h | 2 |
| `test-isolation-check` | 测试隔离检查 | 测试 qa | 48h | 2 |
| `test-ownership-rules` | 测试归属规则 | 治理 governance | 72h | 2 |
| `test-pyramid-for-delivery` | 交付测试金字塔 | 测试 qa | 72h | 4 |
| `test-report-evidence-archive` | 测试证据归档 | 测试 qa | 72h | 2 |
| `test-timing-budget` | 测试时间预算 | 测试 qa | 72h | 2 |
| `third-party-notice` | 第三方声明 | 治理 governance | 48h | 2 |
| `timezone-utc-storage` | 时区统一存储 | 后端 backend | 48h | 3 |
| `toast-and-inline-feedback` | 提示位置选择 | 前端 frontend | 36h | 2 |
| `tool-version-pinning` | 工具版本固定 | 治理 governance | 48h | 2 |
| `touch-target-size` | 触控目标尺寸 | 前端 frontend | 36h | 2 |
| `traceability-matrix` | 追踪矩阵维护 | 规划 pm_plan | 72h | 3 |
| `transaction-isolation-choice` | 事务隔离级别选择 | 后端 backend | 72h | 2 |
| `unique-constraint-idempotency` | 唯一约束幂等 | 后端 backend | 72h | 3 |
| `upload-edge-cases` | 上传边界用例 | 测试 qa | 48h | 2 |
| `user-journey-mapping` | 用户旅程梳理 | 规划 pm_plan | 48h | 2 |
| `visible-focus-and-keyboard` | 键盘可达与可见焦点 | 前端 frontend | 48h | 2 |
| `vulnerability-disclosure` | 漏洞披露流程 | 治理 governance | 72h | 2 |
| `wave-planning-dependencies` | 波次规划与依赖汇聚 | 规划 pm_plan | 48h | 2 |
| `webhook-signature` | Webhook 签名校验 | 后端 backend | 72h | 2 |
| `worktree-boundary-discipline` | 工作树边界纪律 | 治理 governance | 72h | 4 |

## 4 · 数据库内置技能（4 条）

| slug | 标题 | 分类 | 稳定时长 | 初始使用次数 |
| --- | --- | --- | --- | --- |
| `pm-modular-decomposition` | 项目管理模块化任务切片与独立文件范围 | 规划 pm_plan | 48h | 3 |
| `fail-closed-gates` | 失败即阻断的验证与有界返工 | 测试 qa | 64h | 4 |
| `worktree-isolation-safety` | Git 隔离工作目录路径限制与环境变量清理 | 治理 governance | 72h | 5 |
| `ddd-ubiquitous-guard` | 领域驱动设计统一术语对齐 | 后端 backend | 36h | 2 |

## 5 · 使用方式

```powershell
bpq skills              # 表格：分类 / slug / 标题 / 使用次数 / 稳定时长
bpq skills --json       # 机读
```

- HTTP：`GET /api/skills` 返回 `{ skills: SkillEntry[] }`（共 204 条，按使用次数与稳定时长排序）；`POST /api/skills` 可新增/更新技能。
- 工作台：**扩展中心**「技能库」面板列出全部技能与正文；「基础设施与模型池」页的技能库 / 睡时巩固沿用同一张表。
- 未认证访问 `/api/skills` 返回 401（与其他受保护接口一致）。

## 6 · 回归门禁

`verify/skill-library.verify.ts`（离线）：

- `parseSkillCard`：合法卡片（显式/缺省字段）通过；缺 frontmatter、未闭合、category 非法、slug 与目录不一致、正文过短、title 缺失、stabilityHours 越界共 7 类被拒绝；
- `discoverSkillLibrary`：夹具目录 2 有效 / 2 问题；忽略文件与 `_` 前缀目录；目录不存在时报「技能目录不存在」；
- 真实仓库 `skills/`：200 张卡片全部有效、5 个分类（各 40 张）、标题唯一；
- SQLite：内置 4 + 200 = 204；重复写入不新增记录、保留原 id、timesUsed 取较大值；
- HTTP：runtime 启动后 `/api/skills` 返回 204 条，包含技能库样例条目与分类覆盖。

## 7 · 新增一张技能卡

1. 新建 `skills/<slug>/SKILL.md`（frontmatter + 20 字以上正文）；
2. 运行 `node workflow-orchestrator/node_modules/tsx/dist/cli.mjs verify/skill-library.verify.ts`；
3. 更新 `docs/extensions.md` / 本文件（可重新运行文档生成脚本）与 `送审/04-验收材料/` 技能输出样例。
