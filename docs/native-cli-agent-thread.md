# 原生 CLI Agent 线程（OpenCode CLI × agent-coder 执行桥）

> 2026-12-28 · 补齐「执行线程」短板：把节点执行从「受限 native-api 工具回路」扩展到 **本机原生 CLI Agent**
> （OpenCode CLI：`opencode run --format json --auto -m opencode-go/deepseek-v4.1-flash <prompt>`），
> 仍在隔离 git worktree 内执行，仍受文件范围、预检人工门禁、验收命令与流式会话约束。

## 1. 为什么

- 之前的执行线程是受限原生 API 工具回路（`read_file / list_dir / write_file / run_node`），虽可控但不是完整 CLI 编码线程。
- `agent-coder` 执行桥本身已具备：隔离 git worktree、角色提示词、stdin 传入提示词、stdout/stderr 流式入会话、单任务超时与进程树终止、三轮失败反馈、成功率门禁（`gateCommand`）。
- 本轮把「原生 CLI Agent」接进这条执行桥：**OpenCode CLI**（本机桌面端自带 `opencode-cli.exe`，支持 `run --format json --auto --model <provider/model> <message>`，完整工具调用轨迹与会话记录）。

## 2. 接入方式

```text
编排器 executeCoderNode (agent-coder)
  └─ executeAgentCoder：spawn ORCH_AGENT_CMD（cwd = 隔离 git worktree；提示词写 stdin；stdout 逐块写入会话并 SSE 推送）
       └─ scripts/opencode-cli-agent.mjs   ← 包装器（本仓库）
            └─ opencode-cli.exe run --format json --auto --model opencode-go/deepseek-v4.1-flash "<提示词>"
                 └─ 原生 CLI Agent 在 worktree 内读写/执行命令 → JSONL 事件流 → 原样透传 stdout → 会话块
  └─ 节点成功 → 运行 gateCommand（如 node --test …），失败进入三轮反馈/重试
```

环境变量（启动 `workflow-orchestrator` 服务前设置）：

| 变量 | 说明 |
| --- | --- |
| `ORCH_AGENT_CMD=node <repo>/scripts/opencode-cli-agent.mjs` | 让 agent-coder 执行桥调用包装器（`--version` 返回 `opencode-cli-agent 1.0.0 (native CLI agent thread · OpenCode CLI)`，`GET /api/agent-engine/health` 可查） |
| `ORCH_AGENT_MODEL=deepseek-v4.1-flash` | 包装器自动补 `opencode-go/` 前缀；`GET /api/agent-engine/health`、预检门禁与会话模型字段可见 |
| `ORCH_AGENT_TIMEOUT_MS=600000` | 单任务超时（默认 30 分钟） |
| `ORCH_AGENT_CONCURRENCY=1` | 同一运行并发上限 |
| `OPENCODE_CLI_PATH`（可选） | 显式指定 `opencode-cli.exe`；默认查找 `%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe`、`%APPDATA%\rune-opencode.stable\cli\*\opencode-cli.exe` 或 PATH |
| `OPENCODE_CLI_CMD`（测试用） | 完整命令前缀（如 `node fake-cli.mjs`），离线夹具用 |

`scripts/opencode-cli-agent.mjs` 契约：

- `--version` → 打印版本并退出 0（健康检查用，离线可测）；
- 否则读取 stdin 完整提示词 → `opencode run --format json --auto --model <model> <prompt>`，cwd 保持为 worktree；
- stdout / stderr 原样透传（执行桥按块写入 `session_messages` 与 SSE `session.chunk`）；退出码原样透传；
- CLI 不存在 → 退出码 127 + 明确错误（执行桥记为失败并保留错误原文）。

## 3. 实跑：`run-25ae996f`（WF-004 v1.0，2026-12-27T20:17Z）

