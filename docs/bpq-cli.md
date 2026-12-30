# bpq · 编排器命令行（CLI）

> 编排器的命令行入口：
> 工作台里能看的运行状态、门禁结果与验收报告，在终端里用 `bpq` 一条命令拿到，`--json` 可直接进脚本。

## 1 · 安装与调用

`bpq` 随 `workflow-orchestrator` 一起构建（`src/cli/bpq.ts` → `dist/cli/bpq.cjs`，CJS 单文件、保留 shebang），
`package.json` 已声明 `bin.bpq` 与 `"bpq"` 脚本：

```powershell
# 仓库根目录
npm --prefix workflow-orchestrator run build          # 生成 dist/cli/bpq.cjs
node workflow-orchestrator\dist\cli\bpq.cjs --help    # 或：cd workflow-orchestrator && npm run bpq -- --help
# 开发时免构建（Node 24 原生 TS 类型剥离）
node workflow-orchestrator\src\cli\bpq.ts --help
```

`bpq` 的查询命令对运行中的编排器（默认 `http://127.0.0.1:4190`）发 `GET` 请求、不改业务状态；`run-case` 会完整执行一次整案（导入→锁版→运行→审计留痕），`extensions run` 会向审计台账追加一条记录，`bench` 只读本地结果文件（无需工作台）。共 **14 个命令**。

## 2 · 连接与认证

| 项 | 取值 |
| --- | --- |
| 服务地址 | `--base-url <url>` → 环境变量 `ORCH_BASE_URL` → 默认 `http://127.0.0.1:4190` |
| 访问令牌 | `--token <token>` → `ORCH_TOKEN` → `ORCH_TOKEN_FILE` → `ORCH_DATA_DIR/web-access-token` → `<cwd>/workflow-orchestrator/.orchestrator/web-access-token` → `<cwd>/.orchestrator/web-access-token` → `<仓库>/.orchestrator/web-access-token` |
| 请求超时 | `--timeout <ms>`（默认 15000） |
| 机读输出 | `--json`（所有命令均支持） |

> 细节：Node 的 `fetch` 把 4190 视为禁用端口（bad port），所以 `bpq` 用 `node:http(s)` 发请求；`/api/health` 免鉴权，其余接口带 `Authorization: Bearer <token>`。

## 3 · 命令

