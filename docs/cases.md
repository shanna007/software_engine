# 内置案例库与实跑矩阵

> `bpq templates` 可直接列出下列预设；在 Web 工作台「编排设计台 / 独立调试」里选「填入示例」也能一键载入。
> 规模数字来自预设规格 Markdown 的统计（FR/NFR 条数、AC 条数、模块数），由 `bpq templates --json` 实时计算，不靠手写。

## 1 · 六个内置预设（3 个通用案例 + 3 个复杂案例）

| id | 名称 | 分类 | 推荐模板 | FR/NFR | AC | 模块 | 规格字符 |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| `preset-se-orchestrator` | 案例一：通用多智能体 SE 工作流编排台 | 研发效能 · 系统测试案例 | `fullstack_se` | 5 | 3 | 4 | 1,137 |
| `preset-course-enrollment` | 案例二：智慧校园高并发选课与排课系统 | 教务系统 · 高并发案例 | `microservice_hardened` | 5 | 3 | 4 | 1,032 |
| `preset-ledger-settlement` | 案例三：多币种实时清算账本微服务 | 金融账务 · 对账闭环案例 | `rapid_ui_api` | 4 | 3 | 3 | 795 |
| `complex-campus-marketplace` | **复杂案例一：校园二手交易平台**（多模块 · 多波次） | 电商交易 · 复杂方案 | `microservice_hardened` | **23** | **15** | **15** | 6,528 |
| `complex-smart-ticketing` | 复杂案例二：智能工单与客户服务系统（多渠道 · SLA） | 服务运营 · 复杂方案 | `microservice_hardened` | 22 | 12 | 15 | 3,780 |
| `complex-course-platform` | 复杂案例三：在线课程与考试平台（题库 · 判卷） | 在线教育 · 复杂方案 | `microservice_hardened` | 22 | 12 | 15 | 3,674 |

复杂案例合计 **67 条 FR/NFR · 39 条 AC · 45 个模块**；其中复杂案例一（校园二手交易平台）已有五组真实运行证据：native-api 工具回路整案（`run-c8fb557e`，15/15 AC、独立浏览器门禁 PASS、$18.22）；原生 CLI 线程单节点（`run-25ae996f`）、2 波 3 节点并行（`run-fb82f399`，均 succeeded）；整案 CLI 线程 R1（`run-1a9e8c24`：24/24 task 全部成功但门禁 4 轮未收敛）与契约对齐后的 **R2（`run-e445001c`：succeeded、0 返工、97 分钟、15/15 AC、独立浏览器门禁 PASS、独立复验 43/43 测试）**。

**模板预设**：
- `microservice_hardened`：微服务加固模板（共享契约 → 6 个波次并行实现 → 门禁 + 自检 + 检查点/恢复，默认 43 节点 / 45 节点规划规模）
- `fullstack_se`：全栈 SE 编排台模板
- `rapid_ui_api`：快速 UI + API 模板

## 2 · 实跑矩阵（同一套验证体系，不同执行线程/规模）

