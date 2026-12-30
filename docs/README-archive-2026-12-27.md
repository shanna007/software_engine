# 编排器 · 需求工程、软件设计与工作流编排

编排器将软件想法依次转换为需求基线、软件设计和可执行工作流，提供本机 Web 工作台与 Electron 桌面入口。三个子系统直接移植自 `ycwang-April/SE-TeamPrjoect` 的提交 `472cd7a5891a1a1bd22247a53197c78dc637d452`；移植基线保留参考目录与锁文件；后续授权修复及本次 UI/导入/导出增强按文件登记在参考清单的 localFixes 中。编排器保留原 Git 历史，旧 Vue/Express 模拟编排器可在历史提交 `7a9e7cf` 查看；旧 Plan JSON 不提供导入兼容。

## 项目简介与功能

- **需求工程 `requirements-engineering/`**：Idea 输入、澄清、多角色讨论、四维独立评价、人工审批、PRD（产品需求文档）、不可变需求基线及 A/B/C 返工回路。
- **软件设计 `software-design/`**：绑定需求基线与目标 Git 提交，生成设计正文、校验需求和验收覆盖、评审修订、确认冻结，再幂等交接 PM Agent（任务规划智能体）。
- **编排器 `workflow-orchestrator/`**：规格解析、层级任务和 Twin-Graph（任务层级与执行图）、图编辑、校验、影响分析、隔离试运行、锁版、并行执行、人工门禁、暂停/恢复、重试、检查点与 Git Worktree（独立工作目录）恢复。
- **方案反馈 `workflow-orchestrator/src/engines/plan-feedback.ts`**：对已编排方案做确定性五维评审（需求覆盖、任务粒度、依赖并行、门禁风险、验收可验证性），生成可逐条追踪的结构化反馈；接受后编译为确定性返工补丁（补需求引用、补验收命令、补验收标准、补任务节点、补依赖边），自动复评并给出采纳率、闭环率与前后对比，可导出 Markdown 报告。执行结果也可回灌为方案反馈。
- **复杂方案制作 `workflow-orchestrator/src/core/complex-presets.ts`**：复杂规格按分层依赖展开为多波次并行方案（波内并行、波间串行、每波独立汇聚点），**每个波次有区块主 DEV 统一入口**（`P2.W{n}.LEAD`，对上只暴露一份区块契约）；模块数与需求规模成比例；支持 NFR 编号与需求—验收追踪；内置三份 15 模块（含归属 `test/**`、`package.json`、`README.md`、`scripts/**` 的自动化验收模块）的复杂案例：校园案例一升级为 23 需求（16 FR + 7 NFR）/ 15 验收，另两份为 22 需求 / 12 验收；模块显式映射需求，**自动化验收切片标记 `verifies` 并置于所有实现之后的最终独立波次（校园案例一：15 切片 / 6 波次 / 45 节点）**；校园案例一要求基于 `node:sqlite` 的真实持久化、重启恢复、SQLite 写事务与索引搜索，并新增 AC-13（重启与支付幂等持久化）、AC-14（并发下单不超卖）、AC-15（万级商品索引搜索性能）；规格明确要求交付可运行实现、`node --test` 用例与一键运行交付包，禁止用 Markdown 交付说明代替实现；`P3.GATE` 会校验实施切片是否有源码、AC 声明的测试文件是否存在且含真实用例，以及 package.json / README / 启动入口是否齐备；验收测试按 AC 命令逐条执行、必须导入真实生产实现且禁止 stub/fake/mock，另会检查 `scripts.test` 是否使用 Node 自动发现并带安全退出/超时参数；**复杂案例一还要求 `npm start` 启动 `src/web/server.mjs`，提供浏览器可操作的商品列表、详情、购物车、订单与个人中心页面和基础交互，个人中心提供浏览器登录表单，UI 验收必须通过真实 HTTP 服务并验证登录表单，只调用 render 函数会被门禁拒绝**；独立浏览器门禁还会实测 `keyword` 搜索、未登录访问登录引导、真实 SQLite 落库以及服务重启后会话/订单持久化。执行线程可用受限 `run_node` 做本地测试/语法自检。
- **静态 Router 壳 `workflow-orchestrator/src/core/router.ts`**：决策节点由 Router 产出路由结果，默认 `baseline` 完全保持现有标准分支；可选 `risk_aware` 只在存在高风险实施任务时，在标准集成之外**追加**已有的 `extended` 验证分支，不会用扩展验证替换标准集成。路由决策写入决策节点输出与运行审计；策略随工作流 customization 保存，导入弹窗可勾选。详细见 [router-shell](docs/router-shell.md)。
- **变更失效传播 `workflow-orchestrator/src/core/change-invalidation.ts`**：把当前方案与每次运行锁定的版本快照逐项对齐，判定 `none/patch/partial/full` 四档策略，给出必须重跑的节点、可复用节点、作废验收与复用率——回答「改一条需求到底要重跑多少」。
- **执行期缺陷核销 `workflow-orchestrator/src/core/defect-ledger.ts`**：质量审校返回混合缺陷时，逐条建档（分类/严重度/指向/证据/回归测试）、逐条派单到责任节点、只做**局部回退**（责任节点及其下游，兄弟分支不重跑）、跨轮次核销（复发沿用编号并升级，未再出现判为已核销），阻塞缺陷必须核销或人工豁免才允许关闭审校。
- **一页纸验收报告**：`/api/workflows/:id/acceptance-onepager` 输出方案质量、反馈闭环、执行结果、缺陷核销、变更失效、审计证据与结论，页面一键导出。
- **配套开源基准**：`workflow-orchestrator/scripts/bench-humaneval.mts` 将 HumanEval 题目转成设计规格，官方隐藏测试在 `P3.GATE` 中执行；`bench-humaneval-baseline.mts` 提供同一批任务的单次调用基线。20 题试点（`deepseek-v4-pro`）：流程与基线均 20/20；补充的 `deepseek-flash` 5 次基线为 97/100 题次（`HumanEval/32`、`/40` 偶发失败），流程一次 20/20 并在 `/32` 经 1 轮门禁返工通过。试点报告见 [HumanEval 开源基准试点](docs/benchmarks/humaneval-pilot.md)。
- **基础设施与审计**：模型池、能力适配、MCP 工具配置、Skills 知识条目、工程规则、成本统计、SSE（服务器推送事件）、SQLite 审计与全文检索、中英文切换。