| 命令 | 作用 | 主要输出 |
| --- | --- | --- |
| `status` | 工作台健康、执行引擎、基础设施与运行概览 | 版本 / 健康 / 运行时长 / 引擎（可用性·命令·模型·并发·超时）/ opencode-go·git·代理 / 资源计数 / 运行中与最近运行 |
| `engines` | 本机编码 CLI 探测 + 编排器当前执行引擎（无需 `--token` 也可只跑本机探测） | 12 个候选（opencode / claude / codex / gemini / cursor-agent / qwen / kimi / copilot / aider / goose / amp / crush）的可用性、版本首行、对应包装器；编排器引擎可用性/模型/并发/超时/命令；`--json` 含 `local` / `summary` / `serverReachable` / `serverEngine` |
| `templates`（别名 `cases`） | 内置案例 / 模板库 | 6 个预设的 id、名称、分类、推荐模板、从规格 Markdown 统计的 FR/NFR·AC·模块数 |
| `workflows` | 列出工作流 | 编号、id、标题、状态、当前版本、权限、更新时间 |
| `workflow <id\|code>` | 工作流详情（支持 `WF-002` 按 code 解析） | 目标、规模（需求/AC/节点/边）、执行线程分布、校验与试运行、AC 列表（含验收命令）、任务节点表（executor/capability/reqs/fileScope） |
| `runs [--limit N]` | 列出运行（按开始时间倒序，默认 10 条） | runId、工作流、版本、状态、进度、返工、花费、开始时间、耗时 |
| `run <runId>` | 运行详情 | 状态/返工/花费/tokens/时间/工作树/执行尝试统计、节点状态表、人工门禁与干预 |
| `gate <runId>` | 门禁结果 | 门禁节点（gate_shell / selfcheck）摘要、独立浏览器门禁、产物快照（文件数/字节/生成时间）、AC 验收表、**门禁判定** |
| `report <runId> [--out FILE]` | 生成 Markdown 验收报告 | 概览、门禁结果与 AC 表、节点执行表、智能体/工具尝试明细、人工门禁与干预；默认打印到 stdout |
| `run-case <spec.md> [选项]` | 一键整案运行器：导入规格 → 校验 → 默认切换全部任务到 CLI 线程（`--engine cli`）→ 试运行 → 锁版 → 启动运行 → 自动批准预算预检/重新执行人工门禁（写审计）→ 轮询到终态 → 门禁判定 | 工作区/工作流/版本/运行 ID、状态、节点进度、返工与花费、自动批准记录、AC 通过率、独立浏览器门禁、产物清单、ZIP 路径与**门禁判定**；门禁未通过退出 1 |
| `bench [--dir DIR]` | 本地读取 V-Bench v2.1 三评估轴结果（无需工作台） | 总览 / 套件表 / 两产物分层 / 三配置消融；全检出退出 0，有漏检或误报退出 1 |
| `extensions`（别名 `plugins`） | 扩展注册中心：插件列表与启用状态 | 总览（插件数 / 启用数 / 分类计数）、状态 / 分类 / id / 名称 / 版本 / 标签表、清单问题、插件目录 |
| `extensions run [id...] [--dir DIR]` | 对目录运行已启用插件（指定 id 时忽略启用状态） | 目录、执行统计、发现汇总（阻断 / 严重 / 轻微 / 提示）与判定（PASS / WARN / BLOCKED）、逐插件发现（规则 / 文件:行 / 提示）；**判定非 PASS 退出 1** |
| `presets [<id>]` | 多供应商 API 预设目录 | 列表：id / 名称 / 协议 / 区域 / 默认模型 / 密钥环境变量；`<id>` 详情：Base URL、环境变量、候选模型、说明 |
| `skills` | 技能库（`skills` 表，204 条 = 内置 4 + 技能卡 200） | 分类 / slug / 标题 / 使用次数 / 稳定时长（h） |

**退出码**：`0` 成功；`1` 命令执行失败（HTTP 4xx/5xx、401、连接失败、`gate` 判定未通过、`extensions run` 判定 WARN/BLOCKED、未知预设 id）；`2` 用法错误（未知命令/缺参数/非法选项/未知子命令）。

`gate` 的判定口径（与 `P3.GATE` 同源）：运行状态 `succeeded` + 所有门禁节点 `succeeded` + 产物清单里 AC 全部 `passed` + 门禁摘要未出现「独立浏览器验收失败」。产物清单 404（运行未结束/未发布快照）时只按运行与门禁节点状态判定，并在输出中标注「产物快照: 尚未生成」。

### `run-case` 一键整案

```powershell
bpq run-case specs\campus-market-v3.md `
  --workspace-root D:\runs\ws-v3 --engine cli `
  --max-rework 3 --parallel 3 --budget 20 `
  --out D:\runs\campus-v3.zip --json
