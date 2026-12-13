# 2026-12-10 真实编码执行桥验收报告

验收环境：macOS、Node.js v24.22.2、npm 11.19.1；分支 `feat/reference-alignment-472cd7a`，本轮交付起点 `2431bfa`。执行桥自动化、生产 Web HTTP 链路、实时控制台与审计页产物面板均通过。本次使用 `scripts/agent-fixture.mjs` 确定性子进程，不调用付费模型，不将夹具产物称为真实模型生成的业务软件。

## 一、范围与参考对齐结论

- `docs/reference-manifest.json` 的 `files` 与交付起点逐项比较完全一致，137 条参考 SHA-256 未修改，参考提交仍为 `472cd7a5891a1a1bd22247a53197c78dc637d452`。登记后为 68 项 `localFixes`、10 项 `localAdditions`，全部按实际文件内容计算 SHA-256。
- 五个主视图名称与顺序保持为「需求工程 → 编排设计台 → 实时编排控制台 → 基础设施与模型池 → 版本与日志审计」。`App.tsx` 本轮未改；已用实际浏览器 DOM 核对导航顺序。产物入口嵌入控制台与审计页，没有新增顶层主视图。
- 编码桥增加六条 HTTP 路由，既有 60 条路由未删除或改名。另在独立临时运行时复验 60 条原路由的空请求/不存在 ID：状态码、错误码及存量响应结构与仓库 `docs/acceptance/parity-results.json` 一致，59 条业务路由无令牌返回 401，SSE 返回 `connected` 帧。
- 上述路由比较明确排除 `/api/bootstrap` 中新增的 `agent-coder` 能力条目；新增能力由编码桥门禁单独验证。存量证据与当前版本有 36 条错误消息中文本地化差异，保留当前中文文案，没有为匹配旧英文而回退。此检查证明的是已列举请求的兼容性，并非全部业务输入的穷尽证明。
- 本轮编码桥没有修改 `requirements-engineering/` 或 `software-design/` 的行为。交付开始时工作区已有已登记的设计生成预算/元数据、正式 DeepSeek PM、内存密钥及相关 UI/测试改动，这些作为独立前置提交保存；因此不能宣称整段提交历史完全没有软件设计改动。
- 未删除测试、放宽参考门禁或修改依赖锁文件。原 `verify-reference.mjs`、`verify-parity.mjs` 和门禁执行器保持不变。

## 二、完整改动清单

以下相对于 `2431bfa`，新增标为 A，修改标为 M。前置改动与编码桥共享文件时，先按差异块提交前置部分，再提交编码桥部分。

### 根目录与文档

- M `.gitignore`：排除既存 `docs/orchestration-prompts/runs/` 运行资料，原文件保留在本机。
- M `README.md`：配置、健康检查、产物入口、取消/重试边界、离线模式说明，以及六组门禁和 38 项测试的当前数量。
- M `docs/API-CONTRACTS.md`：六条增量路由、鉴权、错误码、文件上限、DTO 与产物语义。
- M `docs/SCHEMA.md`：说明 `node_attempts` 的两个增量证据字段，区分原始基线 SQL 与当前补列后的结构。
- M `docs/reference-manifest.json`：保留原理由，追加交付理由并更新精确本地 SHA-256；新增源码登记 `localAdditions`。
- A `docs/orchestration-prompts/README.md`、`docs/orchestration-prompts/task-prompt-template.md`、`docs/acceptance/2026-12-10/REPORT.md`。

### 编排命令、角色与脚本

- A `.claude/commands/orchestration.md`。
- A `.claude/agents/orchestration-requirements.md`。
- A `.claude/agents/orchestration-designer.md`。
- A `.claude/agents/orchestration-scaffold.md`。
- A `.claude/agents/orchestration-backend.md`。
- A `.claude/agents/orchestration-persistence.md`。
- A `.claude/agents/orchestration-frontend.md`。
- A `.claude/agents/orchestration-tester.md`。
- A `.claude/agents/orchestration-integrator.md`。
- A `.claude/agents/orchestration-reviewer.md`。
- A `.claude/agents/orchestration-rework.md`。
- A `scripts/agent-fixture.mjs`、`scripts/orchestration/check-coverage.mjs`、`scripts/orchestration/render-dashboard.mjs`，三个脚本均保留可执行权限。

### 编排器服务端 `workflow-orchestrator/src/`

