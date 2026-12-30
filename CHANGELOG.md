# 更新日志（CHANGELOG）

> 只记录对交付/评审有意义的改动；逐文件哈希与理由见 `docs/reference-manifest.json`。

## 2026-12-28 · 第十轮（体量加码）：89 审计插件 + 204 技能 + 15 脚手架 + 29 案例 + 两个 CLI 产物源码

- **审计插件 40 → 89**（`plugins/`，每个插件含 `plugin.json` + `index.mjs` + 契约自测 `index.test.mjs`，共 267 个文件）：新增 49 个规则插件——Python 8（debug print / 裸 except / eval-exec / shell=True / SQL f-string / 通配导入 / verify=False / os.system）、Go 6（fmt 输出 / InsecureSkipVerify / context.TODO / panic / SQL 拼接 / 无超时 Client）、Java 4（System.out / printStackTrace / Thread.sleep / 空 catch）、SQL 4（SELECT * / DROP TABLE / 无 WHERE 的 DELETE、UPDATE）、Docker/CI/YAML 9（latest 标签 / ADD / apt 推荐包 / 非 root USER / .dockerignore / privileged / k8s latest / workflow permissions / action tag / debug:true）、Nginx/Shell/Terraform 6（server_tokens / curl|sh / rm -rf 变量 / set -e / eval / 0.0.0.0/0）、CSS/HTML/JS 8（outline:none / !important / 正 tabindex / 空 href / alert / document.write / localStorage token / var）、文档配置 4（未闭合代码块 / 占位 JSON / .editorconfig 缺失）；插件总数 **89 个 / 5 分类（验证 31 · 质量 35 · 文档 8 · 流程 14 · 集成 1）/ 97 条规则**。
- **技能卡 32 → 200**（`skills/`，5 个分类各 40 张）+ 内置 4 = **204 条技能**；新增 `verify/skill-library.verify.ts` 断言同步到 200 卡 / 204 条 / HTTP 204。
- **项目脚手架库**（`scaffolds/` **15 个可运行模板** / 93 个文件 / 6 个分类：cli · library · service · web · extension · docs）：node-cli、esm-library、http-api、sqlite-service、static-site、plugin-starter、skill-starter、worker-poller、auth-session、markdown-report、web-form、events-bus、cache-lru、config-loader、csv-tools；每个模板自带 `template.json`、`package.json` 与 node:test 用例；引擎 `src/engines/scaffold-library.ts` + 门禁 `verify/scaffolds.verify.ts`（逐个复制到临时目录运行 node --test 全部通过）。
- **复杂案例库**（`cases/` **29 个可解析规格模板** / 58 个文件 / **24 个领域**）：`meta.json` + `case.md`（6 FR + 2 NFR + 4 AC + 4 模块）；引擎 `src/engines/case-library.ts` + 门禁 `verify/case-library.verify.ts`（逐条经 `parseRequirementsMarkdown` 解析且计数一致）；`docs/cases-library.md`。
- **两个 CLI 线程产物源码归档**（`products/`）：`cli-r1/`（R1 首轮快照 175 文件，对应 V-Bench Product B）与 `cli-r2/`（R2 succeeded 快照 172 文件，对应 `cli-r2` 评估轴）原样解压为可逐文件审阅目录，附 `products/README.md`。
- **插件契约自测**：为全部 89 个插件生成 `index.test.mjs`（清单字段 + 空目录运行 finding 结构），新增门禁 `verify/plugins-contract.verify.ts`（89 个测试文件 / **178 个用例全部通过**）。
- **门禁与清单**：新增 3 个 verify 门禁（scaffolds / case-library / plugins-contract），`check.mjs` 共 **32 个 verify 门禁**；`extension-registry` 扩展夹具（Python/Go/Java/SQL/Docker/CI/Shell/Terraform/Nginx/CSS/HTML/JS/Markdown/JSON）后缺陷夹具 **89/89 命中 94 条（阻断 1 / 严重 40 / 轻微 53）· 干净夹具 0 发现**；`docs/reference-manifest.json` 更新为 137 参考文件 / **75 localFixes / 56 localAdditions**。
- **文档与站点**：新增 `docs/scaffolds.md`、`docs/cases-library.md`，重生成 `docs/extensions.md`（89 插件全表）、`docs/skills.md`（204 条）、`docs/api-presets.md`、`site/docs/extensions.html`；README / docs/README / docs/bpq-cli / 送审 README / 落地页与文档站首页数字同步；验收报告新增 **§28**；PPT 第 16/17 页重导；`送审-材料打包.zip` 重打。

