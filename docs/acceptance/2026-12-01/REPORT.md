# A–E 交付与实际验收记录

日期：2026-12-01，界面验收时间采用 UTC+8。目标分支：`feat/reference-alignment-472cd7a`。

已完成 A–D 的代码、实际浏览器操作和 E 的核心 Web 全链路回归。**真实商业模型未验证；Electron 下载没有完成，桌面启动未验证。** 编排执行使用离线确定性产物，不能把节点成功等同于完成校园/账本业务系统。

## 提交与改动定位

| 任务 | 文件与关键位置 | 改动及老师验收方法 |
| --- | --- | --- |
| A | `workflow-orchestrator/renderer/src/views/WorkflowsView.tsx:447`、`:1448`、`:1489`、`:1739`、`:1768` | 编排设计台顶部新增完整流程/独立调试入口；弹窗选择真实工程、内置三份示例、上传 Markdown/JSON 或手工粘贴。点“载入示例规格→导入并编排”，期望新工作流自动选中，图和校验可见。 |
| A | `workflow-orchestrator/src/core/spec-parser.ts:151`、`:215` | JSON 嗅探与可读错误；消费 PM 的 goalSpec，保留模块、需求/AC 编号与归属。解析真实 PRD 的 FR/NFR 哈希编号和对应 AC。上传第一部分导出的 PRD，期望 4 需求/4 AC，追踪编号不变。 |
| B | `workflow-orchestrator/renderer/src/views/RequirementsView.tsx:200`、`:284`、`:286`、`:386`；`views/requirements.css` | 按议题×轮次展示五角色提案、理由、原始来源、待确认假设、交叉质疑、共识、未采纳意见、状态历史、人工决定、返工前后工件。点提案展开 JSON；点分步回看/下一轮/回到实时。门禁表单保持可提交。复用 App SSE 刷新计数并保留轮询。 |
| C | `workflow-orchestrator/renderer/src/App.tsx`、`views/WorkflowsView.tsx:447` | 五主视图的顺序与入口保持；“前往需求工程与设计”跳转第一部分；独立导入与正式签收共用工作流列表及校验、试运行、锁版、执行。点完整流程后继续当前工作流，期望状态与选择保留。 |
| D | `workflow-orchestrator/renderer/src/components/TwinGraphCanvas.tsx:230`、`:459` | 图节点显示 assignedRole 与 capabilityId；新增可展开的任务分配矩阵。点矩阵任务行，右侧编辑器切到对应节点；原画布缩放、拖动、小地图保留。 |
| D | `workflow-orchestrator/src/core/pm-planner.ts:1333`、`:1419`、`:1430` | 导出增加任务输入/输出、真实角色/能力、依赖及条件、验证命令/方式、人工门禁、分批执行顺序。Mermaid 使用独立节点 ID 和安全转义标签。点导出并下载三种格式；GitHub 中已实际渲染图形。 |
| E | `workflow-orchestrator/verify/planner-and-validator.verify.ts`、根 `package.json` | 新增 PRD 编号/AC 归属、PM JSON 保真、非法 JSON、纯文本和完整导出回归，保留原断言；根目录增加 verify:gates 转发。 |
| 文档/对齐 | `README.md`、`docs/API-CONTRACTS.md`、`docs/ALIGNMENT-REPORT.md`、`docs/reference-manifest.json` | 补演示路径、JSON 输入语义和验收边界。沿用既有 localFixes 精确 SHA-256 机制，没有修改校验器、路由、持久化格式或锁文件，没有新增依赖。 |

逻辑提交：`8737bbb`（A/C 独立入口与兼容输入），`a0e9792`（B 讨论可视化），`4e70a2a`（D 分配与方案导出及回归），`53d86bc`（演示文档与 GitHub 渲染样例）。后续仅补验收记录及说明。

## E1：从零安装、门禁与参考差分

首次开发克隆及安装：

```sh
git clone --branch feat/reference-alignment-472cd7a --single-branch https://github.com/yhwpxy/bpq.git work/bpq
cd work/bpq
node --version
npm --version
npm run setup
npm run check
npm run verify:gates
```

实际 Node 为 `v24.22.2`，npm 为 `11.19.1`。setup 成功。第一次类型检查发现导出实现错误引用 `GraphNode.acceptanceCriteria`，修为实际 GoalSpec 的需求验证提示；随后 check 与 verify:gates 均退出 0。页面发现 PRD 头部元数据混入目标，修复后再次执行以下命令，均退出 0：

```sh
npm run check
npm run verify:gates
```

第一次重新从 GitHub 克隆因 `Recv failure: Operation timed out` 失败；参考仓库克隆因 `Empty reply from server` 失败。按以下命令重试成功，未更改全局网络配置：

