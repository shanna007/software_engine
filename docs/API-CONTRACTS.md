# API、SSE 与状态契约

参考及当前入口均为 `workflow-orchestrator/src/server/http-router.ts`，原有路由结构保留；输入/导出兼容扩展与真实编码执行桥增量路由见本文末尾。下方原有路由清单共 60 个方法/路径组合；`docs/api-routes.json` 保存参考入口行号。动态参数中的 `:id` 按路径分别表示 designId、workflowId、runId、gateId、workspaceId、nodeId、capabilityId、providerId 或 sessionId；`:revision` 为正整数。

## 通用规则

- 生产 API 与页面共用回环服务；`/api/health` 不要求鉴权，其余业务 API 使用 `Authorization: Bearer <本次宿主令牌>`。SSE 支持 `?token=`。没有用户名密码登录或用户表。
- JSON 请求使用 `Content-Type: application/json`。领域错误返回 `{code,error,details?}`；未知 API 返回 404，鉴权失败返回 401。
- 参考路由对不存在对象或不完整输入可能返回 400、404、409、422 或 500，按各业务处理器保留。本次没有统一改写错误语义。
- 下表列出字段/DTO 与返回值；`?` 表示可选。嵌套字段、长度约束、枚举的完整权威定义位于表后的契约索引。

## HTTP 路由

| 方法与路径 | 请求体/查询参数 | 成功返回 |
| --- | --- | --- |
| GET `/api/health` | 无 | 200 `{ok,version}` |
| GET `/api/events` | Bearer 或 `token` 查询参数 | 200 SSE 流 |
| GET `/api/bootstrap` | 无 | 200 `BootstrapSnapshot` |
| POST `/api/workspaces` | name,rootPath,defaultBranch?,verifyCommand?,description? | 201 `{workspace}` |
| POST `/api/workflows/import-requirements` | `ImportRequirementsRequest`；或 baselineId,workspaceId | 201 `WorkflowDetailSnapshot` |
| GET `/api/workflows/:id` | workflowId | 200 `WorkflowDetailSnapshot` |
| GET `/api/workflows/:id/export` | workflowId | 200 `{workflowId,code,title,markdown,mermaid,json}` |
| POST `/api/workflows/:id/review-anchor` | 无 | 200 `{workflow,capsule}` |
| POST `/api/workflows/:id/spec` | `UpdateGoalSpecRequest` | 200 `WorkflowDetailSnapshot` |
| POST `/api/workflows/:id/draft-graph` | nodePatches?,addNodes?,removeNodeIds?,addEdges?,removeEdgeIds? | 200 `WorkflowDetailSnapshot` |
| POST `/api/workflows/:id/replan` | 无 | 200 `WorkflowDetailSnapshot` |
| POST `/api/workflows/:id/trial` | 无 | 200 `WorkflowDetailSnapshot`，含 latestTrial |
| POST `/api/workflows/:id/confirm-version` | label?,frozenBy? | 201 `{version,workflow}` |
| POST `/api/runs` | workflowId,versionId?,title?,permissionTier? | 201 `RunDetailSnapshot`，含 liveLogs |
| GET `/api/runs/:id` | runId | 200 `RunDetailSnapshot` |
| POST `/api/runs/:id/pause` | 无 | 200 `RunDetailSnapshot` |
| POST `/api/runs/:id/resume` | 无 | 200 `RunDetailSnapshot` |
| POST `/api/runs/:id/cancel` | 无 | 200 `RunDetailSnapshot` |
| POST `/api/runs/:id/retry-node` | nodeId | 200 `RunDetailSnapshot` |
| POST `/api/runs/:id/ghost-node` | title,description?,executorKind?,capabilityId?,gateCommand?,insertBeforeNodeId? | 200 `RunDetailSnapshot` |
| POST `/api/runs/:id/restore` | checkpointId | 200 `RunDetailSnapshot` |
| POST `/api/nodes/:id/collapse` | collapsed? | 200 `{node}` |
| POST `/api/interventions/:id/resolve` | resolution,action?（approve/reject/override） | 200 `RunDetailSnapshot` |
| POST `/api/capabilities` | manifest（`CapabilityAdapterManifest`，或直接提交 manifest 字段） | 201 `{capabilities,capabilityHealth}` |
| POST `/api/capabilities/:id/probe` | 无 | 200 `{probe,capabilities,capabilityHealth}` |
| POST `/api/capabilities/:id/toggle` | enabled? | 200 `{capabilities,capabilityHealth}` |
| POST `/api/providers/:id/secret` | apiKey?,baseUrl? | 200 `{modelProviders}`（密钥状态，非明文） |
| GET `/api/sessions/:id` | sessionId | 200 `{session,messages}` |
| GET `/api/evidence/search` | `q` | 200 `{hits}` |
| GET `/api/ddd-terms` | workspaceId? | 200 `{domainTerms}` |
| POST `/api/ddd-terms` | id?,workspaceId?,boundedContext,canonicalTerm,localLabel?,definition?,forbiddenAliases? | 200 `{term,domainTerms}` |
| POST `/api/ddd-terms/:id/delete` | 无 | 200 `{domainTerms}` |
| GET `/api/skills` | 无 | 200 `{skills}` |
| POST `/api/skills` | id?,slug,title,category?,content | 200 `{skill,skills}` |
| POST `/api/dream/consolidate` | 无 | 200 知识整合结果及 skills |
| GET `/api/mcp-servers` | 无 | 200 `{mcpServers}` |
| POST `/api/mcp-servers` | id?,name,transport?,endpointOrCommand,description?,enabled?,toolsCount? | 200 `{mcpServer,mcpServers}` |
| POST `/api/mcp-servers/:id/probe` | 无 | 200 `{mcpServer,mcpServers}` |
| POST `/api/constitution` | markdown,blockedCommands? | 200 `{constitution}` |
| POST `/api/doctor` | 无 | 200 `{gitReady,gitVersion,nodeVersion,capabilityHealth,prunedWorktrees,checkedAt}` |
| GET `/api/hama/runs` | 无 | 200 `RunSummary[]` |
| POST `/api/hama/runs` | `StartInput` | 201 `RunView` |
| GET `/api/hama/runs/:id` | runId | 200 `RunView` |
| POST `/api/hama/runs/:id/gates/:id` | `DecisionInput` | 200 `RunView` |
| GET `/api/hama/baselines` | projectId | 200 项目基线列表 |
| GET `/api/hama/baselines/:id` | baselineId | 200 `ApprovedRequirementsBaseline` |
| GET `/api/design-workspaces/:id` | workspaceId | 200 `WorkspaceInventory` |
| POST `/api/designs` | baselineId,workspaceId,sourceCommit（string/null） | 201 `DesignInputDraft` |
| GET `/api/designs` | baselineId? | 200 设计最新修订列表 |
| GET `/api/designs/:id` | designId | 200 `DesignInputDraft` |
| POST `/api/designs/:id/generate` | expectedHash,providerId,model,feedback | 201 `DesignGeneration` |
| GET `/api/designs/:id/generations` | designId | 200 `DesignGeneration[]` |
| GET `/api/designs/:id/revisions` | designId | 200 `DesignRevision[]` |
| POST `/api/designs/:id/revisions` | 首次：generationId,actor,reason,previousDesign?；后续：parentRevision,expectedHash,actor,reason,resolutions?,body 或 providerId/model/feedback，sourceCommit? | 201 `DesignRevision` |
| GET `/api/designs/:id/revisions/:revision` | designId,revision | 200 `DesignRevision` |
| POST `/api/designs/:id/revisions/:revision/review` | expectedHash,actor,action,scope,findings | 200 `DesignRevision` |
| GET `/api/designs/:id/revisions/:revision/pm-input` | expectedHash | 200 `DesignPmInput` |
| POST `/api/designs/:id/revisions/:revision/handoff` | workspaceId,expectedHash | 首次 201，重复 200 `DesignHandoffReceipt` |
| GET `/api/designs/:id/revisions/:revision/handoff` | workspaceId,expectedHash | 200 `DesignHandoffReceipt` |
| GET `/api/workflows/:id/design-handoff` | workflowId | 200 设计交接回执或 null |