## 2026-12-28 · 第八/九轮：扩展中心（40 审计插件 / 36 技能 / 36 API 预设）+ bpq CLI 13 命令 + 工作台扩展中心视图

- **扩展注册中心**（`plugins/` + `workflow-orchestrator/src/engines/extension-registry.ts`）：**40 个纯 ESM 审计插件**（`plugins/<id>/plugin.json` + `index.mjs`），5 个分类（验证 11 / 质量 15 / 文档 5 / 流程 8 / 集成 1）、**48 条规则**——密钥扫描、调试断点、空 catch、测试资产、依赖固定、类型抑制、TODO/console/大文件/明文 HTTP、Web 交付八项（doctype/title/lang/viewport/img-alt/button-type/anchor-blank-rel/duplicate-id）、工程规范七项（package meta/engines/lockfile/gitignore/json 有效性/占位 test/tsconfig strict）、README 使用说明、安全五项（eval/innerHTML/弱哈希/命令注入/默认密钥回退）与健壮性三项（CORS 通配/Cookie 属性/硬编码公网 IP）。清单校验 9 类非法、目录发现记 issues 不抛出、`run(ctx)` 动态加载与 finding 归一化、单插件异常隔离；**启用状态持久化在 SQLite `extension_states`**（`listExtensionStates` / `setExtensionEnabled`）。
- **技能库**（`skills/` + `src/engines/skill-library.ts`）：**32 张技能卡**（`skills/<slug>/SKILL.md`，frontmatter + 正文，5 分类：pm_plan 6 / backend 6 / frontend 6 / qa 7 / governance 7），runtime 启动时幂等写入 `skills` 表（内置 4 + 32 = **36 条**，保留原 id 与较大使用次数）。
- **多供应商 API 预设目录**（`src/engines/api-presets.ts`）：**36 个预设 / 4 种协议（openai-compatible 33 · anthropic-messages 1 · gemini 1 · ollama 1）/ 89 个候选模型 / 本地 3**；默认通道 `opencode-go` 默认模型 `deepseek-v4.1-flash`。
- **HTTP API**：`GET /api/extensions`、`POST /api/extensions/:id/toggle`、`POST /api/extensions/run`（缺省运行已启用插件，`ids` 可显式指定；写审计台账；目录不存在/未知 id → 404）、`GET /api/api-presets`。
- **`bpq` CLI 扩为 13 个命令**：新增 `extensions`（别名 `plugins`，支持 `run [id...] [--dir DIR]`，判定 PASS / WARN / BLOCKED，非 PASS 退出 1）、`presets [<id>]`、`skills`；VERSION 0.2.0；`verify/bpq-cli.verify.ts` 扩为 **14 组**。
- **工作台「扩展中心」视图**（`renderer/src/views/ExtensionsView.tsx` + `App.tsx` 导航 + `client.ts` 4 个方法 + `Icons.tsx` 2 个图标）：插件分类筛选与启用开关、运行审计（目录 / 汇总 / 逐插件发现 / 提示）、API 预设搜索与协议筛选卡片、技能库与 MCP 服务池。
- **回归门禁**：新增 `verify/extension-registry.verify.ts`（缺陷夹具 **40/40 命中 42 条：阻断 1 / 严重 18 / 轻微 23**；干净夹具 **0 发现**；SQLite 持久化；HTTP 端到端）、`verify/api-presets.verify.ts`（36 预设 / 89 模型 / 字段约束 / 查询 / 搜索）、`verify/skill-library.verify.ts`（32 卡 / 幂等写入 36 / HTTP `/api/skills` 36 条）。
- **文档与站点**：新增 `docs/extensions.md`、`docs/skills.md`、`docs/api-presets.md`；文档站新增第 6 页 `site/docs/extensions.html`（40 插件 / 36 技能 / 36 预设全量目录）并更新导航与首页/落地页数字；`README.md`、`docs/README.md`、`docs/bpq-cli.md` 同步。
- **清单与校验**：`docs/reference-manifest.json` 更新为 137 参考文件 / **75 localFixes / 51 localAdditions**；`node scripts/check.mjs` exit 0（**29 个 verify 门禁** / 38 项测试）；验收报告新增 **§27**。