```

| 选项 | 说明 |
| --- | --- |
| `--engine cli\|native` | 默认 `cli`：导入后把全部任务节点切到 `agent-coder`（调用本机 OpenCode CLI 线程，需工作台以 `ORCH_AGENT_CMD` 启动）；`native` 保留规划器默认的原生引擎 |
| `--workspace <id\|名称>` / `--workspace-root <目录>` | 复用已有工作区，或从已初始化 git 的空目录新建工作区（二选一） |
| `--workspace-name` / `--title` / `--verify` | 新工作区名称、工作流标题、验收命令（默认沿用工作区 `verifyCommand` 或 `node --test`） |
| `--max-rework` / `--parallel` / `--budget` | 最大返工轮次（3）、最大并行（3）、预算上限 USD（20） |
| `--timeout-seconds` | 整案等待上限（默认 14400 秒） |
| `--out <file.zip>` | 终态通过后自动下载产物快照 ZIP |
| `--json` | 输出机读摘要（进度日志始终写 stderr） |

自动批准口径：仅对 `kind=human_gate` 且问题包含「预算预检」「重新执行」或「编码智能体三轮验收失败」（同一问题只自动批准一次）的干预执行 `approve`，批准理由写入审计；其他人工干预会停止并提示到控制台处理。

`run-case` 与通用 Web 契约的离线回归分别是 `verify/run-case.verify.ts`（回环 HTTP 桩模拟完整链路、失败路径与 `--engine native` 不切换执行器）与 `verify/web-contract.verify.ts`（规格解析 + 提示词 + 跨领域 Edge 浏览器门禁）。

## 4 · 实例（真实运行 `run-fb82f399` · WF-006 多波次 CLI 线程）

```text
$ bpq status
编排器 v0.2.0 · http://127.0.0.1:4190
健康检查: ok · 已运行 14m36s（启动于 2026-12-27 21:36:41Z）
执行引擎: 可用 · opencode-cli-agent 1.0.0 (native CLI agent thread · OpenCode CLI) · 模型 deepseek-v4.1-flash · 并发 3 · 超时 900s
基础设施: opencode-go 已配置 · 默认模型 deepseek-v4.1-flash · git 就绪 · 代理 关
资源: 工作区 6 · 工作流 7 · 版本 5 · 运行 5 · 待处理人工门禁 0 · 模板/案例 6
并发槽: 0/4 活动 · 排队 0
运行中:
  run-1a9e8c24  WF-007  running  7/40 节点 · 返工 0
...
```

```text
$ bpq gate run-fb82f399        # 退出码 0
门禁 · run-fb82f399（WF-006 · v1.0）· 运行状态 succeeded · 返工 0

[CLI.GATE] gate_shell · succeeded · 尝试 1 · 摘要:
  门禁通过（node --test ... test/ui-smoke.test.mjs test/marketplace-v2.test.mjs test/search-related.test.mjs test/similar-products.test.mjs；独立浏览器验收通过): …
独立浏览器门禁: 通过（来自门禁摘要）
产物快照: 116 个文件 · 584122 字节 · 生成于 2026-12-27 20:50:35Z
AC 验收（3/3 通过）:
  id           结果  验收标准                     命令
  ...