- A `adapters/agent-coder.ts`、`engines/agent-prompt.ts`、`engines/product-manager.ts`。
- M `adapters/contracts.ts`、`adapters/index.ts`、`adapters/native-api.ts`。
- M `core/pm-planner.ts`、`core/telemetry.ts`。
- M `engines/certifier.ts`、`engines/orchestrator.ts`、`engines/planner.ts`、`engines/pm-agent.ts`。
- M `sandbox/contracts.ts`、`sandbox/process-runner.ts`。
- M `server/http-router.ts`、`server/runtime.ts`、`server/secret-vault.ts`。
- M `shared/api.ts`、`shared/types.ts`、`shared/validation.ts`、`store/database.ts`。

其中 `adapters/contracts.ts`、`engines/planner.ts`、`engines/pm-agent.ts`、`server/secret-vault.ts` 是前置改动；共享适配器、路由和类型中的正式 PM、传输预算、响应元数据、内存密钥差异也归前置提交。

### 前端 `workflow-orchestrator/renderer/src/`

- A `components/ProductPanel.tsx`。
- M `api/client.ts`、`i18n.ts`、`views/RunsAuditView.tsx`、`views/WorkstationView.tsx`。
- M `components/DesignHandoffPanel.tsx`、`components/DesignStart.tsx`、`views/CapabilitiesView.tsx`，这三项为前置 UI 改动；`api/client.ts` 同时包含前置请求字段和本次产物客户端。

### 验证文件与软件设计前置改动

- A `workflow-orchestrator/verify/agent-coder-bridge.verify.ts`。
- A `workflow-orchestrator/verify/live-selection-ui.fixture.tsx`、`workflow-orchestrator/verify/live-selection-ui.verify.ts`，为前置 UI 回归。
- M `software-design/src/design-schema.ts`、`software-design/src/generator.ts`、`software-design/src/handoff.ts`。
- M `software-design/verify/design-generation.test.ts`、`software-design/verify/handoff.test.ts`。
- A `software-design/verify/secret-memory.test.ts`，使用明确的 `fake-*` 假密钥验证内存不落盘。

## 三、自动化证据

按要求先运行参考校验，再依次执行类型检查、构建、门禁和总检查。全部退出码为 0。

| 命令 | 实际结果 |
| --- | --- |
| `npm run verify:reference` | `PASS: 137 reference files checked ... with 68 documented local fixes; 10 explicitly hashed additions; no unregistered subsystem source files.` |
| `npm run typecheck` | 服务端 `tsc -p tsconfig.json --noEmit` 与前端 `tsc -p tsconfig.renderer.json --noEmit` 均通过。 |
| `npm run build` | Vite 8.3.8，52 个模块；HTML 0.66 kB、CSS 25.82 kB、JS 628.13 kB，构建成功。 |
| `npm run verify:gates` | 六组门禁全部通过，最终 `ALL VERIFICATION GATES PASSED.` |
| `npm run check` | 再次完成参考校验、类型、构建和六组门禁；需求/设计测试 `tests 38 / pass 38 / fail 0 / cancelled 0 / skipped 0 / todo 0`。 |

构建有既存的 JS 超过 500 kB 提示；Node 测试有 Transform Types 实验特性提示，均为警告，未屏蔽。

六组门禁为：

1. `agent-coder-bridge.verify.ts`
2. `fullstack-smoke.verify.ts`
3. `live-selection-ui.verify.ts`
4. `native-api-deliverable.verify.ts`
5. `orchestrator-and-sandbox.verify.ts`
6. `planner-and-validator.verify.ts`

实施规格 3.6 的四组要求及附加脚本断言均由新增编码桥门禁覆盖：

| 组别 | 已执行断言与输出 |
| --- | --- |
| 提示词 | 完整角色模板、输入输出契约、FR/AC、工作目录、验收命令、失败反馈；角色缺失明确报错。输出 `[PASS] agent-coder-bridge: 提示词全文、契约、FR/AC、重试反馈与缺失角色`。 |
| 执行器 | 实际夹具写文件、session 分段输出与 SSE `session.chunk`；`FIXTURE_FAIL` 和 `FIXTURE_AC_FAIL` 分别三轮失败后停在人工门禁；第二轮恢复；超时后 PID 已退出；同一 run 并发 1 的两个进程时间区间无重叠；CLI 缺失直接失败；生产无模型路径不生成文件。 |
| 产物路由 | manifest/tree/file/ZIP、六条新路由无 token 401、路径穿越 400、ZIP 内容/CRC/排除项，以及系统 `unzip -t`。 |
| 端到端 | PRD 与真实 verifyCommand → 试运行 → 锁版 → 预算预检（获批前无编码进程）→ 夹具执行 → AC 全绿 → ZIP 与历史列表；没有直改数据库来伪造成功。 |
| `/orchestration` 脚本 | 完整 FR/NFR/AC 覆盖返回 0，缺 AC-02 返回 1 且列出缺失编号；完整/缺字段两种看板输入均生成无外部资源的单文件 HTML。 |