## 2026-12-28 · 第六轮：产物 UI 视觉升级（校园二手交易平台 v2）

- **产物 UI 重做**（送审/04-验收材料/unzipped-product/src/web/layout.mjs + pages.mjs 首页标题）：全新设计系统 v2 —— 毛玻璃吸顶导航（渐变 Logo「集」+ CAMPUS MARKET 副标 + 药丸导航 + 用户 chip）、渐变网格 Hero（欢迎来到 校园二手交易平台 渐变主标题 + 玻璃按钮）、KPI 统计卡（顶部渐变条 + 渐变数字）、商品卡片（圆角 18、悬停上浮、封面悬停缩放、20px 珊瑚价格、渐变「加入购物车」+ ghost「查看详情」）、渐变按钮体系（主/ghost/小号/danger/warn/gray）、搜索栏（圆角输入 + 渐变搜索按钮 + 聚焦光环）、悬浮卡片、圆角浅色表头表格、状态药丸、消息气泡、深色页脚；600px/420px 响应式（移动端横向可滚导航、双列统计卡、单列商品卡）；保持全部功能文案与表单/选择器契约。
- **产物一致性**：v2 ZIP 重打（113 文件 / 224,311 字节，SHA-256 934605abb853730e5fb62bf2abd6e7056d3c3c4959e2d9fc8e5c0fb2ac6fbb0，替换旧 5caa33d8…；同步 送审/04-验收材料/SHA256.txt、deliverables/ 与全部文档引用）；产物测试 **73/73** 通过；独立浏览器门禁 **PASS**（10.6s）；delivery-reverify **PASS**（113 文件 / 570,976 字节 / 73/73 / 冒烟通过 / 门禁 PASS）；V-Bench campus-v2 在新 UI 产物上重跑 **31/31 检出**（两产物合计 57/57 不变）；19 张截图（1440/390 双视口）与 site/assets 5 张截图按新 UI 重拍；PPT/PDF/演示视频重导。新 UI 在 4321 演示实例（重启加载）与 unzipped-product 直接可用；验收报告新增 **§24**。

## 2026-12-28 · 第五轮：V-Bench v2.1 第三评估轴 + bpq bench（第 10 命令）+ UI 升级 + GitHub Pages 上线

