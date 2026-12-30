# 编排器 · 需求工程 → 软件设计 → 工作流编排

> 把一句话想法 / 设计规格变成**可评审、可执行、可验证、可复验**的软件交付物：
> 多波次 Twin-Graph 并行编排 → 并行模型执行 → 节点证据契约与独立浏览器门禁 → 缺陷台账与定向返工 → 产物快照。

![Node](https://img.shields.io/badge/Node.js-%E2%89%A524.4-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?style=flat-square&logo=sqlite&logoColor=white)
![gates](https://img.shields.io/badge/verify%20gates-32-success?style=flat-square)
![V-Bench](https://img.shields.io/badge/V--Bench%20v2.1-57%2F57%20defects%20%C2%B7%203%20axes%20%C2%B7%200%20FP-success?style=flat-square)
![CLI](https://img.shields.io/badge/bpq%20CLI-13%20commands-635BFF?style=flat-square)
![Extensions](https://img.shields.io/badge/extensions-89%20plugins%20%C2%B7%20204%20skills%20%C2%B7%2036%20API%20presets-7C3AED?style=flat-square)
![AC](https://img.shields.io/badge/complex%20case%20AC-15%2F15-success?style=flat-square)

**送审材料入口：[`送审/README.md`](送审/README.md)**（答辩 PPT 19 页 + 演示视频、演示脚本、工程笔记、验收报告 §1–§27、截图） · **文档站：[`site/docs/index.html`](site/docs/index.html)** · **落地页：[`site/index.html`](site/index.html)** · **更新日志：[`CHANGELOG.md`](CHANGELOG.md)**

---

## 1. 它是什么

编排器是一个本地运行（Web 工作台 + Electron 桌面）的**软件工程全链路工作台**，包含三个子系统与一个编排器：

| 子系统 | 做什么 |
| --- | --- |
| `requirements-engineering/` 需求工程 | HAMA-Loop：澄清 → 多角色讨论 → 四维独立评价 → 人工关口 → PRD → **不可变需求基线**，支持 A/B/C 返工回路 |
| `software-design/` 软件设计 | 绑定需求基线与目标提交，生成/校验/评审/冻结设计正文，再幂等交接给 PM Agent |
| `workflow-orchestrator/` 编排器 | 规格解析 → 层级任务与 **Twin-Graph**（任务层级 × 执行图）→ 图编辑/校验/试运行/锁版 → **并行执行** → 门禁与返工 → 产物快照 |
| 工作台 `renderer/` | React 七视图：需求工程、编排设计台、实时编排控制台、方案反馈、基础设施与模型池、**扩展中心**、版本与日志审计 |
| 扩展生态 | `plugins/` **89 个审计插件**（5 分类 / 97 条规则，每个插件含契约自测）· `skills/` **200 张技能卡**（+ 4 条内置 = 204 条技能）· 36 个多供应商 API 预设（4 协议 / 89 个候选模型）· `scaffolds/` **15 个可运行脚手架模板** · `cases/` **29 个复杂案例规格**（24 个领域）· `products/` 两个 CLI 线程产物源码 |

### 架构总览

```mermaid
flowchart LR
  IDEA["想法 / 设计规格 Markdown"] --> REQ["需求工程 HAMA-Loop<br/>讨论 · 评价 · 人工关口"]
  REQ -->|不可变基线| DES["软件设计<br/>生成 · 评审 · 冻结 · 交接"]
  DES --> ORC["工作流编排器"]
  IDEA --> ORC
  ORC --> PM["结构化 / LLM PM 规划<br/>模块 → 波次 → 切片"]
  PM --> TG["Twin-Graph<br/>波内并行 · 波间 JOIN · LEAD 契约"]
  TG --> EXE["并行执行<br/>native-api 工具回路 / 编码智能体 / 工具"]
  EXE --> GATE["P3.GATE 门禁<br/>AC 逐条命令 · 交付物/打包 · 独立浏览器门禁"]
  GATE -->|失败：缺陷台账 · 定向回退| EXE
  GATE -->|通过| SNAP["产物快照 ZIP<br/>manifest · AC 结果 · 证据"]
  subgraph VER["贯穿全程的验证体系"]
    EV["节点证据契约<br/>artifact / tests / browser / gate"]
    BR["独立 Edge/Chrome 浏览器门禁<br/>登录 · 搜索 · 加购 · 下单 · SQLite 重启持久化"]
    DL["缺陷台账<br/>建档 · 派单 · 局部回退 · 跨轮核销"]
  end
  GATE --- VER
```

---

## 2. 5 分钟跑起来

环境：**Node.js ≥ 24.4**、npm、Git（Windows / macOS / Linux；本仓库在 Windows + Edge 实测）。

```bash
# 1) 安装依赖（只安装 workflow-orchestrator 的锁定依赖）
npm run setup

# 2) 完整体检：参考一致性 → 类型检查 → 构建（含 bpq CLI）→ 32 个 verify 门禁 → 38 项需求/设计测试
npm run check

# 3) 启动 Web 工作台（默认 http://127.0.0.1:4190，终端会打印带 token 的完整地址）
npm start

# 4) 终端：编排器 CLI（另开一个终端；token 自动读取）
node workflow-orchestrator\dist\cli\bpq.cjs status
node workflow-orchestrator\dist\cli\bpq.cjs engines       # 探测本机编码 CLI（opencode/claude/codex/gemini/…）
node workflow-orchestrator\dist\cli\bpq.cjs gate run-c8fb557e
node workflow-orchestrator\dist\cli\bpq.cjs extensions    # 89 个审计插件；run --dir <目录> 执行审计
node workflow-orchestrator\dist\cli\bpq.cjs presets       # 36 个多供应商 API 预设
node workflow-orchestrator\dist\cli\bpq.cjs skills        # 204 条技能

# 5) 自证：验证基准 V-Bench（20 种子缺陷 + 3 对照，约 2 分钟；--ablation 三配置消融约 5 分钟）与交付包干净目录复验
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs benchmark\vbench.mts --jobs 2
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs scripts\delivery-reverify.mts

# 6) 便携发布包（dist + bpq CLI + 4 个 CLI 线程包装器，约 1 MB；Electron 运行时存在时同时产出桌面 zip）
npm run package:release
```

**多 CLI 原生线程**：`ORCH_AGENT_CMD=node scripts/<provider>-cli-agent.mjs`，`provider ∈ {opencode, claude, codex, gemini}`
（同一执行桥契约：`--version` 健康检查、stdin/argv 提示词、流式透传、退出码透传；环境变量 `<PREFIX>_CLI_PATH/CMD/MODEL/ARGS` 覆盖）。

打开终端打印的 `http://127.0.0.1:4190/?apiBaseUrl=...&token=...` 即可。

**不看缓存、直接跑一次真实模型（可选）**：在仓库根目录建 `.env` 写入 `OPENCODE_API_KEY=...`（或 `DEEPSEEK_API_KEY`），或在「基础设施与模型池」页面保存密钥。
「编排设计台 / 独立调试」→ 选择内置「复杂案例一：校园二手交易平台」→ 导入并编排 → 试运行 → 锁定版本 → 发布并实时执行 → 在实时控制台查看门禁、返工与产物。

**直接体验校园二手交易平台产物**：解压 `送审/04-验收材料/complex-case-1-campus-marketplace-wf002-run-c8fb557e-v2-extended.zip`（v2 三端加厚演示版；v1 编排器原始快照为同目录 `…-final.zip`）：

```bash
cd unzipped-product
npm start            # 默认 0.0.0.0:3000，可设 PORT / HOST / DB_PATH
npm test             # 16 个测试文件 / 73 个 node --test 用例
```

打开 http://127.0.0.1:3000/ 。演示账号：任意学号 + 姓名登录（学号填 `admin` 为运营管理员）。可体验：
买家搜索 → 加购 → 下单 → 沙箱支付 → 卖家中心发货 → 确认收货 → 评价 → 运营后台看板/审核/投诉/审计 → 站内消息。

### 产物截图（v2：买家 / 卖家 / 运营管理员三端）

| 商品列表（1440） | 商品详情 · 评价（1440） |
| --- | --- |
| ![商品列表](送审/04-验收材料/screenshots/02-products-1440.png) | ![商品详情](送审/04-验收材料/screenshots/03-product-detail-1440.png) |
| **搜索过滤（1440）** | **我的订单 · 状态流转与评价（1440）** |
| ![搜索过滤](送审/04-验收材料/screenshots/04-search-1440.png) | ![我的订单](送审/04-验收材料/screenshots/08-orders-1440.png) |
| **卖家中心 · 发布 / 发货（1440）** | **运营后台 · 看板 + 审核 + 审计（1440）** |
| ![卖家中心](送审/04-验收材料/screenshots/15-seller-1440.png) | ![运营后台](送审/04-验收材料/screenshots/16-admin-1440.png) |
| **站内消息 · 按订单隔离（1440）** | **沙箱支付（1440）** |
| ![站内消息](送审/04-验收材料/screenshots/17-messages-1440.png) | ![沙箱支付](送审/04-验收材料/screenshots/14-pay-1440.png) |
| **移动端商品列表（390）** | **移动端运营后台（390）** |
| ![移动端商品列表](送审/04-验收材料/screenshots/09-products-390.png) | ![移动端运营后台](送审/04-验收材料/screenshots/19-admin-390.png) |

---

## 3. 核心能力

| 能力 | 说明 |
| --- | --- |
| **多波次 Twin-Graph 编排** | 复杂规格按模块依赖展开为 6 个波次（波内并行、波间汇聚屏障 `P2.W*.JOIN`）；每个波次有区块主 DEV 统一入口 `P2.W*.LEAD`；支持条件分支、检查点、回滚、动态修正节点（ghost node） |
| **结构化 PM 规划（不调用模型）** | `pmAgentMode=structural` 纯确定性展开 15 模块 / 23 需求 / 15 验收 → 45 节点；也支持 `hybrid_llm` 在线 PM 分解 |
| **节点验证契约与证据** | 每个节点带 `verificationClass`（deterministic / exploratory / high_risk）与 `evidenceRequirements`（artifact / tests / browser / gate / human / qa / selfcheck）；`P3.GATE` 按宿主证据判定，证据写回 `node_attempts.evidence_json` |
| **独立浏览器门禁**（`src/engines/browser-gate.ts`） | 不依赖模型自写测试：启动真实 `src/web/server.mjs` → 本机 Edge/Chrome 无头 CDP 渲染五个页面 → 未登录引导 → 可见表单登录 → `keyword` 搜索真实过滤 → 加购 → 下单 → 检查 SQLite 表数与行数增长 → **换端口重启**验证会话/订单仍在 |
| **执行期缺陷台账**（`defect-ledger.ts`） | 门禁/审校缺陷逐条建档（分类、严重度、指向、回归测试）→ 按需求/文件范围派单 → **只回退责任节点及其下游**（兄弟分支不重跑）→ 跨轮次核销（复发沿用编号并升级） |
| **方案反馈闭环**（`plan-feedback.ts`） | 对方案做确定性五维评审（需求覆盖、任务粒度、依赖并行、门禁风险、验收可验证性），反馈可编译为确定性返工补丁并自动复评 |
| **变更失效传播**（`change-invalidation.ts`） | 方案改动后对齐版本快照，给出 none / patch / partial / full 四档重跑策略与复用率 |
| **静态 Router 壳**（`router.ts`） | 决策节点路由：`baseline`（默认）与 `risk_aware`（存在高风险任务时追加 `P2.EXT` 扩展验证分支），路由结果写入审计 |
| **产物快照与复验** | 成功后自动快照到 `<数据目录>/products/<workflowId>/<runId>/`：文件树、`product-manifest.json`（逐条 AC 状态、证据、启动命令）、ZIP 下载；实时控制台可「查看产物 / 打开预览」 |
| **真实模型接入** | `native-api`（OpenAI 兼容 / Anthropic 协议，含 OpenCode Go 供应商）；**默认模型 `deepseek-v4.1-flash`**（2026-12-28 起不再默认 v4-pro，旧数据库启动时自动迁移）；传输层带 cause 链识别与指数退避重试（1s/2s/4s/8s，工作流节点 4 次尝试） |
| **原生 CLI Agent 线程** | `agent-coder` 执行桥 + `scripts/opencode-cli-agent.mjs`（及 claude/codex/gemini 包装器）：在隔离 worktree 内调用本机 CLI，stdout 流式入会话、预检人工门禁、`gateCommand` 验收；实跑 `run-25ae996f`（单节点）、`run-fb82f399`（**2 波 3 节点 + 门禁，波 1 两个 CLI 线程并行**，81 测试通过，约 1 分 48 秒）均 succeeded；整案 R1 `run-1a9e8c24`（24 个 task 全切 CLI）24/24 task succeeded 但门禁 4 类契约缺口 4 轮返工未收敛（人工取消）→ **契约对齐**（宿主门禁契约进提示词 + helper/黑盒测试启发式）后重跑 **R2 `run-e445001c`（WF-009）：第 1 轮即 succeeded · 0 返工 · 97 分钟 · 172 文件 · 15/15 AC · 独立浏览器门禁 PASS · 独立复验 43/43 测试**（详见 `docs/native-cli-agent-thread.md` §7–§9） |
| **编排器 V-Bench v2.1 验证基准**（`benchmark/`） | 三评估轴种子缺陷基准：**3 套件 × 67 突变体（57 缺陷 + 10 对照）→ 57/57 检出 · 漏检 0 · 误报 0**。两真实产物（native-api v2 113 文件 / 73 测试，31 缺陷 31/31；CLI 线程 R2 独立实现 172 文件 / 43 测试，17 缺陷 17/17）用 **AC 测试层 × 独立浏览器门禁** 评估（45/48 测试层、11/48 门禁、仅门禁 3）；**第三评估轴 `preflight`** 对 `mini-shop` 静态夹具评测 `inspectProjectStructure`（9/9 结构缺陷 + 4/4 对照，毫秒级）；两产物三配置消融（A 28/31 → 7/31 → 31/31；C 17/17 → 4/17 → 17/17）；真实产物 Product B 评估保留；公开数据集 `benchmark/dataset/vbench-v2.json`（67 突变体） |
| **`bpq` 编排器 CLI**（`src/cli/bpq.ts`） | **14 个命令**：`status / engines / templates / workflows / workflow / runs / run / gate / report / run-case / bench / extensions（别名 plugins）/ presets / skills`；`run-case <spec.md>` 一键整案（导入→校验→切 CLI 线程→试运行→锁版→自动批准预算预检门禁→运行→轮询→门禁/产物/ZIP）；`bench` 读取 V-Bench v2.1 三评估轴结果（本地文件，全检出退出 0 否则 1）；`extensions` 列出 89 个审计插件并支持 `run [id...] [--dir DIR]` 对目录执行审计（PASS / WARN / BLOCKED，非 PASS 退出 1）；`presets` 查看 36 个 API 预设；`skills` 查看 204 条技能；`engines` 探测 12 个本机编码 CLI（识别到本机 OpenCode v2.6.7）并展示编排器当前引擎；`--json`；自动读取 `.orchestrator/web-access-token`；`report --out` 生成 Markdown 验收报告；打包为 `dist/cli/bpq.cjs`（`docs/bpq-cli.md`） |
| **扩展中心（插件 / 技能 / API 预设 / 脚手架 / 案例库）** | `plugins/` **89 个纯 ESM 审计插件**（`plugin.json` + `index.mjs` + 契约自测 `index.test.mjs`，5 分类：验证 31 / 质量 35 / 文档 8 / 流程 14 / 集成 1，**97 条规则**：密钥/安全、Web 交付与前端、工程规范、文档、Python/Go/Java/SQL/Docker/CI/Shell/Terraform/Nginx/CSS/HTML/JS 语言与工具链规则包等）；`src/engines/extension-registry.ts` 负责清单校验、目录发现、动态加载与 finding 归一化；启用状态持久化在 SQLite `extension_states`；`skills/` **200 张技能卡**由 `src/engines/skill-library.ts` 启动时幂等写入技能库（内置 4 + 200 = **204 条**，5 分类各 40 张）；`src/engines/api-presets.ts` 36 个多供应商 API 预设（4 协议 / 89 个候选模型 / 本地 3）；`src/engines/scaffold-library.ts` 发现 `scaffolds/` **15 个可运行项目模板**（cli / library / service / web / extension / docs，逐个在临时目录跑通 node --test）；`src/engines/case-library.ts` 发现 `cases/` **29 个复杂案例规格**（24 个领域，逐条经 parseRequirementsMarkdown 解析且计数一致）；`products/` 归档 R1/R2 两个 CLI 线程独立实现源码（175 / 172 文件）；`docs/` 增补 `scaffolds.md`、`cases-library.md`；HTTP `/api/extensions`、`/api/extensions/:id/toggle`、`/api/extensions/run`、`/api/api-presets`；工作台「扩展中心」视图；回归 `verify/extension-registry.verify.ts`（缺陷夹具 **89/89 命中 94 条**：阻断 1 / 严重 40 / 轻微 53；干净夹具 0 发现）· `verify/skill-library.verify.ts`（200 卡 / 204 条）· `verify/api-presets.verify.ts` · `verify/scaffolds.verify.ts`（15 模板独立通过）· `verify/case-library.verify.ts`（29 案例解析一致）· `verify/plugins-contract.verify.ts`（89 插件 / 178 契约用例） |
| **多 CLI 原生线程** | `scripts/cli-agent-core.mjs` + `claude-cli-agent.mjs` / `codex-cli-agent.mjs` / `gemini-cli-agent.mjs`（与 `opencode-cli-agent.mjs` 同一契约）；`verify/multi-cli-agent.verify.ts` 假 CLI 夹具回归；`bpq engines` 探测与 `verify/bpq-cli.verify.ts` 覆盖 |
| **交付包干净目录复验**（`scripts/delivery-reverify.mts`） | 临时目录解压 v2 ZIP → 核对 `SHA256.txt` → 干净目录 `node --test` **73/73** → 空库启动真实服务冒烟 → 独立浏览器门禁 **PASS** → 输出 `report.md`/`result.json`（`送审/04-验收材料/delivery-reverify/`） |
| **内置案例库** | 6 个预设（3 通用 + 3 复杂：校园二手 23/15/15、智能工单 22/12/15、在线课程 22/12/15），`bpq templates` 一键查看规模；实跑矩阵见 `docs/cases.md` |

---

## 4. 非玩具校园案例：从规格到“真跑通”

内置「复杂案例一：校园二手交易平台」在 2026-12-22 升级为**非玩具规格**（`docs/non-toy-campus-upgrade.md`）：

- **23 需求（16 FR + 7 NFR）/ 15 验收 / 15 模块 / 6 波 / 45 节点**
- 强制 **`node:sqlite` + `DB_PATH`**、启动幂等迁移、SQLite 写事务、并发不超卖、重启后会话/订单/支付幂等持久化
- 新增验收：**AC-13** 重启与支付幂等持久化、**AC-14** 20 并发下单不超卖、**AC-15** 万级 SQLite 索引搜索 p95 < 300ms
- 浏览器可操作页面（`npm start` → `src/web/server.mjs`，`/`、`/products`、`/products/:id`、`/cart`、`/orders`、`/profile`）与 `keyword` 可提交搜索表单
- 空库种子商品：全新 `DB_PATH` 首次启动时幂等预置已发布种子商品（浏览器门禁用全新临时库，不会预置数据）

### 实跑结果（`run-c8fb557e`，WF-002 v1.0，2026-12-27）

| 指标 | 结果 |
| --- | --- |
| 运行状态 | **succeeded**（40/41 节点成功，1 个条件节点跳过，0 失败；3 轮有界返工） |
| 验收 | 产物清单 **15/15 AC passed**；从 ZIP 重新解压后逐条 AC 命令 15/15 文件、**70 用例全过**；`npm test` 同样 70/70（v2 加厚后 16 文件 / **73 用例全过**） |
| 独立浏览器门禁 | **全部 PASS**：`/` `/products` `/cart` `/orders` `/profile` 渲染；未登录引导；登录表单与登录；`keyword` 搜索真实过滤；加购；下单；`sqlite-baseline PASS(6 tables/5 rows)` → `sqlite PASS(6 tables/9 rows)`；`restart-session PASS`；`restart-order PASS` |
| 花费 | **$18.22**（预算 $20；输入 2351 万 tokens，其中缓存 2017 万，输出 113 万） |
| 耗时 | 08:48Z → 16:26Z（约 7.6 小时，含 3 轮返工、传输重试与 1 个运行时修正节点 `GHOST.1`） |
| 产物 | **112 个文件 / 492 KB**；`readmePath=README.md`、`startCommand=npm start`；`node:sqlite`（14 张业务表 + 6 张 Web 表），无 `sampleProducts` 硬编码 |
| ZIP SHA-256 | `29b28fab5d1a9a5bb05bf71085670220bf390655948314a6e0a826c575472d5c` |

> 详细过程、3 轮返工、5 个缺陷、运行时修正与花费分布见 [`送审/04-验收材料/ACCEPTANCE-REPORT.md`](送审/04-验收材料/ACCEPTANCE-REPORT.md)。

### 旧 WF-020 vs 新 WF-002

| 维度 | 旧 WF-020（旧规格） | 新 WF-002（非玩具规格） |
| --- | --- | --- |
| 数据层 | 进程内 `Map` + `sampleProducts()` | `node:sqlite` 真实落库，`DB_PATH` + 启动幂等迁移 |
| 重启持久化 | 重启即丢 | 换端口重启后会话/订单仍在（浏览器门禁实测） |
| 事务与并发 | 无 | SQLite 写事务；AC-14 二十连接并发不超卖 |
| 搜索 | 内存数组过滤 | SQLite 查询 + 索引；AC-15 万级 p95 < 300ms |
| 验收与门禁 | 12 AC · 自写 HTTP 测试 | 15 AC · 70 用例（v2 73）· 独立 Edge 浏览器门禁 · 节点证据落库 |

---

## 5. 验证与质量

```bash
npm run check          # verify-reference → typecheck → build → verify:gates（32 个门禁）→ 38 项测试
node scripts/verify-reference.mjs   # 137 个参考文件 + 74 个 localFixes + 44 个 localAdditions 哈希核对
cd workflow-orchestrator && npm run verify:gates   # 32 个 verify/*.verify.ts 门禁
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3       # V-Bench v2.1：3 套件 × 67 突变体（57 缺陷 + 10 对照，~3.5 分钟）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-multi.mts --jobs 3 --ablation   # 两产物 × 三配置消融
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/vbench-preflight.mts            # 第三评估轴：静态结构预检（毫秒级）
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs benchmark/validate-mutants.mts            # 校验两产物 54 个突变体 edit 精确命中
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs scripts/delivery-reverify.mts       # 交付包干净目录复验
```

- 参考一致性：`docs/reference-manifest.json` 记录参考基线 `472cd7a…`、逐文件 sha256 与改动理由；新增 `src/`、`verify/` 文件必须登记
- 32 个 verify 门禁覆盖：浏览器门禁（含 SQLite 重启持久化夹具）、节点验证契约、缺陷台账、变更失效、Router、方案反馈、产物桥、传输重试、共担简报、种子商品提示、原生 CLI 线程包装器、**多 CLI 包装器**、`bpq` CLI（14 组）、**验收契约对齐（helper/黑盒测试启发式）**、**扩展注册中心（89 插件）**、**技能库（204 条）**、**API 预设（36 个）**、**脚手架库（15 模板独立运行）**、**案例库（29 规格解析一致）**、**插件契约自测（89 文件 / 178 用例）** 等
- **V-Bench v2.1**（`benchmark/`）：**3 个套件 × 67 个突变体（57 个种子缺陷 + 10 个对照）→ 57/57 检出 · 漏检 0 · 误报 0** —— 两个真实产物用 AC 测试层 × 独立浏览器门禁评测：Product A `campus-v2`（native-api v2，113 文件 / 73 测试，31 缺陷 31/31，123s）与 Product C `cli-r2`（原生 CLI 线程 R2 独立实现，172 文件 / 43 测试，17 缺陷 17/17，89s）；**第三评估轴 `preflight`**：对 `mini-shop` 静态工程夹具评测 `inspectProjectStructure` 静态预检（9 结构缺陷 9/9 检出 + 4 对照，毫秒级）。三配置消融 + 真实产物 Product B 评估 + 公开数据集 `benchmark/dataset/vbench-v2.json`
- **交付复验**（`scripts/delivery-reverify.mts`）：v2 ZIP SHA-256 一致 · 113 文件 · 干净目录 **73/73 测试** · 服务冒烟通过 · 独立浏览器门禁 PASS
- 38 项需求/设计测试（HAMA + 软件设计）在 `npm run check` 内离线运行

### 验证基准 V-Bench（节选，完整表见 [`benchmark/results/vbench-report.md`](benchmark/results/vbench-report.md)）

| 套件 | Product A `campus-v2` | Product C `cli-r2` | 第三评估轴 `preflight` | 合计 |
| --- | --- | --- | --- | --- |
| 对象 / 规模 / 测试 | native-api v2 · 113 文件 · 73 用例 | 原生 CLI 线程 R2 独立实现 · 172 文件 · 43 用例 | `mini-shop` 夹具 · 6 文件 · 静态扫描 | 3 套件 |
| 种子缺陷（web / domain / preflight） | 31（9 / 22） | 17（5 / 12） | 9（preflight） | **57** |
| 检出 | **31 / 31（100%）** | **17 / 17（100%）** | **9 / 9（100%）** | **57 / 57（100%）** |
| 仅 AC 测试层 / 仅独立浏览器门禁（或预检） | 24 / **3**（`M02`、`M04`、`M20`） | 13 / 0 | 9 / — | 37 / **3** + 9 |
| 两层均检出 / 均未检出 | 4 / 0 | 4 / 0 | — / 0 | 8 / 0 |
| 对照组（零缺陷 + 仅注释 + 变量重命名） | 3 / 3 通过 | 3 / 3 通过 | 4 / 4 通过（+无扩展名导入） | 10 / 10 · **误报 0** |
| 用时（jobs=3） | 123s | 89s | <1s | ~3.5 分钟 |
| 真实产物 Product B（CLI 首轮快照，175 文件，`benchmark/results/productb-cli-thread-snapshot.md`） | 自写 AC 测试 **34/34 通过**；独立浏览器门禁 **失败**（`/products 搜索前没有可加购商品`、`缺少可用的加购控件`）——门禁抓到自写测试漏掉的真实缺口 |

### 终端证据（`bpq` CLI，完整样例在 [`送审/04-验收材料/bpq-cli/`](送审/04-验收材料/bpq-cli/)）

```text
$ bpq gate run-fb82f399            # 退出码 0
门禁 · run-fb82f399（WF-006 · v1.0）· 运行状态 succeeded · 返工 0
[CLI.GATE] gate_shell · succeeded · 尝试 1 · 摘要: 门禁通过（…；独立浏览器验收通过)
独立浏览器门禁: 通过（来自门禁摘要）
产物快照: 116 个文件 · 584122 字节 · 生成于 2026-12-27 20:50:35Z
AC 验收（3/3 通过）: …
门禁判定: 通过

$ bpq engines                      # 本机编码 CLI 探测（12 个候选）+ 编排器当前执行引擎
本机编码 CLI 探测（12 个候选 · 可用 1 · 有原生包装器且可用 1）:
opencode      可用    opencode v2.6.7      opencode-cli-agent.mjs
claude        未安装  …                    claude-cli-agent.mjs
…
编排器当前执行引擎: 可用 · opencode-cli-agent 1.0.0 · 模型 deepseek-v4.1-flash · 并发 3 · 超时 900s

$ bpq report run-c8fb557e --out acceptance-run-c8fb557e.md   # Markdown 验收报告（概览/门禁/AC 表/节点/尝试/干预）
```

### 便携发布包 / 落地页 / CI

- **便携 Web 发布包**（`npm run package:release` → `workflow-orchestrator/release/WorkflowOrchestrator-v0.2.0-portable-web.zip`，16 文件 / 1,608,478 字节，送审副本 `送审/04-验收材料/release/`）：内置 `dist/server` + `dist/renderer` + **`dist/cli/bpq.cjs`** + 4 个 CLI 线程包装器 + `Start-Demo.bat` / `start-demo.sh` / `README-DEMO.txt`；解压冒烟 `ORCH_SMOKE_EXIT=1 node scripts/serve-web.mjs` → `Smoke /api/health HTTP 200`。
- **Windows 桌面发布包**（Electron 44 · win32-x64）：`WorkflowOrchestrator-v0.2.0-win32-x64-desktop.zip` **160,124,630 字节**（解压 80 文件 / 391 MB，`WorkflowOrchestrator.exe` 247 MB）；`ORCH_SMOKE_EXIT=1 WorkflowOrchestrator.exe` 冒烟 **2.8s 正常退出**并生成 `orchestrator.sqlite` 458,752 字节。zip 留在 `workflow-orchestrator/release/`（不进 git），元数据/冒烟记录见 `送审/04-验收材料/release/desktop.md`。
- **落地页 + 文档站**：`site/index.html`（零外部依赖，5 张截图）与 **`site/docs/`**（首页 / 验证体系 / V-Bench 基准 / bpq CLI / 扩展中心 / 实跑验收 共 6 页 + `docs.css`）；扩展中心页由插件清单、技能卡与 API 预设目录生成。
- **CI** `.github/workflows/ci.yml`（Windows + Node 24）：`npm run setup` → `npm run check` → V-Bench → 交付复验。

### 交付包干净目录复验（`送审/04-验收材料/delivery-reverify/report.md`）

`SHA-256 一致 · 113 文件 / 560,379 字节 · 干净目录 73/73 测试 · 空库服务冒烟通过 · 独立浏览器门禁 PASS（10.1s）→ 通过`

---

## 6. 目录结构

```text
orchestrator/
├── README.md                     # 本页
├── docs/                         # 设计文档与验收记录
│   ├── verification-system.md    # 节点验证分级 / 证据契约 / 独立浏览器门禁
│   ├── native-cli-agent-thread.md# 原生 CLI Agent 线程（单节点 / 多波次 / 整案）
│   ├── bpq-cli.md                # bpq 编排器命令行（14 命令）
│   ├── extensions.md             # 扩展中心：89 个审计插件 + 启用状态 + HTTP/CLI/视图
│   ├── skills.md                 # 技能库：204 条（内置 4 + 技能卡 200）
│   ├── scaffolds.md              # 脚手架库：15 个可运行项目模板
│   ├── cases-library.md          # 案例库：29 个复杂案例规格（24 领域）
│   ├── api-presets.md            # 多供应商 API 预设目录（36 预设 / 4 协议 / 89 模型）
│   ├── cases.md                  # 内置案例库与实跑矩阵
│   ├── non-toy-campus-upgrade.md # 校园案例非玩具化升级
│   ├── router-shell.md           # 静态 Router 壳
│   ├── API-CONTRACTS.md / SCHEMA.md / ALIGNMENT-REPORT.md ...
│   └── acceptance/               # 各轮验收报告（2026-12-27 为本次）
├── benchmark/                    # 编排器 V-Bench 验证基准（mutants.mjs / vbench.mts / results/ / README.md）
├── plugins/                      # 89 个审计插件包（<id>/plugin.json + index.mjs + index.test.mjs，5 分类 · 97 条规则）
├── skills/                       # 200 张技能卡（<slug>/SKILL.md，frontmatter + 正文，5 分类各 40 张）
├── scaffolds/                    # 15 个可运行脚手架模板（<id>/template.json + 源码 + node:test 用例）
├── cases/                        # 29 个复杂案例规格（<slug>/meta.json + case.md，24 个领域）
├── products/                     # 两个原生 CLI 线程独立实现的产品源码（cli-r1 175 文件 / cli-r2 172 文件）
├── site/                         # 落地页（index.html + screenshots 资产，零外部依赖）
├── .github/workflows/ci.yml      # CI：Windows + Node 24 → setup → check → V-Bench → 交付复验
├── CHANGELOG.md                  # 更新日志
├── scripts/                      # check.mjs / verify-reference.mjs / delivery-reverify.mts / opencode|claude|codex|gemini-cli-agent.mjs / cli-agent-core.mjs ...
├── requirements-engineering/     # HAMA 需求工程服务
├── software-design/              # 软件设计服务
├── workflow-orchestrator/
│   ├── src/core/                 # planner / verification / router / twin-graph / defect-ledger / plan-feedback ...
│   ├── src/engines/              # orchestrator / certifier / browser-gate / product-manager / extension-registry / skill-library / api-presets / scaffold-library / case-library ...
│   ├── src/adapters/             # native-api（OpenAI 兼容 / Anthropic）与能力路由
│   ├── src/cli/                  # bpq.ts（14 命令）+ detect-agents.ts（本机 CLI 探测）→ dist/cli/bpq.cjs
│   ├── src/server/               # runtime / http-router / secret-vault
│   ├── renderer/src/             # React 工作台七视图（含扩展中心 ExtensionsView）
│   ├── verify/*.verify.ts        # 32 个验证门禁
│   └── dist/                     # 已构建产物（可免构建直接启动）
└── 送审/                          # 送审材料：PPT、演示脚本、工程笔记、验收材料、贡献分配表
```

---

## 7. 边界与说明

- **校园 SSO 为本地模拟**：登录使用学号 + 姓名绑定（`campusToken` 只透传，未接真实校园统一身份认证网关）
- **支付为沙箱**：HMAC-SHA256 回调签名与持久化幂等去重是真实实现，网关为 `createSandboxGateway` 本地模拟
- **执行线程**：默认仍是受限原生 API 工具回路（读/写文件 + `run_node` 自检）；已新增**原生 CLI Agent 线程**（OpenCode CLI，经 `scripts/opencode-cli-agent.mjs` 接入 `agent-coder` 执行桥），单节点 `run-25ae996f` 与 2 波 3 节点 + 门禁 `run-fb82f399` succeeded；**整案 CLI 线程**：R1 `run-1a9e8c24` 的 24 个 task 全部由 CLI 线程完成（首轮 ~1h14m、175 文件、自写 34 测试全过），但 `P3.GATE` 的 4 类契约缺口经 4 轮返工未收敛、人工取消；随后把门禁契约写进提示词并放宽 helper/黑盒测试启发式，重跑 **R2 `run-e445001c`（WF-009）第 1 轮即 succeeded（0 返工 · 97 分钟 · 172 文件 · 15/15 AC · 独立浏览器门禁 PASS · 独立复验 43/43 测试）**（`docs/native-cli-agent-thread.md` §7–§9）；45 节点校园整案默认模板仍走 native-api（CLI 线程为可选配置）
- **Router 仍是静态壳**：无动态路由、探索型节点沙盒或模板自动选择
- **参考基线**：三个子系统移植自 `ycwang-April/SE-TeamPrjoect@472cd7a`，本地修复 75 个文件、新增 56 个文件（全部登记在 `docs/reference-manifest.json`）；本轮增量集中在验证体系、浏览器门禁、非玩具规格、缺陷台账、路由壳、原生 CLI 线程（含多 CLI 包装器）、V-Bench、`bpq` CLI、交付复验、验收契约对齐、便携发布包与落地页、**扩展中心（40 插件 / 36 技能 / 36 API 预设）**
- **V-Bench 的边界**：2 个独立产物 × 48 个人工挑选的种子缺陷 + 6 个对照 + 第三评估轴（静态预检，人工构造的 `mini-shop` 夹具 × 9 结构缺陷 + 4 对照）+ 三配置消融 + 1 个真实 CLI 产物评估（Product B）；同一需求领域的两份实现，不是跨领域公开题库，不直接等价于「对任意模型生成的泛化检出率」。数据集清单见 `benchmark/dataset/vbench-v2.json`；后续可继续扩充跨领域案例。
- **多 CLI 的边界**：OpenCode / Claude Code / Codex / Gemini 四个包装器同一契约；本机只安装了 OpenCode CLI（其余 3 个用假 CLI 夹具回归，未做真实模型实跑）；`bpq engines` 探测 12 个候选但只有 4 个有包装器
- **发布与桌面**：便携 Web 发布包 1.6 MB 与 **Windows 桌面 zip 152 MB（Electron 44）**均已产出并冒烟通过（桌面仅做 `ORCH_SMOKE_EXIT=1` 启动/加载/自动退出冒烟，未做 GUI 交互人工验收；桌面 zip 不进 git、不进打包 zip 以控制体积）；扩展中心提供本地插件包（89 个，含 178 个契约用例）、200 张技能卡、15 个脚手架模板与 29 个案例规格，尚无在线插件市场/远程协同/手机端
- **`bpq` CLI 的边界**：14 个命令 = 9 个查询 + 一键整案 `run-case` + 本地 `bench` + `extensions`（列表只读、`run` 执行审计并写审计台账）+ `presets` + `skills`；API 命令需要编排器工作台已启动（`engines` 在服务不可达时仍输出本机探测，`bench` 只读本地结果文件）；`run-case` 默认把任务节点切到 CLI 线程，需工作台以 `ORCH_AGENT_CMD` 启动，且自动批准仅限预算预检/重新执行/三轮失败重试门禁
- **扩展中心的边界**：89 个内置插件全部为确定性静态审计/规则扫描（不调用模型、不改目标目录）；技能库为内置技能 + 仓库 `skills/` 技能卡（无远程下载）；API 预设为只读目录（密钥需自行通过工作台或环境变量配置）；脚手架模板只含 Node.js 零依赖模板（15 个，逐个在临时目录跑通测试），案例规格为设计规格模板（29 个，需结合具体场景实施）；工作台扩展中心视图仅覆盖插件 / 技能 / MCP / 预设展示与审计
- **当前边界（如实）**：已补齐桌面发布包、文档站（6 页 `site/docs/`，含扩展中心）、扩展中心（89 插件 / 204 技能 / 36 API 预设）、脚手架库（15 模板）、案例库（29 规格）、两个 CLI 线程产物源码（`products/`）、V-Bench v2.1（3 套件 / 67 突变体 / 公开数据集 JSON）、GitHub Pages 上线；仍待补：在线插件市场/远程协同/手机端、多 CLI 真实模型实跑、跨领域公开题库与更大平台体量。

---

## 8. 文档索引

| 想了解 | 看这里 |
| --- | --- |
| 验证体系（证据契约 + 浏览器门禁） | [`docs/verification-system.md`](docs/verification-system.md) |
| 验证基准 V-Bench v2.1（3 评估轴 × 57 缺陷 + 10 对照 + 消融 + Product B + 数据集） | [`benchmark/README.md`](benchmark/README.md) · [`benchmark/results/vbench-v2.md`](benchmark/results/vbench-v2.md) · [`benchmark/results/vbench-report.md`](benchmark/results/vbench-report.md) · [`benchmark/results/vbench-cli-r2-report.md`](benchmark/results/vbench-cli-r2-report.md) · [`benchmark/results/vbench-preflight-report.md`](benchmark/results/vbench-preflight-report.md) · [`benchmark/dataset/README.md`](benchmark/dataset/README.md) · [`benchmark/results/productb-cli-thread-snapshot.md`](benchmark/results/productb-cli-thread-snapshot.md) |
| 文档站（6 页） | [`site/docs/index.html`](site/docs/index.html) · [`site/docs/benchmark.html`](site/docs/benchmark.html) · [`site/docs/verification.html`](site/docs/verification.html) · [`site/docs/cli.html`](site/docs/cli.html) · [`site/docs/extensions.html`](site/docs/extensions.html) · [`site/docs/acceptance.html`](site/docs/acceptance.html) |
| **扩展中心（89 审计插件 / 204 技能 / 36 API 预设）** | [`docs/extensions.md`](docs/extensions.md) · [`docs/skills.md`](docs/skills.md) · [`docs/api-presets.md`](docs/api-presets.md) |
| **脚手架库（15 模板）· 案例库（29 规格）** | [`docs/scaffolds.md`](docs/scaffolds.md) · [`docs/cases-library.md`](docs/cases-library.md) |
| `bpq` 编排器命令行（14 命令，含 run-case / engines / bench / extensions / presets / skills） | [`docs/bpq-cli.md`](docs/bpq-cli.md) |
| 内置案例库与实跑矩阵 | [`docs/cases.md`](docs/cases.md) |
| 原生 CLI Agent 线程（OpenCode / Claude / Codex / Gemini + 整案复盘） | [`docs/native-cli-agent-thread.md`](docs/native-cli-agent-thread.md) |
| 更新日志 / 文档索引 / 落地页 | [`CHANGELOG.md`](CHANGELOG.md) · [`docs/README.md`](docs/README.md) · [`site/index.html`](site/index.html) |
| 校园案例非玩具化升级 | [`docs/non-toy-campus-upgrade.md`](docs/non-toy-campus-upgrade.md) |
| 静态 Router 壳 | [`docs/router-shell.md`](docs/router-shell.md) |
| API 契约 / 表结构 / 对齐报告 | [`docs/API-CONTRACTS.md`](docs/API-CONTRACTS.md) · [`docs/SCHEMA.md`](docs/SCHEMA.md) · [`docs/ALIGNMENT-REPORT.md`](docs/ALIGNMENT-REPORT.md) |
| 本次实跑验收报告 | [`送审/04-验收材料/ACCEPTANCE-REPORT.md`](送审/04-验收材料/ACCEPTANCE-REPORT.md) |
| 答辩材料 | [`送审/README.md`](送审/README.md) |
| 历史 README（详细版归档） | [`docs/README-archive-2026-12-27.md`](docs/README-archive-2026-12-27.md) |