```sh
git -c http.version=HTTP/1.1 clone --depth 1 --branch feat/reference-alignment-472cd7a --single-branch https://github.com/yhwpxy/bpq.git work/clean-acceptance
cd work/clean-acceptance
npm run setup
npm run check
npm run verify:gates
git rev-parse HEAD
git status --short
```

干净目录 HEAD 是 `53d86bcd38523006b00bd28060c487f7505f76ae`，工作树无源码改动。setup 新装 288 个包，没有复制开发目录的 node_modules。check 完成参考清单、服务端/前端类型、生产构建、三组编排门禁和 **30/30 需求/设计测试**，0 失败、0 跳过；verify:gates 再次三组全部通过。早期 README 中的 14 项是旧记录，本次已校正。日志见同目录 `clean-setup.txt`、`clean-check.txt`、`clean-gates.txt`。

参考差分实际命令（在开发克隆根目录）：

```sh
git -c http.version=HTTP/1.1 clone --filter=blob:none --no-checkout https://github.com/ycwang-April/SE-TeamPrjoect.git work/reference
git -C work/reference checkout 472cd7a5891a1a1bd22247a53197c78dc637d452
npm --prefix work/reference/workflow-orchestrator ci
npm --prefix work/reference/workflow-orchestrator run build
npm run verify:parity -- work/reference
```

结果退出 0：65 个 SQLite 对象、60 路由空请求/不存在 ID 探测、每端 59 条鉴权和 SSE connected 帧匹配。`verify:reference` 仍检查 137 个文件；16 个明确登记的 localFixes 包含此前已有 8 个和本次 8 个，禁止未登记的额外源码文件。没有注释测试或放宽校验。

## E2：第一部分实际点击记录

首次 Web 启动：

```sh
ORCH_OFFLINE_VERIFY=1 ORCH_PORT=4196 ORCH_DATA_DIR="$PWD/work/acceptance-demo" npm start
```

打开终端输出的带令牌地址。以下全部通过浏览器真实表单和按钮完成，未用 API 代替人工点击：

| 步骤 | 我实际点击/填写 | 页面实际结果 |
| --- | --- | --- |
| 1 | “需求工程→载入校园演示→启动 HAMA-Loop” | 建立 `campus-demo` / `run-9c8e26d4`，停在关键事实澄清。 |
| 2 | 审批人填“教师验收-第一轮”；决定选“提交澄清”；答复“复用已有校园账号”；点“记录人工决定” | 澄清完成；出现 4 个议题，每议题 5 个角色提案，四维评价均通过，停在建设方案审批。 |
| 3 | 点“分步回看”；点“产品与业务 · 提案”；点下一轮、上一轮、回到实时 | JSON 展开显示 roleId/product、proposal、rationale、assumptions、sources；轮次可切换，审批表单仍在。交叉质疑显示“产品与业务→架构与技术：需要定义失败路径”；共识采纳失败路径/容量质疑，候补队列被拒绝并解释原因。 |
| 4 | 决定选“退回修改”，填“请重审报名失败提示，保留首版范围。”并记录 | 候选方案 v2；4 个议题各产生第 2 轮；显示候选方案未变（demo 的实际结果），保留第 1 轮；返工显示 `approval → discuss` 和原原因。 |
| 5 | 选“附条件批准”，填“发布前确认复用校园统一身份认证。”并记录 | 出现批准条件核验门禁，没有直接进入发布。 |
| 6 | 选“确认条件已满足”，填已核对身份认证约束并记录 | 生成 PRD v1，进入最终需求确认。 |
| 7 | 选“退回修改”，使用局部范围，填“请复核末席并发验收措辞，不改变需求范围。” | PRD v2；返工展示 `C → prd`、操作者、原因和前后工件。 |
| 8 | 选“确认需求并发布基线”→记录 | 发布 `baseline-run-9c8e26d4` v1，显示确认人和时间；HAMA 16/16 节点完成。 |
| 9 | 点“导出 Markdown” | 实际下载 `baseline-run-9c8e26d4.md`，用于下游上传测试。 |

**最终干净克隆再次完整重跑**：端口 4198，项目 `campus-final`，审批人“教师验收-最终回归”。依次点校园演示、启动、提交澄清、分步回看并逐次点下一轮看完四个议题、回到实时、批准方案、确认发布、导出 Markdown。结果：`run-3b86af97` / `baseline-run-3b86af97`，16/16 完成，4 条需求与 4 条 AC。