- 工作流：`wf-0a3b0f41`（WF-004「原生 CLI Agent 线程 — 商品详情相似商品推荐」），版本 `ver-2c3c6f23`
- 工作区：`ws-098afc12`（校园集市 v2 产物为基线提交 `b038282`，113 个文件）
- 图：`START → P2.T1（executorKind=agent-coder, capabilityId=agent-coder）→ DONE`；试运行通过、锁版 v1.0
- 规格：`FR-01` 商品详情页 `/products/:id` 新增「相似商品推荐」区块（同分类、已发布、非当前商品，价格升序最多 3 件；无则不渲染；只改 `src/web/**`）；`AC-01` 执行 `node --test --test-force-exit --test-timeout=30000 test/ui-smoke.test.mjs test/marketplace-v2.test.mjs` 退出码 0
- 执行：启动后先进入**预检人工门禁**（`human_gate`：任务数 1 / 并发 1 / 超时 600000ms / 命令 `node …opencode-cli-agent.mjs` / 模型 `deepseek-v4.1-flash`），操作员批准后运行
- 结果：**succeeded**；`P2.T1` `executorKind=agent-coder`、`status=succeeded`、`gatePassed=true`、`exitCode=0`、`durationSec≈31.5`、`model=deepseek-v4.1-flash`；会话 27 条消息（角色提示词 → CLI JSONL 工具/文本事件流）
- CLI 实际改动（`git diff`）：`src/web/pages.mjs` `pageProductDetail` 新增 `similar` 查询（`category = ? AND status='published' AND id != ? ORDER BY price_cents ASC, id ASC LIMIT 3`）与 `similarHtml` 区块（`data-section="similar-products"`），无同分类商品时不渲染
- 门禁：`ui-smoke.test.mjs` + `marketplace-v2.test.mjs` **11/11 通过**；另行验证：插入同分类商品后 `/products/1` 出现「相似商品推荐」并列出该商品，无同分类商品的 `/products/2` 不出现该区块（截图 `送审/04-验收材料/screenshots/20-similar-products-1440.png`）
- 产物快照：`product-manifest.json` 113 文件 / 573,771 字节，`acResults: passed`
- 费用：编排器 `spentUsd = 0`（CLI 线程走 OpenCode 订阅额度，不经 native-api 计费；CLI 事件里可见 `tokens: input 142 / output 235 / cache.read 25600`）

## 4. 验证

- `verify/opencode-cli-agent.verify.ts`（离线夹具，不调用真实模型/CLI）：`--version` 契约；stdin 提示词 → `opencode run --format json --auto -m opencode-go/deepseek-v4.1-flash <prompt>`；执行桥 cwd 透传；`--model` 转发与默认前缀；退出码透传；缺失 CLI → 127 明确报错。
- `verify/agent-coder-bridge.verify.ts`（已有）：agent-coder 执行桥三轮反馈、超时杀进程树、并发 1、缺失 CLI 失败、预检门禁、产物快照全链路（用 `scripts/agent-fixture.mjs` 离线夹具）。
- 证据文件：`送审/04-验收材料/native-cli-thread/`（`spec.md`、`demo-result.json`、`attempt-P2T1.json`、`cli-events-summary.txt`、`session-transcript.txt`、`diff.patch`）。

## 5. 实跑 2：多波次并行（`run-fb82f399`，WF-006 v1.0，2026-12-27T20:48Z）

验证「多节点 + 多波次 + 并行 + 门禁」整条链路都能由原生 CLI 线程执行（`ORCH_AGENT_CONCURRENCY=2`，`maxParallelWorkers=2`）：

- 工作流 `wf-e1ab319b`（WF-006，版本 `ver-ef91cc9c`），工作区 `ws-ddc5f8e6`（v2 产物为 git 基线 `b59e1946`）
- 规格：3 条 FR / 3 条 AC（`multi-spec.md`）
  - FR-01 前端：商品详情「相似商品推荐」区块（`src/web/**`）
  - FR-02 领域：`src/search/related.mjs` 导出 `findSimilarProducts(db, productId, limit = 3)` + `test/search-related.test.mjs` 单元测试
  - FR-03 集成：`src/web/pages.mjs` 复用 `findSimilarProducts`（移除内联 SQL）+ `test/similar-products.test.mjs` 端到端测试
