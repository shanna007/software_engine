# 自包含任务提示词模板

按节点构建下列固定结构，通过 stdin 传入编码智能体。角色定义全文原样内嵌，任务所需输入随提示词提供，不依赖上一轮对话。

```text
你是 {角色名} 智能体。你的角色定义（必须遵守）：

【角色定义全文，原样内嵌】

任务：{节点 code} {节点 title}
目标：{节点 description / 输出契约}
工作目录：{worktree 绝对路径}。你只能在该目录内读写文件，不得访问目录外任何路径。
输入契约：{inputContract}
输出契约：{outputContract}（文件范围：{fileScope}）
已批准需求：{requirements}
验收标准：{acceptanceCriteria}
验收命令：{gateCommand} —— 该命令由编排器在你结束后于沙箱运行，你必须保证它全部通过。
上游已完成输出：{upstreamLines}
禁止事项：修改文件范围之外的任何文件；引入 npm 依赖（除非当次需求明确要求）；伪造测试输出或修改验收命令；写入密钥或 .env。
完成前请逐条运行验收命令并确认全部通过，然后结束。
```

## 字段说明

| 字段 | 来源与填写要求 |
| --- | --- |
| 角色名、角色定义全文 | 节点 `assignedRole` 对应 `ORCH_AGENT_ROLES_DIR/orchestration-{role}.md`；全文含 frontmatter 原样内嵌。文件缺失报配置错误，包含文件名，不使用空模板。 |
| 节点 code、title | 任务编号与标题，用于定位本次任务。 |
| description / 输出契约 | 节点目标与明确产物；描述缺失时使用输出契约。 |
| worktree 绝对路径 | `run.worktreePath`，也是子进程 cwd 和读写边界。 |
| inputContract | 本节点输入、依赖契约与可读取的输入路径。 |
| outputContract | 具体输出文件、接口与行为要求。 |
| fileScope | 节点允许修改的相对文件路径或目录；同批并行任务不得重叠。 |
| requirements | `goalSpec.requirements` 中与 `requirementRefs` 对应的批准需求，保留编号、正文和来源；相关 `goalSpec.constraints` 一并写入，不能只列编号。 |
| acceptanceCriteria | 对应的 AC 编号与全文、Given/When/Then、验收归属，保留可判定通过/失败的口径。 |
| gateCommand | 节点既有验收命令，在 worktree 内真实执行；不能替换成模拟成功输出。 |
| upstreamLines | 既有 `buildUpstreamSummaryLines` 生成的已完成上游输出摘要，注明产物路径与契约。 |

失败重试在上述结构之后追加「上次失败原因」段，包含验收命令输出原文与智能体输出摘要；不改验收命令和标准。同一任务最多三轮，仍未通过交 BPQ 既有 `human_gate` 人工门禁，不自动放行。

本地轻量 `/orchestration` 还需将产物目录与日志路径作为任务上下文给全，遵守命令资产的先写日志、阶段记录与人工门禁约定。