工作台有「需求工程」「编排设计台」「实时编排控制台」「方案反馈」「基础设施与模型池」「版本与日志审计」六个主视图。软件设计入口位于已发布需求基线下方。

方案反馈与复杂方案制作的设计说明、演示步骤与验收证据见 [方案反馈与复杂方案制作](docs/方案反馈与复杂方案制作.md)。复杂案例一的两次实跑验收记录见 [2026-12-22 验收报告](docs/acceptance/2026-12-22/REPORT.md) 与 [WF-020 浏览器页面复验](docs/acceptance/2026-12-22/WF-020-REPORT.md)（这两份报告对应升级前的旧规格，当前校园案例已升级为非玩具规格，尚未重新付费运行）；新的校园案例规格与 SQLite/重启/并发和浏览器门禁升级见 [non-toy-campus-upgrade](docs/non-toy-campus-upgrade.md)；浏览器可操作页面的生成约束与启用方式见 [browser-ui-generation](docs/browser-ui-generation.md)；节点验证分级、证据契约与独立浏览器门禁见 [verification-system](docs/verification-system.md)；静态 Router 的基线/风险感知策略见 [router-shell](docs/router-shell.md)。

## 环境要求

- macOS、Windows 或 Linux；本次验收环境为 macOS。Web 模式需要浏览器，桌面模式还需要图形桌面环境。
- **Node.js ≥24.4.0**、npm，以及命令行可用的 Git。本次使用 Node.js 24.22.2、npm 11.19.1。
- 无需安装 MySQL、PostgreSQL、SQLite 命令行或 ORM。数据库使用 Node 内置 `node:sqlite`，启动时自动建表并导入内置数据。
- 首次安装需要访问 npm；桌面运行还需要下载 Electron。真实模型调用需要自行配置服务商密钥和模型。

锁文件实际版本：React / React DOM 19.3.1、React Flow 12.12.1、TypeScript 5.9.3、Vite 8.3.8、Electron 44.11.3、esbuild 0.27.7、gts 7.0.0、tsx 4.23.15。使用 `npm ci` 保持依赖一致。

## 从零安装

先安装符合要求的 Node.js 与 Git，然后在终端执行：

```sh
git clone --branch feat/reference-alignment-472cd7a https://github.com/yhwpxy/bpq.git
cd bpq
node --version
npm --version
git --version
npm run setup
npm run check
npm start
```