- 图（2 波 + 门禁）：`START → { A(前端) ∥ B(领域+单测) } → C(集成+端到端) → GATE(gate_shell) → DONE`；试运行通过、锁版 v1.0；预检 `human_gate`（任务数 3、并发 2、超时 600000ms、OpenCode CLI、deepseek-v4.1-flash）批准后执行
- 时间线（UTC）：20:48:48 批准 → **A 与 B 同时启动（并行重叠=true）**：B 18s 完成（`succeeded, gatePassed=true`）、A 71s 完成（`succeeded, gatePassed=true`）→ 20:50:00 C 启动、26s 完成（`succeeded, gatePassed=true`）→ 20:50:28 `CLI.GATE`（`tool:shell`）运行 4 个测试文件、11s 通过 → 20:50:36 **succeeded**；全程约 1 分 48 秒，`spentUsd=0`
- 改动（`git diff --stat`）：4 文件 +285/−1 —— `src/search/related.mjs`（新增 38 行）、`test/search-related.test.mjs`（+109）、`test/similar-products.test.mjs`（+120）、`src/web/pages.mjs`（+19/−1，`import { findSimilarProducts } from '../search/related.mjs'` 并调用 `findSimilarProducts(db, p.id, 3)`）
- 验收：门禁 `CLI.GATE` 通过（`ui-smoke + marketplace-v2 + search-related + similar-products`）；另行在 worktree 跑全量 `node --test`：**81 个用例全部通过**（原 73 + 新增 8）；产物清单 116 文件 / 584,122 字节，`acResults: passed × 3`
- 证据：`送审/04-验收材料/native-cli-thread/multi-result.json`、`multi-spec.md`、`multi-diff.patch`、`multi-run.log`

## 6. 边界

- 单节点（run-25ae996f）与 2 波 3 节点 + 门禁（run-fb82f399）已 succeeded；整案（run-1a9e8c24，24 个 task 全切 CLI）见 §7——**代码交付全部成功但最终门禁未收敛**。45 节点校园整案默认模板仍走 native-api 工具回路。CLI 线程直接改 worktree，没有 native-api `write_file` 那样的 fileScope 硬拦截（靠提示词约束 + 测试门禁兜底）。
- OpenCode CLI 用本机已登录的 OpenCode 订阅（`opencode-go`），不经 `OPENCODE_API_KEY`；其费用不进入编排器 `spentUsd` 统计。
- `opencode run` 的提示词作为命令行参数传入（受 Windows 32K 命令行长度限制）；超长提示词需要改为文件/会话续写方式。

## 7. 实跑 3：整案（`run-1a9e8c24`，WF-007 v1.0，2026-12-27T21:36Z → 2026-12-28T00:08Z）

**结论先说**：24 个 task 节点全部交由 OpenCode CLI（`deepseek-v4.1-flash`，并发 3，超时 900s）执行，**第一轮即全部 succeeded**（产物快照 175 文件 / 1,280,010 字节，比 v1 的 112 文件 / 492 KB 大得多）；但 **`P3.GATE` 连续 4 次失败（4 轮返工）未能收敛**，第 4 次返工（整包回退重跑）进行中由人工取消（`cancelled`）。`spentUsd=0`。

- **配置**：空 git 工作区 `ws-45f7a98a`（基线 `155d11a7`，仅 `.gitkeep`）→ `import-requirements`（`microservice_hardened` / `structural` / `maxParallelWorkers=3`）→ `draft-graph` 把 24 个 task 改为 `agent-coder` → `trial` 通过 → 锁版 `ver-7f7143bd` v1.0 → `POST /api/runs`；服务端 `ORCH_AGENT_CMD=node scripts/opencode-cli-agent.mjs`、`ORCH_AGENT_MODEL=deepseek-v4.1-flash`、`ORCH_AGENT_CONCURRENCY=3`、`ORCH_AGENT_TIMEOUT_MS=900000`，`maxReworkIterations=6`，`supervised`；预检 `human_gate` 列明 24 个任务 / 并发 3 / 超时 / 命令 / 模型后批准。
- **时间线（UTC）**：21:36:56 `P1.T1` 启动（7m51s，第 1 轮 P1 通过）→ 22:50:44 `P3.GATE` #1 失败（**首轮全量仅约 1 小时 14 分**）→ 23:11:01 #2 失败（局部回退 20 分钟）→ 23:37:54 #3 失败（27 分钟）→ 00:01:24 #4 失败 → 整包回退（36 节点）→ 00:08:36 人工取消；全程 2 小时 32 分。
- **执行统计**：`agent-coder` 共 101 次尝试（92 succeeded；1 次超时：`P2.W3.LEAD` #1 900s 终止后 #2 成功；4 次为取消瞬间被中止的 26s 尝试；其余为条件跳过节点的空尝试）；累计智能体执行 221 分钟、平均 131s/次。各波（W1–W6）的 LEAD/JOIN 与 15 个 P2.T* 切片在首轮均按依赖完成。
- **首轮产物快照**（`P2.CKPT` 提交 `ba6d0265`，已打包 `native-cli-thread/…-wf007-run-1a9e8c24-p2-snapshot.zip`）：175 文件 / 1.28 MB；`src/web/` 为多文件结构（`app.mjs`、`router.mjs`、`routes/*.mjs`、`pages/*.mjs`、`images/*.mjs` 等）；**产物自带 34 个测试全部通过（`node --test` 34/34，4s）**；独立浏览器门禁 **FAIL**：页面/登录/`sqlite-baseline PASS(21 tables/4 rows)` 通过，但 **`/products 搜索前没有可加购商品`**（空库没有种子商品）→ 搜索/加购/下单 SKIP。
- **门禁失败原因（4 轮返工后仍存在的 4 类缺口，详见 `full-defects.json`）**：