## 完整嵌套契约索引

- `workflow-orchestrator/src/shared/api.ts`：BootstrapSnapshot、WorkflowDetailSnapshot、RunDetailSnapshot、导入、修改图、锁版、运行、能力与令牌 DTO。
- `workflow-orchestrator/src/shared/types.ts`：GoalSpec、需求/AC、GraphNode/Edge、Workspace、Workflow/Version/Run、Attempt、Checkpoint、Intervention、Capability、Provider、Session、Audit、术语、Skills、MCP、规则、成本和认知状态。
- `requirements-engineering/src/contracts.ts`：StartInput 的 projectId/title/ideas/background/problem/goals/constraints/preferences/documents/mode/providerId/model/roles/maxDiscussionRounds/maxRevisions/parentBaselineId；DecisionInput 的 targetId/targetHash/actor/action/feedback/scope/issueIds；所有中间工件、PRD、追踪和基线。
- `requirements-engineering/src/schema.ts`：字段长度、数组上下限、枚举与 ID 校验。
- `software-design/src/contracts.ts`：设计输入与工程清单。
- `software-design/src/design-schema.ts`：GenerationRequest、DesignBody、模块、接口、数据规则、质量约束、追踪与设计补充检查。
- `software-design/src/reviews.ts`：评审请求、DesignRevision、修订采纳/返工校验与历史决定。
- `software-design/src/pm-input.ts` 与 `handoff.ts`：结构化 PM 输入、原需求/AC 编号、设计引用和签收回执。