- **V-Bench v2.1 三评估轴**：新增第三评估轴 `preflight`（静态项目结构预检的突变测试）——夹具 `benchmark/fixtures/mini-shop/`（6 文件）+ `benchmark/mutants-preflight.mjs`（9 结构缺陷 + 4 对照）+ 运行器 `benchmark/vbench-preflight.mts`；**9/9 缺陷检出（category + path 命中）· 4/4 对照 0 诊断 · <1ms/突变体**。`vbench-multi.mts` 升级为三套件总运行器；**总结果：3 套件 × 67 突变体（57 缺陷 + 10 对照）→ 57/57 检出 · 漏检 0 · 误报 0**；数据集 `benchmark/dataset/vbench-v2.json` 升级 v2.1.0（67 突变体，preflight 带 expectCategories / expectPaths）；`benchmark/README.md`、`benchmark/dataset/README.md` 更新。
- **`bpq bench`（第 10 个命令）**：读取 V-Bench v2.1 结果（本地文件、无需工作台），输出总览 / 套件表 / 两产物分层 / 三配置消融；`--dir` / `BPQ_BENCH_DIR`；全检出退出 0、有漏检或误报退出 1；`--json`；`verify/bpq-cli.verify.ts` 扩为 **11 组**；`docs/bpq-cli.md` / README / 文档站 / 落地页同步 10 命令；`docs/reference-manifest.json` 更新 `src/cli/bpq.ts` 与 `verify/bpq-cli.verify.ts` 的 sha256/理由。
- **UI 升级**：文档站 `site/docs/docs.css` 设计系统 v2（渐变网格 Hero、毛玻璃吸顶导航、KPI 数字卡、悬浮卡片、圆角表格、窗口三点代码块、渐变强调提示面板、消融条形图、深色页脚、入场动画、320px 响应式无溢出）；文档站 5 页与落地页 `site/index.html`（视觉升级 v2 样式层 + 窄屏溢出修复 + 陈旧文案清理）同步 V-Bench v2.1 与 10 命令。
- **GitHub Pages 上线**：fork `stu210917/bpq` 的 `gh-pages` 分支（14 文件，`.nojekyll`）+ Pages 源 `gh-pages`（HTTPS）；`https://stu210917.github.io/bpq/` 与 `/docs/benchmark.html` 实测 HTTP 200。
- **验收/校验**：验收报告新增 **§23 第五轮**；PPT 第 16/17/18 页同步 V-Bench v2.1 / 10 命令 / Pages 并重导 PDF 与视频；`node scripts/check.mjs` exit 0（137 参考文件 / 74 localFixes / 44 localAdditions / 26 verify 门禁 / 38 测试）；送审副本与 `送审-材料打包.zip` 重打；PR #4 增量推送。

## 2026-12-28 · 第四轮：平台与基准扩容（V-Bench v2 多产物 + 桌面发布包 + 文档站）

- **V-Bench v2 多产物验证基准**（`benchmark/`）：**2 个独立产物 × 54 个突变体（48 个种子缺陷 + 6 个对照）→ 48/48 检出 · 漏检 0 · 误报 0**。
  - Product A `campus-v2`（native-api v2，113 文件 / 73 测试）：31 缺陷（web 9 / domain 22）31/31 检出，测试层 28、浏览器门禁 7、仅门禁 3（`M02`/`M04`/`M20`），对照 3/3，123s（v1 的 20 缺陷扩容 11 个：M21–M31）。
  - Product C `cli-r2`（原生 CLI 线程 R2 独立实现，172 文件 / 43 测试）：17 缺陷（web 5 / domain 12）17/17 检出，测试层 17、浏览器门禁 4、对照 3/3，89s。
  - 新增 `benchmark/mutants-cli-r2.mjs`、`benchmark/vbench-multi.mts`（多产物总运行器）、`benchmark/validate-mutants.mts`（54 个突变体精确命中校验）、`benchmark/build-dataset.mts` + `benchmark/dataset/vbench-v2.json`（公开数据集 JSON）+ `benchmark/dataset/README.md`。
  - `benchmark/vbench.mts` 支持 `--suite campus-v2|cli-r2`（cli-r2 从 R2 最终快照 ZIP 自动解压产物）；`applyEdits` 统一 CRLF→LF 后匹配；复跑：`vbench-multi.mts --jobs 3`（~3.5 分钟）。
  - 三配置消融按两产物重跑（`vbench-ablation.*`、`vbench-cli-r2-ablation.*`）；真实产物 Product B 评估保留。
