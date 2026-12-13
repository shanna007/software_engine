# 编排角色与任务提示词资产

这些文件供本地轻量 `/orchestration` 命令与 BPQ `agent-coder` 执行器复用。轻量命令生成的 PRD、设计规格和编排方案必须标注「智能体生成，非 live 基线」，不能替代 BPQ 已批准的需求基线与设计签收。

## 目录结构

```text
.claude/
  commands/orchestration.md           # 本地轻量命令，阶段 A–K
  agents/orchestration-*.md           # 十个角色定义
scripts/
  agent-fixture.mjs                   # 无网络、无额度消耗的执行器测试夹具
  orchestration/
    check-coverage.mjs                # PRD → 设计编号覆盖检查
    render-dashboard.mjs              # 本地运行记录 → 单文件看板
docs/orchestration-prompts/
  README.md
  task-prompt-template.md             # 自包含任务提示词及字段说明
  runs/<时间戳>/                     # 本地轻量运行文档、日志与看板
```

## 角色模板清单

| 角色文件（位于 `.claude/agents/`） | 职责 |
| --- | --- |
| `orchestration-requirements.md` | PRD、FR/NFR/AC 与追踪引用 |
| `orchestration-designer.md` | 设计规格、模块边界与需求覆盖 |
| `orchestration-scaffold.md` | 零依赖工程骨架、启动与健康检查 |
| `orchestration-backend.md` | 业务接口、错误路径与持久化调用 |
| `orchestration-persistence.md` | SQLite、事务、唯一约束与幂等 |
| `orchestration-frontend.md` | 零依赖页面与可用性 AC |
| `orchestration-tester.md` | 自动化测试、逐条 AC 证据 |
| `orchestration-integrator.md` | 模块集成、启动说明与最终冒烟 |
| `orchestration-reviewer.md` | 独立复核与 P0/P1/P2 评审 |
| `orchestration-rework.md` | 按意见最小整改与回归 |

角色文件全文（含 frontmatter）按实施规格保留。任务上下文另行补入，不能只给角色文件路径而省略正文。

## 两个本地脚本

需要 Node ≥24，不需要安装依赖。在仓库根目录执行：

```sh
node scripts/orchestration/check-coverage.mjs <PRD路径> <设计规格路径>
node scripts/orchestration/render-dashboard.mjs <RUN_DIR>
```

覆盖脚本按首次出现顺序提取并去重 `FR-\d+`、`NFR-\d+`、`AC-\d+`。设计中全部出现则退出码 0；缺失时输出 `缺失覆盖: FR-02, AC-05` 并退出码 1。缺参、文件不存在同样以中文错误和退出码 1 返回。这是编号覆盖检查，逐条设计映射是否正确仍需按命令要求复核。

看板读取 `RUN_DIR/summary.json` 和 `RUN_DIR/logs.jsonl`，写入 `RUN_DIR/dashboard.html`。支持 `phases` 按 A–K 键存储或使用含 `phase`/`id`/`code` 的数组，展示 `tasks`、`testResults`、`selfcheck`、`review`、`gates` 以及按 `ts` 排序的事件。缺文件、缺字段、非法 JSON 或尚未写完的日志行会降级显示「未开始/无数据」。所有数据按文本转义，没有 CDN 或外部资源。轻量命令在阶段结束后生成看板，并复制到 `product/dashboard.html`。

## 与 BPQ 执行器的关系

BPQ `agent-coder` 根据节点的 `assignedRole` 读取 `orchestration-{role}.md`，将角色全文与节点契约、批准需求、AC、上游摘要、文件范围、验收命令和 worktree 路径组成 stdin 提示词。角色目录由 `ORCH_AGENT_ROLES_DIR` 指定，默认是服务进程工作目录下的 `.claude/agents`；缺失角色文件必须报配置错误。

BPQ 的真实运行进度写入既有会话和 SQLite 审计，通过 SSE `session.chunk` 展示；产物从 BPQ「查看产物」面板访问。本地 `dashboard.html` 仅属于轻量命令资产，不作为 BPQ 面向用户的独立界面。

## 确定性执行夹具

`scripts/agent-fixture.mjs` 只用于自动化测试，不是生产缺失模型时的回退。执行器在 worktree 启动进程，配置时应使用夹具的绝对路径，避免相对路径随子进程工作目录变化：

```sh
export ORCH_AGENT_CMD="node /绝对路径/BPQ/scripts/agent-fixture.mjs"
node scripts/agent-fixture.mjs --version
```

版本输出为 `agent-fixture 1.0.0`。普通执行从 stdin 读取完整提示词，在实际 `process.cwd()` 内按文件范围生成确定性内容。未给具体文件路径时生成 `README.md`、`package.json`、`src/index.mjs`、`agent-output.txt`，可直接运行 `npm start`、`npm test`，无需安装依赖。若只指定部分文件，夹具只生成这些产物；`package.json` 只有在范围中指定时才生成。提示词中的工作目录声明不会覆盖实际写入边界；越界路径和链接写入会被拒绝。

| 环境变量 | 测试行为 |
| --- | --- |
| `FIXTURE_FAIL=1` | 写入约一半产物后 stderr 报错，退出码 1 |
| `FIXTURE_FAIL_UNTIL=N` | 用工作目录内按任务区分的 `.agent-fixture-attempt-*.txt` 记录次数，前 N−1 次失败，第 N 次成功 |
| `FIXTURE_AC_FAIL=1` | 产物写入成功、退出码 0；生成失败状态和 `agent-ac-failed.test.mjs`，`node --test` 失败；生成的 package.json 的 `npm test` 也失败 |
| `FIXTURE_SLEEP_MS=毫秒数` | 输出开始日志后等待，用于测试超时终止和并发 |

验收失败模式的额外测试文件及重试状态文件是测试控制产物。后续正常执行会将已有失败测试改为通过状态。夹具分段输出中文日志，供执行器测试验证流式事件；它不能保证任意自定义验收命令都会失败，测试应明确使用 `node --test` 或夹具生成的 `npm test`。