`setup` 在 `workflow-orchestrator/` 安装锁定依赖；`check` 检查参考文件一致性、服务端/前端类型、生产构建、六组编排门禁及当前 38 项需求/设计测试。验收脚本使用本地模型协议夹具及临时数据库，不需要付费模型密钥。

也可以完全沿用参考项目命令：

```sh
cd workflow-orchestrator
npm ci
npm run typecheck
npm run build
npm run verify:gates
npm run start:web
```

校园需求演示与隔离试运行不需要模型密钥；正式执行需要配置可用的模型或编码智能体 CLI。如果要通过环境变量配置 DeepSeek，在仓库根目录复制模板：

```sh
# macOS / Linux
cp .env_example .env
```

```powershell
# Windows PowerShell
Copy-Item .env_example .env
```

编辑 `.env` 中的 `DEEPSEEK_API_KEY=`，填入自己的密钥；也可使用 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY` 或 `OPENCODE_API_KEY`。生产启动和开发脚本会读取根目录 `.env`。更直观的方式是在「基础设施与模型池」页面保存密钥。不要提交真实密钥。

## 启动与访问

### Web 工作台

在仓库根目录执行：

```sh
npm start
```

默认监听 `127.0.0.1:4190`。**打开终端打印的完整地址**，它带有 `apiBaseUrl` 和本次启动的 `token`；只打开不带令牌的地址可能无法读取业务数据。重启后使用新地址。

前端构建文件由同一 Node 服务提供，不需要分别启动前后端。按 Ctrl+C 停止。

修改端口的示例：

```sh
# macOS / Linux
ORCH_PORT=4192 npm start
```

```powershell
# Windows PowerShell
$env:ORCH_PORT="4192"
npm start
```

### Electron 桌面与开发

```sh
# 已执行 setup 和 build 后
npm run start:desktop