- **Windows 桌面发布包**：`npm run package:release` 产出 `WorkflowOrchestrator-v0.2.0-win32-x64-desktop.zip`（Electron 44 · win32-x64 · 160,124,630 字节，解压 80 文件 / 391 MB，`WorkflowOrchestrator.exe` 247 MB）；`ORCH_SMOKE_EXIT=1` 冒烟 2.8s 正常退出并生成 `orchestrator.sqlite`（458,752 字节）；便携 Web 包重建为 16 文件 / 1,608,478 字节并冒烟 `Smoke /api/health HTTP 200`。证据：`送审/04-验收材料/release/desktop.md`、`SHA256.txt`、`smoke.md`（桌面 zip 留在 `workflow-orchestrator/release/`，不进 git）。
- **文档站 5 页**：`site/docs/index.html`、`verification.html`、`benchmark.html`、`cli.html`、`acceptance.html` + `docs.css`（零外部依赖）；`site/index.html` 更新 V-Bench v2 结果卡、26 verify 门禁与「文档站」入口。
- **文档/验收**：`README.md` V-Bench/发布/边界/索引同步；验收报告新增 **§22**（第四轮：平台与基准扩容）；送审副本与 `送审-材料打包.zip` 重打。
- 说明：本轮未改 `src/` 或 `verify/`，`docs/reference-manifest.json` 不变（137 参考文件 / 74 localFixes / 44 localAdditions / 26 verify 门禁 / 38 测试，`node scripts/check.mjs` exit 0）。

## 2026-12-28 · 整案 CLI 契约对齐、V-Bench 扩容、多 CLI 与产品化

- **默认模型统一为 `deepseek-v4.1-flash`**（不再默认 v4-pro）：内置默认值（`schema.ts`）、启动迁移旧默认值（`database.ts`）、`certifier` 与 `/api/bootstrap` 回退值同步更新；在线 `native-api` 能力清单与文档同步；历史 v4-pro 运行记录保留为当时事实。
- **整案 CLI 线程 R2 `run-e445001c`（WF-009）succeeded**：契约对齐后第 1 轮通过——0 返工 · 97 分钟 · 23 个可执行 task 全成功（1 条件跳过）· 172 文件 / 1,196,870 字节 · 15/15 AC · 独立浏览器门禁 PASS · 独立复验 43/43 测试 · 缺陷 0 条 · `spentUsd=0`。
- **项目结构静态预检**：`src/engines/project-integrity.ts` + `verify/project-integrity.verify.ts`；`P3.GATE` 内静态检查相对导入/依赖声明/package.json/静态 HTML，✖ 行带路径可派单。
- **双生执行图连线优化**：自定义 `routed` 正交路由 + 层级调整（连线在卡片下、阶段底板上），不再压住节点文字。

- **整案 CLI 线程契约对齐**（`run-1a9e8c24` 复盘后）
  - `workflow-orchestrator/src/engines/agent-prompt.ts`：`buildAgentTaskPrompt` 为所有任务提示词追加「宿主门禁契约」（交付形态、`package.json` test 安全标志、验收测试直接 import 生产模块、空库种子商品、浏览器 Web 契约、SQLite 契约）——CLI 线程（agent-coder）与原生执行器同一口径。
  - `workflow-orchestrator/src/engines/certifier.ts`：验收测试完整性启发式支持本地 helper（`test-support/` 等，深度 ≤ 2）与黑盒 HTTP 集成测试（启动真实服务 + 真实 HTTP + 引用真实入口可不直接 import 生产模块）；stub/fake/mock、`test/` 辅助实现、只调 render 的假 UI 测试仍被拒绝。
  - 新增 verify 门禁 `verify/cli-contract.verify.ts`；重启服务后重跑整案 CLI 线程（WF-009）。
- **多 CLI 原生线程**
  - `scripts/cli-agent-core.mjs`（共享核心）+ `scripts/claude-cli-agent.mjs`、`scripts/codex-cli-agent.mjs`、`scripts/gemini-cli-agent.mjs`（与 `opencode-cli-agent.mjs` 同一执行桥契约）。
  - `bpq engines`：本机编码 CLI 探测（12 个候选：opencode/claude/codex/gemini/cursor-agent/qwen/kimi/copilot/aider/goose/amp/crush）+ 编排器当前执行引擎；`verify/multi-cli-agent.verify.ts` 与 `bpq-cli` 门禁覆盖。