以上文件路径可直接对照；原始参考哈希与明确登记的本地增强哈希由 verify:reference 校验。

## SSE

初次连接帧为 `event: connected`，data 为 `{connected:true}`。业务帧的公共结构为 `{seq,type,workflowId?,runId?,nodeId?,payload,timestamp}`。事件枚举以 `src/shared/api.ts` 为准：

```text
snapshot.invalidated
workflow.updated
run.status
node.status
attempt.updated
checkpoint.created
intervention.created
intervention.resolved
session.chunk
audit.appended
heartbeat
```

注意：部分上游设计文档使用了较早的 attempt.log/checkpoint.saved 名称；迁移保留实际实现中的 attempt.updated/checkpoint.created。

## 角色与状态机

HAMA 默认讨论角色：产品与业务、架构与技术、开发、体验设计、测试与质量；四维评价为价值、可行性、完整性、成本与风险。审批操作绑定工件 ID、摘要和执行尝试。操作者持宿主令牌并填写审计名称，未引入多用户 RBAC。

```text
Workflow: draft → validated → trial_passed → locked
Run: queued / running / paused / waiting_human / succeeded / failed / cancelled
Node: pending / ready / running / succeeded / failed / skipped / waiting_human / rewound / waived
Design: draft → in_review → confirmed
                    ↓
              changes_requested → 新修订 draft
PermissionTier: turbo / supervised / strict
ExecutorKind: agent / agent-coder / tool / human / control
```

`agent-coder` 为真实编码 CLI 执行器，复用现有运行、节点和人工门禁状态；其配置与增量路由见 2026-12-10 扩展。

Git 工作树隔离、受限并发、条件路径跳过、Join、人工门禁、GhostNode、有界返工和 rescue refs 均直接沿用参考引擎。HAMA 使用 document-runs 文档目录，不伪装成代码工作树。设计交接按 (designId, revision, workspaceId) 幂等，并保留需求/AC 的原始 ID。

## 2026-12-01 独立调试输入与导出扩展

路由、请求字段和返回 DTO 不变。`POST /api/workflows/import-requirements` 的 `markdown` 字符串现在可承载 Markdown、纯文本、完整 GoalSpec JSON，或 PM 交接投影 `{schemaVersion, designRef, goalSpec, ...}` 的 JSON；解析器消费 `goalSpec`，保持需求/AC ID、归属、模块和契约。Markdown 导入识别 HAMA `renderPrd` 的 `### FR/NFR-… · 标题` 及 `**AC-…**`，不会把追踪元数据扩成需求。

JSON 语法/结构错误或不支持的格式返回 422 `SPEC_INVALID` 与可读说明。独立导入生成新的普通工作流，清除外部验收通过标记，不创建正式 `design_handoffs` 回执，不冒充源设计审批。正式设计签收仍须原确认修订、哈希、live 基线与源码提交核验。

导出响应仍为 `{workflowId,code,title,markdown,mermaid,json}`；Markdown 增加输入输出、执行角色/能力、依赖边类型、验证方式、人工门禁和拓扑分批顺序；Mermaid 标签附真实角色/能力并转义。SSE 没有新增事件；需求页使用 App 现有事件刷新计数，同时保留断线时的轮询。

## 2026-12-03 讨论恢复与独立视图

新增前端独立视图 `#independent-debug`；五个原主视图及 HTTP 路由不变。独立调试复用普通工作流的导入、校验、试运行、锁版、执行和导出接口，不新增数据库格式。

讨论从既有 `hama_gates` 的版本绑定决定及其 `intake` / `issue_board` 工件读取已答问题。相同议题的重复阻塞项（忽略空白、标点及全半角差异）不重复开门禁；新增阻塞项仍须人工裁决。语义改写由既有模型提示词约束，不用关键词猜测覆盖新的风险。讨论轮次上限仍为每议题每轮返工 1–5 次，方案/PRD 共用原返工预算，达到上限保留人工升级而非自动批准。

模型调用的超时现在覆盖资源排队和传输；HAMA 每次 60 秒、最多 3 次，设计生成每次 120 秒、含 Schema/语义纠错最多 3 次，普通执行默认 180 秒。取消会移除待排队调用并释放槽位。传输层对暂时性 HTTP 408/429/5xx 与瞬时网络抖动（含 undici `fetch failed` 的 cause 链：ECONNRESET/ETIMEDOUT/socket/other side closed 等）按 1s/2s/4s/8s 指数退避重试；2026-12-27 起工作流节点的传输尝试由 2 次提升为 4 次，已有外层重试的 HAMA/设计文本调用与正式 PM 单次请求保持 1 次，认证和余额错误（含 HTTP 402）不重试该传输。错误详情可在失败节点查看并通过原「重试此节点」继续。在线 PM 降为结构化规划时明确显示原因。前端将 SSE 和轮询合并为顺序刷新，人工提交期间不接受旧快照覆盖门禁。