# 开发模式：Vite 页面热更新 + Electron
npm run dev
```

开发页面端口为 `5178`，后端由桌面宿主启动并分配回环端口。后端源码修改后需重启开发命令。首次桌面启动可能下载 Electron 二进制。

## 数据库、演示数据和账号

Web 默认数据目录为 `workflow-orchestrator/.orchestrator/`，其中包含：

- `orchestrator.sqlite`：工作流、版本、运行、HAMA、设计评审及审计数据，采用 WAL 模式和 FTS5 全文索引。
- `secrets.json`：通过页面保存的模型密钥。
- `sample-workspace/`、`worktrees/`：演示工程和隔离运行目录。
- `document-runs/`、`design-inputs/`、`design-generations/`：需求运行和设计工件。

表结构和内置能力、模型配置、术语、Skills、MCP 示例及工作流在首次启动时自动初始化，**无需手工建表或导入 SQL**。需要自定义位置时设置绝对路径 `ORCH_DATA_DIR`；桌面默认使用 Electron 用户数据目录下的 `state/`。

本项目**没有预设用户名/密码，也没有注册登录页**。业务 API 使用宿主生成的 Bearer Token；审批人是本地操作员填写的审计名称，不是登录账号。`turbo`、`supervised`、`strict` 是执行权限等级。

内置内容包括：账本工作流、编排器/课程选课/账本三份设计规格预设，以及「校园服务平台活动报名」HAMA 演示。校园账号是演示中的需求设定，并非可登录账号。

### 演示一：编排执行

1. 打开「编排设计台」，选择默认 `WF-001` 账本工作流。
2. 点击「隔离试运行」，查看校验及试运行报告。
3. 配置节点使用的模型或编码智能体 CLI，点击「锁定不可变版本」，再点击「发布并实时执行」；若出现预算预检人工门禁，核对配置后批准。
4. 在实时控制台查看图、节点输出、日志和检查点；在审计页查看版本与证据。

隔离试运行使用 `trial-simulator` 校验任务图，不调用编码模型。生产执行不再在缺少模型配置时生成确定性本地合成产物；模型或 CLI 不可用会报错并提示配置。自动化验证仍可使用 `ORCH_OFFLINE_VERIFY=1` 离线协议夹具，夹具结果不能作为真实业务软件已实现的证据。

### 演示二：校园需求基线（无需密钥）

1. 「需求工程」→「载入校园演示」，首次可使用 `campus-demo` 项目 ID。
2. 点击「启动 HAMA-Loop」。
3. 澄清阶段填写审批人，选择「提交澄清」，答复“复用已有校园账号”。
4. 方案评价完成后选择「批准方案」，生成 PRD 后选择「确认需求并发布基线」。
5. 查看已确认基线、需求追踪、历史决定，并导出 Markdown。再次演示请更换项目 ID，或选择已有最新基线作为父版本。

### 软件设计与正式交接

1. 先完成演示一，或通过 API 注册一个实际存在的 Git 工程。参考项目首次启动仅登记示例工程，首次执行后才创建其 Git 目录。
2. 在已发布需求基线下选择「目标工程工作区」，核对提交，点击「生成软件设计」保存输入草案。
3. 配置可用模型，填写设计模型和反馈，生成正文；检查诊断、需求/AC（验收标准）覆盖、评审稿及 PM 预览。
4. 保存为评审修订，填写操作人，提交评审；无阻断后确认冻结，再查看结构化 PM 输入并「交接 PM 并打开工作流」。
5. 在编排设计台继续校验、试运行、锁版和执行。

校园 `demo` 基线只能演练，**不能完成正式设计确认或 PM 交接**。完整正式流程要求 HAMA `live` 基线及已配置模型。自动验收使用本地模型协议夹具验证这条链路；未将其当作真实在线模型质量验证。

### 真实编码执行与产物

`agent-coder`（编码智能体）以运行的 Git worktree 沙箱为工作目录，spawn 本机无交互 CLI，默认命令为 `claude -p --dangerously-skip-permissions`。任务提示词包含角色定义、输入输出契约、文件范围、批准需求、AC、验收命令及上游输出，通过 stdin 传入，绝不放入 argv。stdout/stderr 写入会话，并通过既有 SSE `session.chunk` 流式推送到实时控制台。headless 模式无法回答权限弹窗，因此默认跳过 CLI 权限确认；执行仍遵循文件范围与 编排器的 `permissionTier`，工作目录使用独立 worktree。

暂停或取消会通过 AbortSignal 终止子进程树；超时也会终止进程并记录失败。Windows 使用 `taskkill /T /F /PID`，POSIX 使用 SIGTERM，必要时再发 SIGKILL。首次编码任务前默认显示预算预检人工门禁，列出任务数、并发上限、超时及执行命令，由操作员确认。同一任务的 CLI 退出失败或后续 `gateCommand` 验收失败，会将失败输出反馈到重试提示词；自动执行最多 3 轮，仍失败则进入 `human_gate` 人工门禁，不自动放行。

启动 编排器服务前可设置以下环境变量：

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `ORCH_AGENT_CMD` | `claude -p --dangerously-skip-permissions` | 完整 CLI 命令；测试/CI 可设为 `node scripts/agent-fixture.mjs`，不调用真实模型。相对脚本路径须在服务进程和执行 worktree 中均可解析，也可改用脚本绝对路径。 |
| `ORCH_AGENT_MODEL` | 未设置 | 可选，向 CLI 追加 `--model <值>`；未设置时由 CLI 决定模型。 |
| `ORCH_AGENT_CONCURRENCY` | `1` | 单个 run 内编码任务并发上限，超出排队。 |
| `ORCH_AGENT_TIMEOUT_MS` | `1800000` | 单任务超时，单位毫秒（默认 30 分钟）。 |
| `ORCH_AGENT_ROLES_DIR` | `.claude/agents` | 角色模板目录；默认从服务进程工作目录查找，从 `workflow-orchestrator/` 启动且本地目录不存在时查找仓库根目录的同名目录。缺失角色文件会报配置错误。 |
| `ORCH_AGENT_PREFLIGHT` | 开启 | 仅设为 `0` 时跳过预算预检人工门禁。 |

`GET /api/agent-engine/health` 使用 Bearer Token 鉴权，通过 `--version` 探测 CLI 是否可启动，返回版本、配置或不可用原因，不调用模型、不消耗额度。这项检查不验证模型凭据、余额或实际编码能力。

运行成功后自动将工作树快照保存到 `<ORCH_DATA_DIR>/products/<workflowId>/<runId>/`：`files/` 存放文件，`product-manifest.json` 记录版本、任务、逐条 AC 结果、README 路径、启动命令与生成时间。Web 模式的默认数据目录是 `workflow-orchestrator/.orchestrator/`。快照排除 `.git`、`node_modules`、`.env`/`.env.*`、`.orchestrator`、`secrets.json`、SQLite 运行数据及符号链接。

实时控制台的运行成功卡片提供「查看产物」按钮，打开后可浏览文件树、README、逐条 AC 结果与验收证据、启动命令，并下载 ZIP；「版本与日志审计」页提供历史产物列表。在线文件预览仅支持 UTF-8 文本，单文件上限为 512 KiB。未找到 README 或启动命令时如实显示缺失；AC 区分通过、失败和未验证，不能只凭 run 成功就认定全部 AC 已通过。「打开预览」会优先识别服务端渲染产物的标准 `src/web/server.mjs` 启动入口，按需启动真实服务并在新标签页打开；找不到该入口时才回退到静态打包预览。工作台访问 token 持久化到 `<数据目录>/web-access-token`，重启后旧访问链接仍然有效。P3.GATE 现在按节点契约判定 `artifact` / `tests` / `browser` / `gate` / 人工等证据，并用独立 Edge/Chrome 无头浏览器渲染五个页面、提交登录表单、加购与下单，同时验证 `keyword` 搜索、未登录访问的登录引导，以及规格要求 SQLite 时的 `DB_PATH` 落库与重启后会话/订单持久化；缺证据或浏览器流程失败的节点不能通过门禁。原生执行器还会在节点结束前核验 `artifact` / `tests` 本地证据，缺失时把具体缺失测试文件退给模型补齐；最终门禁算出的节点证据会写回该节点最新 attempt，并随运行详情返回。

2026-12-10 的自动检查、生产 Web HTTP 链路和两处产物面板实测见 [编码执行桥验收报告](docs/acceptance/2026-12-10/REPORT.md)。该次使用确定性编码夹具，没有调用付费模型。

**无模型不再合成产物**：生产路径已移除无模型配置时的确定性本地合成产物回退。模型或 CLI 不可用时直接报错并提示配置。`ORCH_OFFLINE_VERIFY=1` 离线验证夹具与 `trial-simulator` 继续保留，分别服务于自动化门禁和任务图校验；`agent-fixture.mjs` 也仅用于测试，不代表真实模型交付。

## 验收与维护

```sh
npm run check
npm run verify:reference