门禁结束输出：`[PASS] agent-coder-bridge: 全部五组断言通过；本地服务、子进程和临时目录已清理`。新门禁通过既有目录扫描被发现，没有修改门禁清单或跳过既有检查。

## 四、生产 Web 与产物面板实测

使用构建后的服务，数据目录和工作区都由 `mktemp -d` 创建。实际生产启动配置等价于：

```sh
ORCH_DATA_DIR=$(mktemp -d /tmp/bpq-w9-data.XXXXXX) \
ORCH_PORT=4196 \
ORCH_AGENT_CMD="node /Users/Zhuanz/orca/projects/BPQ/scripts/agent-fixture.mjs" \
ORCH_AGENT_PREFLIGHT=0 \
node workflow-orchestrator/scripts/serve-web.mjs
```

本次服务启动前清除四种模型密钥环境变量与 `ORCH_OFFLINE_VERIFY`，未加载本机 `.env`。`ORCH_AGENT_PREFLIGHT=0` 仅用于此快速 UI 验收；默认预算预检已由上节测试实际验证。

1. 用启动输出的完整带 token 地址请求首页，HTTP 200；浏览器背景打开同一地址。令牌不写入本报告。
2. JS `/assets/index-CIz_lhCi.js`、CSS `/assets/index-BYPgbSNK.css` 均 HTTP 200。浏览器显示五个主入口的原名称与顺序，SSE 状态为实时连接。
3. 在独立 `/tmp/bpq-w9-workspace.szFjDE` 初始化 Git `main` 分支并创建空提交，通过 `POST /api/workspaces` 注册，`verifyCommand` 为 `node src/index.mjs`。
4. `POST /api/workflows/import-requirements` 导入一条 FR 和一条 AC 的 PRD，使用显式结构化 PM。随后通过既有 `draft-graph` API 保留导入的 START/一个 task/DONE，将图收敛为最小三节点验收链；保留原 FR/AC，执行节点改为 `agent-coder`，输出范围为 `README.md`、`package.json`、`src/index.mjs`。
5. HTTP `trial` 通过，`confirm-version` 返回 201，再 `POST /api/runs` 返回 201。工作流为 `wf-ad8c57fb`（WF-002），运行 `run-bf3ea34f` 最终 `succeeded`，3/3 节点完成。该记录验证最小编码桥链路，不冒充需求工程/软件设计的全新 live 模型验收。
6. 实际访问健康检查、manifest、tree、README 文件、ZIP、历史列表六个接口，全部成功。健康检查版本为 `agent-fixture 1.0.0`；清单显示 `npm start`、3 个文件、720 B、AC 通过 1/1，证据为 `P1.T1: {"ok":true,"message":"确定性编码夹具产物"}`。
7. ZIP 下载后运行 `unzip -t /tmp/bpq-w9-product.zip`，三个文件均 `OK`，输出 `No errors detected in compressed data`。在产物快照目录分别运行 `npm start` 和 `npm test`，前者输出 `ok:true`，后者 1/1 测试通过，无需安装依赖。
8. 额外向六个新接口不带令牌请求，全部返回 401；请求 `file?path=..%2Fsecret` 返回 400。
9. 实际点击「实时编排控制台 → 查看产物」：README Markdown 正常渲染；「逐条 AC 验收结果」显示通过率 100%（1/1）、命令和证据；「文件树浏览 → package.json」显示真实内容；点击「下载 ZIP」实际触发浏览器下载 `run-bf3ea34f-product.zip`，页面提示 ZIP 已准备完成。
10. 实际点击「版本与日志审计」：历史产物列表显示同一 run、3 个文件、AC 100%、启动命令；该列表的「查看产物」也能打开同一面板。审计账本包含产物快照生成、节点首轮通过、版本锁定与试运行记录。浏览器控制台记录为空。
11. 关闭本轮浏览器页，向临时生产服务发送 Ctrl+C，进程退出码 0。删除本轮临时数据目录、临时 Git 工作区及 HTTP 下载 ZIP，逐项确认不存在，4196 的 HTTP 连接已拒绝。没有停止用户原有服务或删除原有运行资料。

## 五、适配与偏差