| 缺陷 | 归属 | 门禁检查 | 说明 |
| --- | --- | --- | --- |
| `BUG-R1-02` | P2.T15 | `package.json` 的 `scripts.test` 缺 `--test-force-exit / --test-timeout=30000` | CLI 线程把 test 脚本写成 `node --test`，4 轮返工都未改 |
| `BUG-R1-03` | P2.T15 | AC-01 验收测试「未导入任何已存在的生产模块」 | CLI 线程写的是**黑盒 HTTP 集成测试**（spawn 真实服务 + fetch），门禁启发式要求测试文件直接 import 生产模块 |
| `BUG-R1-04` | P2.T15 | AC-11 验收测试「没有发起 HTTP 请求（缺少 fetch/http.request）」 | `ui-smoke.test.mjs` 通过 `../test-support/harness.mjs` 封装 fetch，启发式只在测试文件本身找 `fetch/http.request` |
| `BUG-R1-05/06/09` | P2.T12 | 浏览器门禁：`/products 搜索前没有可加购商品`、`缺少可用的加购控件` | 空库未预置种子商品（`web-seed-guidance` 只覆盖了 native-api 提示词，未进入 CLI 线程的角色提示词） |
| `BUG-R1-08` | P2.STD | `src/index.ts` 未产生可核验产物 | CLI 线程把集成入口写成说明文档/其他文件，`artifact` 证据缺失 |
| 已核销 | P2.T10 | 首轮 `src/data/**` 只交付了说明性文件 + 缺 artifact 证据 | 返工后产物补齐（`BUG-R1-01/07` 于 23:11 verified） |

- **解读（如实）**：
  1. **CLI 线程能写整案**：24/24 task、约 1h14m 首轮全量、175 文件、自写 34 测试全过——编码能力与并行吞吐没问题（走 OpenCode 订阅，`spentUsd=0`）。
  2. **卡在验收契约，不是卡在写代码**：4 类缺口全部是「验证启发式 / 提示词契约」与「CLI 智能体的自然产出形态」不一致（黑盒测试 vs import 启发式、harness 封装 fetch、package.json 标志、空库种子商品提示词未进 CLI 角色模板、`src/index.ts` 产物形态）。这恰好印证了 编排器的论点：**运行成功 ≠ 通过门禁**；门禁的启发式也必须被验证（否则会陷入“合法产物被反复打回”的返工死循环）。
  3. **可行动的修复方向**（下一步）：把门禁契约写进 `agent-coder` 角色模板 / 缺陷简报（test 脚本标志、测试文件形态或接受 harness 封装、空库种子商品、`src/index.ts` 真实入口）；把 `detectAcceptanceGaps` 的「HTTP 请求 / 导入生产模块」启发式放宽为「测试文件或它 import 的本地 helper 满足」；对本轮产物的人工复核结论：自写 34 测试全过，但独立浏览器门禁确实抓到了“空库首屏无商品可买”的真实缺口——门禁判罚方向正确。