# 可选：从仓库根目录准备隔离参考副本并执行差分
git clone https://github.com/ycwang-April/SE-TeamPrjoect.git work/reference
git -C work/reference checkout 472cd7a5891a1a1bd22247a53197c78dc637d452
npm --prefix work/reference/workflow-orchestrator ci
npm --prefix work/reference/workflow-orchestrator run build
npm run verify:parity -- work/reference
```

差分脚本要求参考目录 HEAD 为 `472cd7a5891a1a1bd22247a53197c78dc637d452` 且已跟踪文件干净。它比较 SQLite 定义、60 个路由的空请求/不存在 ID 响应、鉴权和 SSE 连接；成功业务流程由参考集成测试覆盖。输出位于忽略提交的 `work/`。

需要人工复验软件设计页面时，先完成构建，再运行 `node --experimental-transform-types scripts/ui-fixture.mjs`。它在独立 `work/ui-fixture/` 中通过真实 HAMA 服务发布测试基线，并启动本地模型协议夹具（默认端口 4193）；打开打印的地址，选择测试工程和 OpenAI 提供商，模型填写 `acceptance-fixture`。这是确定性 UI 测试环境，不连接商业模型，测试审批由脚本明确标记。按 Ctrl+C 停止。

详见 [功能对齐报告](docs/ALIGNMENT-REPORT.md)、[目录与文件映射](docs/REFERENCE-INVENTORY.md)、[API 契约](docs/API-CONTRACTS.md)、[表字段](docs/SCHEMA.md)。三个子系统中的原始验证记录是参考项目历史证据；本次验收记录单独保存在 `docs/acceptance/`。

## 常见问题

1. **提示 `node:sqlite`、类型转换或 `mkdtempDisposableSync` 不可用**：检查 `node --version`，换用 Node.js ≥24.4，再执行 `npm run setup` 和 `npm run check`。
2. **依赖安装失败或 Electron 下载失败**：检查网络、代理及 npm 源；重试 `npm run setup`。Web 模式可先用 `npm start`，不依赖桌面窗口。不要删除锁文件随意升级依赖。
3. **端口占用**：停止自己的旧服务，或用 `ORCH_PORT` 更换 Web 端口；开发模式需释放 `5178`。
4. **页面 401、连接断开或加载失败**：重新打开本次启动输出的完整带令牌地址；旧令牌在重启后失效。检查 Node 服务是否仍在运行。
5. **数据库无法打开或被锁**：确认数据目录可写，且同一目录只运行一个宿主进程。停止服务后备份整个数据目录，再排查磁盘权限；无需配置远程数据库连接。
6. **生成软件设计提示工程目录不存在**：先完成一次默认工作流执行以初始化示例 Git 工程，或注册实际存在的工程，再刷新目标提交。
7. **设计生成按钮不可用或 demo 不能交接**：先保存设计输入、配置密钥和模型；正式评审与交接须使用 `live` 基线。demo 限制与参考项目一致。
8. **构建出现包体积警告**：参考构建会提示主 JS 超过 500 kB；这是警告，不影响本次构建通过。`ExperimentalWarning` 也不等于测试失败。

备份时先停止服务，再复制整个数据目录；数据库、工作树、设计工件和密钥应一并保留。运行数据和密钥不提交到 Git。

### 演示三：独立调试第二部分（无需先运行需求工程）

1. 点击应用顶部常驻的「独立调试第二部分」，直接进入独立页面（`#independent-debug`），无需进入需求工程或编排设计台。五个主视图仍保持原名称与顺序；编排设计台的「导入设计规格」入口也保留。
2. 选择目标工作区和三份内置规格之一，点击「载入示例规格」→「导入并编排」。也可粘贴 Markdown/纯文本/PM JSON，或上传 `.md/.txt/.json`。格式错误会留在当前页面显示原因，输入内容保留。
3. 新工作流直接显示在右侧结果区：PM 模块/切片、Twin-Graph 与校验报告同时可见。示例默认使用结构化 PM 分解，通常数秒完成，不等待模型；正式设计生成与执行可使用在线模型。
4. 展开「任务—智能体分配矩阵」，点击任务定位图中节点并查看输入输出；图节点按真实角色与能力着色，点击图例会联动筛选矩阵并突出相应节点。支持缩放、拖动画布和小地图。
5. 「导出编排方案」→ 下载 Markdown / Mermaid / JSON。Markdown 含每个节点的输入、输出、依赖、角色/能力、验证方式、人工门禁、执行顺序和 Mermaid 图。
6. 点击「返回完整流程 / 编排设计台」回到总览。新工作流仍在同一个下拉列表，可继续「隔离试运行」→「锁定不可变版本」→「发布并实时执行」。遇到运行人工门禁，进入实时控制台点击「批准通过」。