校园默认 demo 的每个议题第一轮都 resolved，不会触发 A 回路的讨论裁决门禁，也不会触发 B 回路自动评价返工。本次 **A/B 的服务端分支由现有 HTTP 模型适配测试覆盖，未声称在校园页面亲手触发过 A/B**；页面实际亲手触发并检查的是方案审批返工和 C 局部 PRD 返工。

## E3：第二部分独立调试与导出

| 步骤 | 我实际点击/填写 | 观察与结果 |
| --- | --- | --- |
| 1 | 在未运行第一部分时，“独立调试第二部分→载入示例规格→导入并编排” | 案例一创建 WF-002，5 需求/3 AC，PM 分解为 3 个并行 P2 切片；Twin-Graph 和校验结果可见。 |
| 2 | 展开“任务—智能体分配矩阵”，点 `P2.T1 · SpecParser & PM Decomposer` | 右侧编辑器切换到 P2.T1，显示 worker/native-api、输入基线、输出 Diff、文件范围。图保留交互。 |
| 3 | “导出编排方案→下载文件” | 实际下载 WF-002-plan.md，包含输入输出、依赖、命令、人工门禁、执行顺序及 Mermaid。样例已提交为 `example-plan.md`。 |
| 4 | 独立入口粘贴不完整 JSON `{"goalSpec":`→导入并编排 | 弹窗内显示 `JSON 规格无效…Unexpected end of JSON input`，保持输入，无静默创建。 |
| 5 | 改粘贴“手工校园报名验收” Markdown，含 2 条 FR/2 条 AC→导入并编排→隔离试运行 | WF-003，E:0/W:0/I:0；试运行 15 激活/2 条件跳过。 |
| 6 | 切“完整流程→锁定不可变版本→发布并实时执行”；在控制台点“批准通过” | 当前工作流保留并完成执行，15/17 成功、2 条件跳过，4 个物理检查点、11 条日志。 |
| 7 | 独立入口点“上传 .md/.txt/.json 规格文件”，实际选择第一部分下载的 PRD→导入并编排 | WF-005，4 需求/4 AC，原 FR/NFR/AC 哈希编号与对应关系保留。 |
| 8 | 上传正式设计页面导出的完整 PM JSON | WF-006，2 需求/4 AC、模块及文件范围保留；这是独立副本，无伪造的 PM 已签收标志。 |

最终干净克隆端口 4198 复测：

- 选择案例二→载入示例→导入编排：WF-003，5 FR/3 AC；隔离试运行 E:0/W:0/I:2，17 激活/2 跳过。I:2 是缺少 Inputs/Outputs 的既有推测提示，不是错误。
- 选择案例三→载入示例→导入编排：WF-004，4 FR/3 AC；试运行 E:0/W:0/I:2，15 激活/2 跳过。
- 手工粘贴“最终回归手工规格”→导入→试运行：WF-005，2 FR/2 AC，E:0/W:0/I:0，14 激活/2 跳过（继承案例三的无人工门禁模板）。
- 依次点击 Markdown 方案、Mermaid 流程图、JSON，再分别点击下载文件：实际得到 `WF-005-plan.md`、`.mmd`、`.json`。
- 上传 `baseline-run-3b86af97.md`，勾选人工审批→导入：WF-006，4 需求/4 AC，目标栏仅保留真实背景与目标。
- 点分配矩阵任务、Fit View、切中文/EN：新增导航、矩阵列名、执行器名称均显示英文；回到中文继续执行。
- 将最终设计导出的完整 `design-1b1f3e88-…-v1-pm-input.json` 文件内容粘贴进规格框→导入：WF-007，3 需求/5 AC，校验 0 项。

**Mermaid 不是仅字符串检查**：实际打开 GitHub 分支的 `docs/acceptance/2026-12-01/example-plan.md`，点击/滚动至第 4 节，预览内出现完整图形、节点角色/能力、条件连线和缩放按钮，iframe 内 18 个节点与 22 条边可见，无语法错误。已保存截图 `github-mermaid.jpg`。VSCode 未另测，GitHub 渲染已实测。

## E4：完整链路、日志、检查点与五视图

### PRD 导入路径

最终干净克隆中：发布校园基线→下载 PRD→独立上传→校验→隔离试运行→锁版→发布→控制台“批准通过”。运行 `run-9799d1a9` 最终 `succeeded`，15/17 完成，2 个条件跳过；点击“实时执行日志 11”，看到真实会话输出明确标注 offline deterministic mode；物理检查点共 4 个。审计页面显示 WF-006 v1.0、试运行已通过、完成 15/17。

### 正式设计与 PM 签收路径（本地协议夹具）

首次命令：

```sh
ORCH_FIXTURE_PORT=4197 node --experimental-transform-types scripts/ui-fixture.mjs
```