- **证据**（`送审/04-验收材料/native-cli-thread/`）：`full-result.json`（运行/节点/101 次尝试/门禁尝试）、`full-defects.json`（9 条缺陷 × 4 轮）、`full-run.log`（监控时间线）、`full-ac-tests.log` + `full-ac-tests-summary.json`（快照 34/34）、`full-browser-gate.log`（门禁 FAIL 明细）、`…-p2-snapshot.zip`（175 文件首轮快照）。

## 8. 多 CLI 原生线程包装器与门禁契约对齐（2026-12-28）

### 8.1 四个包装器（同一执行桥契约）

`agent-coder` 执行桥只认一个命令（`ORCH_AGENT_CMD=node <repo>/scripts/<provider>-cli-agent.mjs`）与一份 stdin 提示词；
各包装器负责把提示词与模型/额外参数转成对应本机 CLI 的调用形态，并把 stdout/stderr 原样流式透传、退出码原样返回。

| Provider | 包装器 | 调用形态 | 提示词通道 | 模型 | 环境变量覆盖 |
| --- | --- | --- | --- | --- | --- |
| OpenCode CLI | `scripts/opencode-cli-agent.mjs` | `opencode-cli run --format json --auto --model <model> <prompt>` | 命令行参数 | `--model opencode-go/<m>` | `OPENCODE_CLI_PATH/CMD/MODEL/ARGS` |
| Claude Code | `scripts/claude-cli-agent.mjs` | `claude -p --dangerously-skip-permissions --output-format stream-json --verbose [--model <m>] [extra]` | **stdin**（`-p` 读 stdin） | `--model <m>` | `CLAUDE_CLI_PATH/CMD/MODEL/ARGS` |
| OpenAI Codex CLI | `scripts/codex-cli-agent.mjs` | `codex exec --json --full-auto --skip-git-repo-check [-m <m>] [extra] -` | **stdin**（`-`） | `-m <m>` | `CODEX_CLI_PATH/CMD/MODEL/ARGS` |
| Gemini CLI | `scripts/gemini-cli-agent.mjs` | `gemini -p <prompt> --yolo [-m <m>] [extra]` | 命令行参数 | `-m <m>` | `GEMINI_CLI_PATH/CMD/MODEL/ARGS` |

- 后三者的共享实现在 `scripts/cli-agent-core.mjs`：`--version` 健康检查、stdin 读取提示词、`--model` 优先于 `<PREFIX>_CLI_MODEL`、额外参数、缺失 CLI → 127、空提示词 → 2、退出码透传、信号转发。
- 离线回归 `verify/multi-cli-agent.verify.ts`（临时假 CLI 夹具）：逐 provider 验证 `--version`、参数顺序、stdin/argv 提示词通道、`--model` 覆盖、额外参数、stdout/stderr 透传、退出码 7 透传、缺失 CLI → 127、空提示词 → 2。
- 探测：`bpq engines`（`src/cli/detect-agents.ts`）扫描 12 个候选（opencode / claude / codex / gemini / cursor-agent / qwen / kimi / copilot / aider / goose / amp / crush）并显示各自版本与是否已有包装器，同时展示编排器当前执行引擎；`BPQ_CLI_CANDIDATES_JSON` 用于离线回归注入。
- **边界**：本机只安装了 OpenCode CLI，三个新包装器按官方 CLI 接口实现并以假 CLI 夹具验证，**未做真实模型实跑**；参数形态可被 `*_CLI_ARGS` 覆盖以适配版本差异。

### 8.2 门禁契约对齐（整案 `run-1a9e8c24` 复盘后的修复）

