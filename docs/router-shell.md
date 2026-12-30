# 静态 Router 壳

这本轮没有直接做动态多 Agent 编排，而是先把 Router 作为独立的路由决策层放进现有
twin-graph 工作流，保留可比较的基线路径。

## 1. 路由范围

Router 现在负责 `kind = decision` 节点的分支选择，当前对应阶段 2 的 `P2.D1`
「执行路径路由」：

- `standard`：标准集成路径，`P2.STD` 负责跨模块接口与运行时集成；
- `extended`：原有扩展契约与压力检查路径，`P2.EXT`。

此前引擎把决策节点的 `branchCondition` 直接写为分支结果。现在决策由
`src/core/router.ts` 计算，并支持输出多个分支。

## 2. 基线与风险感知策略

`WorkflowCustomization.routerPolicy` 可选值：

| 策略 | 行为 |
| --- | --- |
| `baseline`（默认） | 完全沿用现有默认分支，不追加任何分支；现有工作流行为不变 |
| `risk_aware` | 仅当决策同时提供 `standard` 和 `extended` 分支，且存在高风险实施任务时，在 `standard` 之外**追加** `extended` |

高风险实施任务指：

- `kind = task`；
- `requirementOwnership = implements`；
- 验证分级为 `high_risk`，或旧图按认证、支付、权限、安全、审计、管理后台等
  规则分类为 `high_risk`。

Router 只追加扩展验证，不会丢弃标准集成路径。`P2.STD` 和 `P2.EXT` 的
fileScope 互不重叠，可以在同一 ready frontier 中并行执行。

风险感知策略目前不会替代标准路径，也不依据运行时失败动态改道，因此仍是静态
Router 壳。

## 3. 启用方式与记录

- 在导入方案弹窗勾选「风险感知路由」，导入请求的 customization 会带上
  `routerPolicy: 'risk_aware'`；
- 也可以通过 API 的 `customization.routerPolicy` 传入；
- 决策节点输出会带上 `selectedBranch`、`selectedBranches` 与 `router` 元数据
  （策略、追加分支、高风险节点代码、原因）；
- 每次 Router 决策会写入运行审计：`Router 路由 <节点代码>：<分支组合>`；
- 决策结果继续驱动 twin-graph 的条件分支跳过与汇聚逻辑。

启用风险感知后，存在高风险实施任务的方案会额外执行一个 `P2.EXT` 验证任务，
因此会增加一次模型调用和少量时间；默认基线不会增加。

## 4. 当前边界

- 仅处理现有 twin-graph 决策节点，不支持运行时动态增删任务；
- 尚未接入探索型节点沙盒、条件路由回退、历史证据驱动的重路由；
- 尚未自动选择项目模板或工作流类型；
- Router 策略保存在工作流 customization 中，尚未在运行中动态切换。

回归测试：

- `workflow-orchestrator/verify/router.verify.ts`：纯路由策略、twin-graph 多分支调度；
- `workflow-orchestrator/verify/router-integration.verify.ts`：离线真实编排中
  `P2.D1` 实际同时调度 `P2.STD` 与 `P2.EXT`，并记录 Router 审计。
