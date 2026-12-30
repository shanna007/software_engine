# 复杂案例一自动执行验收报告（2026-12-22）

> 后续变更：本报告对应 `run-e8ddf221`（旧规格，产物没有浏览器页面）。从 2026-12-22 的规格更新起，
> 复杂案例一在生成与门禁中要求 `npm start` 启动 `src/web/server.mjs` 并提供真实浏览器页面；
> 后续运行 `run-aad0198f`（WF-020）已生成并验证真实浏览器页面与登录表单，见
> [WF-020-REPORT.md](WF-020-REPORT.md)。约束与启用方式见
> [browser-ui-generation.md](../../browser-ui-generation.md)。

## 范围与结论

- 运行：`run-e8ddf221`；工作流 `wf-9877381a`（WF-017 v1.0）；标题
  「复杂案例一 · 修复验证 #2（真实导入验收）」。
- 规格：内置复杂案例一「校园二手交易平台」，22 需求 / 12 验收 / 15 模块；
  `deepseek-v4-pro`，`maxParallelWorkers=3`，`maxReworkIterations=3`。
- **结论： succeeded。** 38 个执行节点 succeeded、2 个条件节点（`P2.EXT`、`P3.RST`）
  被跳过、0 failed；经历 2 轮返工，记录花费 **$6.848**，服务端记录
  **12/12 AC 通过、77 个测试通过**。
- 本次只启用 AC 测试、交付包和自检门禁；`includeQaAudit`、`includeSecurityPass`、
  `includeHumanGate` 均为 false，没有人工签字。完整默认模板（含 LLM QA/安全评审/人工门禁）
  尚未复验。

## 证据

- 最终 `npm test`：77 tests / pass 77 / fail 0，见 [npm-test.txt](npm-test.txt)。
  命令为 `node --test --test-force-exit --test-timeout=30000`（无目录参数，Node 自动发现 test/**）。
- 启动冒烟：`node scripts/start.mjs`（HOST=127.0.0.1，PORT=4312）；
  `/healthz` 返回 200 `{"status":"ok",...}`，`/readyz` 返回 200 `{"status":"ready"}`，
  见 [start-smoke.txt](start-smoke.txt)。
- 运行摘要（状态、节点、返工、花费、审计尾部）见 [run-summary.json](run-summary.json)。
- 产物快照已刷新：113 个文件，`readmePath=README.md`、`startCommand=npm start`；
  12 条 AC 的产物清单状态均为 `passed`。快照中 `scripts.test` 已改为
  `node --test --test-force-exit --test-timeout=30000`。
- 主机后置复核已在运行审计中追加：
  `宿主后置修正：产物 scripts.test 与 AC 状态`（2026-12-21T16:42:06.611Z）。
  对应的运行 worktree 提交：`5e1f83a fix: test script uses Node test discovery`。

## 过程摘要（含失败与修正）

1. 首次修复后复验 `run-66d7bac1` 在首个门禁后取消：验收模块用猜测路径回退到自写
   `test/_*_stub.mjs`，测试实际证明的是 stub；实现切片自写测试也被全局 `node --test`
   收集。于是改为按 AC 命令执行门禁、静态校验测试必须导入真实生产模块、禁止 stub，
   并向验收切片注入真实实现与导出清单。
2. `run-e8ddf221` 的验收切片在 180s 总超时处被掐断。加入受限 `run_node` 本地自检
   （`node --test` / `node --check`，无 shell，最小环境变量白名单）并把验收切片窗口
   提高到 900s 后手动重试该节点。
3. 重试后门禁两轮失败：`rbac.mjs` 的 `forbidden` 导出、review/health 实现缺陷等属于真实
   实现问题；测试自身遗漏 `test` 导入、测试输出中的 JSON 错误日志被误抓等属于测试/证据
   噪声。第 1、2 轮均因存在「无法派单」的缺陷触发整包回退。
4. 第 2 轮返工后，12 条 AC 命令全绿、验收切片自检 77/77；P3.GATE 通过，运行成功。
5. 运行后复核发现并修正了两处证据/交付包缺口：
   - 产物 AC 状态原先要求所有关联节点 attempt 都带 `gatePassed`，而原生 API 执行节点没有
     该字段，导致门禁全绿时产物仍显示 `unverified`。现改为以 `gate_shell` 的最终状态判定，
     并刷新了产物快照（12/12 passed）。
   - 生成器原本把 `scripts.test` 写成 `node --test ... test/`；Node 24 会把 `test/` 当模块
     加载，用户直接 `npm test` 会失败，而按 AC 逐条执行的门禁没覆盖这个脚本。宿主已修正
     当前产物并重跑 77/77；生成器提示与发布包门禁已加入检查，后续会在门禁阶段拦住。

## 代价与限制

- 两轮返工都发生了整包回退；本次 $6.848 中有相当比例是重复执行成本。运行后已补上
  AC 输出上下文前缀、JSON 日志过滤和测试 harness 错误归位，但这些路由修复**没有**
  参与本次成功运行，下一轮需要复验其降本效果。
- 设置了 `budgetUsdLimit=4`，但运行在两轮返工后记录花费 $6.848，预算上限未能在执行中
  终止返工；需要后续单独核查预算执行路径。
- 本次没有人工门禁，也没有 LLM QA / 安全评审；不能替代完整默认模板的验收。
- 本次仍是自研的受限 API 工具回路（`run_node` 只做测试/语法自检），不是
  尚未实现原生 CLI 编码线程；本轮先把过程控制与证据制度落实到现有执行线程。
- 本报告的产物快照包含一次**宿主后置修正**，已在审计中记录；它不是回滚重跑后的
  全自动结果，不能把修正后的快照描述成那一轮模型自行产出。

## 相关设计说明

根因与修复项见
[方案反馈与复杂方案制作 §7.5](../../方案反馈与复杂方案制作.md#75-反馈修复记录2026-12-21)。
最新全量检查（参考一致性、类型、构建、门禁与 38 项测试）已通过。