- 规格要求将所有文件登记 `localFixes`，但原校验器明确要求 `localFixes` 必须是参考文件、`localAdditions` 必须是子系统中新文件。因此既有参考文件用 `localFixes`，三个子系统中新增源码用 `localAdditions`；根目录 `.claude/`、`scripts/` 和文档资产在本报告与 Git 清单列出，不向清单塞入校验器不允许的路径。
- 规格的“三组门禁、34 项测试”是旧数量，当前执行结果为六组门禁和 38 项需求/设计测试。新增门禁内部又包含五组断言，不与整个项目门禁数量混计。
- 3.4 确定性合成代码仍保留供既有离线门禁使用，仅当 `ORCH_OFFLINE_VERIFY=1` 且满足原离线路径条件时可达；生产缺模型直接失败。图试运行仍为模拟，不代表编码已经完成。
- `node_attempts` 通过既有补列机制新增可空 `gate_passed` 和 `gate_output`，持久化真实验收命令证据，原记录可读；没有新增表。严格 `verify:parity` 比较整个 SQLite SQL 与原参考逐字一致，因此不能把原来的 65 对象完全一致结论搬到本轮；本轮没有修改此脚本或宣称该命令通过，采用上节明确范围的 60 路由兼容复验。
- 前置软件设计/PM/密钥差异已在交付前存在且清单登记过，本轮将其单独提交，避免远端缺文件导致参考校验失败。该前置提交不代表本次扩展需求工程或软件设计范围。
- 本次 HTTP 端到端采用最小三节点图，与新增门禁一致；并发、三次重试、预算预检和失败人工门禁由独立自动化场景覆盖。没有把最小夹具当作任意大型项目的一次交付保证。
- 控制台既存「基础设施与运行守护」的未配置 OpenCode 标记仍显示「离线合成」；本轮通过实际 attempt、健康探测与子进程证据确认运行的是 `agent-coder`，该旧提供商提示不能作为执行方式证据。本次没有扩大到该旧区域的展示重构。

## 六、限制与风险

1. 默认 CLI 为 `claude -p --dangerously-skip-permissions`。Git worktree 隔离的是代码目录与版本，不是操作系统容器或文件系统强制沙箱；提示词文件范围和 BPQ 权限/门禁不能阻止有宿主权限的 CLI 任意访问系统。本次未证明恶意 CLI 的安全隔离，只应运行可信 CLI 和角色资产。
2. 默认单 run 并发 1，默认每任务 1,800,000 ms，失败最多自动执行三轮后交人工；并发限制不是跨进程全局配额。CLI 可能按自己的服务商规则收费，健康检查不验证余额或编码质量，当前 CLI 输出没有可靠计费用量时，控制台零费用也不能解读为真实免费。
3. 预算预检只用于确认任务数、命令、并发及超时，不是精确费用报价。生产请保留预检，按任务规模设置超时；本次零额度验收没有测量真实模型成本。
4. POSIX 通过独立进程组 SIGTERM、约 1.5 秒后 SIGKILL 清理；Windows 分支使用 `taskkill /T /F /PID`。本次在 macOS 实测超时后夹具进程退出，未在 Windows/Linux 或 Electron 桌面独立实测。
5. 快照排除 `.git`、依赖、`.env`/`.env.*`、常见运行数据和符号链接；这不是任意文件内容的秘密扫描器。文件预览只支持合法 UTF-8 文本且上限 512 KiB，ZIP 采用内存构建，大型产物有内存开销。
6. AC 状态依赖所配置命令的真实运行结果；若用户提供的命令过弱，命令成功不能证明所有业务逻辑正确。此处 AC 只断言夹具模块可运行，未进行真实商业模型、真实业务产品或完整需求到设计 live 链路的新验收。
7. 文件扫描未发现本次提交中的 `.env`、运行数据、私钥或常见密钥格式；前置测试凭据均为 `fake-*`。旧 `docs/orchestration-prompts/runs/` 留在本机且已忽略，不提交、不删除。

## 七、提交与交付

已按模块拆分，五笔代码/测试提交如下；参考清单和本报告由随后的文档验收提交收尾。验证针对这些提交合并后的最终工作树，逐模块的中间提交不单独宣称通过引用整个最终清单的门禁。

| 提交 | 内容 |
| --- | --- |
| `a5d60c9` | `fix(前置功能): 保存已登记的设计生成、正式 PM 与内存密钥改动` |
| `11c823f` | `feat(编排资产): 添加轻量编排命令、十角色模板与离线夹具脚本` |
| `f30892b` | `feat(编码执行): 接入真实编码智能体、自包含提示词与产物管理` |
| `41f7e56` | `feat(产物界面): 接入控制台产物面板与审计历史列表` |
| `f17fb12` | `test(编码执行): 补充提示词、执行重试与产物全链路验收` |

目标远端：`origin feat/reference-alignment-472cd7a`。文档提交后再次运行 `npm run verify:reference`、核对工作树与排除项，再执行推送；最终文档提交 SHA 与远端回读结果在 Worker 交付回报中给出，避免报告写入自身提交哈希。
