# HumanEval 开源基准试点：编排流程 vs 单次模型调用

> 日期：2026-12-15。数据集：[openai/human-eval](https://github.com/openai/human-eval)（MIT），
> 随附副本 `workflow-orchestrator/scripts/benchmarks/HumanEval.jsonl.gz`（164 题）。
> 模型：`deepseek-v4-pro` 与 `deepseek-flash`，均为真实 DeepSeek API。
>
> **注（2026-12-28）**：`native-api` 默认模型已统一为 `deepseek-v4.1-flash`（不再默认 v4-pro）；本文的 v4-pro 结果为历史记录，保留原文。

## 1. 基准、任务与隔离方式

- 采样：从 HumanEval 164 题中按固定步长取 20 题（索引 0, 8, 16, …, 152），不是挑题，也不是单次演示。
- 每题把官方 prompt 变成一份最小设计规格（1 个模块 `solution.py`、1 条需求、1 条验收），
  经编排器生成计划（每题 14 个节点）、执行实现、`P3.GATE` 运行测试、产物快照后完成。
- 官方隐藏测试由脚本放在每次运行的 worktree 之外，作为 `P3.GATE` 命令执行；
  模型的 `read_file`/`list_dir` 工具只能访问 worktree，读不到测试文件。
- 编排器配置：真实 API；关闭人工门禁/安全检查/QA 审计（只保留计划→实现→门禁主链路），
  `maxReworkIterations=2`，以 `P3.GATE` 的隐藏测试通过为唯一成功标准。
- 基线：同一模型、同一批任务、同一个隐藏测试，但只用**一次** Chat Completions 调用生成 `solution.py`，
  不经过计划、任务拆解、门禁、返工或产物流程。
- 对两个模型分别运行流程与基线；Flash 基线额外重复 5 次，观察模型自身波动。

## 2. 确定性校验（与模型无关）

- 用 HumanEval 官方 `prompt + canonical_solution` 对同样的隐藏测试检查器做全量校验：
  **164/164 通过**（失败 0）。
  这说明测试运行器、共享命名空间、入口函数解析与隐藏测试封装本身是正确的，
  后续失败应归因于生成实现，而不是测试工具。

## 3. 结果（同一批 20 题）

### 3.1 deepseek-v4-pro

| 指标 | 编排流程 | 单次调用基线 |
| --- | ---: | ---: |
| 通过 | 20/20 | 20/20 |
| 返工轮次合计 | 0 | — |
| 总费用（USD） | $0.2361 | $0.0064 |
| 20 题总耗时 | 658.4s | 36.4s |

Pro 的单次调用基线已经 20/20，流程无法在这批题上体现正确率增益；流程代价约 37× 费用、18× 耗时。

### 3.2 deepseek-flash

**单次调用基线（5 次重复）：** 1:20/20；2:19/20（HumanEval/32）；3:20/20；4:18/20（HumanEval/32, HumanEval/40）；5:20/20。

- 合计 97/100 题次通过。
- 失败集中在 `HumanEval/32`（find_zero，2/5 次）与 `HumanEval/40`（1/5 次），说明单次调用结果本身有波动。
- 其中一次 19/20 的基线：失败 `HumanEval/32`，20 题费用约 $0.0038。

| 指标 | 编排流程（1 次） | 单次调用基线（取 19/20 那次） |
| --- | ---: | ---: |
| 通过 | 20/20 | 19/20 |
| 返工轮次合计 | 1 | — |
| 总费用（USD） | $0.3272 | $0.0038 |
| 20 题总耗时 | 361.5s | 12.7s |

流程这一次在 `HumanEval/32` 上先被门禁拦下、经过 1 轮返工后通过（该题流程费用约 $0.0369）。
但流程只重复了 1 次，不能把 20/20 当作稳定收益；需要重复实验才能估计流程对波动的真实影响。

### 3.3 配对观察

- **Pro：** 流程与基线都 20/20，该基准对 Pro 已饱和，不能证明流程在正确率上优于单次调用。
- **Flash：** 基线在 100 个题次中失败 3 次（`/32` 两次、`/40` 一次）；流程唯一一次运行通过并在 `/32` 触发 1 次门禁返工后修复。
  这是流程修复能力的初步证据，但样本小、流程只跑了 1 次，需要更多重复与更大的基准来确认。
- 两种模型下，流程都提供了计划、隔离 worktree、门禁缺陷证据与产物快照；基线只产生代码文件。

## 4. 解释与边界（不要过度解读）

- HumanEval 只测单文件函数题，不覆盖多模块协调、规格规划、跨切片接口、缺陷派单与打包交付；
  这解释了为什么「复杂案例一」暴露出 HumanEval 看不出的问题。
- 本次流程配置关闭了 QA/安全/人工门禁，以便只隔离主链路；它不是对完整产品流程所有能力的评估。
  打包门禁在 HumanEval 规格中不触发（本轮规格没有「一键运行交付包」约束）；它由
  `verify/quality-guards.verify.ts` 的纯函数与门禁集成断言覆盖。
- 模型调用有随机性：Flash 同一基线的 5 次重复结果为 20、19、20、18、20；
  因此单次 20/20（包括流程那一次）都不能当作稳定结论，至少应重复多次并报告均值/区间。
- 流程在该基准上的固定开销很大（Pro：约 37× 费用、18× 耗时；Flash：对比失败率高的基线更高）；
  这是为了计划、隔离、门禁、产物与审计能力付出的成本，不适合只追求单文件生成速度的场景。
- 官方隐藏测试虽然经过官方 canonical solution 校验，但这些测试是轻量算法题，不等价于真实项目验收。

## 5. 下一步：项目级、可重复的开源基准

要继续“验证流程有效性而不是模型抽奖”，应选择**项目级、带隐藏测试、有区分度**的开源基准，并重复多次：

- [NL2Repo-Bench](https://github.com/multimodal-art-projection/NL2RepoBench)：从自然语言需求、空工作区生成可安装仓库，
  最贴近“复杂方案 → 成品”；官方 runner 使用 Docker/OpenHands，需要容器环境，并要求把交付包检查扩展到 Python 打包方式。
- [Commit0](https://github.com/commit-0/commit0)：按库规格与测试从零实现，强调长程多模块；需要把隐藏测试/规范接入并注意许可证。
- [ProjDevBench](https://github.com/zsworld6/projdevbench)：从高层规格构建完整可执行仓库，MIT；官方评测使用容器化 Online Judge + 评审。

本机目前没有 Docker（`docker --version` 不可用），所以这些官方 runner 还不能直接跑；
下一步要么安装 Docker 后对接 NL2Repo-Bench，要么先实现一个无容器的项目级适配器（含 Python 打包门禁），
并以隐藏测试通过率、返工/失败原因分布、门禁命中率、一键运行率、费用与时长作为指标。

## 6. 复现

```powershell
cd workflow-orchestrator
node --experimental-transform-types scripts\bench-humaneval.mts --limit 20 --step 8 --offset 0 --model deepseek-v4-pro
node --experimental-transform-types scripts\bench-humaneval.mts --limit 20 --step 8 --offset 0 --model deepseek-flash
node --experimental-transform-types scripts\bench-humaneval-baseline.mts --limit 20 --step 8 --offset 0 --model deepseek-v4-pro
node --experimental-transform-types scripts\bench-humaneval-baseline.mts --limit 20 --step 8 --offset 0 --model deepseek-flash
```

运行需要一个有余额的 DeepSeek Key；HTTP 402 是余额问题，不应计为模型失败（本报告中相关被中断的运行已重跑或用余额恢复后的结果）。
官方解全量校验（不调用模型）也可用同一隐藏测试检查器复现；结果文件见下方证据。

## 7. 原始证据

- Pro 流程：[humaneval-pipeline.json](humaneval-pipeline.json)
- Pro 基线：[humaneval-baseline.json](humaneval-baseline.json)
- Flash 流程：[humaneval-flash-pipeline.json](humaneval-flash-pipeline.json)
- Flash 基线（19/20 那次）：[humaneval-flash-baseline.json](humaneval-flash-baseline.json)
- Flash 基线 5 次重复汇总：[humaneval-flash-baseline-runs.json](humaneval-flash-baseline-runs.json)
- 官方解校验：[humaneval-canonical-sanity.json](humaneval-canonical-sanity.json)