第一部分导出的 PRD Markdown 可直接上传调试。正式设计的结构化 PM 输入（含 `goalSpec`）也可粘贴为调试副本；原始 FR/NFR/AC 编号与验收归属保留。独立导入不伪造正式设计签收，不绕过正式设计的 live 基线/确认摘要要求。运行成功只证明编排链路；默认 echo 验证和离线合成文件不能证明业务产品已经实现。

### 演示四：讨论可视化与人工返工

1. 按「演示二」载入校园演示并提交澄清。在「多角色讨论 · 议题 × 轮次」查看各议题下的五角色提案、来源、假设、交叉质疑、候选共识、未采纳意见和阻塞项。
2. 点击角色提案标题展开 JSON；折叠/展开议题和历史轮次。「分步回看」→「上一轮 / 下一轮」→「回到实时」可重放已产生的讨论工件；不会改变运行状态或替代审批。
3. 上方门禁保持可操作。在方案审批选「退回修改」并填写原因，查看后续轮次与返工记录；也可「附条件批准」后再「确认条件已满足」。PRD 确认可退回局部修改，再确认发布。
4. 人工决定显示操作者、门禁、时间、目标版本及意见。A/B/C 回路只在真实工件出现时显示；默认校园 demo 各议题第一轮即达成共识，不会虚构讨论阻塞或自动评价返工。

2026-12-01 当前分支的 `npm run check` 实际执行 30 项需求/设计测试（早期文档中的 14 项为旧记录）；另可在根目录执行 `npm run verify:gates`。参考哈希仍全部检查，本次授权扩展逐文件记录在 `docs/reference-manifest.json` 的 `localFixes`，没有放宽门禁或改动路由。