- **提示词**（`workflow-orchestrator/src/engines/agent-prompt.ts` · `formatVerificationContract`）：`buildAgentTaskPrompt` 为每个任务追加「宿主门禁契约」——交付形态（禁止只交说明文档；`src/index.ts` 必须是真实入口）、`package.json` `scripts.test` 必须含 `--test-force-exit --test-timeout=30000`、验收测试顶部必须直接 import 至少一个生产模块、空库种子商品（3–5 件已发布且库存 > 0，写入 SQLite）、浏览器 Web 契约（五页面、登录表单 `studentId/name`、`keyword` 搜索、加购/下单控件、未登录引导）、SQLite 持久化契约。非可运行规格不追加。该契约同时作为返工时的提醒。
- **启发式**（`workflow-orchestrator/src/engines/certifier.ts`）：
  - `collectLocalHelperContent`：对测试文件 import 的本地 helper（`test-support/`、`helpers/`、`harness` 等，深度 ≤ 2，跳过 `test/` 与 stub/fake/mock）聚合内容，再做浏览器 UI 测试检查——harness 里封装 `spawn`/`fetch`/`src/web/server.mjs` 的合法写法不再被误判；
  - 黑盒集成测试豁免：凡「启动真实 HTTP 服务 + 真实 HTTP 请求 + 引用真实 Web 入口」的 AC 测试（无论是否浏览器 UI AC），可不直接 import 生产模块——「未导入任何已存在的生产模块」不再误伤黑盒测试；但 stub/fake/mock、`test/` 下辅助实现、只调 render 的假 UI 测试、缺登录表单断言的 UI 测试、只 fetch 不启动服务的假集成测试仍被拒绝。
- **回归** `verify/cli-contract.verify.ts`：契约提示词必含项；黑盒 HTTP 测试通过；假集成测试被拒；helper 封装浏览器测试通过；缺登录表单断言被拒；stub 与 `test/` helper 仍被拒。
- **服务重启后重跑整案 CLI 线程**：工作流 WF-009（`wf-1dbbaa4f`）、运行 `run-e445001c`（2026-12-28T01:39Z 起）。注意：上一轮被取消的 4 次尝试把 `agent-coder` / `tool:shell` 能力熔断器打开，重启后校验直接报「能力已熔断」；通过 `POST /api/capabilities/agent-coder/probe` 与 `POST /api/capabilities/tool:shell/probe` 重新探测复位后校验通过（探测成功会忽略 probedAt 之前的旧失败）。实测提示词已包含契约（`prompt chars 9736 · 宿主门禁契约: true · 空库种子商品: true · test-force-exit: true · 直接 import: true`）。
- **重跑结果**：见验收报告 §17（与 `送审/04-验收材料/native-cli-thread/r2-*`）。

## 9. 实跑 4（R2）：契约对齐后的整案重跑（`run-e445001c`，WF-009 v1.0，2026-12-28）——**succeeded**

**结论**：把「宿主门禁契约」写进提示词并放宽 helper/黑盒测试启发式（§8）后，在全新空 git 工作区重跑整案 CLI 线程：**第 1 轮全部成功，返工 0，`P3.GATE` 一次通过（15 条 AC + 独立浏览器门禁），97 分钟收敛，`spentUsd=0`。**

- 工作区 `ws-c3b17380`（空基线 `1b0a8544`）→ WF-009 `wf-1dbbaa4f` / `ver-217da22e` v1.0（24 个 task 全切 `agent-coder`，并发 3、超时 900s、`deepseek-v4.1-flash`）→ 预检 human_gate 批准（01:39:01Z）→ 完成（03:16Z），全程 **97 分钟**。
- 尝试：27 次（`agent-coder` + `tool`）——25 succeeded · 1 failed · 1 skipped。唯一失败：`P2.W2.LEAD` #1 超过 900s 被终止，#2 成功（该节点本轮只写波次契约文档）；`P2.EXT` 条件跳过；其余 22 个 task 全部一次通过。累计 agent 执行 115 分钟、平均 301s/次。
- 门禁：`P3.GATE` #1 succeeded（23s）「门禁通过（AC 验收命令（15 条）；独立浏览器验收通过）」；`P3.SC` 自检 171 个改动文件覆盖 15 项 AC；缺陷台账 **0 条**；产物清单 172 文件 / 1,196,870 字节，`acResults` 15/15 passed。
- 独立复验（`P3.CKPT` `ab4451c4` 快照，172 文件 / 1,221,109 字节）：解压到临时目录跑 `node --test` → **43/43 通过**；独立浏览器门禁 → **PASSED: true**。
- 与 R1（§7）对比：R1 2h32m、4 轮返工未收敛（9 条缺陷）→ 人工取消；R2 **97 分钟、0 返工、一次通过**。同一模型、同一并发、同一门禁，差别只在「契约对齐」。
- 证据：`送审/04-验收材料/native-cli-thread/r2-*` 与 `complex-case-1-campus-marketplace-wf009-run-e445001c-final-snapshot.zip`；验收报告 §17。