真实执行补充：原生工具执行保持 180 秒默认总超时，工具对话最多 12 轮（最后一轮收尾）。文本模式一次请求；只读评价不要求写文件。写入任务若未产生任何文件则返回失败，不能用纯文字总结标记完成。执行提示包含批准需求正文、AC 和约束，优先于上游摘要，防止只有需求 ID 时误读业务规则。HTTP 路由和 DTO 未变。

## 2026-12-10 真实编码执行桥与产物管理扩展

以下 6 条为增量 HTTP 路由，不改变上方原有 60 条路由的契约。全部使用 `Authorization: Bearer <本次宿主令牌>` 鉴权；未提供令牌或令牌无效时返回 401 `{code:"UNAUTHORIZED",error}`。编码引擎健康检查不同于免鉴权的 `/api/health`。

| 方法与路径 | 请求体/查询参数 | 成功返回 |
| --- | --- | --- |
| GET `/api/agent-engine/health` | 无 | 200 `{available,command,executable,version?,reason?,checkedAt,config}` |
| GET `/api/runs/:runId/product/manifest` | runId | 200 `ProductManifest` |
| GET `/api/runs/:runId/product/tree` | runId | 200 `{runId,workflowId,totalFiles,totalBytes,tree}` |
| GET `/api/runs/:runId/product/file` | runId；必填查询参数 `path`，为快照内相对路径 | 200 `{path,size,content,encoding}` |
| GET `/api/runs/:runId/product/zip` | runId | 200 `application/zip` 二进制响应，带 `Content-Disposition` 下载文件名 |
| GET `/api/products` | 无 | 200 `{products: ProductListEntry[]}` |

健康检查只运行 CLI 的 `--version` 探测，不调用模型或消耗额度；CLI 不可用时以 `available: false` 和 `reason` 说明原因。`checkedAt` 为检查时间；`config` 包含 `concurrency`、`timeoutMs`、`rolesDir`、可选 `model` 与 `preflightEnabled`。健康检查成功仅表示版本探测可用，不保证模型认证或真实任务执行成功。配置变量为 `ORCH_AGENT_CMD`、`ORCH_AGENT_MODEL`、`ORCH_AGENT_CONCURRENCY`、`ORCH_AGENT_TIMEOUT_MS`、`ORCH_AGENT_ROLES_DIR`、`ORCH_AGENT_PREFLIGHT`，默认值与使用方式见 README。

产物类型定义位于 `workflow-orchestrator/src/engines/product-manager.ts`：

- `ProductManifest`：`workflowId`、可选 `workflowCode`、`workflowTitle`、`runId`、`versionNumber`、可选 `versionLabel`、`tasks`、`acResults`、`readmePath`、`startCommand`、`generatedAt`、`fileCount`、`totalBytes`。`readmePath` 与 `startCommand` 在未发现对应内容时为 `null`。
- `tasks[]`：`nodeId`、`code`、`title`、`status`、`executorKind`、可选 `gateCommand`。
- `acResults[]`：`id`、`criterion`、`status`（`passed` / `failed` / `unverified`），以及可选 `nodeCode`、`gateCommand`、`evidence`。结果依据关联节点的最新执行尝试和验收记录生成，没有验收通过证据时保留未验证状态。
- `tree[]` 为递归的 `ProductTreeNode`：`name`、相对 `path`、`kind`（`file` / `directory`）、`size`，目录另含 `children`；文件大小和 `totalBytes` 单位均为字节，目录大小为其子项大小之和。
- `ProductListEntry`：`workflowId`、可选 `workflowCode`、`workflowTitle`、`runId`、`versionNumber`、`generatedAt`、`fileCount`、`totalBytes`、`acPassed`、`acTotal`、`readmePath`、`startCommand`。列表按生成时间倒序，无记录时 `products` 为 `[]`。

文件接口仅预览合法 UTF-8 文本，`encoding` 固定为 `utf8`，单文件上限为 524288 字节（512 KiB）。缺失或非法路径、包含 `..` 的路径、绝对路径及符号链接越界访问返回 400 `FORBIDDEN_PATH`；超限或非文本文件返回 400 `VALIDATION_ERROR`。产物或文件不存在时返回 404 `NOT_FOUND`。ZIP 下载文件名为 `<runId>-product.zip`，归档内容来自快照的 `files/`。

执行过程继续使用既有 SSE `session.chunk` 推送 stdout/stderr，不新增事件名称。预算预检与最多 3 轮失败后的人工处理复用 `human_gate`，不改变原有状态枚举；`ExecutorKind` 增加 `agent-coder`。