- **V-Bench v2**：`benchmark/vbench.mts --ablation` 三配置消融（仅 AC 测试层 / 仅独立浏览器门禁 / 两层组合）；新增真实产物评估 `benchmark/results/productb-cli-thread-snapshot.*`（CLI 线程首轮快照：自写 34 测试全过、独立门禁抓到空库无种子商品）。
- **产品化**
  - `scripts/package-release.mjs`：便携 Web 发布包内置 `bpq` CLI 与 4 个 CLI 线程包装器；产物 `WorkflowOrchestrator-v0.2.0-portable-web.zip`（1.07 MB，冒烟 PASS）。
  - `site/`：单文件落地页（`site/index.html` + 截图资产）；`.github/workflows/ci.yml`（Windows + Node 24：setup → check → V-Bench → 交付复验）；`docs/README.md` 文档索引。

## 2026-12-28 · 工程化增强：V-Bench、bpq CLI、交付复验、案例库（PR #4 提交 59410280）

- **V-Bench 验证基准**（`benchmark/`）：20 个种子缺陷（9 端到端 + 11 领域）× AC 测试层 + 独立浏览器门禁 + 3 个对照；**20/20 检出、仅门禁 3、漏检 0、误报 0、115s**。
- **`bpq` 编排器 CLI**（`src/cli/bpq.ts` → `dist/cli/bpq.cjs`）：status / templates / workflows / workflow / runs / run / gate / report，只读、`--json`、gate 退出码；`verify/bpq-cli.verify.ts` 离线回归。
- **交付包干净目录复验**（`scripts/delivery-reverify.mts`）：SHA-256 一致 · 113 文件 · 73/73 测试 · 空库服务冒烟 · 独立浏览器门禁 PASS（10.1s）。
- **内置案例库**：`docs/cases.md`（6 预设：3 通用 + 3 复杂，复杂案例 67 FR/NFR · 39 AC · 45 模块；四组实跑矩阵）。
- **文档**：`docs/README.md`（索引）、`docs/bpq-cli.md`、`docs/cases.md` 等。
- **整案 CLI 线程 `run-1a9e8c24`**（如实记录）：24/24 task succeeded、首轮 ~1h14m、快照 175 文件 / 1.28 MB、自写 34 测试全过；`P3.GATE` 4 类验收契约缺口 4 轮未收敛，人工取消（复盘见 `docs/native-cli-agent-thread.md` §7）。
- 材料：PPT 19 页（+ 演示视频 mp4）、验收报告 §12–§16、`送审-材料打包.zip`（194 文件 / 12.4 MB）。

## 2026-12-27 · 原生 CLI Agent 线程、v2 产物、非玩具校园整案（PR #4 提交 f38304e1）

- **非玩具校园整案实跑** `run-c8fb557e`（WF-002）：succeeded 40/41 节点、3 轮返工、15/15 AC、独立浏览器门禁 PASS、$18.2208；v1 快照 112 文件。
- **v2 三端加厚演示版**：买家/卖家/运营 + 沙箱支付、评价投诉消息、订单流转；16 测试文件 / 73 用例全过。
- **原生 CLI Agent 线程**：`scripts/opencode-cli-agent.mjs` + `agent-coder` 执行桥；单节点 `run-25ae996f`、2 波 3 节点并行 `run-fb82f399` 成功；`verify/opencode-cli-agent.verify.ts`。
- 修复：传输重试（429 / fetch failed 指数退避）、缺陷共担简报、SQLite 超时 900s、空库种子商品约束、产物快照等待、`.claude/agents` 角色模板补齐；`docs/reference-manifest.json` 73 localFixes / 37 localAdditions（后续 39）。

## 2026-12-22 · 验证体系升级与工作台

- 节点验证分级与证据契约（`verificationClass` / `evidenceRequirements` / `evaluateNodeEvidence`）。
- 独立 Edge/Chrome 浏览器门禁（`src/engines/browser-gate.ts`）+ SQLite 重启持久化夹具。
- 缺陷台账（逐条建档 → 派单 → 局部回退 → 跨轮核销）、方案反馈闭环、变更失效传播、静态 Router 壳、产物快照与预览。