| 运行 | 工作流 / 版本 | 规模 | 执行线程 | 结果 | 关键数据 | 证据 |
| --- | --- | --- | --- | --- | --- | --- |
| `run-c8fb557e` | WF-002 `wf-5e441ba5` · v1.0 | **整案**：23 FR/NFR · 15 AC · 43 节点（40 可执行） | `native-api`（deepseek-v4-pro） | **succeeded**（3 轮返工） | 15/15 AC · 70 测试（v2 加厚 73）· 独立浏览器门禁 PASS · $18.2208 / $20 · 7h38m | `送审/04-验收材料/ACCEPTANCE-REPORT.md` §1–§10 |
| `run-25ae996f` | WF-004 `wf-0a3b0f41` · v1.0 | 单节点：`START → P2.T1 → DONE` | **OpenCode CLI**（`deepseek-v4.1-flash`） | **succeeded** | 31.5s · gatePassed · 门禁 11/11 · 改动 `src/web/pages.mjs`「相似商品推荐」 | `native-cli-thread/` |
| `run-fb82f399` | WF-006 `wf-e1ab319b` · v1.0 | **2 波 3 节点 + 门禁**：`START → {A 前端 ∥ B 领域+单测} → C 集成+端到端 → GATE → DONE` | **OpenCode CLI** × 并发 2 | **succeeded** | A/B 同时启动（71s / 18s）→ C 26s → 门禁 11s，总 1m48s · 4 文件 +285/−1 · worktree **81/81 测试** · acResults 3/3 · `spentUsd=0` | `native-cli-thread/multi-*` |
| `run-1a9e8c24`（R1） | WF-007 `wf-15b3ca3e` · v1.0 | **整案**：23 FR/NFR · 15 AC · 43 节点（24 task，其中 P2.EXT 条件跳过） | **OpenCode CLI** × 并发 3（`deepseek-v4.1-flash`） | 24/24 task succeeded；`P3.GATE` 4 轮返工未收敛 → 人工取消 | 首轮全量 ~1h14m；101 次尝试；快照 175 文件 / 1.28 MB、自写测试 34/34 通过；门禁 4 类契约缺口（`package.json` flags、AC-01 导入启发式、AC-11 HTTP 启发式、空库种子商品）→ 浏览器门禁 FAIL；全程 2h32m，`spentUsd=0` | `native-cli-thread/full-*`、`…-wf007-run-1a9e8c24-p2-snapshot.zip`、`docs/native-cli-agent-thread.md` §7 |
| `run-e445001c`（R2） | WF-009 `wf-1dbbaa4f` · v1.0 | **整案**：23 FR/NFR · 15 AC · 43 节点（24 task） | **OpenCode CLI** × 并发 3（`deepseek-v4.1-flash`）· **契约对齐后** | **succeeded**（0 返工，`P3.GATE` 第 1 次通过） | **97 分钟** · 23 task 成功 + 1 条件跳过 · 1 次 900s 超时后重试成功 · 172 文件 / 1,196,870 字节 · 15/15 AC · 独立浏览器门禁 PASS · 独立复验 43/43 测试 · 缺陷 0 条 · `spentUsd=0` | `native-cli-thread/r2-*`、`…-wf009-run-e445001c-final-snapshot.zip`、验收报告 §17 |

## 3 · 怎么用

```powershell
# 终端：列出预设与规模统计
node workflow-orchestrator\dist\cli\bpq.cjs templates

# API：载入「复杂案例一」的规格 Markdown 并导入为工作流（工作区须是已初始化 git 的目录）
#   POST /api/workflows/import-requirements
#   { workspaceId, markdown: <预设 markdown>, customization: { templatePreset: 'microservice_hardened',
#     pmAgentMode: 'structural', maxParallelWorkers: 3, includeHumanGate: false, includeSecurityPass: false,
#     includeQaAudit: false, budgetUsdLimit: 20, routerPolicy: 'baseline' }, maxReworkIterations: 3 }
# 工作台：编排设计台 → 填入示例 → 导入并编排 → 试运行 → 锁定版本 → 发布并实时执行
```

**切到原生 CLI 线程**：对 `kind=task` 的节点执行 `draft-graph` 补丁（`executorKind: 'agent-coder'`, `capabilityId: 'agent-coder'`），
服务端以 `ORCH_AGENT_CMD=node <repo>/scripts/opencode-cli-agent.mjs`、`ORCH_AGENT_MODEL=deepseek-v4.1-flash` 启动，
并设置 `ORCH_AGENT_CONCURRENCY`（并发）与 `ORCH_AGENT_TIMEOUT_MS`（单节点超时）。试运行通过后锁版、发布，首次执行前需在
预检人工门禁批准一次（同一运行只批一次）。

## 4 · 相关文件

- 预设定义：`workflow-orchestrator/src/core/presets.ts`（`BUILTIN_DESIGN_SPEC_PRESETS`，3 个通用案例）+ `src/core/complex-presets.ts`（`BUILTIN_COMPLEX_SPEC_PRESETS`，3 个复杂案例）
- 终端查看：`bpq templates`（见 `docs/bpq-cli.md`）
- 实跑记录：`docs/native-cli-agent-thread.md`、`送审/04-验收材料/ACCEPTANCE-REPORT.md`