脚本先用真实 HAMA 服务生成测试基线（该预置基线的审批是脚本模拟，未冒称人工点击）。之后我从 UI 选择该基线：选择目标工程→生成软件设计（保存输入）→选择 OpenAI/Compatible Gateway、`acceptance-fixture`→生成正文→填写操作人/修订原因→将本次生成保存为评审修订→提交评审→确认并冻结正文→查看结构化 PM 输入→导出 JSON→交接 PM 并打开工作流。页面显示 PM 已签收，2 需求/4 AC。再点试运行、锁版、发布，`run-721be05f` 最终 15/17 完成、2 跳过。

**最终干净克隆从页面创建需求重新跑全链**：

```sh
ORCH_FIXTURE_PORT=4199 node --experimental-transform-types scripts/ui-fixture.mjs
```

1. 先手工创建自定义 `final-live-fixture`，需求审批/发布成功；设计生成显示失败。诊断确认测试夹具 `designResponse` 明确拒绝非预设项目 ID。这是夹具范围限制，不是生产设计功能回归；没有放宽校验或伪造成功。
2. 点击“新建运行”，项目 `acceptance-ledger`，Idea `[ledger] 保存平衡分录及可回查的汇率快照`，mode live、提供商 OpenAI、本地模型 acceptance-fixture，保留默认五角色→启动。
3. 实际填审批人“教师验收-最终协议夹具”，点批准方案、记录决定；再点确认需求并发布基线、记录决定。夹具未提出关键澄清问题，因此该次无澄清门禁。得到 `baseline-run-43c3bcb2`。
4. 选择 UI 验收目标工程→生成软件设计→选择同一夹具模型→生成正文。页面显示已生成且可供评审，无阻断诊断。
5. 填“教师验收-最终设计”与原因→保存评审修订→提交评审→确认并冻结正文。`design-1b1f3e88-de84-4e49-b3b4-33029b7b0f15` v1 已冻结。
6. 点查看结构化 PM 输入、导出结构化 PM 输入、交接 PM 并打开工作流。WF-004 显示 **PM 已签收、3 需求/5 AC、校验 0 项**，原设计引用及源码提交可见。
7. 点隔离试运行→锁定不可变版本→发布并实时执行。`run-1ede723d` 最终 **succeeded，15/17 完成、2 跳过**，4 个检查点。正式默认模板此次不含人工执行门禁；人工执行门禁已在 PRD 路径实际放行。
8. 逐页点击需求工程、编排设计台、实时编排控制台、基础设施与模型池、版本与日志审计；各页面正常加载，顺序未变；审计可见已锁版本、运行状态；新增讨论区域切英文后显示英文标签。最终干净 Web 页控制台 error 日志为空。

## E5–E7：真实模型、修复与限制

- 检查四个支持的环境变量，只输出 present/absent，不输出密钥：`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY`、`OPENCODE_API_KEY` 均 absent。干净目录无 `.env`，普通 Web 模型池无已配密钥。**商业模型 live 需求与设计生成未验证**；协议夹具虽然走 live 状态机/HTTP 适配，但不证明真实模型质量。
- 已修复本次引入的 GraphNode 字段引用类型错误；已修复现有解析器无法识别真实 HAMA PRD 编号/验收归属以及头部元数据混入目标问题。修复后重跑 check、verify:gates，再完成上述干净目录 2–4 全链路页面回归。
- 实际尝试 `ORCH_OFFLINE_VERIFY=1 ORCH_SMOKE_EXIT=1 npm run start:desktop`，停留在 `Downloading Electron binary...`，约 8 分钟无继续输出后终止本次下载进程。**没有出现 Electron 窗口，不宣称桌面通过。** Web 验证运行在 macOS；Windows/Linux 桌面、真实第三方 CLI/ACP/MCP 未验证。
- npm 安装审计提示既有 13 项依赖漏洞（4 low、7 moderate、1 high、1 critical）；本次未改锁文件、未用自动升级扩大任务。生产构建有既有主包体积警告，不影响门禁通过。
- 全部演示工作树、数据库与测试密钥留在忽略提交的 `work/`；密钥与会话令牌不进入提交/本报告。
- 老师演示正式设计需真实 live 基线+模型；无需密钥时先走校园 demo/独立规格路径，或明确使用固定协议夹具。默认 echo 命令和离线合成产物仅验证编排机制，不能充当目标业务测试。

## 交付证据

同目录保存完整命令输出：`clean-setup.txt`、`clean-check.txt`、`clean-gates.txt`、`parity.txt`、`desktop-attempt.txt`；`example-plan.md` 是通过页面实际下载并经 GitHub 渲染的样例。用户侧 outputs 另提供逐步报告、三种实际导出文件、基线/PM 样例及界面截图。