协议夹具 `scripts/ui-fixture.mjs` 的设计生成仅支持 `acceptance-counter` 和 `acceptance-ledger` 项目 ID；手动演示可新建 `acceptance-ledger`，Idea 使用 `[ledger] 保存平衡分录及可回查的汇率快照`。任意其他项目应接真实模型，不能用固定夹具当作通用设计模型。

本次逐步点击记录、命令结果与限制见 [2026-12-01 验收记录](docs/acceptance/2026-12-01/REPORT.md)。

### 演示五：复杂方案制作与方案反馈闭环

1. 「编排设计台」或「独立调试第二部分」→ 在规格预设中选择「复杂案例一：校园二手交易平台」（或智能工单、在线课程两例）
   →「载入示例规格」→「导入并编排」。校园案例含 15 个模块（其中「自动化验收模块」负责 `test/**`）、23 条需求（16 FR + 7 NFR）与 15 条验收标准，并要求 `node:sqlite` 真实持久化、重启恢复与并发事务。
2. 右侧结果区可见阶段 2 被展开为多个波次：每波内部并行、波间由汇聚屏障串行推进（`P2.W1.JOIN`、`P2.W2.JOIN` …）。
   查看校验报告应为 0 个阻断错误，任务—智能体分配矩阵中每个切片都有互不重叠的文件范围。
3. 顶部切到「方案反馈」：
   - 「复杂度画像」显示 `epic` 等级、模块/需求/切片/波次/节点计数；
   - 「方案评审」显示五维得分与综合结论，「需求覆盖矩阵」逐条列出需求 → 节点 → 验收；
   - 「生成正式评审（同步评审发现为反馈）」把评审发现变成可追踪的反馈条目；
   - 在「新增人工反馈」填写一条意见，「应用反馈并返工 + 自动复评」执行确定性返工，页面显示补丁明细、
     反馈转为「已落地」、综合分与覆盖度的前后对比；
   - 「导出方案反馈报告」下载含六章内容的 Markdown。
4. 回到「实时编排控制台」继续试运行与发布执行；执行完成后在「方案反馈」点「从执行结果回收反馈」，
   失败的验收标准与失败节点会自动转为新的方案反馈，形成「成品 → 方案」回路。
5. 若执行期质量审校未通过，页面「执行期缺陷核销」会逐条列出缺陷（`BUG-Rn-nn`）、严重度、分类、
   责任节点与核销状态：系统只回退责任节点及其下游（兄弟分支不重跑），每条缺陷可单独标记，
   阻塞项必须核销或由人工填写理由豁免（写入审计）后才允许关闭审校。
5. 也可用一键脚本演示（会打印规模、五维评分、返工补丁、闭环度量并写出报告到 `work/`）：

```powershell
# 对着已启动的工作台
node --experimental-transform-types scripts/demo-plan-feedback.mts `
  --base-url http://127.0.0.1:4190 --token <npm start 打印的 token>

# 或独立演示实例（独立数据目录 .orchestrator-demo，不干扰正在运行的服务）
node --experimental-transform-types scripts/demo-plan-feedback.mts --serve
```

设计说明、评分规则、接口清单、验收证据与边界见 [方案反馈与复杂方案制作](docs/方案反馈与复杂方案制作.md)。

### 讨论失败与继续运行
- 人工门禁显示当前工件和具体问题，已答澄清在同议题返工时复用；新冲突仍提交人工决定，不自动批准。
- 默认单议题每个返工周期最多讨论 2 轮（可设 1–5），达到上限进入裁决。方案/PRD 返工共用原有预算，超限转人工升级。
- 模型超时覆盖资源等待及网络请求。HAMA 每次 60 秒、最多 3 次；耗尽后在需求页显示具体错误，核对网络/模型后点击「重试此节点」。原有暂停、恢复、拒绝和人工返工保持可用。
- SSE 和断线轮询共用顺序刷新，人工提交不会被旧快照覆盖。讨论历史、角色 JSON、分步回看和人工门禁互不替代。

2026-12-03 真实在线验收、失败恢复及验证边界见 [本次验收记录](docs/acceptance/2026-12-03/REPORT.md)。使用 DeepSeek 官方 `deepseek-flash` 已有多条需求讨论、设计生成与工作流执行成功记录；最后一次完整复跑在账户充值后从失败节点恢复并成功完成，详见报告；PM 正式交接保留结构化分解，隔离试运行是原有图模拟。