门禁判定: 通过
```

完整输出样例见 `送审/04-验收材料/bpq-cli/`：
`status.txt`、`templates.txt`、`workflows.txt`、`workflow-WF-006.txt`、`runs.txt`、`run-run-fb82f399.txt`、`gate-run-fb82f399.txt`、`report-run-fb82f399.md`。

`bpq engines`（本机 CLI 探测；离线回归用 `BPQ_CLI_CANDIDATES_JSON` 注入夹具）：

```text
$ bpq engines
本机编码 CLI 探测（12 个候选 · 可用 1 · 有原生包装器且可用 1）:
id           状态    版本                                                        包装器（ORCH_AGENT_CMD）
opencode     可用    opencode-cli-agent 1.0.0 (native CLI agent thread · OpenC…  opencode-cli-agent.mjs
claude       未安装  —                                                           claude-cli-agent.mjs
codex        未安装  —                                                           codex-cli-agent.mjs
gemini       未安装  —                                                           gemini-cli-agent.mjs
…
接入方式：ORCH_AGENT_CMD=node <仓库>/scripts/<id>-cli-agent.mjs（opencode / claude / codex / gemini 有包装器；其余可作交互终端使用）

编排器当前执行引擎:
  可用 · opencode-cli-agent 1.0.0 (native CLI agent thread · OpenCode CLI) · 模型 deepseek-v4.1-flash · 并发 3 · 超时 900s
  命令: node …\scripts\opencode-cli-agent.mjs
```

## 5 · 回归门禁

`workflow-orchestrator/verify/bpq-cli.verify.ts`（已登记 `docs/reference-manifest.json` 的 `localAdditions`）用本机回环 HTTP 桩模拟编排器 API（Bearer 鉴权），离线验证 **14 组**用例：

1. `--version` / `--help` / 未知命令（退出 2）/ 缺少位置参数（退出 2）；
2. `status` 人读与 `--json`；
3. `templates`（FR/NFR、AC、模块数统计）；
4. `workflows` 与 `workflow WF-101`（按 code 解析）、`--json`；
5. `runs --limit`、`run run-bad`（失败运行、干预记录、花费格式）；
6. `gate`：成功运行退出 0、失败运行退出 1（运行状态 + AC 未通过原因）、无产物快照（404）不误判；
7. `report --out` 写文件与 stdout；
8. 401 未授权、连接被拒（临时端口关闭）错误提示与退出码 1；
9. 无 `--token` 时自动读取 `<cwd>/.orchestrator/web-access-token`；
10. `engines`：`BPQ_CLI_CANDIDATES_JSON` 注入夹具（可用 + 缺失），编排器不可达时仍输出本机探测（退出 0）；
11. `bench`：`--dir` 指定夹具 `vbench-v2.json` → 人读/`--json` 正常输出且退出 0；有漏检 → 退出 1；`--dir` 不存在 → 报错退出 1；帮助列出 `bench [--dir DIR]`；
12. `extensions`（别名 `plugins`）：列表与 `--json`、`run --dir` 缺陷目录退出 1（WARN + `[major]` 发现 + 提示）、干净目录退出 0（PASS）、未知 id 404、未知子命令退出 2；
13. `presets`：列表与协议计数、`<id>` 详情、`--json`、未知 id 退出 1；
14. `skills`：技能库列表与 `--json`。

```
[PASS] bpq-cli: 14 组用例（帮助/用法、status、engines、templates、workflow(s)、run(s)、gate 通过/失败/无快照、report、401/断连、令牌文件自动发现、bench 三评估轴结果/漏检退出码/缺文件报错、extensions 列表/审计退出码/别名/404/未知子命令、presets 列表/详情/未知 id、skills）
```

## 6 · 扩展与预设实例

```text
$ bpq extensions
扩展注册中心 · 89 个插件（已启用 89）· 目录: …\plugins
分类: verification 31 · quality 35 · documentation 8 · workflow 14 · integration 1
状态  分类          id                     名称                          版本    标签
...

$ bpq extensions run --dir 送审\04-验收材料\unzipped-product
扩展审计 · 2026-12-28 … · 目录: …\unzipped-product
执行: 89 个插件（成功 89 · 失败 0）· 用时 …
发现: … 条（阻断 … / 严重 … / 轻微 … / 提示 …）· 判定 …
...

$ bpq presets
API 预设目录 · 36 个预设 · 模型 89 · 本地 3
协议: openai-compatible 33 · anthropic-messages 1 · gemini 1 · ollama 1
id            名称                         协议               区域  默认模型                     密钥环境变量
opencode-go   OpenCode Go（订阅直连）        openai-compatible  国际  deepseek-v4.1-flash          OPENCODE_GO_API_KEY
...
```

真实输出样例见 `送审/04-验收材料/extensions/`（`extensions-list.txt`、`extensions-run-product.txt`、`presets.txt`、`presets-deepseek.txt`、`skills.txt`）与 [\`extensions.md\`](extensions.md)、[\`api-presets.md\`](api-presets.md)。

> `bench` 命令还支持顶层 `--dir <benchmark/results>` 或环境变量 `BPQ_BENCH_DIR`；不指定时依次查找 `<cwd>/benchmark/results` 与 CLI 相对仓库根 `../../benchmark/results`。
